import { comparisonDirectory, efficiencyPatterns } from "./efficiency-patterns";
import type { DashboardData, FindingDetail, FindingGroup, Session } from "../src/types";
import { isGeminiModel, providerFromAgent } from "../src/provider";
import { familyToken } from "../src/agent-filter";
import { hasUnpricedModel } from "../src/model-aggregation";
import { familyOf } from "../src/model-family";
import { repositoryPath } from "../src/project-grouping";
import { dateKeyInTimeZone, systemTimeZone } from "../src/reporting-time";
import { shiftDateKey, validDateKey } from "../src/time-range";
import {
  buildEffortEvidence,
  resolveEffortFacet,
  resolveModelFamilies,
  resolveProviders,
  sessionsMatchingEffortFacet,
} from "./effort-api";

export type AnalysisScope = {
  rangeDays: number | null;
  fromDate: string | null;
  toDate: string | null;
  /** Selected providers, unioned with `modelFamilies`. Empty means every provider. */
  providers: Provider[];
  /** Set when providers were requested and none of them enters this analysis (Warp, or an agent
   * with no recognized provider). The empty `providers` list then means "nothing", not
   * "everything"; without this, selecting only Copilot would show the whole corpus. */
  providersExcluded?: true;
  /** Selected dominant-model families, unioned with `providers`. Empty means every model. Each
   * is a `familyToken`: Antigravity's Gemini arrives as `antigravity:<family>`, apart from the
   * same family run by other agents. */
  modelFamilies: string[];
  pathTag: string;
  cache: "include" | "exclude";
  outliers: "all" | "typical" | "only";
  /** Efficiency rule id, or "all". Filters the findings list without changing any measurement. */
  finding: string;
  /** Data-only session facet. Once selected, downstream metrics retain each full session. */
  effort: string;
  /** 1-based page of grouped efficiency findings. Display-only; measurements ignore it. */
  findingPage: number;
  /** What "well used" means for the allowance rubric: burn the paid capacity, or
   * keep room for the next task. The measurements are identical; only the
   * scoring direction of the utilization-shaped components changes. */
  policy: "capture" | "headroom";
};
/** Antigravity is a peer of Claude and Codex: the token panels, ccusage's cost rates, and an
 * allowance card graded from its own five-hour and weekly quota history. */
type Provider = "anthropic" | "codex" | "antigravity";
const insightProviders: Provider[] = ["anthropic", "codex", "antigravity"];
const allowanceLabels: Record<Provider, string> = { anthropic: "Claude", codex: "Codex", antigravity: "Antigravity" };
type InsightSession = Session & {
  provider: Provider;
  /** Session total under the current cache scope — what the volume panel reports. */
  processed: number;
  /** Session total always including cache reads — what the ratio math needs. */
  raw: number;
  family: string;
  dominantModel: string;
  date: string | null;
  project: string;
  day: string | null;
  outlier: boolean;
  outlierReasons: string[];
};

export type Profile = { id: string; rubricVersion: string; policy: "capture" | "headroom"; score: number | null; band: "on-target" | "drifting" | "off-target" | null; confidence: "high" | "medium" | "low" | "insufficient"; components: Array<{id:string;label:string;weight:number;value:number|null;normalized:number|null;evidence:Record<string,number|string>;unavailableReason?:string}>; previousPeriod:{score:number|null;delta:number|null}; withoutOutliers:{score:number|null;delta:number|null}; explanation:string; links:Array<{label:string;href:string}> };

export type EfficiencyFinding = Omit<FindingGroup, "findings"> & FindingDetail;

export const efficiencyRules = [
  { id: "split-session", label: "High cache reads", severity: "notice" as const,
    question: "Did the task still need the earlier context?",
    basis: "The session reached the top quarter by token count. Cache reads per output token reached twice the group median or more." },
  { id: "model-switch", label: "Multiple model families", severity: "notice" as const,
    question: "Which part of the task did each model handle?",
    basis: "The session reached the top quarter by token count. At least two families each used 20% or more of the tokens." },
  { id: "cold-cache", label: "Cache writes ≥ reads", severity: "notice" as const,
    question: "Could a later request reuse the same input?",
    basis: "The session had at least 50K tokens. It recorded at least one cache write. Writes equaled or exceeded reads." },
];

