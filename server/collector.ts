import { basename } from "node:path";
import { dateKeyInTimeZone, systemTimeZone } from "../src/reporting-time";
import { providerFromAgent, type ActivityProvider } from "../src/provider";
import { addOneHourWrites, type AnthropicWebCredits, type AntigravityData, type AntigravityReconciliation, type MetricRow, type ModelBreakdown, type QuotaProvider, type WarpDailyUsage } from "../src/types";
import { collectCcusage } from "./ccusage";
import { serverPort } from "./server-port";
import { ensureUpstream, upstreamHealth } from "./ccusage-upstream";
import { collectQuota, newestAnthropicCredits, rememberAnthropicWebCredits, wasCreditReconciled, type CollectQuotaOptions } from "./quota";
import { getPathIndex, indexSessionPaths, pathTagsForCwd, type PathIndexResult } from "./path-indexer";
import { collectWarp } from "./warp";
import { antigravitySessionId, collectAntigravity, type AntigravityCollection, type AntigravityConversation } from "./antigravity";
import { syncAntigravityEffort } from "./antigravity-effort";
import { scheduleEffortIndexing, setEffortCatalog } from "./effort-index";
import { emptyAnnotation, getAnnotations, getAnnotationVersion, getSettings, listRules } from "./store";
import { buildInsights, resolveScope } from "./insights";
import { reconcileAdvice } from "./advice";
import { aggregateModels } from "../src/model-aggregation";
import { ensureRateCard, rateCardHealth, summarizeRateCard } from "./rate-card";

export { aggregateModels } from "../src/model-aggregation";

type QuotaSnapshot = Awaited<ReturnType<typeof collectQuota>>;
type Snapshot = Awaited<ReturnType<typeof buildSnapshot>>;
export type RefreshOptions = {
  forceQuotas?: boolean;
  /** Reuse the cached snapshot's quotas while a parallel POST /api/quotas/refresh
   * updates live quotas independently on a warm snapshot. Ignored on cold start. */
  reuseCachedQuotas?: boolean;
};
/** The annotation revision each snapshot's session annotations reflect. Kept per object, so a
 * refresh that fails part-way cannot mark the previous snapshot as current. */
const annotationVersions = new WeakMap<object, number>();
/** The monotonic quota revision captured with each committed snapshot, so ETags and client
 * insights refetches reflect the exact snapshot body served even across concurrent same-ms commits. */
const quotaRevisions = new WeakMap<object, number>();

function withAnnotationVersion<T extends object>(value: T, version: number) {
  annotationVersions.set(value, version);
  return value;
}

type ModelUsage = { modelName: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number; cacheCreation1hTokens?: number; cost: number };

function modelTokens(model: ModelUsage) {
  return model.inputTokens + model.outputTokens + model.cacheReadTokens + model.cacheCreationTokens;
}

function accumulateModel<T>(models: Map<string, T>, model: ModelUsage, create: () => T, update: (current: T, model: ModelUsage) => void) {
  const current = models.get(model.modelName) ?? create();
  update(current, model);
  models.set(model.modelName, current);
  return current;
}

type ProjectActivitySession = {
  agent: string;
  period: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  totalTokens: number;
  cwd: string | null;
  metadata?: {lastActivity?:unknown};
  totalCost: number;
  modelBreakdowns: ModelUsage[];
  warp?: { credits: number };
};

type ProjectModelTotals = {inputTokens:number;outputTokens:number;cacheReadTokens:number;cacheCreationTokens:number;cacheCreation1hTokens?:number;cost:number};
type ProjectDay = {date:string;inputTokens:number;outputTokens:number;cacheReadTokens:number;cacheCreationTokens:number;totalTokens:number;totalCost:number;warpCredits:number;models:Map<string,ProjectModelTotals>};
type ProjectBucket = {name:string;tokens:number;cost:number;sessions:number;warpCredits:number;models:Map<string,number>;days:Map<string,ProjectDay>};

export function aggregateProjects(sessions: ProjectActivitySession[], timeZone = systemTimeZone()) {
  const projects = new Map<string, ProjectBucket>();
  for (const session of sessions) {
    const date = dateKeyInTimeZone(session.metadata?.lastActivity, timeZone) ?? session.period.match(/^(\d{4})[/-](\d{2})[/-](\d{2})/)?.slice(1).join("-") ?? null;
    if (!activityProvider(session.agent) || !date || !session.cwd) continue;
    const projectId = session.cwd.replace(/\/+$/, "");
    const project = projects.get(projectId) ?? {name:projectId,tokens:0,cost:0,sessions:0,warpCredits:0,models:new Map(),days:new Map()};
    const day = project.days.get(date) ?? {date,inputTokens:0,outputTokens:0,cacheReadTokens:0,cacheCreationTokens:0,totalTokens:0,totalCost:0,warpCredits:0,models:new Map()};
    project.tokens += session.totalTokens;
    project.cost += session.totalCost;
    project.sessions++;
    project.warpCredits += session.warp?.credits ?? 0;
    day.totalTokens += session.totalTokens;
    day.totalCost += session.totalCost;
    day.warpCredits += session.warp?.credits ?? 0;
    for (const model of session.modelBreakdowns) {
      const tokens = modelTokens(model);
      project.models.set(model.modelName, (project.models.get(model.modelName) ?? 0) + tokens);
      day.inputTokens += model.inputTokens;
      day.outputTokens += model.outputTokens;
      day.cacheReadTokens += model.cacheReadTokens;
      day.cacheCreationTokens += model.cacheCreationTokens;
      accumulateModel(day.models, model, () => ({inputTokens:0,outputTokens:0,cacheReadTokens:0,cacheCreationTokens:0,cacheCreation1hTokens:0,cost:0}), (current, entry) => {
        current.inputTokens += entry.inputTokens;
        current.outputTokens += entry.outputTokens;
        current.cacheReadTokens += entry.cacheReadTokens;
        current.cacheCreationTokens += entry.cacheCreationTokens;
        addOneHourWrites(current, entry);
        current.cost += entry.cost;
      });
    }
    project.days.set(date, day);
    projects.set(projectId, project);
  }
  return [...projects.values()].map((project) => ({
    name: project.name,
    tokens: project.tokens,
    cost: project.cost,
    sessions: project.sessions,
    warpCredits: project.warpCredits || undefined,
    models: [...project.models.entries()].sort((a, b) => b[1] - a[1]).map(([model]) => model),
    trend: [...project.days.values()].sort((a, b) => a.date.localeCompare(b.date)).map((day) => {
      const {models, ...totals} = day;
      const modelBreakdowns = [...models.entries()].map(([modelName, values]) => ({modelName,...values})).sort((a, b) => (b.inputTokens + b.outputTokens + b.cacheReadTokens + b.cacheCreationTokens) - (a.inputTokens + a.outputTokens + a.cacheReadTokens + a.cacheCreationTokens));
      return {...totals,modelsUsed:modelBreakdowns.map((model) => model.modelName),modelBreakdowns};
    }),
  })).sort((a, b) => b.cost - a.cost);
}

