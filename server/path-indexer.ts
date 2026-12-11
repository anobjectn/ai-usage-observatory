import { homedir } from "node:os";
import { basename, dirname, relative } from "node:path";
import { stat } from "node:fs/promises";
import { db, listRules } from "./store";
import { archivedSessionId, recoverArchivedAnnotation, resolveSessionAlias, stableSessionId } from "./session-identity";
import { antigravityDatabaseFiles } from "./antigravity";
import { isCompressedTranscript, plainTranscriptPath, readTranscriptHead, transcriptStem } from "./transcript-file";
export { stableSessionId } from "./session-identity";

type IndexedPath = { sessionId: string; agent: string; nativeKey: string; cwd: string | null; sourceFile: string };

export function sessionReportKeys(agent: string, nativeKey: string, sourceFile: string) {
  // Every Copilot session file is named `events.jsonl`, so its basename identifies nothing.
  const keys = new Set(agent === "copilot" ? [nativeKey] : [nativeKey, transcriptStem(sourceFile)]);
  if (agent === "codex") {
    const normalized = sourceFile.replaceAll("\\", "/");
    const marker = "/.codex/sessions/";
    const markerIndex = normalized.indexOf(marker);
    // ccusage reports a compressed rollout under its plain key, without `.jsonl.zst`.
    if (markerIndex >= 0) keys.add(normalized.slice(markerIndex + marker.length).replace(/\.jsonl(?:\.zst)?$/, ""));
  }
  return [...keys];
}

// An early message can carry an inline attachment (a base64 screenshot, say) that runs
// hundreds of KB to a few MB on its own line. A tighter window would cut that line off
// mid-JSON and never reach the smaller lines after it — and since this always re-reads
// from byte zero, a session whose first real message is one of these stays unresolved
// (blank cwd) for as long as it exists, not just until the next scan.
const headScanBytes = 4_000_000;

export async function parseHead(file: string, agent: IndexedAgent) {
  const text = await readTranscriptHead(file, headScanBytes);
  // Only the first 80 lines matter; find where they end instead of splitting all 4 MB into
  // an array of every line in the window.
  let end = -1;
  for (let count = 0; count < 80; count++) {
    end = text.indexOf("\n", end + 1);
    if (end === -1) break;
  }
  const lines = (end === -1 ? text : text.slice(0, end)).split("\n");
  let cwd: string | null = null;
  // Every Copilot session writes `events.jsonl`; its directory carries the session id.
  let nativeKey = agent === "copilot" ? basename(dirname(file)) : transcriptStem(file);
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (agent === "codex") {
        const payload = row.type === "session_meta" ? row.payload : row;
        cwd ??= typeof payload?.cwd === "string" ? payload.cwd : null;
        nativeKey = typeof payload?.id === "string" ? payload.id : nativeKey;
      } else if (agent === "copilot") {
        if (row.type !== "session.start") continue;
        cwd ??= typeof row.data?.context?.cwd === "string" ? row.data.context.cwd : null;
        nativeKey = typeof row.data?.sessionId === "string" ? row.data.sessionId : nativeKey;
      } else {
        cwd ??= typeof row.cwd === "string" ? row.cwd : null;
        nativeKey = typeof row.sessionId === "string" ? row.sessionId : nativeKey;
      }
      if (cwd) break;
    } catch { /* malformed or partial line */ }
  }
  return { cwd, nativeKey };
}

/** Agents whose local session files are indexed for a working directory. The effort parser reads
 * only Claude and Codex transcripts; a Copilot session is indexed for path and project
 * attribution alone. */
export type IndexedAgent = "claude" | "codex" | "copilot";

/** One row per transcript that exists right now. The effort backlog is a left join of this
 * catalog against parser state, so a first enable finds work even when no path changed. */
export type SessionSource = {
  sessionId: string;
  agent: "claude" | "codex";
  sourceFile: string;
  mtimeMs: number;
  size: number;
  /** Device/inode where the platform exposes it; a change means the path was replaced, not
   * appended to, and the session must be rebuilt from byte zero. */
  sourceIdentity: string | null;
};