// Exactly one provider mapper exists; see src/provider.ts. Warp has a separate credit ledger and
// does not enter ccusage-derived efficiency comparisons, so it is explicitly excluded here.
function provider(agent: string): Provider | null {
  const mapped = providerFromAgent(agent);
  return mapped === "warp" ? null : mapped;
}
function modelTokens(model: Session["modelBreakdowns"][number]) {
  return model.inputTokens + model.outputTokens + model.cacheReadTokens + model.cacheCreationTokens;
}
function total(row: Session, cache: AnalysisScope["cache"]) {
  return row.inputTokens + row.outputTokens + row.cacheCreationTokens + (cache === "include" ? row.cacheReadTokens : 0);
}
function quantile(values: number[], fraction: number) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(fraction * sorted.length)))];
}
function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length ? (sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2) : 0;
}
function ratio(numerator: number, denominator: number) {
  return denominator > 0 ? numerator / denominator : null;
}
function projectOf(row: Session) {
  const tag = row.pathTags[0];
  return repositoryPath(comparisonDirectory(row.cwd)).split("/").at(-1) || (tag && !/[/\\]/.test(tag) ? tag : "unknown");
}
function compactTokens(value: number) {
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `${Math.round(value / 1e3)}K`;
  return String(value);
}

export type OutlierRowInput = { sessionId: string; provider: string; family: string; cacheReadTokens: number; processed: number; outputTokens: number };

export function outlierFlags<T extends OutlierRowInput>(rows: T[]) {
  const flagged = new Map<string, string[]>();
  const cohorts = new Map<string, T[]>();
  for (const row of rows) {
    const key = `${row.provider}\0${row.family}\0${row.cacheReadTokens > 0 ? "cache" : "direct"}`;
    if (!cohorts.has(key)) cohorts.set(key, []);
    cohorts.get(key)!.push(row);
  }
  let evaluated = 0;
  let skipped = 0;
  for (const cohort of cohorts.values()) {
    // Below n=8 a modified z-score is noise, so report "cohort too small" rather than "no outliers".
    if (cohort.length < 8) { skipped += 1; continue; }
    evaluated += 1;
    for (const [field, label] of [["processed", "long-context"], ["cacheReadTokens", "cache-heavy"], ["outputTokens", "output-heavy"]] as const) {
      const values = cohort.map((row) => Math.log1p(row[field]));
      const center = median(values);
      const mad = median(values.map((value) => Math.abs(value - center)));
      // Zero-variance guard: flagging every non-median row would be worse than flagging none.
      if (mad === 0) continue;
      cohort.forEach((row, index) => {
        if (Math.abs((0.6745 * (values[index] - center)) / mad) > 3.5) flagged.set(row.sessionId, [...(flagged.get(row.sessionId) ?? []), label]);
      });
    }
  }
  return { flagged, evaluated, skipped };
}

