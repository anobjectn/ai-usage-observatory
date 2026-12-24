import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AnthropicWebCredits, QuotaObservation, QuotaPlan, QuotaProvider, QuotaReach } from "../src/types";

const defaultBaseUrl = "http://127.0.0.1:8787";
const defaultHistoryDbPath = join(homedir(), ".quota-service", "quota.db");
const defaultQuotaTimeoutMs = 4_000;
/** Must exceed quota-service's 12 s per-provider collector ceiling so a slow but
 * healthy upstream completes cleanly. */
const forcedQuotaTimeoutMs = 14_000;
let quotaServiceSeen = false;
let inFlightQuotaCollection: {
  force: boolean;
  promise: Promise<Awaited<ReturnType<typeof collectQuotaOnce>>>;
} | null = null;

export type CollectQuotaOptions = {
  /** Ask local quota-service to bypass per-provider poll floors via POST /refresh
   * (still respecting active Anthropic 429 backoff and per-provider forced-poll floors:
   * 60 s for Anthropic, 10 s for Codex and Antigravity). */
  force?: boolean;
  /** Chain behind any in-flight collection instead of joining it, so a post-mutation
   * read (such as after importing Claude Web credits) always observes the written state. */
  fresh?: boolean;
};

function quotaServiceBaseUrl() {
  return process.env.QUOTA_SERVICE_URL?.trim() || defaultBaseUrl;
}

function isLoopbackHost(hostname: string) {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]"
    || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

function quotaServiceLocation() {
  try {
    const url = new URL(quotaServiceBaseUrl());
    return { display: `${url.origin}${url.pathname.replace(/\/+$/, "")}`, local: isLoopbackHost(url.hostname) };
  } catch {
    return { display: "the configured URL", local: false };
  }
}

function quotaEndpointUrl(path: string, extraParams?: Record<string, string>) {
  const url = new URL(quotaServiceBaseUrl());
  url.hash = "";
  const prefix = url.pathname.replace(/\/+$/, "");
  url.pathname = `${prefix}${path.startsWith("/") ? path : `/${path}`}`;
  if (extraParams) {
    for (const [key, value] of Object.entries(extraParams)) url.searchParams.set(key, value);
  }
  return url.toString();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function isValidQuotaWindow(value: unknown): boolean {
  return isPlainObject(value) && typeof value.usedPercent === "number" && Number.isFinite(value.usedPercent);
}

function isValidQuotaSnapshot(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (!isPlainObject(value)) return false;
  if (value.kind === "window") {
    // fiveHour and weekly must be explicit (object or null), never omitted/undefined, so
    // downstream headroom filters cannot receive undefined entries.
    if (value.fiveHour !== null && !isValidQuotaWindow(value.fiveHour)) return false;
    if (value.weekly !== null && !isValidQuotaWindow(value.weekly)) return false;
    if (value.modelWindows !== undefined && value.modelWindows !== null) {
      if (!isPlainObject(value.modelWindows)) return false;
      if (!Object.values(value.modelWindows).every(isValidQuotaWindow)) return false;
    }
    return true;
  }
  if (value.kind === "pool") {
    if (!isPlainObject(value.pool)) return false;
    if (typeof value.pool.used !== "number" || !Number.isFinite(value.pool.used)) return false;
    if (typeof value.pool.limit !== "number" || !Number.isFinite(value.pool.limit)) return false;
    if (typeof value.pool.usedPercent !== "number" || !Number.isFinite(value.pool.usedPercent)) return false;
    return true;
  }
  return false;
}

function isValidUsagePayload(value: unknown): value is { generatedAt?: number; providers: QuotaProvider[] } {
  if (!isPlainObject(value) || !Array.isArray(value.providers)) return false;
  return value.providers.every(
    (entry) => isPlainObject(entry) && typeof entry.provider === "string" && entry.provider.length > 0 && isValidQuotaSnapshot(entry.snapshot),
  );
}

function isValidResetsPayload(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  const banked = value.codexBankedResetCredits;
  if (banked === undefined || banked === null) return true;
  return isPlainObject(banked)
    && Array.isArray(banked.credits)
    && banked.credits.every((credit) =>
      isPlainObject(credit)
      && typeof credit.id === "string"
      && typeof credit.title === "string"
      && typeof credit.status === "string"
      && (credit.expiresAt === null || typeof credit.expiresAt === "string"),
    );
}

function classifyNetworkError(error: unknown): { label: string; timedOut: boolean } {
  if (error instanceof Error) {
    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return { label: "timed out", timedOut: true };
    }
    const code = (error as { code?: unknown }).code;
    if (code === "ECONNREFUSED" || code === "ConnectionRefused") return { label: "connection refused", timedOut: false };
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") return { label: "host not found", timedOut: false };
    if (code === "ECONNRESET") return { label: "connection reset", timedOut: false };
  }
  return { label: "request failed", timedOut: false };
}

type SnapshotHistoryRow = {
  provider: string;
  capturedAt: number;
  observedAt?: number;
  snapshotJson: string | null;
  plan?: QuotaPlan;
};
type ResetHistoryRow = { capturedAt: number; creditsJson: string | null };
type ResetCreditHistory = { id?: string; title?: string | null; status?: string | null; expiresAt?: string | null };
type PlanAssignment = { rowId: number; provider: string; id: string; label: string; effectiveFrom: number };
/** One primary-window reading. Only the declared five-hour and weekly windows enter the series;
 * model-specific windows (Antigravity's partner and Argon pools) never do. */
export type QuotaSeriesPoint = { provider: "anthropic" | "codex" | "antigravity"; window: "fiveHour" | "weekly"; capturedAt: number; usedPercent: number; resetsAt: number | null; cycleId: string };

const unknownPlan = (): QuotaPlan => ({ id: null, label: null, source: "unknown", effectiveFrom: null });

function reportedPlan(snapshot: { kind?: unknown; extra?: unknown }): { plan: QuotaPlan; specific: boolean } {
  if (snapshot.kind !== "window") return { plan: unknownPlan(), specific: false };
  const extra = snapshot.extra && typeof snapshot.extra === "object"
    ? snapshot.extra as Record<string, unknown>
    : {};
  const planType = typeof extra.planType === "string" ? extra.planType.trim() : "";
  const rawPlanName = typeof extra.rawPlanName === "string" ? extra.rawPlanName.trim() : "";
  if (planType || rawPlanName) {
    return {
      plan: {
        id: planType || rawPlanName,
        label: rawPlanName || planType,
        source: "provider",
        effectiveFrom: null,
      },
      specific: true,
    };
  }
  const subscriptionType = typeof extra.subscriptionType === "string"
    ? extra.subscriptionType.trim()
    : "";
  return {
    plan: subscriptionType
      ? { id: subscriptionType, label: subscriptionType, source: "provider", effectiveFrom: null }
      : unknownPlan(),
    specific: false,
  };
}

type LastReportedPlan = { plan: QuotaPlan; observedAt: number };

/** A provider-specific plan is authoritative. Effective-dated assignments fill gaps left by
 * older snapshots that contain only a generic subscription type or no tier information.
 * `last` is the plan an earlier reading reported. It fills the same gap, with its time on it,
 * unless an assignment took effect after it. This is quota-service's own rule. */
export function resolveQuotaPlan(
  snapshot: { kind?: unknown; extra?: unknown },
  assigned?: QuotaPlan | null,
  last?: LastReportedPlan | null,
): QuotaPlan {
  const reported = reportedPlan(snapshot);
  if (reported.specific) return reported.plan;
  if (last && !(assigned && (assigned.effectiveFrom ?? 0) > last.observedAt)) {
    return { ...last.plan, lastReportedAt: last.observedAt };
  }
  return assigned ?? reported.plan;
}

/** Antigravity's CLI reports limits without a plan, so its readings remember the last one named.
 * The other providers name a plan in every reading that has one. */