// Effort, projects, and project activity all bucket days through the one shared reporting-time
// helper; a private copy here would let one view's days drift from another's.
// The provider mapper is likewise shared: this now also recognises "openai"-flavoured agent
// labels as Codex, matching what Insights already did.
function activityProvider(agent: string) {
  return providerFromAgent(agent);
}

export function aggregateProjectActivity(sessions: ProjectActivitySession[], timeZone = systemTimeZone()) {
  const activity = new Map<string, {date:string;provider:ActivityProvider;projectId:string;projectName:string;tokens:number;cost:number;sessions:number;warpCredits:number;models:Map<string,{tokens:number;cost:number}>}>();
  for (const session of sessions) {
    const provider = activityProvider(session.agent);
    const date = dateKeyInTimeZone(session.metadata?.lastActivity, timeZone) ?? session.period.match(/^(\d{4})[/-](\d{2})[/-](\d{2})/)?.slice(1).join("-") ?? null;
    if (!provider || !date || !session.cwd) continue;
    const projectId = session.cwd.replace(/\/+$/, "");
    const key = `${date}\0${provider}\0${projectId}`;
    const bucket = activity.get(key) ?? { date, provider, projectId, projectName: basename(projectId), tokens: 0, cost: 0, sessions: 0, warpCredits: 0, models: new Map<string,{tokens:number;cost:number}>() };
    bucket.tokens += session.totalTokens;
    bucket.cost += session.totalCost;
    bucket.sessions++;
    bucket.warpCredits += session.warp?.credits ?? 0;
    for (const model of session.modelBreakdowns) {
      accumulateModel(bucket.models, model, () => ({tokens:0,cost:0}), (current, entry) => {
        current.tokens += modelTokens(entry);
        current.cost += entry.cost;
      });
    }
    activity.set(key, bucket);
  }
  return [...activity.values()].map((item) => ({
    ...item,
    warpCredits: item.warpCredits || undefined,
    models: [...item.models.entries()].map(([model, values]) => ({model, ...values})).sort((a, b) => b.tokens - a.tokens),
  })).sort((a, b) => a.date.localeCompare(b.date) || b.tokens - a.tokens);
}

function warpRows(sessions: ProjectActivitySession[], timeZone: string, bucket: (date: string) => string) {
  const byDate = new Map<string, { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number; totalTokens: number; totalCost: number; models: Map<string, ModelBreakdown> }>();
  for (const session of sessions) {
    if (activityProvider(session.agent) !== "warp") continue;
    const rawDate = dateKeyInTimeZone(session.metadata?.lastActivity, timeZone) ?? session.period.match(/^(\d{4})[/-](\d{2})[/-](\d{2})/)?.slice(1).join("-") ?? null;
    if (!rawDate) continue;
    const date = bucket(rawDate);
    const day = byDate.get(date) ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 0, totalCost: 0, models: new Map() };
    day.inputTokens += session.inputTokens ?? session.modelBreakdowns.reduce((sum, model) => sum + model.inputTokens, 0);
    day.outputTokens += session.outputTokens ?? session.modelBreakdowns.reduce((sum, model) => sum + model.outputTokens, 0);
    day.cacheReadTokens += session.cacheReadTokens ?? session.modelBreakdowns.reduce((sum, model) => sum + model.cacheReadTokens, 0);
    day.cacheCreationTokens += session.cacheCreationTokens ?? session.modelBreakdowns.reduce((sum, model) => sum + model.cacheCreationTokens, 0);
    day.totalTokens += session.totalTokens;
    day.totalCost += session.totalCost;
    for (const model of session.modelBreakdowns) {
      const current = day.models.get(model.modelName) ?? { modelName: model.modelName, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, cost: 0 };
      current.inputTokens += model.inputTokens;
      current.outputTokens += model.outputTokens;
      current.cacheReadTokens += model.cacheReadTokens;
      current.cacheCreationTokens += model.cacheCreationTokens;
      current.cost += model.cost;
      day.models.set(model.modelName, current);
    }
    byDate.set(date, day);
  }
  return [...byDate.entries()].map(([period, values]): MetricRow => ({
    agent: "warp",
    period,
    inputTokens: values.inputTokens,
    outputTokens: values.outputTokens,
    cacheReadTokens: values.cacheReadTokens,
    cacheCreationTokens: values.cacheCreationTokens,
    totalTokens: values.totalTokens,
    totalCost: values.totalCost,
    modelsUsed: [...values.models.keys()],
    modelBreakdowns: [...values.models.values()],
  }));
}