export type PathIndexResult = {
  catalog: SessionSource[];
  changed: SessionSource[];
  removedSessionIds: string[];
  /** Files indexed for attribution only. They never enter the effort catalog, but ccusage reads
   * them, so they belong in the fingerprint that decides whether ccusage has to run again.
   * Antigravity's conversation databases and their `-wal` logs are listed here too: stat only,
   * never opened by the indexer. */
  attributionOnly?: Array<Pick<SessionSource, "sourceFile" | "mtimeMs" | "size">>;
  /** Codex rollouts present both plain and compressed. Codex keeps both only for the moment it
   * takes to resume a compressed session, so a lasting pair was usually copied back from a
   * backup. Each pair is counted once, from the plain copy, as ccusage does. */
  duplicateTranscripts?: DuplicateTranscripts;
};

/** `stalePlain` lists pairs whose compressed copy is newer than the plain one: the plain copy
 * is not the log Codex last wrote, so it may be missing that copy's latest lines. */
export type DuplicateTranscripts = { pairs: number; stalePlain: string[] };

// Codex moves a session's transcript here once it ages the session out of
// `.codex/sessions/`, without renaming it — ccusage still reports it (by its
// bare `rollout-...` id, no date prefix) so a session must stay indexed after
// the move or it silently drops out of `session_paths` and looks gone.
const managedRoots = [".claude/projects/", ".codex/sessions/", ".codex/archived_sessions/", ".copilot/session-state/"];

