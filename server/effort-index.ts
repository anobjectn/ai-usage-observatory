import type { SessionSource } from "./path-indexer";
import {
  PARSER_VERSION,
  MAX_LINE_BYTES,
  OVERSIZED_HEAD_BYTES,
  consumeEffortLine,
  finishOversizedLine,
  recordOversizedLine,
  startCodexReplay,
  codexReplayAgrees,
  createAccumulator,
  emptyState,
  type Agent,
  type CodexReplayPlan,
  type EffortAccumulator,
  type EffortParserState,
} from "./effort-parse";
import { decodeCodexUsageState, encodeCodexUsageState, lenient, planCodexReplay, tailOf } from "./codex-replay";
import { isCompressedTranscript, openTranscriptReader } from "./transcript-file";
import {
  commitEffortSpan,
  effortGeneration,
  getEffortMeta,
  getEffortState,
  getEffortStates,
  markEffortIndexed,
  resetEffortSession,
  setEffortError,
  type EffortSessionState,
} from "./effort-store";

export const CHUNK_BYTES = 4 * 1024 * 1024;
export const TIME_SLICE_MS = 25;
export const RESUME_HASH_BYTES = 4096;
/** Sources touched inside this window are indexed before the older backlog, so the range the app
 * opens on becomes useful first. Indexing then continues until All time is complete. */
export const RECENT_WINDOW_DAYS = 120;

const newline = 0x0a;

/** Set once per process per session after the recorded resume boundary has been verified.
 * Without it a steady-state 60-second refresh would re-read a boundary for every transcript even
 * though size and mtime already prove the file is untouched. */
const verifiedBoundaries = new Set<string>();

let catalog: SessionSource[] = [];
let running: Promise<void> | null = null;
let indexingActive = false;

export function setEffortCatalog(sources: SessionSource[]) {
  catalog = sources;
}

export function getEffortCatalog() {
  return catalog;
}

export function isEffortIndexing() {
  return indexingActive;
}

async function hashBoundary(sourceFile: string, offset: number) {
  // A compressed log is never appended to, so it has no resume boundary to prove.
  if (offset <= 0 || isCompressedTranscript(sourceFile)) return "";
  const start = Math.max(0, offset - RESUME_HASH_BYTES);
  const bytes = new Uint8Array(await Bun.file(sourceFile).slice(start, offset).arrayBuffer());
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(bytes);
  return `${offset - start}:${hasher.digest("hex").slice(0, 32)}`;
}

type Work =
  | { kind: "skip" }
  | { kind: "rebuild"; reason: string; plan?: CodexReplayPlan | null }
  | { kind: "append" };

function classify(source: SessionSource, state: EffortSessionState | undefined): Work {
  if (!state) return { kind: "rebuild", reason: "new" };
  if (state.parserVersion !== PARSER_VERSION) return { kind: "rebuild", reason: "parser-version" };
  if (state.sourceIdentity && source.sourceIdentity && state.sourceIdentity !== source.sourceIdentity) {
    return { kind: "rebuild", reason: "source-identity" };
  }
  if (source.size < state.sourceSize) return { kind: "rebuild", reason: "shrink" };
  if (source.mtimeMs < state.sourceMtime) return { kind: "rebuild", reason: "mtime-backwards" };
  if (source.size === state.sourceSize && source.mtimeMs !== state.sourceMtime) {
    return { kind: "rebuild", reason: "rewritten-in-place" };
  }
  // Compressed logs are finished: parsed whole once, then left alone until the file changes.
  if (isCompressedTranscript(source.sourceFile)) return { kind: "skip" };
  if (state.lastOffset < source.size) return { kind: "append" };
  return { kind: "skip" };
}

export type EffortBacklogEntry = { source: SessionSource; work: Work; pendingBytes: number };