export function resolveScope(input: URLSearchParams): AnalysisScope {
  const requestedRange = input.get("range");
  const range = Number(requestedRange ?? 30);
  const requestedFrom = input.get("from");
  const requestedTo = input.get("to");
  const validBounds =
    (!requestedFrom || validDateKey(requestedFrom)) &&
    (!requestedTo || validDateKey(requestedTo)) &&
    (!requestedFrom || !requestedTo || requestedFrom <= requestedTo);
  const requestedProviders = resolveProviders(input.get("providers"));
  const providers = requestedProviders.filter((provider): provider is Provider => insightProviders.includes(provider as Provider));
  const requestedOutliers = input.get("outliers");
  const requestedFinding = input.get("finding");
  const finding = efficiencyRules.find(rule => rule.id === requestedFinding)?.id ?? "all";
  const retired = requestedFinding && requestedFinding !== "all" && finding === "all";
  return {
    rangeDays: requestedRange === "all" ? null : Math.max(1, Math.min(120, Number.isFinite(range) ? Math.floor(range) : 30)),
    fromDate: validBounds && requestedFrom ? requestedFrom : null,
    toDate: validBounds && requestedTo ? requestedTo : null,
    providers,
    ...(requestedProviders.length > 0 && providers.length === 0 ? { providersExcluded: true as const } : {}),
    modelFamilies: resolveModelFamilies(input.get("modelFamilies")),
    pathTag: input.get("pathTag") || "all",
    cache: input.get("cache") === "exclude" ? "exclude" : "include",
    outliers: requestedOutliers === "typical" || requestedOutliers === "only" ? requestedOutliers : "all",
    finding,
    effort: resolveEffortFacet(input.get("effort")),
    findingPage: retired ? 1 : Math.max(1, Math.floor(Number(input.get("findingPage")) || 1)),
    policy: input.get("policy") === "headroom" ? "headroom" : "capture",
  };
}

function allowance(data: DashboardData, providerId: Provider, sessionCount: number, policy: AnalysisScope["policy"]): Profile {
  const series = (data.quotas.history?.series ?? []).filter((point) => point.provider === providerId);
  const weekly = series.filter((point) => point.window === "weekly");
  const fiveHour = series.filter((point) => point.window === "fiveHour");
  const reaches = data.quotas.history?.windows.find((window) => window.provider === providerId && window.window === "fiveHour")?.reachedCount ?? 0;
  const confidence: Profile["confidence"] = weekly.length >= 2 ? (providerId === "codex" ? "low" : "medium") : "insufficient";
  const recentWeekly = weekly.at(-1)?.usedPercent ?? null;
  // The measurement is one number — weekly used% — but what counts as good is a
  // policy. Capture targets ~90% used (paid capacity should not expire unused);
  // headroom targets ≤50% used (the next task should never find the tank empty).
  const utilization =
    recentWeekly === null
      ? null
      : policy === "capture"
        ? Math.max(0, 100 - Math.abs(90 - recentWeekly) * 2)
        : recentWeekly <= 50
          ? 100
          : Math.max(0, 100 - (recentWeekly - 50) * 2);
  const noStops = weekly.length ? Math.max(0, 100 - reaches * 20) : null;
  const pace = fiveHour.length >= 2 ? Math.max(0, 100 - Math.max(...fiveHour.map((point) => point.usedPercent)) + 60) : null;
  const components: Profile["components"] = [
    { id:"weekly-utilization", label: policy === "capture" ? "Weekly allowance utilization" : "Weekly headroom preserved", weight:40, value:recentWeekly, normalized:utilization, evidence:{points:weekly.length, usedPercent:recentWeekly ?? "N/A"}, unavailableReason: weekly.length ? undefined : "No weekly quota series" },
    { id:"hard-stops", label:"Absence of five-hour hard stops", weight:25, value:reaches, normalized:noStops, evidence:{reaches}, unavailableReason: weekly.length ? undefined : "No quota series" },
    { id:"pacing", label:"Pacing across five-hour windows", weight:20, value:fiveHour.length ? Math.max(...fiveHour.map((point) => point.usedPercent)) : null, normalized:pace, evidence:{points:fiveHour.length}, unavailableReason: fiveHour.length < 2 ? "Insufficient five-hour observations" : undefined },
    { id:"headroom", label:"Usable allowance before reset", weight:15, value:recentWeekly === null ? null : 100 - recentWeekly, normalized:recentWeekly === null ? null : recentWeekly <= 95 ? 100 : 0, evidence:{sessions:sessionCount}, unavailableReason: recentWeekly === null ? "No weekly quota series" : undefined },
  ];
  const available = components.filter((component) => component.normalized !== null);
  const score = confidence === "insufficient" ? null : Math.round(available.reduce((sum, component) => sum + component.weight * (component.normalized ?? 0), 0) / available.reduce((sum, component) => sum + component.weight, 0));
  const policyLabel = policy === "capture" ? "maximize capture" : "preserve headroom";
  return { id:`allowance-capture-${providerId}`, rubricVersion:`allowance-capture@2:${policy}`, policy, score, band: score === null ? null : score >= 80 ? "on-target" : score >= 60 ? "drifting" : "off-target", confidence, components, previousPeriod:{score:null,delta:null}, withoutOutliers:{score,delta:0}, explanation: score === null ? "Allowance Capture needs locally observed quota percentage history before it can be graded." : `${allowanceLabels[providerId]} is scored separately from its own locally observed quota history, under the "${policyLabel}" target policy.`, links:[{label:"Quota provenance",href:"?view=sources&topic=allowance"}] };
}

