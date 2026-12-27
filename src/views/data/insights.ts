import { useEffect, useMemo, useReducer, useState } from "react";
import type { DashboardData, FindingDetail, FindingGroup, PatternReport } from "../../types";
import { comparisonPricingKey } from "../../token-types";
import type { DateRange } from "../../time-range";

export type Provider = "anthropic" | "codex" | "antigravity";
export type AllowancePolicy = "capture" | "headroom";
export type ProfileCard = {
  id: string;
  policy: AllowancePolicy;
  score: number | null;
  band: "on-target" | "drifting" | "off-target" | null;
  confidence: string;
  explanation: string;
  rubricVersion: string;
  components: Array<{ id: string; label: string; weight: number; value: number | null; normalized: number | null; unavailableReason?: string }>;
};
export type GroupSummary = {
  processed: number; raw: number; input: number; output: number; cacheRead: number; cacheCreation: number; cost: number;
  sessions: number; medianSession: number; p90Session: number; largestSession: number;
  outputShare: number | null; contextCarry: number | null; cacheHitRate: number | null; amplification: number | null;
  cacheWritesReported: boolean; medianCacheWrites: number | null; largestCacheWrites: number | null;
};
export type ModelRow = {
  model: string; family: string; provider: Provider; sessions: number; dominantIn: number;
  processed: number; input: number; output: number; cacheRead: number; cacheCreation: number; cost: number;
  ratePerMillion: number | null; priced: boolean; outputShare: number | null; contextCarry: number | null;
  cacheHitRate: number | null; medianSession: number; outliers: number;
};
export type OutlierRow = {
  sessionId: string; provider: Provider; agent: string; date: string | null; project: string; model: string; family: string;
  reasons: string[]; processed: number; input: number; output: number; cacheRead: number; cacheCreation: number;
  cost: number | null; cohortMedian: number; timesCohortMedian: number | null;
};
export type { FindingGroup } from "../../types";
export type RuleSummary = { id: string; label: string; severity: FindingDetail["severity"]; question: string; basis: string; count: number };
export type Insights = {
  profiles: ProfileCard[];
  volume: GroupSummary & { cacheCreationAvailable: boolean; providers: Array<GroupSummary & { provider: Provider }>; models: ModelRow[] };
  cacheComposition: {
    directInput: number; cacheRead: number; cacheCreation: number; output: number; cacheHitRate: number | null; amplification: number | null;
    providers: Array<{ provider: Provider; directInput: number; cacheRead: number; cacheCreation: number; output: number; cacheHitRate: number | null; amplification: number | null; cacheWritesReported: boolean; medianCacheWrites: number | null; largestCacheWrites: number | null }>;
  };
  outliers: { count: number; sessionShare: number; tokenShare: number; cohortsEvaluated: number; cohortsSkipped: number; sessions: OutlierRow[] };
  efficiency: { recurring: PatternReport; rules: RuleSummary[]; groups: FindingGroup[]; groupPage: number; groupPages: number; groupPageSize: number; totals: { findings: number; flaggedSessions: number; sessionShare: number | null } };
  facets: {
    modelFamilies: string[]; sessionsInScope: number; sessionsShown: number; outlierCount: number;
    effortAvailable: boolean;
    indexKey: string;
    effortLevels: string[];
    /** Observed family × effort pairs only; never a synthetic cross-product. */
    effortCombos: Array<{ family: string; effort: string; kind: "interactive" | "automated" | "synthetic" | "unknown" }>;
  };
};

/** Model family is deliberately absent: it moved into the global Agent filter, so there is one
 * control for "which agent or model" rather than two that could disagree. */
export type DataFacets = {
  outliers: "all" | "typical" | "only";
  finding: string;
  effort: string;
  /** 1-based page of grouped efficiency findings; server-paginated. */
  findingPage: number;
  /** Target policy for the allowance rubric — a preference, not a session facet. */
  policy: AllowancePolicy;
};

export const compactTokens = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
export const percent = (value: number | null, digits = 0) => (value === null ? "N/A" : `${(value * 100).toFixed(digits)}%`);
const providerLabels: Record<Provider, string> = { anthropic: "Claude", codex: "Codex", antigravity: "Antigravity" };
const providerColors: Record<Provider, string> = {
  anthropic: "var(--color-provider-anthropic)",
  codex: "var(--color-provider-openai)",
  antigravity: "var(--color-provider-antigravity)",
};
export const providerLabel = (provider: Provider) => providerLabels[provider];
export const providerColor = (provider: Provider) => providerColors[provider];
export const shortDate = (value: string | null) =>
  value ? new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "no timestamp";