export function buildBacklog(sources = catalog, states = getEffortStates()): EffortBacklogEntry[] {
  const recentCutoff = Date.now() - RECENT_WINDOW_DAYS * 86_400_000;
  const entries = sources.flatMap((source) => {
    const work = classify(source, states.get(source.sessionId));
    if (work.kind === "skip") return [];
    const pendingBytes = work.kind === "rebuild" ? source.size : source.size - (states.get(source.sessionId)?.lastOffset ?? 0);
    return [{ source, work, pendingBytes }];
  });
  return entries.sort((a, b) => {
    const aRecent = a.source.mtimeMs >= recentCutoff ? 0 : 1;
    const bRecent = b.source.mtimeMs >= recentCutoff ? 0 : 1;
    return aRecent - bRecent || b.source.mtimeMs - a.source.mtimeMs;
  });
}

export function effortProgress(sources = catalog, states = getEffortStates()) {
  const backlog = buildBacklog(sources, states);
  return {
    indexedSessions: states.size,
    pendingSessions: backlog.length,
    indexedBytes: [...states.values()].reduce((sum, state) => sum + state.lastOffset, 0),
    pendingBytes: backlog.reduce((sum, entry) => sum + Math.max(0, entry.pendingBytes), 0),
  };
}

function coverageOf(totals: { attributedTokens: number; unknownObservations: number; observedUsageTokens: number; parseErrors: number; contextGaps: number }) {
  if (totals.attributedTokens === 0) return "unavailable";
  const clean = totals.unknownObservations === 0 && totals.parseErrors === 0 && totals.contextGaps === 0
    && totals.attributedTokens === totals.observedUsageTokens;
  return clean ? "complete" : "partial";
}

const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Parses one session's outstanding bytes. Returns once the file is caught up or the time slice
 * is spent; the scheduler decides whether to come back. Every committed span is atomic, so an
 * interruption anywhere here is safe to resume from. */