async function indexGlob<A extends IndexedAgent>(agent: A, pattern: string, root: string) {
  const glob = new Bun.Glob(pattern);
  const upsert = db.query(`INSERT INTO session_paths
    (session_id, agent, native_session_key, source_file, cwd, source_mtime, source_size, indexed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(session_id) DO UPDATE SET source_file = excluded.source_file, cwd = excluded.cwd, source_mtime = excluded.source_mtime, source_size = excluded.source_size, indexed_at = CURRENT_TIMESTAMP`);
  const existingQuery = db.query("SELECT session_id, native_session_key, source_mtime, source_size, cwd FROM session_paths WHERE source_file = ?");
  const touchSize = db.query("UPDATE session_paths SET source_size = ? WHERE session_id = ?");
  const touchCwd = db.query("UPDATE session_paths SET cwd = ? WHERE session_id = ?");
  const touchStats = db.query("UPDATE session_paths SET source_mtime = ?, source_size = ?, indexed_at = CURRENT_TIMESTAMP WHERE session_id = ?");
  type Source = Omit<SessionSource, "agent"> & { agent: A };
  const catalog: Source[] = [];
  const changed: Source[] = [];
  const duplicates: DuplicateTranscripts = { pairs: 0, stalePlain: [] };
  type Existing = { session_id: string; native_session_key: string; source_mtime: number; source_size: number; cwd: string | null };
  for await (const sourceRelativePath of glob.scan({ cwd: root, absolute: false, onlyFiles: true, dot: true })) {
    const sourceFile = `${root}/${sourceRelativePath}`;
    const compressed = isCompressedTranscript(sourceFile);
    // While Codex still has the plain log beside its compressed copy, the plain file is the
    // session: it is the one that can still grow.
    if (compressed && await Bun.file(plainTranscriptPath(sourceFile)).exists()) {
      duplicates.pairs++;
      const [plainInfo, compressedInfo] = await Promise.all([stat(plainTranscriptPath(sourceFile)), stat(sourceFile)]);
      if (compressedInfo.mtimeMs > plainInfo.mtimeMs) duplicates.stalePlain.push(plainTranscriptPath(sourceRelativePath));
      continue;
    }
    const info = await stat(sourceFile);
    const identity = Number.isFinite(info.dev) && Number.isFinite(info.ino) ? `${info.dev}:${info.ino}` : null;
    const own = existingQuery.get(sourceFile) as Existing | null;
    // A freshly compressed log takes over its plain file's row, so the session keeps its ID. The
    // takeover always runs the full update below, which repoints the row at the new file.
    const inherited = !own && compressed ? existingQuery.get(plainTranscriptPath(sourceFile)) as Existing | null : null;
    const existing = own ?? inherited;
    let sessionId = existing?.session_id ?? "";
    let nativeSessionKey = existing?.native_session_key ?? "";
    if (own?.source_mtime === info.mtimeMs) {
      // Backfills the size column for databases migrated from before it existed.
      if (own.source_size !== info.size) touchSize.run(info.size, own.session_id);
      // A row can be left with cwd unresolved by a bug in an earlier version of the header
      // parse (an early line too big for the window it used, say) rather than by the
      // transcript genuinely never stating one. The mtime match above would otherwise skip
      // this file forever, so a null cwd always gets one more try — cheap once it resolves,
      // since this branch then stops running for it.
      if (own.cwd === null) {
        const { cwd } = await parseHead(sourceFile, agent);
        if (cwd) touchCwd.run(cwd, own.session_id);
      }
    } else if (own && own.cwd !== null && info.size >= own.source_size) {
      // These transcripts are append-only, and appends never rewrite the head, so a grown file
      // with an already-resolved cwd keeps its identity without the 4 MB head re-read. A file
      // that shrank was replaced, not appended to, and falls through to the full parse.
      touchStats.run(info.mtimeMs, info.size, own.session_id);
    } else {
      const { cwd, nativeKey } = await parseHead(sourceFile, agent);
      nativeSessionKey = nativeKey;
      // A restored transcript can still carry its archive-path ID. Re-reading the
      // same native session must preserve that ID and its annotations and derived rows.
      sessionId = existing?.native_session_key === nativeKey
        ? existing.session_id
        : (agent === "codex" ? await archivedSessionId(db, root, sourceRelativePath, nativeKey) : null)
          ?? stableSessionId(agent, sourceRelativePath, nativeKey);
      upsert.run(sessionId, agent, nativeKey, sourceFile, cwd, info.mtimeMs, info.size);
    }
    if (agent === "codex" && sourceRelativePath.startsWith(".codex/archived_sessions/")) {
      recoverArchivedAnnotation(db, sourceRelativePath, nativeSessionKey, sessionId);
    }
    const source: Source = { sessionId, agent, sourceFile, mtimeMs: info.mtimeMs, size: info.size, sourceIdentity: identity };
    catalog.push(source);
    if (existing?.source_mtime !== info.mtimeMs) changed.push(source);
  }
  return { catalog, changed, duplicates };
}

let activePathScan: Promise<void> = Promise.resolve();

async function indexSessionPathsOnce(root: string): Promise<PathIndexResult & { indexed: number }> {
  // A partial or failed scan must never look like "these transcripts disappeared", so all globs
  // are awaited to completion before anything is pruned — including on failure, so no sibling
  // glob continues writing to `session_paths` after `indexSessionPaths` rejects.
  const settled = await Promise.allSettled([
    indexGlob("claude", ".claude/projects/**/*.jsonl", root),
    indexGlob("codex", ".codex/sessions/**/*.{jsonl,jsonl.zst}", root),
    indexGlob("codex", ".codex/archived_sessions/**/*.{jsonl,jsonl.zst}", root),
    indexGlob("copilot", ".copilot/session-state/*/events.jsonl", root),
  ]);
  if (settled[0].status === "rejected") throw settled[0].reason;
  if (settled[1].status === "rejected") throw settled[1].reason;
  if (settled[2].status === "rejected") throw settled[2].reason;
  if (settled[3].status === "rejected") throw settled[3].reason;
  const [claude, codex, codexArchived, copilot] = [
    settled[0].value,
    settled[1].value,
    settled[2].value,
    settled[3].value,
  ];
  const catalog = [...claude.catalog, ...codex.catalog, ...codexArchived.catalog];
  const changed = [...claude.changed, ...codex.changed, ...codexArchived.changed];
  const seen = new Set([...catalog, ...copilot.catalog].map((source) => source.sessionId));
  const rows = db.query("SELECT session_id, source_file FROM session_paths").all() as Array<{ session_id: string; source_file: string }>;
  const removedSessionIds = rows
    .filter((row) => managedRoots.some((managed) => row.source_file.startsWith(`${root}/${managed}`)) && !seen.has(row.session_id))
    .map((row) => row.session_id);
  if (removedSessionIds.length) {
    const remove = db.query("DELETE FROM session_paths WHERE session_id = ?");
    db.transaction(() => removedSessionIds.forEach((sessionId) => remove.run(sessionId)))();
  }
  const duplicateTranscripts: DuplicateTranscripts = {
    pairs: codex.duplicates.pairs + codexArchived.duplicates.pairs,
    stalePlain: [...codex.duplicates.stalePlain, ...codexArchived.duplicates.stalePlain].sort(),
  };
  const attributionOnly = [...copilot.catalog, ...antigravityDatabaseFiles(root)];
  return { catalog, changed, removedSessionIds, attributionOnly, duplicateTranscripts, indexed: changed.length + copilot.changed.length };
}