/** On the panel a link's anchor names: scrolls to it once it is there, then drops the anchor, so a
 * later redraw does not scroll the reader back. */
export function anchorTarget(node: HTMLElement | null) {
  if (!node || window.location.hash !== `#${node.id}`) return;
  window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  node.scrollIntoView();
  node.focus({ preventScroll: true });
}
export { sessionHref } from "../../app/preferences";

type InsightsScope = Pick<DashboardData, "rateCard" | "unpricedModels"> & {
  days: string; dateRange: DateRange | null; providers: string[]; modelFamilies: string[]; pathTag: string; showCache: boolean;
};

/** `key` changes only when a different selection or price basis could change the comparison.
 * Paging, the review rule, the allowance policy and routine snapshot refreshes keep it mounted
 * while the next response loads. */
export function insightsRequest(scope: InsightsScope, facets: DataFacets) {
  const params = new URLSearchParams({
    range: scope.days,
    providers: scope.providers.join(","),
    modelFamilies: scope.modelFamilies.join(","),
    pathTag: scope.pathTag,
    cache: scope.showCache ? "include" : "exclude",
    outliers: facets.outliers,
    effort: facets.effort,
  });
  if (scope.dateRange) {
    params.set("from", scope.dateRange.from);
    params.set("to", scope.dateRange.to);
  }
  const key = JSON.stringify([params.toString(), comparisonPricingKey(scope.rateCard, scope.unpricedModels)]);
  params.set("finding", facets.finding);
  params.set("findingPage", String(facets.findingPage));
  params.set("policy", facets.policy);
  return { query: params.toString(), key };
}

export function useInsights(
  scope: InsightsScope & { collectedAt: string; quotasCollectedAt?: string; quotaRevision?: number; indexKey?: string },
  facets: DataFacets,
  /** False while no panel on the page reads the answer. */
  enabled = true,
) {
  const [result, setResult] = useState<{ key: string; requestedIndex?: string; facets: DataFacets; insights: Insights | null; error: string | null }>();
  // Either request can finish first. Compare the status with the actual index used by
  // insights. A newer response can also outrun a poll, so revalidate at most once per mismatch.
  const [revision, refresh] = useReducer((n: number) => n + 1, 0);
  // A failed request can retry when a new index arrives, without looping on the failed version.
  const staleIndex = Boolean(scope.indexKey && result &&
    scope.indexKey !== result.insights?.facets.indexKey && scope.indexKey !== result.requestedIndex);
  useEffect(() => {
    if (staleIndex) refresh();
  }, [staleIndex, scope.indexKey]);
  const providerKey = scope.providers.join(",");
  const familyKey = scope.modelFamilies.join(",");
  const { query, key } = useMemo(
    () => insightsRequest(scope, facets),
    // The joined keys stand in for the provider and family arrays.
    [scope.rateCard, scope.unpricedModels, scope.days, scope.dateRange, providerKey, familyKey, scope.pathTag, scope.showCache, facets.outliers, facets.finding, facets.effort, facets.findingPage, facets.policy],
  );

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    fetch(`/api/insights?${query}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("Insights are unavailable");
        return (await response.json()) as Insights;
      })
      .then(insights => { if (active) setResult({ key, requestedIndex: scope.indexKey, facets, insights, error: null }); })
      .catch(reason => {
        if (active) setResult({ key, requestedIndex: scope.indexKey, facets, insights: null, error: reason instanceof Error ? reason.message : "Insights are unavailable" });
      });
    return () => { active = false; };
  }, [enabled, key, query, revision, scope.collectedAt, scope.quotasCollectedAt, scope.quotaRevision]);

  const changingScope = staleIndex || result?.key !== key;
  // One request serves both panels. Only mark the controls whose selection changed.
  const previous = result?.facets;
  return {
    insights: result?.insights, error: changingScope ? null : result?.error, changingScope,
    updatingPolicy: previous?.policy !== facets.policy,
    updatingFindings: previous?.finding !== facets.finding || previous?.findingPage !== facets.findingPage,
  };
}