function insightDate(row: Session, timeZone: string) {
  const activity = dateKeyInTimeZone(row.metadata?.lastActivity, timeZone);
  if (validDateKey(activity)) return activity;
  const period = row.period.match(/^(\d{4})[/-](\d{2})[/-](\d{2})/)?.slice(1).join("-");
  return validDateKey(period) ? period : null;
}

function summarizeGroup(rows: InsightSession[]) {
  const sum = rows.reduce(
    (totals, row) => ({
      processed: totals.processed + row.processed,
      raw: totals.raw + row.raw,
      input: totals.input + row.inputTokens,
      output: totals.output + row.outputTokens,
      cacheRead: totals.cacheRead + row.cacheReadTokens,
      cacheCreation: totals.cacheCreation + row.cacheCreationTokens,
      cost: totals.cost + row.totalCost,
    }),
    { processed: 0, raw: 0, input: 0, output: 0, cacheRead: 0, cacheCreation: 0, cost: 0 },
  );
  const withWrites = rows.filter((row) => row.cacheCreationTokens > 0);
  return {
    ...sum,
    sessions: rows.length,
    medianSession: Math.round(median(rows.map((row) => row.processed))),
    p90Session: Math.round(quantile(rows.map((row) => row.processed), 0.9)),
    largestSession: rows.length ? Math.max(...rows.map((row) => row.processed)) : 0,
    outputShare: ratio(sum.output, sum.processed),
    /** Context tokens re-read per output token produced. */
    contextCarry: ratio(sum.cacheRead, sum.output),
    /** Share of non-output input served from cache rather than sent fresh. */
    cacheHitRate: ratio(sum.cacheRead, sum.cacheRead + sum.input + sum.cacheCreation),
    /** Ratio of recorded token counts across the scope. */
    amplification: ratio(sum.cacheRead, sum.cacheCreation),
    cacheWritesReported: withWrites.length > 0,
    medianCacheWrites: withWrites.length ? Math.round(median(withWrites.map(row => row.cacheCreationTokens))) : null,
    largestCacheWrites: withWrites.length ? Math.max(...withWrites.map(row => row.cacheCreationTokens)) : null,
  };
}

// Use the original session, before display filters remove model-level cache counts.
// A partial breakdown cannot establish which vendor supplied all cache traffic.
function geminiCacheOnly(row: InsightSession) {
  let reads = 0;
  let writes = 0;
  for (const model of row.modelBreakdowns) {
    if (!model.cacheReadTokens && !model.cacheCreationTokens) continue;
    if (!isGeminiModel(model.modelName)) return false;
    reads += model.cacheReadTokens;
    writes += model.cacheCreationTokens;
  }
  return writes > 0 && reads === row.cacheReadTokens && writes === row.cacheCreationTokens;
}