export function indexSessionPaths(root = homedir()): Promise<PathIndexResult & { indexed: number }> {
  // Serialize writable scans so a retry or direct caller can never overlap an in-flight scan.
  const run = activePathScan.then(() => indexSessionPathsOnce(root));
  activePathScan = run.then(() => undefined, () => undefined);
  return run;
}

function globRegex(pattern: string) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

/** Applies the user's path rules to any local working directory, including sources that do not
 * have a transcript row in `session_paths` (such as Warp's SQLite conversations). */
export function pathTagsForCwd(cwd: string | null) {
  if (!cwd) return [];
  const rules = listRules().flatMap((rule) => {
    try {
      return [{ tag: rule.tag, matcher: rule.kind === "regex" ? new RegExp(rule.pattern, "i") : globRegex(rule.pattern) }];
    } catch {
      return [];
    }
  });
  return rules.filter((rule) => rule.matcher.test(cwd)).map((rule) => rule.tag);
}

type SessionPathRow = { session_id: string; agent: string; native_session_key: string; cwd: string | null; source_file: string };

const sessionPathRowsQuery = "SELECT session_id, agent, native_session_key, cwd, source_file FROM session_paths";

/** Claude writes each subagent transcript beside its parent under `<session>/subagents/`, and
 * every one of those files repeats the parent's session id in its header. */
export function isSubagentSource(sourceFile: string) {
  return /[\\/]subagents[\\/]/.test(sourceFile);
}

/** Every indexed file mapped to the one that represents its session. Files that share an agent
 * and native session key are one session as ccusage reports it: the parent transcript is the
 * representative, and its subagent transcripts fold into it. A file with no siblings maps to
 * itself. This is the single rule behind the dashboard join and the effort scoping, so the two
 * can never pick different files for the same session. */
export function getSessionFamilies(): Map<string, string> {
  const rows = db.query(sessionPathRowsQuery).all() as SessionPathRow[];
  return familiesOf(rows);
}

function familiesOf(rows: SessionPathRow[]) {
  const representatives = new Map<string, SessionPathRow>();
  for (const row of rows) {
    const key = `${row.agent}\0${row.native_session_key}`;
    const current = representatives.get(key);
    if (!current || preferAsRepresentative(row, current)) representatives.set(key, row);
  }
  return new Map(rows.map((row) => [row.session_id, representatives.get(`${row.agent}\0${row.native_session_key}`)!.session_id]));
}

function preferAsRepresentative(candidate: SessionPathRow, current: SessionPathRow) {
  const candidateSubagent = isSubagentSource(candidate.source_file);
  const currentSubagent = isSubagentSource(current.source_file);
  if (candidateSubagent !== currentSubagent) return currentSubagent;
  // Two parent-looking files for one key is unexpected; the shorter path is the one that is not
  // nested inside the other, and the tie-break keeps the choice stable across scans.
  return candidate.source_file.length < current.source_file.length
    || (candidate.source_file.length === current.source_file.length && candidate.source_file < current.source_file);
}