function mergeRows(left: MetricRow, right: MetricRow): MetricRow {
  const modelMap = new Map<string, ModelBreakdown>();
  for (const model of [...left.modelBreakdowns, ...right.modelBreakdowns]) {
    const current = modelMap.get(model.modelName) ?? { modelName: model.modelName, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, cacheCreation1hTokens: 0, cost: 0 };
    current.inputTokens += model.inputTokens;
    current.outputTokens += model.outputTokens;
    current.cacheReadTokens += model.cacheReadTokens;
    current.cacheCreationTokens += model.cacheCreationTokens;
    addOneHourWrites(current, model);
    current.cost += model.cost;
    modelMap.set(model.modelName, current);
  }
  const agents = [
    ...(left.agents?.length ? left.agents : left.agent === "all" ? [] : [left]),
    ...(right.agents?.length ? right.agents : [right]),
  ];
  return {
    agent: "all",
    period: left.period,
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    cacheReadTokens: left.cacheReadTokens + right.cacheReadTokens,
    cacheCreationTokens: left.cacheCreationTokens + right.cacheCreationTokens,
    totalTokens: left.totalTokens + right.totalTokens,
    totalCost: left.totalCost + right.totalCost,
    modelsUsed: [...modelMap.keys()],
    modelBreakdowns: [...modelMap.values()],
    agents,
  };
}