export async function indexOneSession(source: SessionSource, entry: Work, options: { budgetMs?: number; chunkBytes?: number } = {}): Promise<{ done: boolean; offset: number }> {
  const generation = effortGeneration();
  // A compressed log decompresses forward only and cannot resume mid-file, so it runs to the end.
  const budgetMs = isCompressedTranscript(source.sourceFile) ? Number.POSITIVE_INFINITY : options.budgetMs ?? TIME_SLICE_MS;
  const chunkBytes = options.chunkBytes ?? CHUNK_BYTES;
  const agent = source.agent as Agent;
  if (entry.kind === "rebuild") resetEffortSession(source.sessionId);

  const prior = entry.kind === "append" ? getEffortState(source.sessionId) : null;
  if (entry.kind === "append" && prior) {
    // Never append onto a boundary we cannot prove is still the same bytes.
    const boundary = await hashBoundary(source.sourceFile, prior.lastOffset);
    if (generation !== effortGeneration()) return { done: true, offset: 0 };
    if (boundary !== prior.resumeHash) {
      resetEffortSession(source.sessionId);
      return indexOneSession(source, { kind: "rebuild", reason: "resume-hash" }, options);
    }
  }

  const totals = {
    attributedTokens: prior?.attributedTokens ?? 0,
    unknownObservations: prior?.unknownObservations ?? 0,
    observedUsageTokens: prior?.observedUsageTokens ?? 0,
    parseErrors: prior?.parseErrors ?? 0,
    contextGaps: prior?.contextGaps ?? 0,
  };

  const state: EffortParserState = {
    ...emptyState(),
    ...(prior && prior.currentEffort !== null
      ? { effort: prior.currentEffort, model: prior.currentModel ?? "", active: true }
      : {}),
    lastUsageKey: prior?.lastUsageKey ?? null,
    codexSessionKey: prior?.codexSessionKey ?? null,
    codexReplaying: prior?.codexReplaying ?? false,
    ...decodeCodexUsageState(prior?.codexUsageState ?? null),
  };
  // A rebuild, or an append that has committed no bytes yet, starts every Codex rollout as a
  // possible fork; only a fork gets a plan. A resumed fork needs its plan again only while its
  // replay is armed; the parent's copied compactions persist with the usage state.
  const fromStart = entry.kind === "rebuild" || (prior?.lastOffset ?? 0) === 0;
  if (agent === "codex" && fromStart) {
    const plan = entry.kind === "rebuild" && entry.plan !== undefined ? entry.plan : await planCodexReplay(source.sourceFile);
    startCodexReplay(state, plan);
  }
  else if (agent === "codex" && state.codexReplay !== null) {
    const plan = await planCodexReplay(source.sourceFile);
    if (generation !== effortGeneration()) return { done: true, offset: 0 };
    // A grown rollout can settle its copied history differently from the plan its counted usage
    // followed. Counted usage cannot be taken back, so the session is parsed again from the start.
    if (!plan || !codexReplayAgrees(state.codexReplay, plan)) {
      return indexOneSession(source, { kind: "rebuild", reason: "fork-replan", plan }, options);
    }
    state.codexReplayPlan = plan;
  }

  let cursor = entry.kind === "append" ? prior?.lastOffset ?? 0 : 0;
  let carry: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  let skippingOversizedLine = false;
  // The head and the last bytes of the over-limit line being skipped.
  let oversizedHead = "";
  let oversizedTail: Uint8Array = new Uint8Array(0);
  const beginOversized = (bytes: Uint8Array) => {
    oversizedHead = headOf(bytes, 0);
    oversizedTail = tailOf(new Uint8Array(0), bytes);
  };
  const decoder = new TextDecoder();
  const started = Date.now();
  const reader = openTranscriptReader(source.sourceFile, source.size);
  // Unknown (Infinity) for a compressed log: its end is the first empty read.
  const size = reader.size;
  let committed = false;
  /** False once derived data has been deleted under this pass; the caller then stops. */
  const commit = async (accumulator: EffortAccumulator, at: number) => {
    committed = true;
    return commitSpan(source, accumulator, state, at, totals, generation);
  };

  try {
    while (cursor + carry.length < size) {
      const readFrom = cursor + carry.length;
      const readTo = Math.min(size, readFrom + chunkBytes);
      const chunk = await reader.read(readFrom, readTo);
      if (chunk.length === 0) break;

      const accumulator = createAccumulator();
      let buffer: Uint8Array<ArrayBufferLike>;
      if (skippingOversizedLine) {
        const terminator = chunk.indexOf(newline);
        if (terminator < 0) {
          accumulator.skippedBytes += chunk.length;
          oversizedTail = tailOf(oversizedTail, chunk);
          cursor = readFrom + chunk.length;
          if (!await commit(accumulator, cursor)) return { done: true, offset: cursor };
          // No time-slice exit inside an over-limit line: a resumed span would start mid-line and
          // lose the head that says what the line is.
          await yieldToLoop();
          continue;
        }
        accumulator.skippedBytes += terminator + 1;
        finishOversizedLine(accumulator, state, agent, oversizedHead, lenient(tailOf(oversizedTail, chunk.subarray(0, terminator))));
        cursor = readFrom + terminator + 1;
        skippingOversizedLine = false;
        buffer = chunk.slice(terminator + 1);
      } else {
        buffer = carry.length ? concat(carry, chunk) : chunk;
      }

      const lastNewline = buffer.lastIndexOf(newline);
      if (lastNewline < 0) {
        // No complete line in the buffered span. Multi-byte UTF-8 is safe because nothing is
        // decoded until a terminator is seen.
        if (buffer.length > MAX_LINE_BYTES) {
          recordOversizedLine(accumulator, state, agent, buffer.length, headOf(buffer, 0));
          beginOversized(buffer);
          skippingOversizedLine = true;
          carry = new Uint8Array(0);
          cursor = readFrom + chunk.length;
          if (!await commit(accumulator, cursor)) return { done: true, offset: cursor };
        } else {
          carry = buffer;
        }
        if (!skippingOversizedLine && Date.now() - started >= budgetMs) return { done: false, offset: cursor };
        await yieldToLoop();
        continue;
      }

      // `buffer` always begins exactly at `cursor`: either it is the carried bytes plus this chunk,
      // or the remainder after an oversized line was discarded up to and including its terminator.
      // Lines are located by byte scan and decoded individually, so the 4 MiB limit is enforced per
      // line rather than per buffer, and no multi-byte sequence is ever decoded across a boundary.
      let lineStart = 0;
      for (;;) {
        const terminator = buffer.indexOf(newline, lineStart);
        if (terminator < 0 || terminator > lastNewline) break;
        const length = terminator - lineStart;
        // An over-limit line is never decoded whole; only its head and tail are read, to tell a
        // boundary from a replay or attachment that merely happens to be enormous.
        if (length > MAX_LINE_BYTES) {
          const line = buffer.subarray(lineStart, terminator);
          recordOversizedLine(accumulator, state, agent, length, headOf(line, 0));
          finishOversizedLine(accumulator, state, agent, headOf(line, 0), lenient(tailOf(new Uint8Array(0), line)));
        } else consumeEffortLine(decoder.decode(buffer.subarray(lineStart, terminator)), agent, accumulator, state);
        lineStart = terminator + 1;
      }
      cursor += lastNewline + 1;
      carry = buffer.slice(lastNewline + 1);
      // An incomplete trailing fragment is never persisted; it is re-read from `cursor` next pass.
      if (carry.length > MAX_LINE_BYTES) {
        recordOversizedLine(accumulator, state, agent, carry.length, headOf(carry, 0));
        beginOversized(carry);
        skippingOversizedLine = true;
        cursor += carry.length;
        carry = new Uint8Array(0);
      }
      if (!await commit(accumulator, cursor)) return { done: true, offset: cursor };
      if (!skippingOversizedLine && Date.now() - started >= budgetMs) return { done: false, offset: cursor };
      await yieldToLoop();
    }
    // An empty file, or a file whose only new bytes are an unterminated final line, still needs a
    // state row; without one the backlog would offer the same session forever.
    if (!committed) await commit(createAccumulator(), cursor);
    return { done: true, offset: cursor };
  } finally {
    await reader.close();
  }
}

