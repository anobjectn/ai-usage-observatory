import { basename } from "node:path";
import {
  MAX_LINE_BYTES,
  OVERSIZED_HEAD_BYTES,
  OVERSIZED_TAIL_BYTES,
  codexLineKind,
  codexUsageDelta,
  hasProviderMarker,
  oversizedCompactionId,
  type CodexCompactionState,
  type CodexPendingCompaction,
  type CodexRawUsage,
  type CodexReplayPlan,
  type CodexReplayProgress,
  type EffortParserState,
} from "./effort-parse";
import { db } from "./store";
import { transcriptStream } from "./transcript-file";

/** A Codex fork or subagent rollout opens with the usage history of the rollout it came from,
 * rewritten to the fork instant. ccusage subtracts that history by matching it against the
 * parent log, and the effort index has to subtract the same records to reconcile with it. The
 * parser stays a pure line consumer; this module does the cross-file reading it cannot. */

const newline = 0x0a;

function join(left: Uint8Array, right: Uint8Array) {
  const joined = new Uint8Array(left.length + right.length);
  joined.set(left);
  joined.set(right, left.length);
  return joined;
}

/** Decodes leniently: a multi-byte sequence cut at a window edge cannot form a key. */
export const lenient = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** The last `OVERSIZED_TAIL_BYTES` of `kept` followed by `next`. */
export function tailOf(kept: Uint8Array, next: Uint8Array) {
  if (next.length >= OVERSIZED_TAIL_BYTES) return next.slice(next.length - OVERSIZED_TAIL_BYTES);
  const joined = join(kept, next);
  return joined.slice(Math.max(0, joined.length - OVERSIZED_TAIL_BYTES));
}

/** Complete lines of a transcript, decoded one at a time. An over-limit line is a compaction
 * replay or an attachment, never a `session_meta` or `token_count` record; only its head and
 * tail are kept, where a `compacted` item states its type and its response. */
async function* transcriptLines(sourceFile: string): AsyncGenerator<string | { head: string; tail: string }> {
  const decoder = new TextDecoder();
  let carry: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  let oversized: { head: string; tail: Uint8Array } | null = null;
  // Decompresses as it goes, so a compressed parent rollout still yields its history.
  for await (const chunk of transcriptStream(sourceFile)) {
    let start = 0;
    for (;;) {
      const terminator = chunk.indexOf(newline, start);
      if (terminator < 0) break;
      const piece = chunk.subarray(start, terminator);
      if (oversized) {
        yield { head: oversized.head, tail: lenient(tailOf(oversized.tail, piece)) };
        oversized = null;
      } else if (carry.length + piece.length <= MAX_LINE_BYTES) {
        // Joined before decoding, so a multi-byte character split across chunks stays intact.
        yield decoder.decode(carry.length ? join(carry, piece) : piece);
      } else {
        const whole = join(carry, piece);
        yield { head: lenient(whole.subarray(0, OVERSIZED_HEAD_BYTES)), tail: lenient(tailOf(new Uint8Array(0), whole)) };
      }
      carry = new Uint8Array(0);
      start = terminator + 1;
    }
    const rest = chunk.subarray(start);
    if (oversized) {
      oversized.tail = tailOf(oversized.tail, rest);
    } else if (carry.length + rest.length > MAX_LINE_BYTES) {
      const whole = join(carry, rest);
      oversized = { head: lenient(whole.subarray(0, OVERSIZED_HEAD_BYTES)), tail: tailOf(new Uint8Array(0), whole) };
      carry = new Uint8Array(0);
    } else if (rest.length) {
      carry = join(carry, rest);
    }
  }
}