export function getPathIndex(): Record<string, IndexedPath & { tags: string[] }> {
  const rows = db.query(sessionPathRowsQuery).all() as SessionPathRow[];
  const families = familiesOf(rows);
  const index: Record<string, IndexedPath & { tags: string[] }> = {};
  for (const row of rows) {
    // A subagent file must never claim the key its parent transcript shares with it: ccusage
    // reports the parent and its subagents as one session, and that session has to resolve to
    // the parent's id or every sibling's activity is lost to the join.
    if (families.get(row.session_id) !== row.session_id) continue;
    const tags = pathTagsForCwd(row.cwd);
    const value = { sessionId: row.session_id, agent: row.agent, nativeKey: row.native_session_key, cwd: row.cwd, sourceFile: relative(homedir(), row.source_file), tags };
    for (const key of sessionReportKeys(row.agent, row.native_session_key, row.source_file)) index[`${row.agent}:${key}`] = value;
  }
  return index;
}

export function getSessionSource(sessionId: string) {
  sessionId = resolveSessionAlias(db, sessionId);
  const row = db.query("SELECT agent, source_file, cwd FROM session_paths WHERE session_id = ?").get(sessionId) as {agent:string;source_file:string;cwd:string|null} | null;
  return row ? { agent: row.agent, sourceFile: row.source_file, cwd: row.cwd } : null;
}

export function getNativeSessionKey(sessionId: string) {
  sessionId = resolveSessionAlias(db, sessionId);
  const row = db.query("SELECT native_session_key AS nativeKey FROM session_paths WHERE session_id = ?").get(sessionId) as { nativeKey: string } | null;
  return row?.nativeKey ?? null;
}

/** A session that lives in a provider database rather than a transcript file. It has a
 * `session_paths` row so derived effort rows can reference it and be scoped by project like any
 * other; the transcript indexer never reads, catalogs, or prunes it. */
export type LocalSessionPath = {
  sessionId: string;
  agent: string;
  nativeKey: string;
  sourceFile: string;
  cwd: string | null;
  mtimeMs: number;
  size: number;
};

const upsertLocalPath = db.query(`INSERT INTO session_paths
  (session_id, agent, native_session_key, source_file, cwd, source_mtime, source_size, indexed_at)
  VALUES ($sessionId, $agent, $nativeKey, $sourceFile, $cwd, $mtimeMs, $size, CURRENT_TIMESTAMP)
  ON CONFLICT(session_id) DO UPDATE SET agent = excluded.agent, native_session_key = excluded.native_session_key,
    source_file = excluded.source_file, cwd = excluded.cwd, source_mtime = excluded.source_mtime,
    source_size = excluded.source_size, indexed_at = CURRENT_TIMESTAMP
  WHERE session_paths.source_file IS NOT excluded.source_file OR session_paths.cwd IS NOT excluded.cwd
    OR session_paths.source_mtime IS NOT excluded.source_mtime OR session_paths.source_size IS NOT excluded.source_size`);

export function upsertLocalSessionPath(path: LocalSessionPath) {
  upsertLocalPath.run({
    $sessionId: path.sessionId, $agent: path.agent, $nativeKey: path.nativeKey, $sourceFile: path.sourceFile,
    $cwd: path.cwd, $mtimeMs: path.mtimeMs, $size: path.size,
  });
}

/** Removes the named sessions of one agent, whose sources the caller found gone. Derived effort
 * rows go with each row, through the foreign-key cascade. */
export function removeLocalSessionPaths(agent: string, sessionIds: Iterable<string>) {
  const removed = [...new Set(sessionIds)];
  if (removed.length) {
    const remove = db.query("DELETE FROM session_paths WHERE session_id = ? AND agent = ?");
    db.transaction(() => removed.forEach((sessionId) => remove.run(sessionId, agent)))();
  }
  return removed;
}