function buildFindings(rows: InsightSession[]): EfficiencyFinding[] {
  const findings: EfficiencyFinding[] = [];
  const cohorts = new Map<string, InsightSession[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.provider, row.family]);
    if (!cohorts.has(key)) cohorts.set(key, []);
    cohorts.get(key)!.push(row);
  }
  for (const cohort of cohorts.values()) {
    if (cohort.length < 5) continue;
    const upperQuartile = quantile(cohort.map(row => row.raw), 0.75);
    const ratios = cohort.filter(row => row.outputTokens > 0).map(row => row.cacheReadTokens / row.outputTokens);
    const typical = median(ratios);
    for (const row of cohort) {
      const shared = {
        sessionId: row.sessionId, provider: row.provider, agent: row.agent,
        date: row.date, reportingDay: row.day, project: row.project,
        model: row.dominantModel, cost: row.totalCost, processed: row.processed, severity: "notice" as const,
        tokens: {
          inputTokens: row.inputTokens, outputTokens: row.outputTokens,
          cacheReadTokens: row.cacheReadTokens, cacheCreationTokens: row.cacheCreationTokens,
        },
      };
      const reads = row.cacheReadTokens;
      const writes = row.cacheCreationTokens;
      if (writes > 0 && writes >= reads && row.raw >= 50_000) {
        findings.push({ ...shared, ruleId: "cold-cache",
          geminiCacheOnly: row.provider === "antigravity" && geminiCacheOnly(row),
          headline: writes === reads
            ? "Cache writes equaled reads. Check which instructions stayed the same. Reuse in other sessions is unknown."
            : "Cache writes exceeded reads. Check which instructions stayed the same. Reuse in other sessions is unknown.",
          metrics: [{ label: "Cache writes", value: compactTokens(writes) }, { label: "Cache reads", value: compactTokens(reads) }],
        });
      }
      if (row.raw < upperQuartile || !row.raw) continue;
      const carry = ratio(reads, row.outputTokens);
      if (ratios.length >= 5 && typical > 0 && carry !== null && carry >= 2 * typical) {
        findings.push({ ...shared, ruleId: "split-session",
          cacheReadComparison: { perOutput: carry, groupMedian: typical },
          headline: `${carry.toLocaleString("en", { maximumSignificantDigits: 3 })} cached tokens per output token. The group median was ${typical.toLocaleString("en", { maximumSignificantDigits: 3 })}. If the task changed, consider a short handoff.`,
          metrics: [
            { label: "Cache reads", value: compactTokens(reads) },
            { label: "Output", value: compactTokens(row.outputTokens) },
            { label: "Output share including cache", value: `${(100 * row.outputTokens / row.raw).toFixed(2)}%` },
          ],
        });
      }
      const tokens = new Map<string, number>();
      for (const model of row.modelBreakdowns) {
        const family = familyOf(model.modelName);
        if (family !== "unknown") tokens.set(family, (tokens.get(family) ?? 0) + modelTokens(model));
      }
      const major = [...tokens].filter(([, count]) => count >= row.raw * 0.2);
      if (major.length >= 2) {
        findings.push({ ...shared, ruleId: "model-switch",
          headline: "At least two model families each used 20% or more of the tokens. Check what each contributed. The order is unknown.",
          metrics: major.map(([label, count]) => ({ label, value: `${Math.round(100 * count / row.raw)}%` })),
        });
      }
    }
  }
  return findings;
}

export type EfficiencyFindingGroup = FindingGroup;

/** One entry per flagged session, its findings inside it. The list reads as
 * "sessions to learn from" rather than N near-duplicate cards for one thread. */
export function groupFindings(findings: EfficiencyFinding[]): EfficiencyFindingGroup[] {
  const groups = new Map<string, EfficiencyFindingGroup>();
  for (const finding of findings) {
    const group = groups.get(finding.sessionId) ?? {
      sessionId: finding.sessionId,
      provider: finding.provider,
      agent: finding.agent,
      date: finding.date,
      reportingDay: finding.reportingDay,
      project: finding.project,
      model: finding.model,
      cost: finding.cost,
      processed: finding.processed,
      tokens: finding.tokens,
      findings: [],
    };
    const { ruleId, severity, headline, metrics, cacheReadComparison, geminiCacheOnly } = finding;
    group.findings.push({ ruleId, severity, headline, metrics, cacheReadComparison, geminiCacheOnly });
    groups.set(finding.sessionId, group);
  }
  return [...groups.values()].sort((a, b) => (b.date ? Date.parse(b.date) : 0) - (a.date ? Date.parse(a.date) : 0) || a.sessionId.localeCompare(b.sessionId));
}