function rememberReportedPlan(
  last: LastReportedPlan | null,
  provider: string,
  snapshot: { kind?: unknown; extra?: unknown },
  observedAt: number,
): LastReportedPlan | null {
  if (provider !== "antigravity") return last;
  const reported = reportedPlan(snapshot);
  return reported.specific ? { plan: reported.plan, observedAt } : last;
}

/** The full series stays server-side for insights; the browser only needs two points per
 * provider per calendar day to draw the headroom overlay: the last weekly observation and the
 * highest five-hour observation. This keeps the dashboard payload slim. */
export function dailyHeadroomQuotaSeries(series: QuotaSeriesPoint[], timeZone: string): QuotaSeriesPoint[] {
  const chosen = new Map<string, QuotaSeriesPoint>();
  const dayOf = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  for (const point of series) {
    if (point.window !== "weekly" && point.window !== "fiveHour") continue;
    const key = `${point.provider}\0${point.window}\0${dayOf.format(point.capturedAt)}`;
    const current = chosen.get(key);
    const replaces = !current
      || (point.window === "weekly"
        ? point.capturedAt > current.capturedAt
        : point.usedPercent > current.usedPercent);
    if (replaces) chosen.set(key, point);
  }
  return [...chosen.values()].sort((a, b) => a.capturedAt - b.capturedAt);
}

/** Fold state for the history summary. The summary is a pure sequential fold over rows in
 * captured_at order, so `collectQuotaHistory` can keep this alive between collection ticks and
 * fold only rows it has not seen yet instead of re-reading the whole database every minute. */
type HistoryFoldState = {
  reachedCycles: Map<string, Map<string, QuotaReach>>;
  series: QuotaSeriesPoint[];
  /** Latest 5-minute bucket folded per provider:window. Rows arrive in captured_at order, so
   * remembering one bucket per key dedupes exactly like a set of every bucket ever seen. */
  lastBucket: Map<string, number>;
  trackingSince: number | null;
  usedResets: Map<string, { id: string; title: string; usedAt: number }>;
  previousAvailable: Map<string, ResetCreditHistory>;
  snapshotCount: number;
  resetCount: number;
  antigravitySeen: boolean;
  lastAntigravityPlan: LastReportedPlan | null;
};

function emptyHistoryFoldState(): HistoryFoldState {
  return {
    reachedCycles: new Map(),
    series: [],
    lastBucket: new Map(),
    trackingSince: null,
    usedResets: new Map(),
    previousAvailable: new Map(),
    snapshotCount: 0,
    resetCount: 0,
    antigravitySeen: false,
    lastAntigravityPlan: null,
  };
}

function foldSnapshotRows(state: HistoryFoldState, snapshotRows: SnapshotHistoryRow[]) {
  for (const row of snapshotRows) {
    state.snapshotCount++;
    state.trackingSince = state.trackingSince === null ? row.capturedAt : Math.min(state.trackingSince, row.capturedAt);
    if (!row.snapshotJson) continue;
    try {
      const snapshot = JSON.parse(row.snapshotJson) as { kind?: string; fiveHour?: {usedPercent?:number;resetsAt?:number|null}|null; weekly?: {usedPercent?:number;resetsAt?:number|null}|null; extra?: unknown };
      if (snapshot.kind !== "window") continue;
      if (row.provider !== "anthropic" && row.provider !== "codex" && row.provider !== "antigravity") continue;
      const provider = row.provider;
      if (provider === "antigravity") state.antigravitySeen = true;
      state.lastAntigravityPlan = rememberReportedPlan(state.lastAntigravityPlan, provider, snapshot, row.observedAt ?? row.capturedAt);
      const plan = resolveQuotaPlan(snapshot, row.plan, provider === "antigravity" ? state.lastAntigravityPlan : null);
      for (const [window, value] of [["fiveHour", snapshot.fiveHour], ["weekly", snapshot.weekly]] as const) {
        if (!value || !Number.isFinite(Number(value.usedPercent))) continue;
        const cycleId = value.resetsAt ? String(Math.round(value.resetsAt / 60_000)) : `observed:${row.capturedAt}`;
        const bucketKey = `${provider}:${window}`;
        const bucket = Math.floor(row.capturedAt / 300_000);
        if (state.lastBucket.get(bucketKey) !== bucket) {
          state.lastBucket.set(bucketKey, bucket);
          state.series.push({ provider, window, capturedAt: row.capturedAt, usedPercent: Number(value.usedPercent), resetsAt: value.resetsAt ?? null, cycleId });
        }
        if (Number(value.usedPercent) < 100) continue;
        const key = `${provider}:${window}`;
        const cycle = cycleId;
        const cycles = state.reachedCycles.get(key) ?? new Map<string, QuotaReach>();
        const firstReach = cycles.get(cycle);
        if (firstReach === undefined || row.capturedAt < firstReach.reachedAt) {
          cycles.set(cycle, { reachedAt: row.capturedAt, plan });
        }
        state.reachedCycles.set(key, cycles);
      }
    } catch { /* Ignore malformed historical rows; current quota collection remains available. */ }
  }
}

/** `resetRows` must already be sorted by capturedAt: the disappeared-before-expiry rule compares
 * each capture against the previous one. */
function foldResetRows(state: HistoryFoldState, resetRows: ResetHistoryRow[]) {
  const recordUsedReset = (id: string, credit: ResetCreditHistory, usedAt: number) => {
    if (!state.usedResets.has(id)) {
      state.usedResets.set(id, { id, title: credit.title?.trim() || "Banked reset", usedAt });
    }
  };
  for (const row of resetRows) {
    state.resetCount++;
    state.trackingSince = state.trackingSince === null ? row.capturedAt : Math.min(state.trackingSince, row.capturedAt);
    let credits: ResetCreditHistory[] = [];
    try { credits = row.creditsJson ? JSON.parse(row.creditsJson) : []; } catch { continue; }
    const currentAvailable = new Map<string, ResetCreditHistory>();
    for (const credit of credits) {
      if (!credit.id) continue;
      const status = credit.status?.toLowerCase();
      if (status && ["used", "consumed", "redeemed"].includes(status)) recordUsedReset(credit.id, credit, row.capturedAt);
      if (status === "available") currentAvailable.set(credit.id, credit);
    }
    for (const [id, credit] of state.previousAvailable) {
      const expiry = credit.expiresAt ? Date.parse(credit.expiresAt) : NaN;
      if (!currentAvailable.has(id) && (!Number.isFinite(expiry) || expiry > row.capturedAt)) recordUsedReset(id, credit, row.capturedAt);
    }
    state.previousAvailable = currentAvailable;
  }
}

function finalizeHistory(state: HistoryFoldState) {
  // Antigravity rows appear only once its snapshots exist, so a history without the provider keeps
  // exactly its previous shape.
  const providers = state.antigravitySeen
    ? ["codex", "anthropic", "antigravity"] as const
    : ["codex", "anthropic"] as const;
  const windows = providers.flatMap((provider) => (["fiveHour", "weekly"] as const).map((window) => {
    const reaches = [...(state.reachedCycles.get(`${provider}:${window}`)?.values() ?? [])]
      .sort((left, right) => right.reachedAt - left.reachedAt);
    const reachedAt = reaches.map((reach) => reach.reachedAt);
    return {
      provider,
      window,
      reachedCount: reachedAt.length,
      lastReachedAt: reachedAt[0] ?? null,
      reachedAt,
      reaches,
    };
  }));
  const used = [...state.usedResets.values()].sort((left, right) => right.usedAt - left.usedAt);
  // The series array is still being appended to on later ticks; hand out a copy so an already
  // built snapshot never changes under its ETag.
  return { available: state.snapshotCount > 0 || state.resetCount > 0, trackingSince: state.trackingSince, windows, series: state.series.slice(), codexBankedResets: { usedCount: used.length, used } };
}

