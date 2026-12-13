import { Activity, AlertTriangle } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import type { DashboardData } from "../../types";
import { agentSelectionParams, familyTokenLabel, type AgentSelection } from "../../agent-filter";
import { useEffortAggregate, useEffortRefreshOnIndexChange } from "../../hooks/use-effort";
import { RecurringPatterns } from "./recurring";
import { EfficiencyFindings } from "./efficiency";
import { FacetBar } from "./facets";
import { type DataFacets, useInsights } from "./insights";
import { OutlierSessions } from "./outliers";
import { AllowanceProfiles } from "./profiles";
import { CacheComposition, InferenceVolume, ModelBreakdown } from "./signals";
import { EffortProvenance, ReasoningEffortAnalysis, useReasoningEffort } from "./effort";
import type { DateRange, MetricRange } from "../../time-range";

function agentSummary(providers: string[], modelFamilies: string[]) {
  if (providers.length === 0 && modelFamilies.length === 0) return "all agents";
  return [...providers, ...modelFamilies.map(familyTokenLabel)].join(" + ");
}

export function UsageIntelligence({
  data,
  days,
  dateRange,
  agent,
  pathTag,
  showCache,
  facets,
  onFacets,
  patternTarget,
  onWiden,
  onRated,
  onOpenSession,
}: {
  data: DashboardData;
  days: MetricRange;
  dateRange: DateRange | null;
  agent: AgentSelection;
  pathTag: string;
  showCache: boolean;
  facets: DataFacets;
  onFacets: (next: Partial<DataFacets>) => void;
  patternTarget: string | null;
  onWiden: () => void;
  onRated: () => void;
  onOpenSession: (sessionId: string) => void;
}) {
  const sessions = useMemo(() => new Map(data.sessions.map(s => [s.sessionId, s])), [data.sessions]);
  const { providers, modelFamilies } = useMemo(() => agentSelectionParams(agent), [agent]);
  const effort = useReasoningEffort({
    days,
    dateRange,
    providers,
    modelFamilies,
    agentSummary: agentSummary(providers, modelFamilies),
    pathTag,
    facets,
  });
  const { insights, error, changingScope, updatingPolicy, updatingFindings } = useInsights(
    { days, dateRange, providers, modelFamilies, pathTag, showCache, collectedAt: data.collectedAt,
      rateCard: data.rateCard, unpricedModels: data.unpricedModels,
      quotasCollectedAt: data.quotas.collectedAt, quotaRevision: data.quotaRevision,
      indexKey: effort.status ? `${effort.status.indexVersion}-${effort.status.phase}` : undefined },
    facets,
  );
  const focused = useRef<string | null>(null);
  useEffect(() => {
    if (!patternTarget) {
      focused.current = null;
      return;
    }
    if (changingScope || !insights || focused.current === patternTarget) return;
    const target = document.getElementById(`pattern-${patternTarget}`) ?? document.getElementById("patterns");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "center" });
    focused.current = patternTarget;
  }, [changingScope, insights, patternTarget]);
  // Only projects with effort evidence in the current scope, ordered by in-scope volume so the
  // projects worth comparing are first. The dashboard's project list is all-time and ignores the
  // range, agent, and path-tag filters, so most of its entries would open an empty board.
  // The evidence rows are keyed by each observation's own working directory, but the board filters
  // by the session's, so a session that moved into a subdirectory adds a key the board can never
  // match; intersecting with the session-keyed project list drops it. Labels are disambiguated:
  // two working directories can share a last path segment.
  const projectOptions = useMemo(() => {
    const sessionProjects = new Set(data.projects.map((project) => project.name));
    const ranked = (effort.projectRows ?? [])
      .filter((row) => sessionProjects.has(row.key) && row.summary.observedObservations + row.summary.unknownObservations > 0)
      .sort((a, b) => b.summary.eligibleTokens - a.summary.eligibleTokens)
      .map((row) => row.key);
    // A selection that falls out of scope stays listed, so the picker never misstates the board.
    if (effort.project !== "all" && !ranked.includes(effort.project)) ranked.push(effort.project);
    const shortOf = (id: string) => id.split("/").filter(Boolean).at(-1) ?? id;
    const counts = new Map<string, number>();
    for (const id of ranked) counts.set(shortOf(id), (counts.get(shortOf(id)) ?? 0) + 1);
    return ranked.map((id) => {
      const parts = id.split("/").filter(Boolean);
      const short = shortOf(id);
      return {
        id,
        label: (counts.get(short) ?? 0) > 1 ? parts.slice(-2).join("/") : short,
      };
    });
  }, [data.projects, effort.projectRows, effort.project]);
  const modelEffort = useEffortAggregate("model", {});
  useEffortRefreshOnIndexChange(effort.status?.indexVersion, [modelEffort.load]);

  if (error) {
    return (
      <section className="panel intelligence-empty">
        <AlertTriangle />
        <p>{error}</p>
      </section>
    );
  }
  if (!insights) {
    return (
      <section className="panel intelligence-empty">
        <Activity className="spin" />
        <p>Deriving local usage evidence…</p>
      </section>
    );
  }

  // A second tab can disable indexing before this tab's status poll succeeds.
  // Never expose retained analysis while either response reports a disabled index.
  const disabled = !insights.facets.effortAvailable || effort.status?.enabled === false;
  const effortUnavailable = facets.effort !== "all" && disabled;
  return (
    <>
      <section className="intelligence-heading">
        <span className="overline">USAGE INTELLIGENCE · LOCAL-FIRST · EXPERIMENTAL</span>
        <h2>How you used your models</h2>
        <p>
          Explore local usage counts, account readings and any ratings you recorded. The comparisons
          use these measurements without inspecting prompts, files or command text.
        </p>
      </section>
      <AllowanceProfiles
        updating={updatingPolicy}
        profiles={insights.profiles}
        modelEffort={disabled ? null : modelEffort.data}
        effortStatus={disabled && effort.status ? { ...effort.status, enabled: false } : effort.status}
        policy={facets.policy}
        onPolicyChange={(policy) => onFacets({ policy })}
      />
      <FacetBar
        effortDisabled={disabled}
        changingScope={changingScope}
        facets={facets}
        onChange={onFacets}
        insights={insights}
        agentSummary={agentSummary(providers, modelFamilies)}
        days={days}
        dateRange={dateRange}
        pathTag={pathTag}
        showCache={showCache}
      />
      {changingScope ? <p role="status">Updating results for these filters…</p> : effortUnavailable ? (
        <p role="status" id="patterns" tabIndex={-1}>
          Effort indexing is off. We can’t match sessions to the selected effort.{" "}
          <button type="button" className="text-link" onClick={() => onFacets({ effort: "all", findingPage: 1 })}>
            Clear effort filter
          </button>
        </p>
      ) : (
        <>
          <RecurringPatterns range={dateRange} preset={days} indexKey={insights.facets.indexKey} filtered={facets.effort !== "all" || facets.outliers !== "all"}
            report={insights.efficiency.recurring} data={data} sessions={sessions} target={patternTarget}
            onWiden={["1", "3", "7", "14"].includes(days) ? onWiden : undefined}
            onRated={() => { onRated(); void effort.board.load(); }} onOpenSession={onOpenSession} />
          <EfficiencyFindings
            sessions={sessions}
            updating={updatingFindings}
            insights={insights}
            facets={facets}
            onChange={onFacets}
            onOpenSession={onOpenSession}
            effortBySession={disabled ? new Map() : effort.decoded}
            aside={disabled ? <p className="effort-empty" id="effort-analysis" tabIndex={-1}>Effort indexing is off.</p> :
              <ReasoningEffortAnalysis effort={effort} projects={projectOptions} />}
          />
          <section className="measure-grid">
            <InferenceVolume insights={insights} />
            <CacheComposition insights={insights} />
            <ModelBreakdown insights={insights} />
          </section>
          <OutlierSessions insights={insights} onOpenSession={onOpenSession} />
        </>
      )}
      {!changingScope && (!insights.facets.effortAvailable && effort.status?.enabled
        ? <p role="status" className="effort-empty">Indexing is off. Waiting for the latest privacy settings.</p>
        : <EffortProvenance effort={effort} />)}
    </>
  );
}