/** The one mapper from a dashboard session to the row shape the efficiency rules measure. */
function toInsightSession(row: Session, itemProvider: Provider, timeZone: string, cache: AnalysisScope["cache"]): InsightSession {
  const dominantModel = [...row.modelBreakdowns].sort((a, b) => modelTokens(b) - modelTokens(a))[0]?.modelName ?? "unknown";
  const lastActivity = String(row.metadata?.lastActivity ?? "");
  return {
    ...row,
    provider: itemProvider,
    processed: total(row, cache),
    raw: total(row, "include"),
    dominantModel,
    family: familyOf(dominantModel),
    date: Number.isFinite(Date.parse(lastActivity)) ? lastActivity : null,
    day: insightDate(row, timeZone),
    project: projectOf(row),
    outlier: false,
    outlierReasons: [] as string[],
  };
}

/** Count each session once, independently of the rule filter and pagination. */
export function flaggedSessionIds(sessions: Session[], timeZone: string, cache: AnalysisScope["cache"] = "include") {
  const rows = sessions
    .map((row) => {
      const itemProvider = provider(row.agent);
      return itemProvider ? toInsightSession(row, itemProvider, timeZone, cache) : null;
    })
    .filter(Boolean) as InsightSession[];
  return new Set(buildFindings(rows).map((finding) => finding.sessionId));
}

/** The Agent filter's provider and model grains are unioned; see `matchesAgentScope`. */
function matchesAgentScope(row: Session, itemProvider: Provider, scope: AnalysisScope) {
  if (scope.providers.length === 0 && scope.modelFamilies.length === 0) return !scope.providersExcluded;
  if (scope.providers.includes(itemProvider)) return true;
  return row.modelBreakdowns.some((model) => scope.modelFamilies.includes(familyToken(row.agent, familyOf(model.modelName))));
}

function scopeInsights(data: DashboardData, scope: AnalysisScope) {
  // Allowance cards are a whole-corpus overview. Session, Agent, path, cache, finding, effort,
  // outlier, and time controls scope the analysis below this row, but never its membership or
  // evidence counts.
  const overviewSessionCounts = new Map<Provider, number>();
  for (const row of data.sessions) {
    const itemProvider = provider(row.agent);
    if (itemProvider) overviewSessionCounts.set(itemProvider, (overviewSessionCounts.get(itemProvider) ?? 0) + 1);
  }
  const overviewProviderIds = new Set<Provider>(overviewSessionCounts.keys());
  for (const quotaProvider of data.quotas.usage?.providers ?? []) {
    if (insightProviders.includes(quotaProvider.provider as Provider)) overviewProviderIds.add(quotaProvider.provider as Provider);
  }
  for (const point of data.quotas.history?.series ?? []) overviewProviderIds.add(point.provider);
  for (const window of data.quotas.history?.windows ?? []) overviewProviderIds.add(window.provider);
  const overviewProviders = insightProviders.filter((id) => overviewProviderIds.has(id));

  const timeZone = data.timeZone || systemTimeZone();
  const today = dateKeyInTimeZone(new Date(), timeZone);
  const rangeStart = scope.rangeDays === null || !today ? null : shiftDateKey(today, -(scope.rangeDays - 1));
  const effortSessions = sessionsMatchingEffortFacet(data, scope);
  const seen = new Set<string>();
  const base: InsightSession[] = data.sessions
    .filter((row) => {
      const itemProvider = provider(row.agent);
      if (seen.has(row.sessionId)) return false;
      seen.add(row.sessionId);
      const date = insightDate(row, timeZone);
      return itemProvider
        // A missing index cannot establish a match for a requested effort, even "unknown".
        && (scope.effort === "all" || effortSessions?.has(row.sessionId))
        && matchesAgentScope(row, itemProvider, scope)
        && (scope.fromDate ? date !== null && date >= scope.fromDate : rangeStart === null || date === null || date >= rangeStart)
        && (!scope.toDate || (date !== null && date <= scope.toDate))
        && (scope.pathTag === "all" || row.pathTags.includes(scope.pathTag));
    })
    .map((row) => toInsightSession(row, provider(row.agent)!, timeZone, scope.cache));

  const { flagged, evaluated, skipped } = outlierFlags(base);
  const marked = base.map((row) => ({ ...row, outlier: flagged.has(row.sessionId), outlierReasons: flagged.get(row.sessionId) ?? [] }));
  const profiles = overviewProviders.map(id => allowance(data, id, overviewSessionCounts.get(id) ?? 0, scope.policy));
  const outliers = marked.filter(row => row.outlier);
  const allTokens = marked.reduce((sum, row) => sum + row.processed, 0);
  const tokenShare = allTokens ? outliers.reduce((sum, row) => sum + row.processed, 0) / allTokens : 0;
  return { marked, profiles, outliers, evaluated, skipped, tokenShare };
}