/** The first bytes of a line, decoded leniently: a multi-byte sequence cut at the window edge
 * becomes a replacement character, which no type marker contains. */
function headOf(buffer: Uint8Array, start: number) {
  return new TextDecoder().decode(buffer.subarray(start, start + OVERSIZED_HEAD_BYTES));
}

function concat(a: Uint8Array, b: Uint8Array) {
  const merged = new Uint8Array(a.length + b.length);
  merged.set(a, 0);
  merged.set(b, a.length);
  return merged;
}

async function commitSpan(
  source: SessionSource,
  accumulator: EffortAccumulator,
  state: EffortParserState,
  cursor: number,
  totals: { attributedTokens: number; unknownObservations: number; observedUsageTokens: number; parseErrors: number; contextGaps: number },
  generation: number,
) {
  totals.attributedTokens += accumulator.attributedTokens;
  totals.unknownObservations += accumulator.unknownObservations;
  totals.observedUsageTokens += accumulator.observedUsageTokens;
  totals.parseErrors += accumulator.parseErrors;
  totals.contextGaps += accumulator.contextGaps;
  return commitEffortSpan({
    generation,
    sessionId: source.sessionId,
    parserVersion: PARSER_VERSION,
    sourceSize: source.size,
    sourceMtime: source.mtimeMs,
    sourceIdentity: source.sourceIdentity,
    lastOffset: cursor,
    resumeHash: await hashBoundary(source.sourceFile, cursor),
    currentEffort: state.active ? state.effort : null,
    currentModel: state.active ? state.model : null,
    lastUsageKey: state.lastUsageKey,
    codexSessionKey: state.codexSessionKey,
    codexReplaying: state.codexReplaying,
    codexUsageState: encodeCodexUsageState(state),
    rows: [...accumulator.rows.values()],
    observations: accumulator.observations,
    unknownObservations: accumulator.unknownObservations,
    observedUsageTokens: accumulator.observedUsageTokens,
    attributedTokens: accumulator.attributedTokens,
    parseErrors: accumulator.parseErrors,
    contextGaps: accumulator.contextGaps,
    skippedBytes: accumulator.skippedBytes,
    coverageState: coverageOf(totals),
    provider: source.agent === "claude" ? "anthropic" : "codex",
    activityTimestamps: accumulator.activityTimestamps,
    quotaObservations: accumulator.quotaObservations,
  });
}

