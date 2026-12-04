import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { QuotaObservation, QuotaPlan, QuotaProvider, QuotaReach } from "../src/types";

const baseUrl = process.env.QUOTA_SERVICE_URL ?? "http://127.0.0.1:8787";
const defaultHistoryDbPath = join(homedir(), ".quota-service", "quota.db");
let quotaServiceSeen = false;

function quotaServiceLocation() {
  try {
    const url = new URL(baseUrl);
    return { display: `${url.origin}${url.pathname.replace(/\/$/, "")}`, local: ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) };
  } catch {
    return { display: "the configured URL", local: false };
  }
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
  if (planType) {
    return {
      plan: { id: planType, label: planType, source: "provider", effectiveFrom: null },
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

/** A provider-specific plan is authoritative. Effective-dated assignments fill gaps left by
 * older snapshots that contain only a generic subscription type or no tier information. */
export function resolveQuotaPlan(
  snapshot: { kind?: unknown; extra?: unknown },
  assigned?: QuotaPlan | null,
): QuotaPlan {
  const reported = reportedPlan(snapshot);
  return reported.specific ? reported.plan : assigned ?? reported.plan;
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
      const plan = resolveQuotaPlan(snapshot, row.plan);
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
    const host = new URL(baseUrl).hostname;
    if (!process.env.QUOTA_DB_PATH && host !== "127.0.0.1" && host !== "localhost") return { available: false, trackingSince: null, windows: [], series: [], codexBankedResets: { usedCount: 0, used: [] } };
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

/** The window-identity record from the current or last good `/usage` report. `/history`
 * observations do not carry it, so this is the only source of which models a window limits. */
export function currentModelWindowIdentity(provider: QuotaProvider["provider"]): Record<string, unknown> | null {
  const snapshot = lastUsageProviders.get(provider)?.provider.snapshot;
  const record = snapshot?.kind === "window" ? snapshot.extra?.modelWindowIdentity : undefined;
  return record && typeof record === "object" && !Array.isArray(record) ? record : null;
}

/** Serves a cached reading in place of a failed one. Its age grows by the time since it was
 * received, and a failed entry from quota-service supplies the current error and attempt time. */
function lastGoodProvider(cached: { provider: QuotaProvider; receivedAt: number }, now: number, failed?: QuotaProvider): QuotaProvider {
  const { provider } = cached;
  return {
    ...provider,
    status: "stale",
    servingLastGood: true,
    dataAgeMs: typeof provider.dataAgeMs === "number" ? provider.dataAgeMs + (now - cached.receivedAt) : provider.dataAgeMs,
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
}): QuotaObservation | null {
  const observedAt = row.dataAsOf ?? row.capturedAt;
  const snapshot = JSON.parse(row.snapshotJson) as Record<string, unknown>;
  const assigned = planAt(database, row.provider, observedAt);
  const plan = resolveQuotaPlan(
    snapshot,
    assigned ? { ...assigned, source: "configured" as const } : null,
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
    // Model-specific windows (e.g. Anthropic's per-model weekly cap) survive only in the raw
    // snapshot: quota-service's /history normalization drops them, so the local read is the one
    // place they can be recovered from.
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
    const host = new URL(baseUrl).hostname;
    if (!process.env.QUOTA_DB_PATH && host !== "127.0.0.1" && host !== "localhost") return unavailable();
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
      return {
        available: rows.length > 0,
        provider,
        observations: rows.flatMap((row) => {
          try { const normalized = normalizeLocalObservation(database, row); return normalized ? [normalized] : []; }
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
  let cursor: string | null = null;
  const observations: QuotaObservation[] = [];
  try {
    let metadata: Omit<RawHistoryResult, "available" | "observations" | "sourceState"> | null = null;
    do {
      const query = new URLSearchParams({ provider, from: String(from), to: String(to), limit: "5000" });
      if (cursor) query.set("cursor", cursor);
      const response = await fetch(`${baseUrl}/history?${query}`, { signal: AbortSignal.timeout(4000) });
      if (!response.ok) throw new Error(`/history returned ${response.status}`);
      const page = await response.json() as {
        provider: string; observations: QuotaObservation[]; earliestObservationAt: number | null;
        historyVersion: number; retentionDays: number | null; retentionMode: "forever" | "finite";
        nextCursor: string | null;
      };
      if (!providerId(page.provider) || page.provider !== provider || !Array.isArray(page.observations)) {
        throw new Error("/history returned an incompatible contract");
      }
      metadata ??= {
        provider, earliestObservationAt: page.earliestObservationAt, historyVersion: page.historyVersion,
        retentionDays: page.retentionDays, retentionMode: page.retentionMode,
      };
      observations.push(...page.observations);
      cursor = page.nextCursor;
    } while (cursor);
    // The service's /history contract carries no model-specific windows for most providers; its
    // raw local database does. Reading them back keeps the connected path as informative as the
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
  try {
    const response = await fetch(`${baseUrl}/markers?${new URLSearchParams({ from: String(from), to: String(to) })}`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) throw new Error(`/markers returned ${response.status}`);
    const data = await response.json() as { markers?: QuotaLifecycleMarker[] };
    return { available: true, markers: Array.isArray(data.markers) ? data.markers : [], sourceState: "connected" };
  } catch {
    try {
      const dbPath = process.env.QUOTA_DB_PATH ?? defaultHistoryDbPath;
      if (!existsSync(dbPath)) throw new Error("missing database");
      const database = new Database(dbPath, { readonly: true });
      try {
        if (!tableExists(database, "lifecycle_markers")) throw new Error("missing marker table");
        const markers = database.query(`SELECT provider, session_id AS sessionId, event,
          occurred_at AS occurredAt, source FROM lifecycle_markers
          WHERE provider = 'anthropic' AND occurred_at BETWEEN ? AND ? ORDER BY occurred_at, id`)
          .all(from, to) as QuotaLifecycleMarker[];
        return { available: true, markers, sourceState: "history_only" };
      } finally {
        database.close();
      }
    } catch {
      return { available: false, markers: [], sourceState: "unreachable" };
    }
  }
}

/** Thin proxy to quota-service's user-imported Claude Web credit endpoint.
 * Forwards the producer's status and parsed body verbatim; the producer owns
 * all field validation and returns a field-specific 400 on bad input, so we do
 * not re-validate here. Never accepts or forwards browser cookies. */
export async function importAnthropicWebCredits(body: unknown): Promise<{ status: number; data: unknown }> {
  const response = await fetch(`${baseUrl}/anthropic-web-import`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(4000),
  });
  let data: unknown = null;
  try { data = await response.json(); } catch { /* producer may return a non-JSON error body */ }
  return { status: response.status, data };
}

export async function collectQuota() {
  const collectedAt = new Date().toISOString();
  const history = collectQuotaHistory();
  const location = quotaServiceLocation();
  if (process.env.QUOTA_SERVICE_ENABLED === "0") {
    return { available: false, source: location.display, sourceState: "disabled" as const, history, collectedAt };
  }
  const endpoint = async (path: string) => {
    let reached = false;
    try {
      const response = await fetch(`${baseUrl}${path}`, { signal: AbortSignal.timeout(4000) });
      reached = true;
      if (!response.ok) return { ok: false as const, reached, error: `${path} returned ${response.status}` };
      return { ok: true as const, data: await response.json() };
    } catch {
      return {
        ok: false as const, reached,
        error: `${path}: ${reached ? "invalid JSON response" : "request failed"}`,
      };
    }
  };
  const [usageResult, resetsResult, statusResult] = await Promise.all([
    endpoint("/usage"), endpoint("/resets"), endpoint("/status"),
  ]);
  let usage = usageResult.ok ? usageResult.data : undefined;
  const now = Date.now();
  if (usageResult.ok && usage && typeof usage === "object" && Array.isArray((usage as { providers?: unknown }).providers)) {
    // Only an entry with a snapshot replaces the cache. An entry without one is answered with the
    // previous reading, marked stale, so one failed provider read does not erase it.
    const reported = (usage as { providers: QuotaProvider[] }).providers;
    // A provider the service stopped reporting (disabled, or an older build) must not come back
    // from this cache during a later outage.
    for (const provider of [...lastUsageProviders.keys()]) {
      if (!reported.some((entry) => entry.provider === provider)) lastUsageProviders.delete(provider);
    }
    const providers = reported.map((provider) => {
      if (provider.snapshot) {
        lastUsageProviders.set(provider.provider, { provider, receivedAt: now });
        return provider;
      }
      const cached = lastUsageProviders.get(provider.provider);
      return cached ? lastGoodProvider(cached, now, provider) : provider;
    });
    usage = { ...usage, providers };
  } else if (lastUsageProviders.size) {
    usage = { generatedAt: now, providers: [...lastUsageProviders.values()].map((cached) => lastGoodProvider(cached, now)) };
  }
  const failures = [usageResult, resetsResult, statusResult].flatMap((result) => result.ok ? [] : [result.error]);
  const successCount = 3 - failures.length;
  if (successCount > 0) quotaServiceSeen = true;
  const configured = process.env.QUOTA_SERVICE_ENABLED === "1" || Boolean(process.env.QUOTA_SERVICE_URL)
    || history.available || quotaServiceSeen;
  const reachable = [usageResult, resetsResult, statusResult].some((result) => result.ok || result.reached);
  const sourceState = successCount === 3
    ? "connected" as const
    : reachable
      ? "degraded" as const
      : history.available
        ? "history_only" as const
        : configured
          ? "unreachable" as const
          : "disabled" as const;
  const error = sourceState === "disabled" || !failures.length ? undefined
    : `${reachable ? "Some requests to" : "Could not reach"} quota-service at ${location.display}. ${
      reachable ? "Check its service status and logs."
        : location.local ? "It may be stopped. Run bun run serve in the quota-service folder, then refresh AIUO."
          : "Check that the service is running and QUOTA_SERVICE_URL is reachable from the AIUO server."
    } Local usage analytics remain available. ${failures.join("; ")}`;
  return {
    available: successCount > 0 || history.available,
    source: location.display,
    sourceState,
    ...(usage ? { usage } : {}),
    ...(resetsResult.ok ? { resets: resetsResult.data } : {}),
    ...(statusResult.ok ? { status: statusResult.data } : {}),
    history,
    ...(error ? { error } : {}),
    collectedAt,
  };
}