function parse(line: string): Record<string, unknown> | null {
  try {
    const row: unknown = JSON.parse(line);
    return row !== null && typeof row === "object" && !Array.isArray(row) ? row as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

const object = (value: unknown) => (value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null);

/** As ccusage reads it: an ISO string, or a non-negative whole number of epoch seconds, or of
 * epoch milliseconds above 10^10. Any other number is no timestamp. */
const timestampOf = (row: Record<string, unknown>) => {
  const value = row.timestamp;
  const parsed = typeof value === "string" ? Date.parse(value.trim())
    : typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? (value > 10_000_000_000 ? value : value * 1000)
    : Number.NaN;
  return Number.isNaN(parsed) ? null : parsed;
};

type ForkHeader = {
  parentKey: string;
  forkedAt: number | null;
  /** This rollout's own thread ID, which its ownership markers carry. Null when blank. */
  childId: string | null;
  /** A spawned subagent never inherits the parent's usage records. */
  spawned: boolean;
};

const codexUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The thread and rollout IDs in a `rollout-<timestamp>-<thread>[_<rollout>]` file name. */
export function rolloutIdentity(sourceFile: string): { thread: string; rollout: string } | null {
  const name = basename(sourceFile).replace(/\.zst$/, "").replace(/\.jsonl$/, "");
  if (!name.startsWith("rollout-")) return null;
  const rest = name.slice("rollout-".length);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-/.test(rest)) return null;
  const ids = rest.slice(20);
  const [thread, rollout = thread] = ids.split(/_(.*)/s);
  return codexUuid.test(thread!) && codexUuid.test(rollout) ? { thread: thread!, rollout } : null;
}

/** The first `session_meta` names the rollout this one forked from, under either spelling Codex
 * has used. Later `session_meta` records belong to embedded parent history. As in ccusage, a
 * rollout rebuilt from a `history_base` object, or a further rollout of the same thread, is not a
 * fork. ccusage ignores a `history_base` that is not an object. */
async function readForkHeader(sourceFile: string): Promise<ForkHeader | null> {
  // Like ccusage, only the first line can say the rollout is a fork; copied history can carry
  // the parent's metadata further down.
  for await (const line of transcriptLines(sourceFile)) {
    if (typeof line !== "string" || !line.includes("\"session_meta\"")) return null;
    const row = parse(line);
    if (row?.type !== "session_meta") return null;
    const payload = object(row.payload);
    const spawnParent = object(object(object(payload?.source)?.subagent)?.thread_spawn)?.parent_thread_id;
    const spawned = typeof spawnParent === "string" && spawnParent !== "";
    const parentKey = [payload?.forked_from_id, spawnParent].find((value) => typeof value === "string" && value !== "");
    if (typeof parentKey !== "string" || object(payload?.history_base) !== null) return null;
    const id = typeof payload?.id === "string" ? payload.id : null;
    const identity = rolloutIdentity(sourceFile);
    if (identity && identity.thread !== identity.rollout && id === identity.thread) return null;
    return { parentKey, forkedAt: timestampOf(row), childId: id?.trim() ? id : null, spawned };
  }
  return null;
}

/** Usage records of a rollout in file order, by the same rule the parser applies. When
 * `compactions` is given it collects, with its first timestamp, every response that both has a
 * usage record and is named by a `compacted` item, including those a cumulative snapshot covered. */
async function* usageRecords(sourceFile: string, compactions?: Map<string, number | null>) {
  const state: Pick<EffortParserState, "codexPreviousTotals"> = { codexPreviousTotals: null };
  const recorded = new Map<string, number | null>();
  const compacted = new Set<string>();
  for await (const line of transcriptLines(sourceFile)) {
    if (typeof line !== "string") {
      const id = compactions ? oversizedCompactionId(line.head, line.tail) : null;
      if (id) compacted.add(id);
      continue;
    }
    // The parser's own prefilter and classification, so parent and child number the same events.
    if (!hasProviderMarker(line, "codex")) continue;
    const row = parse(line);
    if (!row) continue;
    const kind = codexLineKind(row);
    const payload = object(row.payload);
    if (kind === "compacted") {
      if (typeof payload?.compaction_response_id === "string" && payload.compaction_response_id.trim()) compacted.add(payload.compaction_response_id.trim());
      continue;
    }
    if (kind === "usage_record") {
      if (compactions && typeof row.timestamp === "string" && typeof payload?.response_id === "string") {
        const id = payload.response_id.trim();
        const usage = object(payload.usage);
        const stated = usage && ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens"]
          .some((field) => typeof usage[field] === "number" && usage[field] > 0);
        if (id && stated && !recorded.has(id)) recorded.set(id, timestampOf(row));
      }
      continue;
    }
    if (kind !== "token_count") continue;
    const info = object((payload ?? row).info);
    if (!info) continue;
    const usage = codexUsageDelta(info, state);
    yield { usage, timestamp: timestampOf(row) };
  }
  for (const [id, timestamp] of recorded) if (compacted.has(id)) compactions?.set(id, timestamp);
}

function parentSourceFile(parentKey: string, childFile: string) {
  const row = db.query("SELECT source_file AS sourceFile FROM session_paths WHERE agent = 'codex' AND native_session_key = ? AND source_file != ? ORDER BY source_file LIMIT 1")
    .get(parentKey, childFile) as { sourceFile: string } | null;
  return row?.sourceFile ?? null;
}

/** Null for a rollout that is not a fork. */
export async function planCodexReplay(sourceFile: string): Promise<CodexReplayPlan | null> {
  const header = await readForkHeader(sourceFile);
  if (!header) return null;

  const prefix: CodexRawUsage[] = [];
  const parentCompactions = new Map<string, number | null>();
  const parentFile = parentSourceFile(header.parentKey, sourceFile);
  if (parentFile) {
    try {
      let copying = true;
      // Read to the end: a compaction pair can complete after the fork instant even when its
      // request was made before it.
      for await (const record of usageRecords(parentFile, parentCompactions)) {
        // Usage the parent recorded after the fork was never copied, so it must not mask the
        // fork's own records.
        // Only a usage event can end the copy, as only those make up ccusage's parent stream.
        if (record.usage && header.forkedAt !== null && record.timestamp !== null && record.timestamp > header.forkedAt) copying = false;
        if (copying && record.usage) prefix.push(record.usage);
      }
    } catch {
      prefix.length = 0;
      parentCompactions.clear();
    }
  }
  // A request the parent made after the fork stays countable in the child.
  const compactions = new Set([...parentCompactions]
    .filter(([, timestamp]) => header.forkedAt === null || timestamp === null || timestamp <= header.forkedAt)
    .map(([id]) => id));

  const window = await ownershipWindow(sourceFile, header, prefix.length);
  return { ...resolveCodexReplay(prefix, window), compactions };
}

/** What ccusage learns from a fork's own lines before it decides which usage it copied. Ordinals
 * count usage events, as the parser does. */
export type CodexOwnershipWindow = {
  /** The first usage events, at most as many as the parent prefix holds. */
  leading: CodexRawUsage[];
  /** Ordinal at the first line naming this thread: the first usage that is the fork's own. */
  own: number | null;
  /** Ordinal at the first line naming another thread before `own`. */
  foreign: number | null;
  /** Ordinal where the decision was taken: the first own usage record, a spawned child's first
   * usage record without a thread, or the end of the rollout. */
  end: number;
  /** True once a line has settled where the fork's own usage starts, so later lines cannot
   * change what it copied. */
  settled: boolean;
};

/** Ownership markers are `token_usage_record` lines and `thread_settings_applied` events. Copied
 * lines keep their original owner's thread ID, so the first line naming this thread starts the
 * fork's own usage. A settings line without a thread ID proves nothing: older writers emit one
 * for a child's own turns too. */
async function ownershipWindow(sourceFile: string, header: ForkHeader, limit: number): Promise<CodexOwnershipWindow> {
  const state: Pick<EffortParserState, "codexPreviousTotals"> = { codexPreviousTotals: null };
  const leading: CodexRawUsage[] = [];
  let count = 0;
  let own: number | null = null;
  let foreign: number | null = null;
  let ended = false;
  for await (const line of transcriptLines(sourceFile)) {
    if (typeof line !== "string") continue;
    // Usage counts only through the parser's own prefilter. A JSON escape can spell any part of a
    // marker, so every line with an escape is decoded for markers too.
    const usageLine = hasProviderMarker(line, "codex");
    if (!usageLine && !line.includes("thread_settings_applied") && !line.includes("\\u")) continue;
    const row = parse(line);
    if (!row) continue;
    const kind = codexLineKind(row);
    if (kind === "usage_record" || kind === "thread_settings") {
      const payload = object(row.payload);
      const thread = typeof payload?.thread_id === "string" && payload.thread_id.trim() ? payload.thread_id : null;
      if (thread !== null && thread === header.childId) {
        // The first own marker is the boundary; nothing after it changes the plan.
        own = count;
        break;
      } else if (kind === "usage_record" && thread === null && header.spawned) {
        ended = true;
        break;
      } else if (thread !== null && header.childId !== null && own === null) {
        foreign ??= count;
      }
      continue;
    }
    if (!usageLine || kind !== "token_count") continue;
    const info = object((object(row.payload) ?? row).info);
    if (!info) continue;
    const usage = codexUsageDelta(info, state);
    if (!usage) continue;
    if (leading.length < limit) leading.push(usage);
    count++;
  }
  return { leading, own, foreign, end: count, settled: ended || own !== null };
}

const sameRaw = (left: CodexRawUsage, right: CodexRawUsage) =>
  left.inputTokens === right.inputTokens
  && left.cachedInputTokens === right.cachedInputTokens
  && left.cacheCreationTokens === right.cacheCreationTokens
  && left.outputTokens === right.outputTokens
  && left.reasoningOutputTokens === right.reasoningOutputTokens
  && left.totalTokens === right.totalTokens;

/** The longest leading run of `child` that is a suffix of `parent`: history a fork copied after
 * the parent compacted. Knuth-Morris-Pratt over the parent's tail, as ccusage does. */
export function longestParentSuffixPrefix(parent: CodexRawUsage[], child: CodexRawUsage[]) {
  const pattern = child.slice(0, Math.min(child.length, parent.length));
  if (!pattern.length) return 0;
  const failure = new Array<number>(pattern.length).fill(0);
  let matched = 0;
  for (let index = 1; index < pattern.length; index++) {
    while (matched > 0 && !sameRaw(pattern[index]!, pattern[matched]!)) matched = failure[matched - 1]!;
    if (sameRaw(pattern[index]!, pattern[matched]!)) matched++;
    failure[index] = matched;
  }
  matched = 0;
  for (const usage of parent.slice(parent.length - pattern.length)) {
    while (matched > 0 && !sameRaw(usage, pattern[matched]!)) matched = failure[matched - 1]!;
    if (sameRaw(usage, pattern[matched]!)) {
      matched++;
      if (matched === pattern.length) return matched;
    }
  }
  return matched;
}

/** The fork's copied usage, by ccusage's rules: within the window before its own usage, the
 * longest leading run that equals the parent's pre-fork usage as a prefix or a contiguous suffix,
 * plus the events that ownership markers prove copied. Without a parent log only the markers
 * prove anything. Until a line settles where the fork's own usage starts, lines not yet written
 * can still lengthen the match or prove a range copied, so the plan stays open. */
export function resolveCodexReplay(parent: CodexRawUsage[], window: CodexOwnershipWindow): CodexReplayPlan {
  const windowEnd = window.own ?? window.end;
  const leading = window.leading.slice(0, Math.min(windowEnd, parent.length));
  let prefix = 0;
  while (prefix < leading.length && sameRaw(parent[prefix]!, leading[prefix]!)) prefix++;
  const skip = Math.max(prefix, longestParentSuffixPrefix(parent, leading));
  const copied = window.foreign !== null && window.own !== null && window.own > window.foreign
    ? { start: window.foreign, end: window.own }
    : null;
  const open = !window.settled;
  return { skip, copied, open };
}

type EncodedCompaction = {
  compacted: string[];
  pending: Array<[string, CodexPendingCompaction]>;
  emitted: string[];
  latest: string | null;
  parent: string[];
};

type CodexUsageState = { totals: CodexRawUsage | null; replay: CodexReplayProgress | null; compaction?: EncodedCompaction };

type PersistedCodexUsage = Pick<EffortParserState, "codexPreviousTotals" | "codexReplay" | "codexCompaction">;

export function encodeCodexUsageState(state: PersistedCodexUsage) {
  if (state.codexPreviousTotals === null && state.codexReplay === null && state.codexCompaction === null) return null;
  const compaction = state.codexCompaction;
  return JSON.stringify({
    totals: state.codexPreviousTotals,
    replay: state.codexReplay,
    ...(compaction
      ? {
          compaction: {
            compacted: [...compaction.compacted],
            pending: [...compaction.pending],
            emitted: [...compaction.emitted],
            latest: compaction.latest,
            parent: [...compaction.parent],
          },
        }
      : {}),
  } satisfies CodexUsageState);
}

function decodeCompaction(value: EncodedCompaction | undefined): CodexCompactionState | null {
  if (!value) return null;
  return {
    compacted: new Set(value.compacted),
    pending: new Map(value.pending),
    emitted: new Set(value.emitted),
    latest: value.latest,
    parent: new Set(value.parent),
  };
}

export function decodeCodexUsageState(encoded: string | null): PersistedCodexUsage {
  if (encoded === null) return { codexPreviousTotals: null, codexReplay: null, codexCompaction: null };
  try {
    const value = JSON.parse(encoded) as CodexUsageState;
    return { codexPreviousTotals: value.totals ?? null, codexReplay: value.replay ?? null, codexCompaction: decodeCompaction(value.compaction) };
  } catch {
    return { codexPreviousTotals: null, codexReplay: null, codexCompaction: null };
  }
}
