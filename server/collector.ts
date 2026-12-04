import { basename } from "node:path";
import { dateKeyInTimeZone, systemTimeZone } from "../src/reporting-time";
import { providerFromAgent, type ActivityProvider } from "../src/provider";
import { addOneHourWrites, type AntigravityData, type AntigravityReconciliation, type MetricRow, type ModelBreakdown, type WarpDailyUsage } from "../src/types";
import { collectCcusage } from "./ccusage";
import { serverPort } from "./server-port";
import { ensureUpstream, upstreamHealth } from "./ccusage-upstream";
import { collectQuota } from "./quota";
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

type Snapshot = Awaited<ReturnType<typeof buildSnapshot>>;
let snapshot: Snapshot | null = null;
let refreshPromise: Promise<Snapshot> | null = null;
let lastError: string | null = null;
/** The annotation revision each snapshot's session annotations reflect. Kept per object, so a
 * refresh that fails part-way cannot mark the previous snapshot as current. */
const annotationVersions = new WeakMap<object, number>();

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

async function buildSnapshot() {
  const timeZone = systemTimeZone();
  const pathsPromise = indexSessionPaths();
  // The rate card resolves from cache or the bundled fallback; a stale table refreshes in the
  // background, so this never waits on the network.
  const [paths, ccusage, quota, warpCollection, rateCardState, antigravityCollection] = await Promise.all([
    pathsPromise,
    pathsPromise.then((result) => collectCcusageCached(timeZone, result)),
    collectQuota(),
    collectWarp(timeZone),
    ensureRateCard(),
    Promise.resolve().then(() => collectAntigravity(timeZone)),
  ]);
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
  return withAnnotationVersion({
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
      {
        name: "quota-service",
        status: quota.sourceState === "connected" ? "healthy"
          : quota.sourceState === "degraded" || quota.sourceState === "history_only" ? "degraded"
            : quota.sourceState === "disabled" ? "disabled" : "unavailable",
        detail: quota.sourceState === "connected" ? "Provider-reported limits connected"
          : quota.sourceState === "history_only" ? `Read-only local history available; live quota-service is unreachable${quota.error ? ` · ${quota.error}` : ""}`
            : quota.sourceState === "degraded" ? `Some quota endpoints failed; available readings were preserved${quota.error ? ` · ${quota.error}` : ""}`
              : quota.sourceState === "disabled" ? "Optional quota collection is off"
                : quota.error ?? "Configured quota-service could not be reached",
        kind: "provider quota",
      },
    ],
  }, annotationVersion);
}

export async function refresh() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = buildSnapshot().then((next) => { snapshot = next; lastError = null;
    // Transcript indexing is scheduled only after the snapshot and path catalog succeeded, and
    // is never awaited by a request handler.
    queueMicrotask(() => { try { syncLatestAntigravityEffort(); } catch { /* effort rows must never break collection */ } });
    queueMicrotask(() => { try { scheduleEffortIndexing(); } catch { /* indexing must never break collection */ } });
    queueMicrotask(() => {
      // Advice is evaluated against the default, unfaceted scope so it cannot depend on what a
      // browser happens to be looking at.
      try { reconcileAdvice(buildInsights(next as unknown as import("../src/types").DashboardData, resolveScope(new URLSearchParams()))); }
      catch { /* Advice is best-effort; a failed rule must never invalidate a collection. */ }
    });
    return next;
  }).catch((error) => {
    lastError = error instanceof Error ? error.message : String(error);
    if (snapshot) return snapshot;
    throw error;
  }).finally(() => { refreshPromise = null; });
  return refreshPromise;
}

/** A verdict or tag edit must be visible without a full ccusage recollection. Re-overlaying the
 * annotations onto the cached snapshot does that without redefining what `collectedAt` means.
 * It also applies when a refresh fails and the previous snapshot is served. */
function withCurrentAnnotations(current: Snapshot): Snapshot {
  const version = getAnnotationVersion();
  if (version === annotationVersions.get(current)) return current;
  const annotations = getAnnotations();
  const overlaid = withAnnotationVersion({
    ...current,
    sessions: current.sessions.map((session) => ({
      ...session,
      annotation: annotations[session.sessionId] ?? emptyAnnotation(),
    })),
  }, version);
  if (snapshot === current) snapshot = overlaid;
  return overlaid;
}

export async function getSnapshot() {
  const isStale = !snapshot || Date.now() - Date.parse(snapshot.collectedAt) >= 60_000;
  const result = withCurrentAnnotations(isStale ? await refresh() : snapshot!);
  return { ...result, refresh: { inProgress: Boolean(refreshPromise), lastError, stale: Boolean(lastError) } };
}