export function summarizeQuotaHistory(snapshotRows: SnapshotHistoryRow[], resetRows: ResetHistoryRow[]) {
  const state = emptyHistoryFoldState();
  foldSnapshotRows(state, snapshotRows);
  foldResetRows(state, [...resetRows].sort((a, b) => a.capturedAt - b.capturedAt));
  return finalizeHistory(state);
}

const historyAccumulator = {
  dbPath: null as string | null,
  planFingerprint: null as string | null,
  state: emptyHistoryFoldState(),
  lastSnapshotId: 0,
  lastResetId: 0,
};

export function collectQuotaHistory() {
  try {
    if (!process.env.QUOTA_DB_PATH && !isLoopbackHost(new URL(quotaServiceBaseUrl()).hostname)) {
      return { available: false, trackingSince: null, windows: [], series: [], codexBankedResets: { usedCount: 0, used: [] } };
    }
    const dbPath = process.env.QUOTA_DB_PATH ?? defaultHistoryDbPath;
    if (!existsSync(dbPath)) return { available: false, trackingSince: null, windows: [], series: [], codexBankedResets: { usedCount: 0, used: [] } };
    const db = new Database(dbPath, { readonly: true });
    try {
      const assignments = tableExists(db, "plan_assignments")
        ? db.query(`SELECT id AS rowId, provider, plan_id AS id, plan_label AS label,
            effective_from AS effectiveFrom FROM plan_assignments
          ORDER BY provider, effective_from, rowId`).all() as PlanAssignment[]
        : [];
      const planFingerprint = JSON.stringify(assignments);
      const maxSnapshotId = Number((db.query("SELECT COALESCE(MAX(id), 0) AS value FROM snapshots").get() as { value: number }).value);
      const maxResetId = Number((db.query("SELECT COALESCE(MAX(id), 0) AS value FROM reset_credits").get() as { value: number }).value);
      // A different database path, or ids moving backwards (the file was pruned or replaced),
      // invalidates everything folded so far.
      if (historyAccumulator.dbPath !== dbPath || historyAccumulator.planFingerprint !== planFingerprint || maxSnapshotId < historyAccumulator.lastSnapshotId || maxResetId < historyAccumulator.lastResetId) {
        historyAccumulator.dbPath = dbPath;
        historyAccumulator.planFingerprint = planFingerprint;
        historyAccumulator.state = emptyHistoryFoldState();
        historyAccumulator.lastSnapshotId = 0;
        historyAccumulator.lastResetId = 0;
      }
      if (maxSnapshotId > historyAccumulator.lastSnapshotId) {
        const snapshotColumns = db.query("PRAGMA table_info(snapshots)").all() as Array<{ name: string }>;
        const observedAt = snapshotColumns.some((column) => column.name === "data_as_of")
          ? "COALESCE(data_as_of, captured_at)"
          : "captured_at";
        const snapshotRows = db.query(`SELECT provider, captured_at AS capturedAt,
            ${observedAt} AS observedAt, snapshot_json AS snapshotJson
          FROM snapshots WHERE status IN ('ok', 'stale') AND id > ? ORDER BY captured_at`)
          .all(historyAccumulator.lastSnapshotId) as SnapshotHistoryRow[];
        for (const row of snapshotRows) {
          const assignment = assignments
            .filter((item) => item.provider === row.provider && item.effectiveFrom <= (row.observedAt ?? row.capturedAt))
            .at(-1);
          if (assignment) {
            row.plan = {
              id: assignment.id,
              label: assignment.label,
              source: "configured",
              effectiveFrom: assignment.effectiveFrom,
            };
          }
        }
        foldSnapshotRows(historyAccumulator.state, snapshotRows);
        historyAccumulator.lastSnapshotId = maxSnapshotId;
      }
      if (maxResetId > historyAccumulator.lastResetId) {
        const resetRows = db.query("SELECT captured_at AS capturedAt, credits_json AS creditsJson FROM reset_credits WHERE status IN ('ok', 'stale') AND id > ? ORDER BY captured_at").all(historyAccumulator.lastResetId) as ResetHistoryRow[];
        foldResetRows(historyAccumulator.state, resetRows);
        historyAccumulator.lastResetId = maxResetId;
      }
      return finalizeHistory(historyAccumulator.state);
    } finally { db.close(); }
  } catch {
    return { available: false, trackingSince: null, windows: [], series: [], codexBankedResets: { usedCount: 0, used: [] } };
  }
}

type RawHistoryResult = {
  available: boolean;
  provider: "anthropic" | "codex" | "warp" | "antigravity";
  observations: QuotaObservation[];
  earliestObservationAt: number | null;
  historyVersion: number;
  retentionDays: number | null;
  retentionMode: "forever" | "finite";
  sourceState: "connected" | "history_only" | "degraded" | "unreachable";
  error?: string;
};
export type QuotaLifecycleMarker = {
  provider: "anthropic";
  sessionId: string;
  event: "session_start" | "session_resume" | "turn_stop" | "session_end";
  occurredAt: number;
  source: "claude_hook";
};

const lastRawHistory = new Map<RawHistoryResult["provider"], RawHistoryResult>();
/** The last provider entry that carried a snapshot, and when this process received it. */
const lastUsageProviders = new Map<QuotaProvider["provider"], { provider: QuotaProvider; receivedAt: number }>();
/** Marks legacy snapshot-only acknowledgments whose `updatedAt` was synthesized locally (no
 * producer `updatedAt`), so any post-ack live `/usage` read supersedes them unconditionally. */
const provisionalAnthropicCredits = new WeakSet<AnthropicWebCredits>();
/** Marks QuotaSnapshots already reconciled by `collectQuotaOnce()` so `refreshQuotas()` does
 * not re-apply or re-register acknowledged credits over a resolved live `/usage` response. */
const creditReconciledSnapshots = new WeakSet<object>();
/** Newest Claude Web credit observation (from producer acknowledgments or live `/usage`, even
 * when Claude Code has no usage snapshot), kept independently of `lastUsageProviders` and
 * cleared if an authoritative `/usage` response stops reporting `anthropic` or returns `null`. */
let latestAnthropicWebCredits: { credits: AnthropicWebCredits; authoritative: boolean } | null = null;
/** Bumped on every accepted import acknowledgment so an in-flight `collectQuotaOnce()` knows a
 * concurrent import arrived while `fetchAll()` was running. */
let anthropicCreditsAckSeq = 0;
/** Bumped whenever `latestAnthropicWebCredits` advances to a newer producer reading or an
 * accepted import, so an import handler can tell whether any newer observation intervened
 * between starting a legacy import and receiving its snapshot-only acknowledgment. */
let anthropicCreditsStateSeq = 0;

export function currentAnthropicCreditsSeq(): number {
  return anthropicCreditsStateSeq;
}

export function wasCreditReconciled(quota: { usage?: unknown }): boolean {
  return creditReconciledSnapshots.has(quota)
    || (Boolean(quota.usage && typeof quota.usage === "object") && creditReconciledSnapshots.has(quota.usage as object));
}

/** Clears module-level quota caches so tests run deterministically in any order. */
export function resetQuotaServiceStateForTests() {
  quotaServiceSeen = false;
  inFlightQuotaCollection = null;
  lastUsageProviders.clear();
  lastRawHistory.clear();
  latestAnthropicWebCredits = null;
  anthropicCreditsAckSeq = 0;
  anthropicCreditsStateSeq = 0;
  historyAccumulator.dbPath = null;
  historyAccumulator.planFingerprint = null;
  historyAccumulator.state = emptyHistoryFoldState();
  historyAccumulator.lastSnapshotId = 0;
  historyAccumulator.lastResetId = 0;
}

/** The window-identity record from the current or last good `/usage` report. `/history`
 * observations do not carry it, so this is the only source of which models a window limits. */