/** Background collection needs only allowance profiles and outlier volume. */
export function adviceEvidence(data: DashboardData) {
  const { profiles, outliers, tokenShare } = scopeInsights(data, resolveScope(new URLSearchParams()));
  return { profiles, outliers: { count: outliers.length, tokenShare } };
}

export function buildInsights(data: DashboardData, scope: AnalysisScope) {
  const { marked, profiles, outliers, evaluated, skipped, tokenShare } = scopeInsights(data, scope);
  const sessions = marked.filter((row) => scope.outliers === "all" || (scope.outliers === "only" ? row.outlier : !row.outlier));
  // Provider rows follow what actually survived the Agent filter, so a model-only selection still
  // reports the provider that model belongs to rather than both.
  const present = new Set(sessions.map((row) => row.provider));
  const providers = insightProviders.filter((id) => present.has(id));

  const overall = summarizeGroup(sessions);
  const perProvider = providers.map((id) => ({ provider: id, ...summarizeGroup(sessions.filter((row) => row.provider === id)) }));
  const models = [...new Set(sessions.flatMap((row) => row.modelBreakdowns.map((model) => model.modelName)))]
    .map((model) => {
      const appearsIn = sessions.filter((row) => row.modelBreakdowns.some((entry) => entry.modelName === model));
      const dominantIn = sessions.filter((row) => row.dominantModel === model);
      const sums = appearsIn
        .flatMap((row) => row.modelBreakdowns.filter((entry) => entry.modelName === model))
        .reduce((totals, entry) => ({
          processed: totals.processed + entry.inputTokens + entry.outputTokens + entry.cacheCreationTokens + (scope.cache === "include" ? entry.cacheReadTokens : 0),
          input: totals.input + entry.inputTokens,
          output: totals.output + entry.outputTokens,
          cacheRead: totals.cacheRead + entry.cacheReadTokens,
          cacheCreation: totals.cacheCreation + entry.cacheCreationTokens,
          cost: totals.cost + entry.cost,
        }), { processed: 0, input: 0, output: 0, cacheRead: 0, cacheCreation: 0, cost: 0 });
      return {
        model,
        family: familyOf(model),
        provider: appearsIn[0]?.provider ?? "anthropic",
        sessions: appearsIn.length,
        dominantIn: dominantIn.length,
        ...sums,
        ratePerMillion: sums.cost > 0 ? ratio(sums.cost * 1e6, sums.input + sums.output + sums.cacheRead + sums.cacheCreation) : null,
        priced: !data.unpricedModels.includes(model),
        outputShare: ratio(sums.output, sums.processed),
        contextCarry: ratio(sums.cacheRead, sums.output),
        cacheHitRate: ratio(sums.cacheRead, sums.cacheRead + sums.input + sums.cacheCreation),
        medianSession: Math.round(median(dominantIn.map((row) => row.processed))),
        outliers: dominantIn.filter((row) => row.outlier).length,
      };
    })
    .sort((a, b) => b.processed - a.processed);

  const findings = buildFindings(sessions);
  const shown = scope.finding === "all" ? findings : findings.filter((finding) => finding.ruleId === scope.finding);
  const flaggedSessions = new Set(findings.map((finding) => finding.sessionId));
  const { digest, events, effortAvailable, indexKey } = buildEffortEvidence(data, {
    basis: "sessions",
    rangeDays: scope.rangeDays,
    fromDate: scope.fromDate,
    toDate: scope.toDate,
    providers: scope.providers,
    modelFamilies: scope.modelFamilies,
    pathTag: scope.pathTag,
    project: null,
    model: null,
    effort: "all",
    outliers: "all",
  });
  const effortLevels = digest.efforts;
  // Observed combos only. A synthetic family × effort pairing nobody has recorded must not be
  // offered as a filter option.
  const effortCombos = digest.combos.map(([familyIndex, effortIndex, kind]) => ({
    family: digest.families[familyIndex],
    effort: digest.efforts[effortIndex],
    kind,
  }));

  return {
    scope,
    profiles,
    volume: {
      ...overall,
      cacheCreationAvailable: data.models.some((model) => model.cacheCreationTokens > 0),
      providers: perProvider,
      models: models.slice(0, 12),
    },
    cacheComposition: {
      directInput: overall.input,
      cacheRead: overall.cacheRead,
      cacheCreation: overall.cacheCreation,
      output: overall.output,
      cacheHitRate: overall.cacheHitRate,
      amplification: overall.amplification,
      providers: perProvider.map(({ provider: id, input, cacheRead, cacheCreation, output, cacheHitRate, amplification, cacheWritesReported, medianCacheWrites, largestCacheWrites }) => ({ provider: id, directInput: input, cacheRead, cacheCreation, output, cacheHitRate, amplification, cacheWritesReported, medianCacheWrites, largestCacheWrites })),
    },
    outliers: {
      count: outliers.length,
      sessionShare: marked.length ? outliers.length / marked.length : 0,
      tokenShare,
      cohortsEvaluated: evaluated,
      cohortsSkipped: skipped,
      sessions: outliers
        .map((row) => {
          // Compare against the same cohort the detector used, cache mode included, so the
          // displayed multiple is the basis of the flag rather than a looser lookalike.
          const cohortMedian = median(marked.filter((other) => other.provider === row.provider && other.family === row.family && other.cacheReadTokens > 0 === row.cacheReadTokens > 0).map((other) => other.processed));
          return { sessionId: row.sessionId, provider: row.provider, agent: row.agent, date: row.date, project: row.project, model: row.dominantModel, family: row.family, reasons: row.outlierReasons, processed: row.processed, input: row.inputTokens, output: row.outputTokens, cacheRead: row.cacheReadTokens, cacheCreation: row.cacheCreationTokens, cost: row.totalCost > 0 && !hasUnpricedModel(row, data.unpricedModels) ? row.totalCost : null, cohortMedian: Math.round(cohortMedian), timesCohortMedian: ratio(row.processed, cohortMedian) };
        })
        .sort((a, b) => b.processed - a.processed),
    },
    efficiency: (() => {
      const groups = groupFindings(shown);
      const groupPageSize = 12;
      const groupPages = Math.max(1, Math.ceil(groups.length / groupPageSize));
      const groupPage = Math.min(scope.findingPage, groupPages);
      return {
        recurring: efficiencyPatterns(sessions, data, events),
        rules: efficiencyRules.map((rule) => {
          const matches = findings.filter((finding) => finding.ruleId === rule.id);
          return { ...rule, count: matches.length };
        }),
        groups: groups.slice((groupPage - 1) * groupPageSize, groupPage * groupPageSize),
        groupPage,
        groupPages,
        groupPageSize,
        totals: { findings: findings.length, flaggedSessions: flaggedSessions.size, sessionShare: ratio(flaggedSessions.size, sessions.length) },
      };
    })(),
    facets: {
      modelFamilies: [...new Set(marked.map((row) => row.family))].sort(),
      sessionsInScope: marked.length,
      sessionsShown: sessions.length,
      outlierCount: outliers.length,
      effortAvailable,
      indexKey,
      effortLevels,
      effortCombos,
    },
  };
}