// Weekly and monthly buckets must match the calendar ccusage uses for its own
// weekly/monthly sections: Monday-start weeks and YYYY-MM months in the reporting timezone.
export function weekKey(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  const monday = new Date(Date.UTC(year, month - 1, day));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

export function monthKey(date: string) {
  return date.slice(0, 7);
}

/** Adds Warp, the one source ccusage does not report, to ccusage's calendar rows. Antigravity is
 * not merged here: ccusage reports its rows itself. */
export function mergeWarp(base: MetricRow[], warpSessions: ProjectActivitySession[], timeZone: string, bucket: (date: string) => string = (date) => date) {
  const rows = new Map(base.map((row) => [row.period, row]));
  for (const warp of warpRows(warpSessions, timeZone, bucket)) {
    const current = rows.get(warp.period);
    rows.set(warp.period, current ? mergeRows(current, warp) : { ...warp, agents: [warp] });
  }
  return [...rows.values()].sort((left, right) => left.period.localeCompare(right.period));
}

/** Warp adds tokens only. Its cost is credits, never dollars, so `totalCost` stays ccusage's own. */
export function totalsWithWarp(base: {inputTokens:number;outputTokens:number;cacheReadTokens:number;cacheCreationTokens:number;totalTokens:number;totalCost:number}, warp: {tokens:number}) {
  return { ...base, inputTokens: base.inputTokens + warp.tokens, totalTokens: base.totalTokens + warp.tokens };
}

type AntigravityRow = { agent: string; period: string; totalTokens: number; totalCost: number };

/** ccusage's Antigravity sessions against the metadata reader's conversations. The two read the
 * same databases independently, so their token totals should match; a difference means one of
 * them skipped or double-counted a call, or a conversation was written between the two reads. */
export function antigravityReconciliation(ccusageSessions: AntigravityRow[], conversations: Pick<AntigravityConversation, "conversationId" | "tokens">[]): AntigravityReconciliation {
  const ccusage = ccusageSessions.filter((row) => providerFromAgent(row.agent) === "antigravity");
  const reported = new Set(ccusage.map((row) => row.period));
  const read = new Set(conversations.map((conversation) => conversation.conversationId));
  return {
    ccusageSessions: ccusage.length,
    ccusageTokens: ccusage.reduce((sum, row) => sum + row.totalTokens, 0),
    ccusageCost: ccusage.reduce((sum, row) => sum + row.totalCost, 0),
    metadataSessions: conversations.length,
    metadataTokens: conversations.reduce((sum, conversation) => sum + conversation.tokens, 0),
    joined: ccusage.filter((row) => read.has(row.period)).length,
    ccusageOnly: ccusage.filter((row) => !read.has(row.period)).length,
    metadataOnly: conversations.filter((conversation) => !reported.has(conversation.conversationId)).length,
  };
}

/** Puts the metadata reader's facts onto ccusage's Antigravity sessions, by conversation id
 * (ccusage's session `period`). ccusage keeps the tokens, cost, models, and last activity; the
 * reader adds the working directory, the content-free stats, and the step-time intervals. The id
 * is `antigravity-<conversation id>` whichever reader saw the session first. */
export function joinAntigravitySessions<T extends { agent: string; period: string; sessionId: string; cwd: string | null; pathTags: string[] }>(sessions: T[], conversations: AntigravityConversation[], tags: (cwd: string | null) => string[] = pathTagsForCwd) {
  const byId = new Map(conversations.map((conversation) => [conversation.conversationId, conversation]));
  return sessions.map((session) => {
    if (providerFromAgent(session.agent) !== "antigravity") return session;
    const conversation = byId.get(session.period);
    const cwd = conversation?.cwd ?? session.cwd;
    return {
      ...session,
      sessionId: antigravitySessionId(session.period),
      source: "antigravity" as const,
      cwd,
      pathTags: cwd === session.cwd ? session.pathTags : tags(cwd),
      ...(conversation ? { antigravity: conversation.stats, activityIntervals: conversation.activityIntervals } : {}),
    };
  });
}

/** The Antigravity source-health line: the metadata reader, and how its totals compare with the
 * ccusage sessions it is joined to. Tokens and cost are ccusage's. */
export function antigravityHealth(data: AntigravityData) {
  if (!data.available) {
    const error = data.error ?? "No Antigravity data directory was found on this machine.";
    // No root was read, but something was noted (a root that could not be checked, stored
    // conversations kept unread): that is a source in trouble, not one that is absent.
    if (data.notes.length) {
      return { name: "Antigravity local conversations", status: "degraded" as const, detail: [error, ...data.notes].join(" · "), kind: "local metadata" };
    }
    return { name: "Antigravity local conversations", status: "unavailable" as const, detail: error, kind: "local metadata" };
  }
  const reconciliation = data.reconciliation;
  const matched = !reconciliation || (reconciliation.ccusageTokens === reconciliation.metadataTokens && reconciliation.ccusageOnly === 0 && reconciliation.metadataOnly === 0);
  const tokens = (value: number) => value.toLocaleString("en-US");
  const parts = [
    `${data.sessionCount} ${data.sessionCount === 1 ? "conversation" : "conversations"}`,
    `${data.generationCount} ${data.generationCount === 1 ? "model call" : "model calls"}`,
    `${data.roots.length} ${data.roots.length === 1 ? "data directory" : "data directories"} read`,
    ...(reconciliation ? [
      matched
        ? `ccusage reconciles: ${reconciliation.ccusageSessions} ${reconciliation.ccusageSessions === 1 ? "session" : "sessions"}, ${tokens(reconciliation.ccusageTokens)} tokens`
        : `ccusage reports ${reconciliation.ccusageSessions} ${reconciliation.ccusageSessions === 1 ? "session" : "sessions"} and ${tokens(reconciliation.ccusageTokens)} tokens; the metadata reader found ${reconciliation.metadataSessions} and ${tokens(reconciliation.metadataTokens)} (${reconciliation.joined} joined, ${reconciliation.ccusageOnly} ccusage only, ${reconciliation.metadataOnly} metadata only). A conversation written during collection can differ until the next one`,
    ] : []),
    ...data.notes,
  ];
  return { name: "Antigravity local conversations", status: data.notes.length || !matched ? "degraded" as const : "healthy" as const, detail: parts.join(" · "), kind: "local metadata" };
}

/** The collection behind the newest snapshot, so enabling the effort index can write Antigravity's
 * rows without waiting for the next collection. */
let latestAntigravity: AntigravityCollection | null = null;

export function syncLatestAntigravityEffort() {
  if (latestAntigravity) syncAntigravityEffort(latestAntigravity);
}

let ccusageCache: { fingerprint: string; expiresAt: number | null; result: Awaited<ReturnType<typeof collectCcusage>> } | null = null;

/** The earliest end of a block ccusage reported as active. After that instant the cached report
 * still says the block is active, so it must be collected again even with no transcript change. */
export function activeBlockExpiry(blocks: Array<{ isActive: boolean; endTime: string }>) {
  const ends = blocks.filter((block) => block.isActive).map((block) => Date.parse(block.endTime)).filter(Number.isFinite);
  return ends.length ? Math.min(...ends) : null;
}

/** A rollout stored both plain and compressed is counted once, so a pair alone is reported but
 * stays healthy. A plain copy older than its compressed copy is degraded: it was most likely
 * restored from a backup over a log Codex had already compressed, and the older copy is the
 * one that is counted. */
export function pathIndexHealth(joined: number, duplicates: PathIndexResult["duplicateTranscripts"]) {
  const base = `${joined} transcript sessions joined · metadata only`;
  if (!duplicates?.pairs) return { name: "Path index", status: "healthy" as const, detail: base, kind: "local metadata" };
  const pairs = `${duplicates.pairs} Codex ${duplicates.pairs === 1 ? "rollout is" : "rollouts are"} on disk both plain and compressed, counted once from the plain copy`;
  if (!duplicates.stalePlain.length) return { name: "Path index", status: "healthy" as const, detail: `${base} · ${pairs}`, kind: "local metadata" };
  const stale = `${duplicates.stalePlain.length} plain ${duplicates.stalePlain.length === 1 ? "copy is" : "copies are"} older than the compressed copy, probably restored from a backup; move the plain copy aside once it matches`;
  return { name: "Path index", status: "degraded" as const, detail: `${base} · ${pairs} · ${stale}`, kind: "local metadata" };
}

export function ccusageCacheUsable(cache: { fingerprint: string; expiresAt: number | null } | null, fingerprint: string, now: number) {
  return cache?.fingerprint === fingerprint && (cache.expiresAt === null || now < cache.expiresAt);
}

/** ccusage re-reads every transcript on disk each run, so a collection tick where no transcript
 * changed reuses the previous report instead. The fingerprint is taken from stats read before
 * ccusage runs, so a file changing mid-run misses the cache on the next tick rather than serving
 * stale data. Trade-off: an active block's time-based projections freeze while nothing is being
 * written, which is exactly when no tokens are being spent against them. The cache expires when
 * an active block ends, so a finished block is never reported as active. */
async function collectCcusageCached(timeZone: string, paths: PathIndexResult) {
  const hash = new Bun.CryptoHasher("sha256");
  hash.update(timeZone);
  for (const line of [...paths.catalog, ...(paths.attributionOnly ?? [])].map((source) => `${source.sourceFile}\0${source.mtimeMs}\0${source.size}`).sort()) {
    hash.update(`\0${line}`);
  }
  const fingerprint = hash.digest("hex");
  if (ccusageCacheUsable(ccusageCache, fingerprint, Date.now())) return ccusageCache!.result;
  const result = await collectCcusage(timeZone);
  ccusageCache = { fingerprint, expiresAt: activeBlockExpiry(result.blocks.blocks), result };
  return result;
}

function quotaServiceSource(quota: Awaited<ReturnType<typeof collectQuota>>) {
  return {
    name: "quota-service",
    status: quota.sourceState === "connected" ? "healthy" as const
      : quota.sourceState === "degraded" || quota.sourceState === "history_only" ? "degraded" as const
        : quota.sourceState === "disabled" ? "disabled" as const : "unavailable" as const,
    detail: quota.sourceState === "connected" ? "Provider-reported limits connected"
      : quota.sourceState === "history_only" ? `Read-only local history available; live quota-service is unreachable${quota.error ? ` · ${quota.error}` : ""}`
        : quota.sourceState === "degraded" ? `Some quota endpoints failed; available readings were preserved${quota.error ? ` · ${quota.error}` : ""}`
          : quota.sourceState === "disabled" ? "Optional quota collection is off"
            : quota.error ?? "Configured quota-service could not be reached",
    kind: "provider quota",
  };
}

export type RefreshQuotasOptions = CollectQuotaOptions & {
  /** Producer-acknowledged Claude Web credits from a successful `POST /anthropic-web-import`,
   * overlaid if the follow-up `GET /usage` read fails, times out, or returns older credits. */
  acknowledgedAnthropicWebCredits?: AnthropicWebCredits | null;
  /** Credit-cache sequence captured when the import started, so a legacy date-only import is
   * retained through a follow-up outage when no newer observation intervened. */
  acknowledgedAtSeq?: number;
};

type BuildSnapshotDeps = {
  indexSessionPaths: typeof indexSessionPaths;
  collectCcusageCached: typeof collectCcusageCached;
  collectQuota: typeof collectQuota;
  collectWarp: typeof collectWarp;
  ensureRateCard: typeof ensureRateCard;
  collectAntigravity: typeof collectAntigravity;
};

export async function buildSnapshot(
  options: RefreshOptions = {},
  cachedQuotas: QuotaSnapshot | null = null,
  deps: Partial<BuildSnapshotDeps> = {},
) {
  const runIndexSessionPaths = deps.indexSessionPaths ?? indexSessionPaths;
  const runCollectCcusageCached = deps.collectCcusageCached ?? collectCcusageCached;
  const runCollectQuota = deps.collectQuota ?? collectQuota;
  const runCollectWarp = deps.collectWarp ?? collectWarp;
  const runEnsureRateCard = deps.ensureRateCard ?? ensureRateCard;
  const runCollectAntigravity = deps.collectAntigravity ?? collectAntigravity;
  const timeZone = systemTimeZone();
  let siblingFailed = false;
  const track = <T>(promise: Promise<T>) => promise.catch((error) => {
    siblingFailed = true;
    throw error;
  });
  const pathsPromise = track(runIndexSessionPaths());
  const quotaPromise = track(options.reuseCachedQuotas && cachedQuotas
    ? Promise.resolve(cachedQuotas)
    : runCollectQuota({ force: options.forceQuotas === true }));
  // The rate card resolves from cache or the bundled fallback; a stale table refreshes in the
  // background, so this never waits on the network.
  // Await all sibling tasks with Promise.allSettled so a failure in another branch (e.g., rate
  // card or Warp) never releases the single-flight analytics build lock while `indexSessionPaths`
  // is still writing or pruning `session_paths`.
  const settled = await Promise.allSettled([
    pathsPromise,
    pathsPromise.then((result) => (siblingFailed ? null : runCollectCcusageCached(timeZone, result))),
    quotaPromise,
    track(runCollectWarp(timeZone)),
    track(runEnsureRateCard()),
    track(Promise.resolve().then(() => runCollectAntigravity(timeZone))),
  ]);
  const firstFailure = settled.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (firstFailure) throw firstFailure.reason;
  const paths = (settled[0] as PromiseFulfilledResult<Awaited<typeof pathsPromise>>).value;
  const ccusage = (settled[1] as PromiseFulfilledResult<Awaited<ReturnType<typeof collectCcusageCached>> | null>).value!;
  const quota = (settled[2] as PromiseFulfilledResult<Awaited<typeof quotaPromise>>).value;
  const warpCollection = (settled[3] as PromiseFulfilledResult<Awaited<ReturnType<typeof collectWarp>>>).value;
  const rateCardState = (settled[4] as PromiseFulfilledResult<Awaited<ReturnType<typeof ensureRateCard>>>).value;
  const antigravityCollection = (settled[5] as PromiseFulfilledResult<Awaited<ReturnType<typeof collectAntigravity>>>).value;
  setEffortCatalog(paths.catalog);
  const pathIndex = getPathIndex();
  // Read the revision before the rows: a write in between only causes one harmless re-overlay,
  // whereas the other order could leave a stale annotation looking current.
  const annotationVersion = getAnnotationVersion();
  const annotations = getAnnotations();
  const transcriptSessions = joinAntigravitySessions(ccusage.unified.session.map((row) => {
    const path = pathIndex[`${row.agent}:${row.period}`];
    const sessionId = path?.sessionId ?? `${row.agent}-${row.period}`;
    return { ...row, sessionId, cwd: path?.cwd ?? null, pathTags: path?.tags ?? [] };
  }), antigravityCollection.conversations).map((row) => ({ ...row, annotation: annotations[row.sessionId] ?? emptyAnnotation() }));
  const warpSessions = warpCollection.sessions.map((session) => ({
    ...session,
    pathTags: pathTagsForCwd(session.cwd),
    annotation: annotations[session.sessionId] ?? emptyAnnotation(),
  }));
  const sessions = [...transcriptSessions, ...warpSessions].sort((a, b) => String(b.metadata?.lastActivity ?? "").localeCompare(String(a.metadata?.lastActivity ?? "")));
  const daily = mergeWarp(ccusage.unified.daily as unknown as MetricRow[], sessions, timeZone);
  const { sessions: _warpSessions, ...warp } = warpCollection;
  const { conversations: _antigravityConversations, effortSources: _antigravityEffort, missingSessionIds: _antigravityMissing, ...antigravityData } = antigravityCollection;
  const antigravity: AntigravityData = { ...antigravityData, reconciliation: antigravityReconciliation(ccusage.unified.session, antigravityCollection.conversations) };
  latestAntigravity = antigravityCollection;
  const models = aggregateModels(daily, ccusage.unpricedModels);
  const rateCardHealthEntry = rateCardHealth(rateCardState);
  // Like the rate card, the release list resolves from cache and refreshes in the background.
  const upstream = upstreamHealth(ensureUpstream(), ccusage.version);
  const upstreamDetail = upstream.detail ? ` · ${upstream.detail}` : "";
  const built = withAnnotationVersion({
    collectedAt: new Date().toISOString(),
    timeZone,
    ccusageVersion: ccusage.version,
    apiPort: serverPort,
    costMethodology: "ccusage",
    blockScope: "Claude Code",
    daily,
    weekly: mergeWarp(ccusage.unified.weekly as unknown as MetricRow[], sessions, timeZone, weekKey),
    monthly: mergeWarp(ccusage.unified.monthly as unknown as MetricRow[], sessions, timeZone, monthKey),
    totals: totalsWithWarp(ccusage.unified.totals, warp.totals),
    sessions,
    projectActivity: aggregateProjectActivity(sessions, timeZone),
    blocks: ccusage.blocks.blocks,
    projects: aggregateProjects(sessions, timeZone),
    models,
    unpricedModels: ccusage.unpricedModels,
    // Only the names ccusage emitted: the client looks rates up by exact model name.
    rateCard: summarizeRateCard(rateCardState, models.map((model) => model.model)),
    quotas: quota,
    warp,
    antigravity,
    rules: listRules(),
    settings: getSettings(),
    sources: [
      {
        name: "ccusage",
        status: ccusage.unpricedModels.length || upstream.stale ? "degraded" : "healthy",
        detail: ccusage.unpricedModels.length
          ? `Pinned v${ccusage.version} · ${timeZone} calendar · no pricing for ${ccusage.unpricedModels.join(", ")} — cost totals exclude these models${upstreamDetail}`
          : `Pinned v${ccusage.version} · ${timeZone} calendar · live pricing${upstreamDetail}`,
        kind: "local analytics",
      },
      { name: "Pricing rate card", status: rateCardHealthEntry.status, detail: rateCardHealthEntry.detail, kind: "local analytics" },
      pathIndexHealth(transcriptSessions.filter((session) => session.cwd).length, paths.duplicateTranscripts),
      {
        name: "Warp local ledger",
        status: !warp.available ? "unavailable" : warp.schema.missing.length ? "degraded" : "healthy",
        detail: warp.available
          ? `${warp.sessionCount} conversation snapshots · ${warp.totals.credits.toFixed(1)} credits · machine-specific local data`
          : warp.error ?? "Warp's local session database is unavailable",
        kind: "local metadata",
      },
      antigravityHealth(antigravity),
      quotaServiceSource(quota),
    ],
  }, annotationVersion);
  return built;
}

function replaceQuotaSource(sources: Snapshot["sources"], quota: Snapshot["quotas"]) {
  const quotaSource = quotaServiceSource(quota);
  return sources.some((source) => source.name === "quota-service")
    ? sources.map((source) => (source.name === "quota-service" ? quotaSource : source))
    : [...sources, quotaSource];
}

function quotaTimestamp(quota: Snapshot["quotas"]): number {
  const parsed = Date.parse(quota.collectedAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

type QuotaUsagePayload = { generatedAt?: number; providers?: QuotaProvider[] };

function applyAcknowledgedAnthropicWebCredits(
  nextQuota: QuotaSnapshot,
  acknowledged: AnthropicWebCredits | null | undefined,
  fallbackQuota: QuotaSnapshot | null,
): QuotaSnapshot {
  if (!acknowledged) return nextQuota;
  const baseUsage = (nextQuota.usage ?? fallbackQuota?.usage) as QuotaUsagePayload | undefined;
  const existingProviders = Array.isArray(baseUsage?.providers) ? baseUsage.providers : [];
  const existingAnthropic = existingProviders.find((entry) => entry.provider === "anthropic");
  const fallbackUsage = fallbackQuota?.usage as QuotaUsagePayload | undefined;
  const fallbackAnthropic = Array.isArray(fallbackUsage?.providers)
    ? fallbackUsage.providers.find((entry) => entry.provider === "anthropic")
    : undefined;
  // Select the newest manual credit observation by producer `updatedAt` independently of
  // `servingLastGood` (which describes quota windows, not manual credits), so a delayed older
  // import acknowledgment can never roll back a newer confirmed balance.
  const best = newestAnthropicCredits(
    newestAnthropicCredits(acknowledged, existingAnthropic?.anthropicWebCredits),
    fallbackAnthropic?.anthropicWebCredits,
  );
  if (!best) return nextQuota;
  if (nextQuota.usage && existingAnthropic && existingAnthropic.anthropicWebCredits === best) {
    return nextQuota;
  }
  const providers: QuotaProvider[] = existingAnthropic
    ? existingProviders.map((entry) =>
        entry.provider === "anthropic" ? { ...entry, anthropicWebCredits: best } : entry)
    : [
        ...existingProviders,
        {
          provider: "anthropic" as const,
          status: "unavailable" as const,
          source: null,
          snapshot: null,
          anthropicWebCredits: best,
        },
      ];
  return {
    ...nextQuota,
    available: true,
    usage: {
      ...(baseUsage ?? {}),
      generatedAt: typeof baseUsage?.generatedAt === "number" ? baseUsage.generatedAt : Date.now(),
      providers,
    },
  };
}

type CoordinatorSnapshot = {
  collectedAt: string;
  quotas: Snapshot["quotas"];
  sources: Snapshot["sources"];
  sessions: Array<{ sessionId: string; annotation: ReturnType<typeof emptyAnnotation> }>;
};

export function createSnapshotCoordinator<S extends CoordinatorSnapshot>(deps: {
  buildSnapshot: (options: RefreshOptions, cachedQuotas: Snapshot["quotas"] | null) => Promise<S>;
  collectQuota: (options: CollectQuotaOptions) => Promise<Snapshot["quotas"]>;
  onSnapshot?: (merged: S) => void;
  onQuotaSnapshot?: (updated: S) => void;
  now?: () => number;
}) {
  let snapshot: S | null = null;
  // Strictly single-flight analytics build: at most one `buildSnapshot` (and its writable
  // `indexSessionPaths()` scan) runs at a time, eliminating concurrent path-pruning races
  // and out-of-order analytics commits. On a warm snapshot, `buildSnapshot` always reuses
  // cached quotas so analytics never block behind slow quota I/O.
  let analyticsBuild: { forcedQuotas: boolean; promise: Promise<S> } | null = null;
  let inFlightForcedQuota: Promise<Snapshot["quotas"]> | null = null;
  let latestQuota: Snapshot["quotas"] | null = null;
  let latestQuotaSeq = 0;
  let lastError: string | null = null;
  const now = deps.now ?? Date.now;

  /** A verdict or tag edit must be visible without a full ccusage recollection. Re-overlaying the
   * annotations onto the cached snapshot does that without redefining what `collectedAt` means.
   * It also applies when a refresh fails and the previous snapshot is served. */
  function withCurrentAnnotations(current: S): S {
    const version = getAnnotationVersion();
    if (version === annotationVersions.get(current)) return current;
    const annotations = getAnnotations();
    const overlaid: S = withAnnotationVersion({
      ...current,
      sessions: current.sessions.map((session) => ({
        ...session,
        annotation: annotations[session.sessionId] ?? emptyAnnotation(),
      })),
    }, version);
    const rev = quotaRevisions.get(current);
    if (rev !== undefined) quotaRevisions.set(overlaid, rev);
    if (snapshot === current) snapshot = overlaid;
    return overlaid;
  }

  function getRefreshState() {
    return { inProgress: Boolean(analyticsBuild), lastError, stale: Boolean(lastError) };
  }

  function startAnalyticsBuild(buildOptions: RefreshOptions): Promise<S> {
    const quotaSeqAtStart = latestQuotaSeq;
    const forcedQuotas = buildOptions.forceQuotas === true && !buildOptions.reuseCachedQuotas;
    const entry: { forcedQuotas: boolean; promise: Promise<S> } = {
      forcedQuotas,
      promise: Promise.resolve() as unknown as Promise<S>,
    };
    entry.promise = deps.buildSnapshot(buildOptions, latestQuota ?? snapshot?.quotas ?? null).then((next) => {
      // Preserve any newer quota reading committed while this build ran. Warm builds reuse
      // cached quotas so any sequence bump wins; cold builds fetched live quotas, so keep
      // `next.quotas` if its timestamp is strictly newer than `latestQuota`.
      const latestIsNewer = Boolean(latestQuota && (
        quotaTimestamp(latestQuota) > quotaTimestamp(next.quotas)
        || (latestQuotaSeq > quotaSeqAtStart && (
          buildOptions.reuseCachedQuotas === true || quotaTimestamp(latestQuota) >= quotaTimestamp(next.quotas)
        ))
      ));
      const newestQuota = latestIsNewer
        ? latestQuota
        : snapshot && quotaTimestamp(snapshot.quotas) > quotaTimestamp(next.quotas)
          ? snapshot.quotas
          : null;
      const merged: S = newestQuota
        ? { ...next, quotas: newestQuota, sources: replaceQuotaSource(next.sources, newestQuota) }
        : next;
      const nextVersion = annotationVersions.get(next);
      if (merged !== next && nextVersion !== undefined) annotationVersions.set(merged, nextVersion);
      if (!newestQuota && (!latestQuota || quotaTimestamp(next.quotas) >= quotaTimestamp(latestQuota))) {
        if (latestQuota !== next.quotas) {
          latestQuota = next.quotas;
          latestQuotaSeq += 1;
        }
      }
      quotaRevisions.set(merged, latestQuotaSeq);
      snapshot = merged;
      lastError = null;
      deps.onSnapshot?.(merged);
      return merged;
    }).catch((error) => {
      lastError = error instanceof Error ? error.message : String(error);
      if (snapshot) return snapshot;
      throw error;
    }).finally(() => {
      if (analyticsBuild === entry) analyticsBuild = null;
    });
    analyticsBuild = entry;
    return entry.promise;
  }

  /** Quota-only refresh: commits `nextQuota` into `latestQuota` and `snapshot.quotas`
   * independently of analytics (including on cold start or after an analytics failure). */
  async function refreshQuotas(options: RefreshQuotasOptions = { force: true }): Promise<Snapshot["quotas"]> {
    const force = options.force !== false;
    const fresh = options.fresh === true;
    const acknowledged = options.acknowledgedAnthropicWebCredits
      ? rememberAnthropicWebCredits(
          options.acknowledgedAnthropicWebCredits,
          options.acknowledgedAtSeq !== undefined ? { expectedSeq: options.acknowledgedAtSeq } : undefined,
        )
      : null;
    if (force && !fresh && !acknowledged && inFlightForcedQuota) return inFlightForcedQuota;
    const run = deps.collectQuota({ force, fresh }).then((rawQuota) => {
      // `collectQuota()` already reconciled acknowledged credits against live `/usage` (honoring
      // provider removal, explicit null, and provisional legacy supersession). Only fall back to
      // coordinator-level overlay for custom test doubles that did not run `collectQuota()`.
      const nextQuota = wasCreditReconciled(rawQuota)
        ? rawQuota
        : applyAcknowledgedAnthropicWebCredits(rawQuota, acknowledged, latestQuota ?? snapshot?.quotas ?? null);
      const accept = fresh || Boolean(acknowledged) || !latestQuota || quotaTimestamp(nextQuota) >= quotaTimestamp(latestQuota);
      if (accept) {
        latestQuota = nextQuota;
        latestQuotaSeq += 1;
      }
      if (snapshot && (fresh || Boolean(acknowledged) || quotaTimestamp(nextQuota) >= quotaTimestamp(snapshot.quotas))) {
        const version = annotationVersions.get(snapshot);
        const updated: S = { ...snapshot, quotas: nextQuota, sources: replaceQuotaSource(snapshot.sources, nextQuota) };
        if (version !== undefined) annotationVersions.set(updated, version);
        quotaRevisions.set(updated, latestQuotaSeq);
        snapshot = updated;
        deps.onQuotaSnapshot?.(updated);
      }
      return nextQuota;
    }).finally(() => {
      if (inFlightForcedQuota === run) inFlightForcedQuota = null;
    });
    if (force && !fresh && !acknowledged) inFlightForcedQuota = run;
    return run;
  }

  async function refresh(options: RefreshOptions = {}): Promise<S> {
    // Cold start: run a single-flight full build (analytics + initial quotas together).
    if (!snapshot) {
      if (analyticsBuild) {
        const inFlight = analyticsBuild;
        const joined = await inFlight.promise;
        if (options.forceQuotas && !inFlight.forcedQuotas) {
          await refreshQuotas({ force: true });
          return snapshot ?? joined;
        }
        return joined;
      }
      return startAnalyticsBuild({ ...options, reuseCachedQuotas: false });
    }

    // Warm snapshot: analytics builds always reuse cached quotas so `analyticsBuild`
    // never blocks on `quota-service`, and callers needing fresh quotas await
    // `refreshQuotas()` independently in parallel.
    if (options.reuseCachedQuotas === true) {
      return analyticsBuild ? analyticsBuild.promise : startAnalyticsBuild({ ...options, reuseCachedQuotas: true });
    }

    // Mutation-triggered polite refresh (?forceQuotas=0 after saving a path rule):
    // wait for any active analytics build to settle before running one fresh build
    // that reads SQLite after the write, while refreshing polite quotas in parallel.
    if (options.forceQuotas === false) {
      const quotaRun = refreshQuotas({ force: false });
      while (analyticsBuild) {
        await analyticsBuild.promise.catch(() => undefined);
      }
      const [built] = await Promise.all([
        startAnalyticsBuild({ ...options, reuseCachedQuotas: true }),
        quotaRun,
      ]);
      return snapshot ?? built;
    }

    const analyticsRun = analyticsBuild
      ? analyticsBuild.promise
      : startAnalyticsBuild({ ...options, reuseCachedQuotas: true });
    const [built] = await Promise.all([
      analyticsRun,
      refreshQuotas({ force: options.forceQuotas === true }),
    ]);
    return snapshot ?? built;
  }

  async function getSnapshot(options: { allowCached?: boolean; allowCachedDuringRefresh?: boolean } = {}) {
    // Callers with `allowCached` (quick quota-phase reads, post-POST /api/refresh reads,
    // and post-credit-import reads) immediately serve the cached snapshot whenever one
    // exists. Callers with `allowCachedDuringRefresh` (/api/insights) take the cached
    // snapshot while an analytics build is in flight. Ordinary GET /api/dashboard joins
    // refresh() on a stale cache so it never overtakes newer data.
    const current = options.allowCached && snapshot
      ? snapshot
      : options.allowCachedDuringRefresh && snapshot && analyticsBuild
        ? snapshot
        : (!snapshot || now() - Date.parse(snapshot.collectedAt) >= 60_000)
          ? await refresh()
          : snapshot;
    const resolved = withCurrentAnnotations(current);
    return { ...resolved, quotaRevision: quotaRevisions.get(resolved) ?? 0, refresh: getRefreshState() };
  }

  return { refresh, refreshQuotas, getSnapshot, getRefreshState };
}

const defaultCoordinator = createSnapshotCoordinator({
  buildSnapshot,
  collectQuota,
  onSnapshot: (merged) => {
    // Transcript indexing is scheduled only after the snapshot and path catalog succeeded, and
    // is never awaited by a request handler.
    queueMicrotask(() => { try { syncLatestAntigravityEffort(); } catch { /* effort rows must never break collection */ } });
    queueMicrotask(() => { try { scheduleEffortIndexing(); } catch { /* indexing must never break collection */ } });
    queueMicrotask(() => {
      // Advice is evaluated against the default, unfaceted scope so it cannot depend on what a
      // browser happens to be looking at.
      try { reconcileAdvice(buildInsights(merged as unknown as import("../src/types").DashboardData, resolveScope(new URLSearchParams()))); }
      catch { /* Advice is best-effort; a failed rule must never invalidate a collection. */ }
    });
  },
  onQuotaSnapshot: (updated) => {
    queueMicrotask(() => {
      try { reconcileAdvice(buildInsights(updated as unknown as import("../src/types").DashboardData, resolveScope(new URLSearchParams()))); }
      catch { /* Advice is best-effort; a failed rule must never invalidate a quota refresh. */ }
    });
  },
});

export const refresh = defaultCoordinator.refresh;
export const refreshQuotas = defaultCoordinator.refreshQuotas;
export const getSnapshot = defaultCoordinator.getSnapshot;
export const getRefreshState = defaultCoordinator.getRefreshState;