export function currentModelWindowIdentity(provider: QuotaProvider["provider"]): Record<string, unknown> | null {
  const snapshot = lastUsageProviders.get(provider)?.provider.snapshot;
  const record = snapshot?.kind === "window" ? snapshot.extra?.modelWindowIdentity : undefined;
  return record && typeof record === "object" && !Array.isArray(record) ? record : null;
}

/** Serves a cached reading in place of a failed one. Its age grows by the time since it was
 * received, and a failed entry from quota-service supplies the current error and attempt time
 * (plus any fresher manual Claude Web credit reading). */
function lastGoodProvider(cached: { provider: QuotaProvider; receivedAt: number }, now: number, failed?: QuotaProvider): QuotaProvider {
  const { provider } = cached;
  const credits = newestAnthropicCredits(provider.anthropicWebCredits, failed?.anthropicWebCredits);
  return {
    ...provider,
    status: "stale",
    servingLastGood: true,
    dataAgeMs: typeof provider.dataAgeMs === "number" ? provider.dataAgeMs + (now - cached.receivedAt) : provider.dataAgeMs,
    ...(credits ? { anthropicWebCredits: credits } : {}),
    ...(failed?.error ? { error: failed.error } : {}),
    ...(failed?.lastAttemptAt !== undefined ? { lastAttemptAt: failed.lastAttemptAt } : {}),
  };
}

function providerId(value: string): value is RawHistoryResult["provider"] {
  return value === "anthropic" || value === "codex" || value === "warp" || value === "antigravity";
}