/** Verifies recorded boundaries for sessions the classifier wants to skip. Runs at most once per
 * session per process; a mismatch schedules a rebuild on the next pass. */
async function verifySkippedBoundaries(sources: SessionSource[], states: Map<string, EffortSessionState>, generation: number) {
  for (const source of sources) {
    if (!getEffortMeta().enabled || generation !== effortGeneration()) return;
    if (verifiedBoundaries.has(source.sessionId)) continue;
    const state = states.get(source.sessionId);
    if (!state || classify(source, state).kind !== "skip") continue;
    const boundary = await hashBoundary(source.sourceFile, state.lastOffset);
    if (!getEffortMeta().enabled || generation !== effortGeneration()) return;
    verifiedBoundaries.add(source.sessionId);
    if (boundary !== state.resumeHash) resetEffortSession(source.sessionId);
    await yieldToLoop();
  }
}

async function drainBacklog() {
  indexingActive = true;
  try {
    // A session whose only outstanding bytes are an unterminated final line makes no progress.
    // It is normal, not an error: park it for this drain and let the next refresh retry.
    const stalled = new Set<string>();
    let indexed = false;
    while (getEffortMeta().enabled) {
      const generation = effortGeneration();
      const states = getEffortStates();
      await verifySkippedBoundaries(catalog, states, generation);
      if (!getEffortMeta().enabled) break;
      // A delete and re-enable invalidates the state captured before verification.
      if (generation !== effortGeneration()) {
        stalled.clear();
        continue;
      }
      // Pending work is recomputed from catalog and state every pass rather than held in a
      // queue, so an append that lands mid-backfill is simply picked up.
      const backlog = buildBacklog(catalog, states).filter((entry) => !stalled.has(entry.source.sessionId));
      if (backlog.length === 0) break;
      const entry = backlog[0];
      const before = states.get(entry.source.sessionId)?.lastOffset ?? -1;
      const result = await indexOneSession(entry.source, entry.work);
      indexed = true;
      // A pass cut short by a delete made no progress against the emptied tables; it is not a
      // stall, and a re-enable in this drain must index the session again.
      if (result.done && result.offset <= before && generation === effortGeneration()) stalled.add(entry.source.sessionId);
      await yieldToLoop();
    }
    // Deleting derived data also disables indexing; it must not be stamped as indexed again.
    if (getEffortMeta().enabled) markEffortIndexed(indexed);
    setEffortError(null);
  } catch (error) {
    // A parser failure records the error; it must never invalidate the last good snapshot.
    setEffortError(error instanceof Error ? error.message : String(error));
  } finally {
    indexingActive = false;
  }
}

/** Single-flight. `refresh()` calls this after the dashboard snapshot and path catalog succeed;
 * no request handler ever awaits it. */
export function scheduleEffortIndexing() {
  if (!getEffortMeta().enabled) return null;
  if (running) return running;
  running = drainBacklog().finally(() => { running = null; });
  return running;
}

export function awaitEffortIndexing() {
  return running;
}

export function resetVerifiedBoundaries() {
  verifiedBoundaries.clear();
}