function tableExists(database: Database, name: string) {
  return Boolean(database.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function planAt(database: Database, provider: RawHistoryResult["provider"], observedAt: number) {
  if (!tableExists(database, "plan_assignments")) return null;
  return database.query(`SELECT plan_id AS id, plan_label AS label, effective_from AS effectiveFrom
    FROM plan_assignments WHERE provider = ? AND effective_from <= ?
    ORDER BY effective_from DESC, id DESC LIMIT 1`).get(provider, observedAt) as
      { id: string; label: string; effectiveFrom: number } | null;
}

function normalizeLocalObservation(database: Database, row: {
  id: number;
  provider: RawHistoryResult["provider"];
  status: string;
  source: string;
  dataAsOf: number | null;
  capturedAt: number;
  snapshotJson: string;
}, lastPlan: { current: LastReportedPlan | null }): QuotaObservation | null {
  const observedAt = row.dataAsOf ?? row.capturedAt;
  const snapshot = JSON.parse(row.snapshotJson) as Record<string, unknown>;
  const assigned = planAt(database, row.provider, observedAt);
  lastPlan.current = rememberReportedPlan(lastPlan.current, row.provider, snapshot, observedAt);
  const plan = resolveQuotaPlan(
    snapshot,
    assigned ? { ...assigned, source: "configured" as const } : null,
    lastPlan.current,
  );
  const base = {
    schemaVersion: 1 as const,
    provider: row.provider,
    capturedAt: row.capturedAt,
    observedAt,
    timeSource: row.dataAsOf === null
      ? "collector" as const
      : row.source === "warp_plist" || row.source.endsWith("_file")
        ? "source_mtime" as const
        : "provider" as const,
    status: row.status === "stale" ? "stale" as const : "ok" as const,
    source: row.source,
    plan,
  };
  // Providers repeat one reset instant with sub-second jitter, and those instants sit on a
  // round minute, so flooring splits a single cycle across two ids every time the jitter
  // crosses the boundary. Rounding folds the jitter back onto the instant it belongs to.
  const cycle = (at: number | null) => at === null ? `observed:${observedAt}` : `reset:${Math.round(at / 60_000) * 60_000}`;
  if (snapshot.kind === "window") {
    // Model-specific windows (e.g. Anthropic's per-model weekly cap). quota-service 1.8.0 and
    // earlier drop them from /history, so with those versions only this read recovers them.
    const modelWindows = snapshot.modelWindows && typeof snapshot.modelWindows === "object"
      ? Object.entries(snapshot.modelWindows as Record<string, unknown>)
        .map(([name, value]) => [`model:${name}`, value] as const)
      : [];
    const windows = [
      ...(["fiveHour", "weekly"] as const).map((id) => [id, snapshot[id]] as const),
      ...modelWindows,
    ].flatMap(([id, raw]) => {
      const value = raw as { usedPercent?: unknown; resetsAt?: unknown } | null;
      const usedPercent = Number(value?.usedPercent);
      if (!value || !Number.isFinite(usedPercent)) return [];
      const resetsAt = instantOrNull(value.resetsAt);
      return [{ id, usedPercent, resetsAt, cycleId: cycle(resetsAt) }];
    });
    // The identity recorded with these windows, so they can be told apart without a live /usage.
    const extra = snapshot.extra as { modelWindowIdentity?: unknown } | null | undefined;
    const identity = extra && typeof extra === "object" ? extra.modelWindowIdentity : undefined;
    const modelWindowIdentity = identity && typeof identity === "object" && !Array.isArray(identity)
      ? identity as Record<string, unknown>
      : null;
    return { ...base, ...(modelWindowIdentity ? { modelWindowIdentity } : {}), quota: { kind: "windows", windows } };
  }
  if (snapshot.kind !== "pool" || !snapshot.pool || typeof snapshot.pool !== "object") return null;
  const pool = snapshot.pool as Record<string, unknown>;
  const usedUnits = Number(pool.used);
  const limitUnits = Number(pool.limit);
  const storedPercent = Number(pool.usedPercent);
  if (![usedUnits, limitUnits, storedPercent].every(Number.isFinite) || limitUnits <= 0) return null;
  const usedPercent = usedUnits / limitUnits * 100;
  if (Math.abs(usedPercent - storedPercent) > 0.11) return null;
  const refreshesAt = instantOrNull(pool.refreshesAt);
  return {
    ...base,
    quota: {
      kind: "pool",
      pool: {
        id: "monthly",
        usedUnits,
        limitUnits,
        unit: "warp_credit",
        unitSource: "provider_docs_and_local_schema",
        usedPercent,
        refreshesAt,
        cadence: typeof pool.cadence === "string" ? pool.cadence : null,
        cycleId: cycle(refreshesAt),
      },
    },
  };
}

/** A missing instant stays null. `Number(null)` and `Number("")` are 0, which would read as a
 * reset at the epoch and fold every unknown cycle into one. */
function instantOrNull(value: unknown) {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const instant = Number(value);
  return Number.isFinite(instant) ? instant : null;
}

/** The last plan an Antigravity reading before `from` named, so a range that starts after it
 * still knows the tier. */
function antigravityPlanBefore(database: Database, from: number): LastReportedPlan | null {
  const row = database.query(`SELECT snapshot_json AS snapshotJson, COALESCE(data_as_of, captured_at) AS observedAt
    FROM snapshots WHERE provider = 'antigravity' AND snapshot_json IS NOT NULL AND status IN ('ok', 'stale')
      AND (instr(snapshot_json, '"planType":"') > 0 OR instr(snapshot_json, '"rawPlanName":"') > 0)
      AND COALESCE(data_as_of, captured_at) < ?
    ORDER BY COALESCE(data_as_of, captured_at) DESC, id DESC LIMIT 1`).get(from) as
      { snapshotJson: string; observedAt: number } | null;
  if (!row) return null;
  try { return rememberReportedPlan(null, "antigravity", JSON.parse(row.snapshotJson), row.observedAt); }
  catch { return null; }
}

function readLocalRawHistory(
  provider: RawHistoryResult["provider"],
  from: number,
  to: number,
): RawHistoryResult {
  const unavailable = (error?: string): RawHistoryResult => ({
    available: false, provider, observations: [], earliestObservationAt: null,
    historyVersion: 0, retentionDays: null, retentionMode: "forever", sourceState: "unreachable",
    ...(error ? { error } : {}),
  });
  try {
    if (!process.env.QUOTA_DB_PATH && !isLoopbackHost(new URL(quotaServiceBaseUrl()).hostname)) return unavailable();
    const dbPath = process.env.QUOTA_DB_PATH ?? defaultHistoryDbPath;
    if (!existsSync(dbPath)) return unavailable();
    const database = new Database(dbPath, { readonly: true });
    try {
      const columns = database.query("PRAGMA table_info(snapshots)").all() as Array<{ name: string }>;
      const required = ["id", "provider", "status", "source", "data_as_of", "captured_at", "snapshot_json"];
      if (!required.every((name) => columns.some((column) => column.name === name))) {
        return unavailable("history unavailable: unrecognized quota database schema");
      }
      const version = Number((database.query("SELECT COALESCE(MAX(id), 0) AS value FROM snapshots WHERE provider = ?").get(provider) as { value: number }).value);
      const earliest = (database.query(`SELECT MIN(COALESCE(data_as_of, captured_at)) AS value
        FROM snapshots WHERE provider = ? AND snapshot_json IS NOT NULL AND status IN ('ok', 'stale')`).get(provider) as { value: number | null }).value;
      const rows = database.query(`SELECT id, provider, status, source, data_as_of AS dataAsOf,
          captured_at AS capturedAt, snapshot_json AS snapshotJson
        FROM snapshots WHERE provider = ? AND snapshot_json IS NOT NULL AND status IN ('ok', 'stale')
          AND COALESCE(data_as_of, captured_at) BETWEEN ? AND ?
        ORDER BY COALESCE(data_as_of, captured_at), id`).all(provider, from, to) as Array<{
          id: number; provider: RawHistoryResult["provider"]; status: string; source: string;
          dataAsOf: number | null; capturedAt: number; snapshotJson: string;
        }>;
      const lastPlan = { current: provider === "antigravity" ? antigravityPlanBefore(database, from) : null };
      return {
        available: rows.length > 0,
        provider,
        observations: rows.flatMap((row) => {
          try { const normalized = normalizeLocalObservation(database, row, lastPlan); return normalized ? [normalized] : []; }
          catch { return []; }
        }),
        earliestObservationAt: earliest,
        historyVersion: version,
        retentionDays: null,
        retentionMode: "forever",
        sourceState: "history_only",
      };
    } finally {
      database.close();
    }
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : String(error));
  }
}

/** Only the model-specific windows from the local snapshot store, as standalone observations
 * ready to merge with the /history contract that lacks them. */
function readLocalModelWindowObservations(
  provider: RawHistoryResult["provider"],
  from: number,
  to: number,
): QuotaObservation[] {
  const local = readLocalRawHistory(provider, from, to);
  if (!local.available) return [];
  return local.observations.flatMap((row) => {
    if (row.quota.kind !== "windows") return [];
    const windows = row.quota.windows.filter((window) => window.id.startsWith("model:"));
    return windows.length ? [{ ...row, quota: { kind: "windows" as const, windows } }] : [];
  });
}

export async function collectRawQuotaHistory(
  provider: RawHistoryResult["provider"],
  from: number,
  to: number,
): Promise<RawHistoryResult> {
  if (process.env.QUOTA_SERVICE_ENABLED === "0") {
    return readLocalRawHistory(provider, from, to);
  }
  let cursor: string | null = null;
  const observations: QuotaObservation[] = [];
  try {
    let metadata: Omit<RawHistoryResult, "available" | "observations" | "sourceState"> | null = null;
    let modelWindowsIncluded = false;
    do {
      const params: Record<string, string> = { provider, from: String(from), to: String(to), limit: "5000", include: "modelWindows" };
      if (cursor) params.cursor = cursor;
      const response = await fetch(quotaEndpointUrl("/history", params), { signal: AbortSignal.timeout(4000) });
      if (!response.ok) throw new Error(`/history returned ${response.status}`);
      const page = await response.json() as {
        provider: string; observations: QuotaObservation[]; earliestObservationAt: number | null;
        historyVersion: number; retentionDays: number | null; retentionMode: "forever" | "finite";
        nextCursor: string | null; included?: string[];
      };
      if (!providerId(page.provider) || page.provider !== provider || !Array.isArray(page.observations)) {
        throw new Error("/history returned an incompatible contract");
      }
      metadata ??= {
        provider, earliestObservationAt: page.earliestObservationAt, historyVersion: page.historyVersion,
        retentionDays: page.retentionDays, retentionMode: page.retentionMode,
      };
      observations.push(...page.observations);
      modelWindowsIncluded = page.included?.includes("modelWindows") ?? false;
      cursor = page.nextCursor;
    } while (cursor);
    if (modelWindowsIncluded) {
      const result: RawHistoryResult = {
        available: observations.length > 0, observations, sourceState: "connected", ...metadata!,
      };
      if (result.available) lastRawHistory.set(provider, result);
      return result;
    }
    // quota-service 1.8.0 and earlier ignore `include` and leave model-specific windows out for
    // most providers; their raw local database has them. Reading them back keeps the connected path as informative as the
    // fallback path. A provider whose /history already returns them (Antigravity) would otherwise
    // count each one twice, so a local window is kept only when /history lacks that exact
    // (observedAt, window) pair.
    const served = new Set(observations.flatMap((row) => row.quota.kind === "windows"
      ? row.quota.windows.map((window) => `${row.observedAt}\0${window.id}`)
      : []));
    // /history carries no window identity, so the identity a local snapshot recorded for a window
    // /history also served moves onto the served observation instead of being dropped with the
    // duplicate window.
    const localIdentity = new Map<string, Record<string, unknown>>();
    const modelObservations = readLocalModelWindowObservations(provider, from, to).flatMap((row) => {
      if (row.quota.kind !== "windows") return [];
      const windows = row.quota.windows.filter((window) => {
        const key = `${row.observedAt}\0${window.id}`;
        if (!served.has(key)) return true;
        if (row.modelWindowIdentity) localIdentity.set(key, row.modelWindowIdentity);
        return false;
      });
      return windows.length ? [{ ...row, quota: { ...row.quota, windows } }] : [];
    });
    const servedObservations = localIdentity.size === 0 ? observations : observations.map((row) => {
      if (row.modelWindowIdentity || row.quota.kind !== "windows") return row;
      const identity = row.quota.windows.map((window) => localIdentity.get(`${row.observedAt}\0${window.id}`)).find(Boolean);
      return identity ? { ...row, modelWindowIdentity: identity } : row;
    });
    const result: RawHistoryResult = {
      available: servedObservations.length > 0 || modelObservations.length > 0,
      observations: [...servedObservations, ...modelObservations],
      sourceState: "connected",
      ...metadata!,
    };
    if (result.available) lastRawHistory.set(provider, result);
    return result;
  } catch (error) {
    const fallback = readLocalRawHistory(provider, from, to);
    if (fallback.available) {
      lastRawHistory.set(provider, fallback);
      return { ...fallback, error: error instanceof Error ? error.message : String(error) };
    }
    const cached = lastRawHistory.get(provider);
    if (cached) {
      return {
        ...cached,
        observations: cached.observations.filter((row) => row.observedAt >= from && row.observedAt <= to),
        sourceState: "degraded",
        error: error instanceof Error ? error.message : String(error),
      };
    }
    return { ...fallback, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function collectQuotaLifecycleMarkers(from: number, to: number): Promise<{
  available: boolean;
  markers: QuotaLifecycleMarker[];
  sourceState: "connected" | "history_only" | "unreachable";
}> {
  const readLocalMarkers = () => {
    try {
      if (!process.env.QUOTA_DB_PATH && !isLoopbackHost(new URL(quotaServiceBaseUrl()).hostname)) {
        return { available: false, markers: [] as QuotaLifecycleMarker[], sourceState: "unreachable" as const };
      }
      const dbPath = process.env.QUOTA_DB_PATH ?? defaultHistoryDbPath;
      if (!existsSync(dbPath)) throw new Error("missing database");
      const database = new Database(dbPath, { readonly: true });
      try {
        if (!tableExists(database, "lifecycle_markers")) throw new Error("missing marker table");
        const markers = database.query(`SELECT provider, session_id AS sessionId, event,
          occurred_at AS occurredAt, source FROM lifecycle_markers
          WHERE provider = 'anthropic' AND occurred_at BETWEEN ? AND ? ORDER BY occurred_at, id`)
          .all(from, to) as QuotaLifecycleMarker[];
        return { available: true, markers, sourceState: "history_only" as const };
      } finally {
        database.close();
      }
    } catch {
      return { available: false, markers: [] as QuotaLifecycleMarker[], sourceState: "unreachable" as const };
    }
  };
  if (process.env.QUOTA_SERVICE_ENABLED === "0") return readLocalMarkers();
  try {
    const response = await fetch(quotaEndpointUrl("/markers", { from: String(from), to: String(to) }), {
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) throw new Error(`/markers returned ${response.status}`);
    const data = await response.json() as { markers?: QuotaLifecycleMarker[] };
    return { available: true, markers: Array.isArray(data.markers) ? data.markers : [], sourceState: "connected" };
  } catch {
    return readLocalMarkers();
  }
}

const MAX_DATE_MS = 8_640_000_000_000_000;

function finiteNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function validDateEpochOrNull(value: unknown): number | null {
  const epoch = instantOrNull(value);
  return epoch !== null && Math.abs(epoch) <= MAX_DATE_MS ? epoch : null;
}

function utcDateStringOrNull(epochMs: number | null): string | null {
  if (epochMs === null || !Number.isFinite(epochMs) || Math.abs(epochMs) > MAX_DATE_MS) return null;
  const date = new Date(epochMs);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().split("T")[0]!;
}

/** Picks the newer Claude Web credit observation by finite `updatedAt` (on ties, an
 * authoritative producer-timestamped reading beats a provisional legacy acknowledgment;
 * otherwise ties prefer the first argument). */
export function newestAnthropicCredits(
  a: AnthropicWebCredits | null | undefined,
  b: AnthropicWebCredits | null | undefined,
): AnthropicWebCredits | null {
  if (!a) return b ?? null;
  if (!b) return a;
  const aUpdated = typeof a.updatedAt === "number" && Number.isFinite(a.updatedAt) ? a.updatedAt : -Infinity;
  const bUpdated = typeof b.updatedAt === "number" && Number.isFinite(b.updatedAt) ? b.updatedAt : -Infinity;
  if (aUpdated !== bUpdated) return bUpdated > aUpdated ? b : a;
  const aAuth = !provisionalAnthropicCredits.has(a);
  const bAuth = !provisionalAnthropicCredits.has(b);
  if (aAuth !== bAuth) return aAuth ? a : b;
  return a;
}

function normalizeAnthropicWebCredits(
  raw: Record<string, unknown>,
  options: { capturedAt: number; updatedAt: number; preferProvidedExpiresOn: boolean },
): AnthropicWebCredits {
  const resolveExpiresOn = (provided: unknown, epochMs: number | null) =>
    options.preferProvidedExpiresOn && typeof provided === "string" ? provided : utcDateStringOrNull(epochMs);
  const nextExpiresAt = validDateEpochOrNull(raw.nextExpiresAt);
  const promotionalTranches = Array.isArray(raw.promotionalTranches)
    ? raw.promotionalTranches.flatMap((item) => {
        if (!isPlainObject(item)) return [];
        const remainingAmount = finiteNumberOrNull(item.remainingAmount);
        if (remainingAmount === null) return [];
        const expiresAt = validDateEpochOrNull(item.expiresAt);
        return [{
          remainingAmount,
          grantedAmount: finiteNumberOrNull(item.grantedAmount),
          expiresAt,
          expiresOn: resolveExpiresOn(item.expiresOn, expiresAt),
        }];
      })
    : [];
  const rawCampaign = isPlainObject(raw.campaign) && typeof raw.campaign.id === "string" ? raw.campaign : null;
  const campaignExpiresAt = rawCampaign ? validDateEpochOrNull(rawCampaign.expiresAt) : null;
  const rawPurchases = isPlainObject(raw.purchases) ? raw.purchases : null;
  return {
    source: "claude_web_manual",
    capturedAt: options.capturedAt,
    updatedAt: options.updatedAt,
    currentBalance: finiteNumberOrNull(raw.currentBalance),
    balanceCredits: finiteNumberOrNull(raw.balanceCredits),
    currency: typeof raw.currency === "string" && raw.currency.trim() ? raw.currency.trim().toUpperCase() : "USD",
    autoReloadEnabled: typeof raw.autoReloadEnabled === "boolean" ? raw.autoReloadEnabled : null,
    nextExpiresAt,
    nextExpiresOn: resolveExpiresOn(raw.nextExpiresOn, nextExpiresAt),
    promotionalTranches,
    campaign: rawCampaign
      ? {
          id: String(rawCampaign.id),
          granted: typeof rawCampaign.granted === "boolean" ? rawCampaign.granted : null,
          amount: finiteNumberOrNull(rawCampaign.amount),
          expiresAt: campaignExpiresAt,
          expiresOn: resolveExpiresOn(rawCampaign.expiresOn, campaignExpiresAt),
        }
      : null,
    purchases: rawPurchases
      ? {
          purchasedThisMonthAmount: finiteNumberOrNull(rawPurchases.purchasedThisMonthAmount),
          monthlyCapAmount: finiteNumberOrNull(rawPurchases.monthlyCapAmount),
          resetsAt: validDateEpochOrNull(rawPurchases.resetsAt),
          maxDiscountPercent: finiteNumberOrNull(rawPurchases.maxDiscountPercent),
        }
      : null,
  };
}

/** Extracts normalized `AnthropicWebCredits` from a successful `POST /anthropic-web-import`
 * producer response (`anthropicWebCredits` from current quota-service, or normalized from
 * `snapshot` for older producers), so the Observatory can publish the acknowledged balance
 * immediately even if the follow-up `GET /usage` read times out. */
export function extractAcknowledgedAnthropicWebCredits(importData: unknown, now = Date.now()): AnthropicWebCredits | null {
  if (!isPlainObject(importData)) return null;
  const direct = importData.anthropicWebCredits;
  if (isPlainObject(direct) && direct.source === "claude_web_manual") {
    const producerUpdatedAt = validDateEpochOrNull(direct.updatedAt);
    const updatedAt = producerUpdatedAt ?? validDateEpochOrNull(direct.capturedAt) ?? now;
    const capturedAt = validDateEpochOrNull(direct.capturedAt) ?? updatedAt;
    const normalized = normalizeAnthropicWebCredits(direct, { capturedAt, updatedAt, preferProvidedExpiresOn: true });
    if (producerUpdatedAt === null) provisionalAnthropicCredits.add(normalized);
    return normalized;
  }
  const raw = importData.snapshot;
  if (!isPlainObject(raw)) return null;
  const hasKnownField = "currentBalance" in raw || "balanceCredits" in raw || "capturedAt" in raw
    || "promotionalTranches" in raw || "campaign" in raw || "purchases" in raw;
  if (!hasKnownField) return null;
  const capturedAt = validDateEpochOrNull(raw.capturedAt) ?? now;
  const producerUpdatedAt = validDateEpochOrNull(raw.updatedAt);
  const updatedAt = producerUpdatedAt ?? capturedAt;
  const normalized = normalizeAnthropicWebCredits(raw, { capturedAt, updatedAt, preferProvidedExpiresOn: false });
  if (producerUpdatedAt === null) provisionalAnthropicCredits.add(normalized);
  return normalized;
}

function syncCachedAnthropicCredits(credits: AnthropicWebCredits | null) {
  const cached = lastUsageProviders.get("anthropic");
  if (!cached) return;
  lastUsageProviders.set("anthropic", {
    ...cached,
    provider: { ...cached.provider, anthropicWebCredits: credits },
  });
}

/** Retains the newest producer-acknowledged Claude Web credit snapshot independently of
 * `lastUsageProviders` and keeps any cached Anthropic provider entry in sync, so subsequent
 * failed `/usage` polls or overlapping pre-import reads never revert or drop an accepted import.
 * When `expectedSeq` matches `currentAnthropicCreditsSeq()` (captured when the import started),
 * a legacy snapshot-only ack is accepted regardless of its user-entered `capturedAt` date. */
export function rememberAnthropicWebCredits(
  credits: AnthropicWebCredits,
  options?: { expectedSeq?: number },
): AnthropicWebCredits {
  const authoritative = !provisionalAnthropicCredits.has(credits);
  const current = latestAnthropicWebCredits;
  const noInterveningObservation = options?.expectedSeq !== undefined && options.expectedSeq === anthropicCreditsStateSeq;
  const shouldReplace = !current
    || (authoritative
      ? (!current.authoritative || credits.updatedAt > current.credits.updatedAt)
      : (noInterveningObservation
        || (current.authoritative
          ? credits.capturedAt >= current.credits.updatedAt
          : credits.updatedAt >= current.credits.updatedAt)));
  if (shouldReplace) {
    latestAnthropicWebCredits = { credits, authoritative };
    anthropicCreditsAckSeq += 1;
    anthropicCreditsStateSeq += 1;
    syncCachedAnthropicCredits(credits);
  }
  return latestAnthropicWebCredits!.credits;
}

/** Thin proxy to quota-service's user-imported Claude Web credit endpoint.
 * Forwards the producer's status and parsed body verbatim; the producer owns
 * all field validation and returns a field-specific 400 on bad input, so we do
 * not re-validate here. Never accepts or forwards browser cookies. */
export async function importAnthropicWebCredits(body: unknown): Promise<{ status: number; data: unknown }> {
  if (process.env.QUOTA_SERVICE_ENABLED === "0") {
    return { status: 503, data: { ok: false, error: "quota-service is disabled (QUOTA_SERVICE_ENABLED=0)" } };
  }
  const response = await fetch(quotaEndpointUrl("/anthropic-web-import"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(4000),
  });
  let data: unknown = null;
  try { data = await response.json(); } catch { /* producer may return a non-JSON error body */ }
  return { status: response.status, data };
}

type EndpointResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; reached: boolean; timedOut: boolean; error: string };

async function collectQuotaOnce(options: CollectQuotaOptions = {}) {
  const location = quotaServiceLocation();
  if (process.env.QUOTA_SERVICE_ENABLED === "0") {
    return { available: false, source: location.display, sourceState: "disabled" as const, history: collectQuotaHistory(), collectedAt: new Date().toISOString() };
  }
  const force = options.force === true;
  const endpoint = async (
    path: string,
    validate?: (value: unknown) => boolean,
  ): Promise<EndpointResult> => {
    let reached = false;
    let url: string;
    try {
      url = quotaEndpointUrl(path);
    } catch {
      return { ok: false, reached: false, timedOut: false, error: `${path}: invalid configured URL` };
    }
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(defaultQuotaTimeoutMs),
      });
      reached = true;
      if (!response.ok) return { ok: false, reached, timedOut: false, error: `${path} returned ${response.status}` };
      const data = await response.json();
      if (validate && !validate(data)) {
        return { ok: false, reached, timedOut: false, error: `${path}: invalid response shape` };
      }
      return { ok: true, data };
    } catch (error) {
      const { label, timedOut } = classifyNetworkError(error);
      if (timedOut) {
        return { ok: false, reached: false, timedOut: true, error: `${path}: ${label}` };
      }
      if (reached) {
        return { ok: false, reached, timedOut: false, error: `${path}: invalid JSON response` };
      }
      return { ok: false, reached, timedOut: false, error: `${path}: ${label}` };
    }
  };

  /** Forced refreshes on local loopback use the authorized POST /refresh endpoint
   * (1 round-trip, never exposing force flags on unauthenticated GETs), falling
   * back cleanly to polite 4 s GETs if an older or custom local adapter does not
   * implement POST /refresh (400/401/403/404/405/501 or a non-JSON 200). */
  const politeGets = () =>
    Promise.all([
      endpoint("/usage", isValidUsagePayload),
      endpoint("/resets", isValidResetsPayload),
      endpoint("/status"),
    ]);

  const fetchAll = async (): Promise<[EndpointResult, EndpointResult, EndpointResult]> => {
    if (force && location.local) {
      let url: string | null = null;
      try { url = quotaEndpointUrl("/refresh"); } catch { url = null; }
      if (url) {
        let reached = false;
        let declaresJson = false;
        try {
          const response = await fetch(url, {
            method: "POST",
            headers: { "x-quota-refresh": "1" },
            redirect: "error",
            signal: AbortSignal.timeout(forcedQuotaTimeoutMs),
          });
          reached = true;
          if (response.ok) {
            const contentType = response.headers?.get("content-type")?.toLowerCase() ?? "";
            declaresJson = contentType.includes("json");
            // Custom local adapters without POST /refresh may return an HTML fallback page;
            // fall through to the documented polite GET endpoints when the reply is non-JSON.
            if (contentType && !declaresJson) {
              return politeGets();
            }
            const payload = await response.json();
            if (isPlainObject(payload) && "usage" in payload) {
              const usageRes: EndpointResult = isValidUsagePayload(payload.usage)
                ? { ok: true, data: payload.usage }
                : { ok: false, reached: true, timedOut: false, error: "/usage: invalid response shape" };
              const resetsRes: EndpointResult = isValidResetsPayload(payload.resets)
                ? { ok: true, data: payload.resets }
                : { ok: false, reached: true, timedOut: false, error: "/resets: invalid response shape" };
              const statusRes: EndpointResult = isPlainObject(payload.status)
                ? { ok: true, data: payload.status }
                : { ok: false, reached: true, timedOut: false, error: "/status: invalid response shape" };
              return [usageRes, resetsRes, statusRes];
            }
            const err: EndpointResult = { ok: false, reached: true, timedOut: false, error: "/refresh: invalid response shape" };
            return [err, err, err];
          }
          const unsupportedStatus =
            response.status === 400 || response.status === 401 || response.status === 403
            || response.status === 404 || response.status === 405 || response.status === 501;
          if (!unsupportedStatus) {
            const err: EndpointResult = { ok: false, reached: true, timedOut: false, error: `/refresh returned ${response.status}` };
            return [err, err, err];
          }
        } catch (error) {
          const { label, timedOut } = classifyNetworkError(error);
          // A 200 reply without an explicit JSON Content-Type that fails JSON parsing
          // (e.g. headerless HTML from a custom local adapter) falls back to polite GETs;
          // malformed replies advertised as JSON and timeouts stay on the error path.
          if (reached && !timedOut && !declaresJson) {
            return politeGets();
          }
          const err: EndpointResult = {
            ok: false,
            reached: timedOut ? false : reached,
            timedOut,
            error: reached && !timedOut ? "/refresh: invalid JSON response" : `/refresh: ${label}`,
          };
          return [err, err, err];
        }
      }
    }
    return politeGets();
  };

  // `collectQuota()` serializes every `collectQuotaOnce()` execution, so `anthropicCreditsAckSeq`
  // can advance during `fetchAll()` only when a concurrent `rememberAnthropicWebCredits()` arrives.
  const creditsAckSeqAtStart = anthropicCreditsAckSeq;
  const [usageResult, resetsResult, statusResult] = await fetchAll();
  // Read local SQLite history after the producer answers so observations and
  // reaches written during POST /refresh appear in the same dashboard snapshot.
  const history = collectQuotaHistory();
  let usage = usageResult.ok ? usageResult.data : undefined;
  const now = Date.now();
  const collectedAt = new Date(now).toISOString();
  if (usageResult.ok && isValidUsagePayload(usage)) {
    // Only an entry with a snapshot replaces the cache. An entry without one is answered with the
    // previous reading, marked stale, so one failed provider read does not erase it.
    const reported = usage.providers;
    // A provider the service stopped reporting (disabled, or an older build) must not come back
    // from this cache during a later outage.
    for (const provider of [...lastUsageProviders.keys()]) {
      if (!reported.some((entry) => entry.provider === provider)) lastUsageProviders.delete(provider);
    }
    const noConcurrentImport = anthropicCreditsAckSeq === creditsAckSeqAtStart;
    const reportsAnthropic = reported.some((entry) => entry.provider === "anthropic");
    if (!reportsAnthropic && noConcurrentImport) {
      if (latestAnthropicWebCredits !== null) {
        latestAnthropicWebCredits = null;
        anthropicCreditsStateSeq += 1;
      }
    }
    const providers = reported.map((rawProvider) => {
      let provider = rawProvider;
      if (provider.provider === "anthropic") {
        const incoming = provider.anthropicWebCredits;
        const incomingAuthoritative = Boolean(
          incoming && typeof incoming.updatedAt === "number" && Number.isFinite(incoming.updatedAt),
        );
        const current = latestAnthropicWebCredits;
        if (current) {
          if (!current.authoritative) {
            // Provisional legacy acknowledgment: a post-ack live `/usage` supersedes it
            // unconditionally; a pre-import poll that overlapped the ack must preserve it.
            if (noConcurrentImport) {
              const nextCredits = incomingAuthoritative && incoming ? incoming : null;
              latestAnthropicWebCredits = nextCredits ? { credits: nextCredits, authoritative: true } : null;
              anthropicCreditsStateSeq += 1;
              syncCachedAnthropicCredits(nextCredits);
            } else {
              provider = { ...provider, anthropicWebCredits: current.credits };
            }
          } else if (incomingAuthoritative && incoming) {
            if (incoming.updatedAt >= current.credits.updatedAt) {
              const advanced = incoming.updatedAt > current.credits.updatedAt;
              latestAnthropicWebCredits = { credits: incoming, authoritative: true };
              if (advanced) anthropicCreditsStateSeq += 1;
              syncCachedAnthropicCredits(incoming);
            } else {
              // An older in-flight pre-import poll must never overwrite a newer acknowledged import.
              provider = { ...provider, anthropicWebCredits: current.credits };
            }
          } else if (incoming === null && noConcurrentImport) {
            // Healthy producer explicitly cleared manual credits (e.g., switched DB); honor null
            // while keeping cached quota windows intact.
            latestAnthropicWebCredits = null;
            anthropicCreditsStateSeq += 1;
            syncCachedAnthropicCredits(null);
          } else if (!incoming) {
            provider = { ...provider, anthropicWebCredits: current.credits };
          }
        } else if (incomingAuthoritative && incoming) {
          // Record authoritative live credits even when Claude Code has no usage snapshot so a
          // delayed older import acknowledgment cannot roll them back on a later outage.
          latestAnthropicWebCredits = { credits: incoming, authoritative: true };
          anthropicCreditsStateSeq += 1;
        }
      }
      if (provider.snapshot) {
        lastUsageProviders.set(provider.provider, { provider, receivedAt: now });
        return provider;
      }
      const cached = lastUsageProviders.get(provider.provider);
      return cached ? lastGoodProvider(cached, now, provider) : provider;
    });
    usage = { ...usage, providers };
  } else if (lastUsageProviders.size || latestAnthropicWebCredits) {
    const cachedProviders = [...lastUsageProviders.values()].map((cached) => lastGoodProvider(cached, now));
    const remembered = latestAnthropicWebCredits;
    const providers = remembered
      ? cachedProviders.some((entry) => entry.provider === "anthropic")
        ? cachedProviders.map((entry) =>
            entry.provider === "anthropic"
              ? {
                  ...entry,
                  anthropicWebCredits: !remembered.authoritative
                    ? remembered.credits
                    : (newestAnthropicCredits(remembered.credits, entry.anthropicWebCredits) ?? undefined),
                }
              : entry)
        : [
            ...cachedProviders,
            {
              provider: "anthropic" as const,
              status: "unavailable" as const,
              source: null,
              snapshot: null,
              anthropicWebCredits: remembered.credits,
            },
          ]
      : cachedProviders;
    usage = { generatedAt: now, providers };
  }
  const failures = [usageResult, resetsResult, statusResult].flatMap((result) => result.ok ? [] : [result.error]);
  const uniqueFailures = [...new Set(failures)];
  const successCount = 3 - failures.length;
  const recognized = usageResult.ok || (resetsResult.ok && "codexBankedResetCredits" in (resetsResult.data as Record<string, unknown>));
  const configuredBefore = process.env.QUOTA_SERVICE_ENABLED === "1" || Boolean(process.env.QUOTA_SERVICE_URL)
    || history.available || quotaServiceSeen;
  if (recognized || (configuredBefore && statusResult.ok)) quotaServiceSeen = true;
  const configured = configuredBefore || recognized;
  const reachable = [usageResult, resetsResult, statusResult].some((result) => result.ok || result.reached);
  const allTimedOut = !reachable && failures.length > 0
    && [usageResult, resetsResult, statusResult].every((result) => result.ok || result.timedOut);
  const sourceState = successCount === 3
    ? "connected" as const
    : !configured
      ? "disabled" as const
      : reachable
        ? "degraded" as const
        : history.available
          ? "history_only" as const
          : "unreachable" as const;
  const error = sourceState === "disabled" || !failures.length ? undefined
    : `${reachable
      ? `${successCount > 0 ? "Some requests" : "Requests"} to quota-service at ${location.display} failed. Check its service status and logs.`
      : allTimedOut
        ? `Requests to quota-service at ${location.display} timed out. Check its service status and logs, then refresh AIUO.`
        : `Could not reach quota-service at ${location.display}. ${
          location.local ? "It may be stopped. Run bun run serve in the quota-service folder, then refresh AIUO."
            : "Check that the service is running and QUOTA_SERVICE_URL is reachable from the AIUO server."
        }`
    } Local usage analytics remain available. ${uniqueFailures.join("; ")}`;
  const result = {
    available: (configured && successCount > 0) || history.available || Boolean(latestAnthropicWebCredits && usage),
    source: location.display,
    sourceState,
    ...(usage ? { usage } : {}),
    ...(resetsResult.ok ? { resets: resetsResult.data } : {}),
    ...(statusResult.ok && configured ? { status: statusResult.data } : {}),
    history,
    ...(error ? { error } : {}),
    collectedAt,
  };
  creditReconciledSnapshots.add(result);
  if (usage && typeof usage === "object") creditReconciledSnapshots.add(usage);
  return result;
}

/** Serializes `collectQuota` calls: a caller joins the in-flight run when that run
 * already satisfies its `force` requirement; otherwise a forced call chains behind the
 * active polite run so completion order always matches start order and `lastUsageProviders`
 * can never be rolled back by an older polite response. */
export async function collectQuota(options: CollectQuotaOptions = {}) {
  const force = options.force === true;
  const active = inFlightQuotaCollection;
  if (active && !options.fresh && (!force || active.force)) {
    return active.promise;
  }
  const promise = (active ? active.promise.catch(() => undefined).then(() => collectQuotaOnce(options)) : collectQuotaOnce(options))
    .finally(() => {
      if (inFlightQuotaCollection?.promise === promise) {
        inFlightQuotaCollection = null;
      }
    });
  inFlightQuotaCollection = { force, promise };
  return promise;
}
