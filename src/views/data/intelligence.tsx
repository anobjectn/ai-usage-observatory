import { Activity, AlertTriangle } from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, type ReactNode } from "react";
import type { DashboardData } from "../../types";
import { familyTokenLabel } from "../../agent-filter";
import type { OpenTopic } from "../../app/preferences";
import { useEffortAggregate, useEffortRefreshOnIndexChange } from "../../hooks/use-effort";
import { repositoryGroup } from "../../project-grouping";
import { metricRangeLabel, type DateRange, type MetricRange } from "../../time-range";
import { AgentEffort, noWarpEffort } from "./agent-effort";
import { EfficiencyFindings } from "./efficiency";
import { ReasoningEffortAnalysis, useReasoningEffort } from "./effort";
import { ExplorationPanels, MeasureControl, type ExplorationFilters, type ExplorationState } from "./exploration";
import { CostRate, ModelAdoption } from "./exploration-history";
import { everyAgent, type Openers } from "./exploration-parts";
import { FacetBar } from "./facets";
import { anchorTarget, type DataFacets, type Insights, useInsights } from "./insights";
import { AllHistory, SelectedDates, TopicHead } from "./layout";
import { OutlierSessions } from "./outliers";
import { RecurringPatterns } from "./recurring";
import { CacheComposition, InferenceVolume, ModelBreakdown } from "./signals";

function agentSummary(providers: string[], modelFamilies: string[]) {
  if (providers.length === 0 && modelFamilies.length === 0) return "all agents";
  return [...providers, ...modelFamilies.map(familyTokenLabel)].join(" + ");
}

export type AnalysisInput = ExplorationFilters & {
  data: DashboardData;
  days: MetricRange;
  facets: DataFacets;
  onFacets: (next: Partial<DataFacets>) => void;
  /** Which topics are open: each loads only what its panels read. */
  uses: { insights: boolean; models: boolean; sessions: boolean };
};

/** The session comparisons behind Models & cost, Session review and Allowance. */
export function useAnalysis({ data, days, dateRange, providers, modelFamilies, pathTag, showCache, facets, onFacets, uses }: AnalysisInput) {
  const summary = agentSummary(providers, modelFamilies);
  const effort = useReasoningEffort({ days, dateRange, providers, modelFamilies, agentSummary: summary, pathTag, facets, board: uses.models, sessions: uses.sessions });
  const { insights, ...state } = useInsights(
    { days, dateRange, providers, modelFamilies, pathTag, showCache, collectedAt: data.collectedAt,
      rateCard: data.rateCard, unpricedModels: data.unpricedModels,
      quotasCollectedAt: data.quotas.collectedAt, quotaRevision: data.quotaRevision,
      indexKey: effort.status ? `${effort.status.indexVersion}-${effort.status.phase}` : undefined },
    facets,
    uses.insights,
  );
  const agentEffort = useEffortAggregate("agentModel", { providers, modelFamilies, pathTag }, uses.models);
  useEffortRefreshOnIndexChange(effort.status?.indexVersion, [agentEffort.load]);
  // A second tab can disable indexing before this tab's status poll succeeds.
  // Never expose retained analysis while either response reports a disabled index. Only a status that
  // is newer than the insights can say that indexing is back: not every topic reads them again.
  const withheld = insights?.facets.effortAvailable === false && parseInt(insights.facets.indexKey) >= (effort.status?.indexVersion ?? 0);
  const disabled = withheld || effort.status?.enabled === false;
  const drop = useEffectEvent(() => { agentEffort.drop(); effort.drop(); });
  useEffect(() => { if (disabled) drop(); }, [disabled]);
  return {
    ...state, insights, effort, facets, onFacets, withheld,
    disabled, agentEffort,
    /** Warp has no index and no effort. */
    warpOnly: providers.join() === "warp" && modelFamilies.length === 0,
    selection: metricRangeLabel(days, dateRange),
    scope: [summary, pathTag === "all" ? "all path tags" : pathTag, showCache ? "cache included" : "cache excluded"].join(" · "),
  };
}

export type Analysis = ReturnType<typeof useAnalysis>;

/** The session filters, then the panels they narrow. */
function AnalysisPanels({ analysis, children }: { analysis: Analysis; children: (insights: Insights) => ReactNode }) {
  const { insights, error, changingScope, disabled, facets, onFacets, scope } = analysis;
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
  return (
    <>
      <FacetBar effortDisabled={disabled} changingScope={changingScope} facets={facets} onChange={onFacets} insights={insights} scope={scope} />
      {changingScope ? <p role="status">Updating results for these filters…</p> : disabled && facets.effort !== "all" ? (
        <p role="status" id="patterns" tabIndex={-1} ref={anchorTarget}>
          Effort indexing is off. We can’t match sessions to the selected effort.{" "}
          <button type="button" className="text-link" onClick={() => onFacets({ effort: "all", findingPage: 1 })}>
            Clear effort filter
          </button>
        </p>
      ) : children(insights)}
    </>
  );
}

type TopicProps = { data: DashboardData; dateRange: DateRange | null; history: DateRange | null; analysis: Analysis; onOpenTopic: OpenTopic };

export function ModelsTopic({ data, dateRange, history, analysis, exploration, onOpenTopic: _, ...openers }: TopicProps & Openers & { exploration: ExplorationState }) {
  const { effort, disabled, warpOnly } = analysis;
  // Only projects with effort evidence in the current scope, ordered by in-scope volume so the
  // projects worth comparing are first. The dashboard's project list is all-time and ignores the
  // range, agent, and path-tag filters, so most of its entries would open an empty board.
  // The evidence rows are keyed by each observation's own working directory, but the board filters
  // by the session's, so a session that moved into a subdirectory adds a key the board can never
  // match; intersecting with the session-keyed project list drops it.
  const projectOptions = useMemo(() => {
    const listed = new Set(data.projects.map((project) => repositoryGroup(project.name).key));
    const options = new Map<string, { id: string; label: string; tokens: number }>();
    for (const { key: folder, summary } of effort.projectRows ?? []) {
      const { key, label } = repositoryGroup(folder);
      if (!listed.has(key) || summary.observedObservations + summary.unknownObservations === 0) continue;
      const option = options.get(key) ?? { id: key, label, tokens: 0 };
      options.set(key, { ...option, tokens: option.tokens + summary.eligibleTokens });
    }
    // A selection that falls out of scope stays listed, so the picker never misstates the board.
    if (effort.project !== null && !options.has(effort.project)) options.set(effort.project, { id: effort.project, label: effort.project, tokens: 0 });
    return [...options.values()].sort((a, b) => b.tokens - a.tokens);
  }, [data.projects, effort.projectRows, effort.project]);
  const agentEffort = <AgentEffort warpOnly={warpOnly} aggregate={analysis.agentEffort} status={disabled && effort.status ? { ...effort.status, enabled: false } : effort.status} />;
  return (
    <>
      <TopicHead>Which models you ran, how much effort they were set to, and what they cost.</TopicHead>
      <SelectedDates range={dateRange ?? history} selection={analysis.selection} counts="sessions">
        <AnalysisPanels analysis={analysis}>{(insights) => (
          <div className="measure-grid">
            <ModelBreakdown insights={insights} />
            <InferenceVolume insights={insights} />
            <CacheComposition insights={insights} />
            {disabled ? <p className="effort-empty" id="effort-analysis" tabIndex={-1} ref={anchorTarget}>{warpOnly ? noWarpEffort : "Effort indexing is off."}</p>
              : <ReasoningEffortAnalysis effort={effort} projects={projectOptions} />}
          </div>
        )}</AnalysisPanels>
      </SelectedDates>
      <AllHistory range={exploration.report?.history ?? history} note="The date, session type and model × effort filters do not change this.">
        <ExplorationPanels exploration={exploration} without={<>{exploration.error && <MeasureControl exploration={exploration} />}<div className="measure-grid">{agentEffort}</div></>}>{(report) => (
          <>
            <div className="measure-grid">
              <ModelAdoption report={report} openers={openers} controls={<MeasureControl exploration={exploration} />} />
              <CostRate report={report} openers={openers} />
              {agentEffort}
            </div>
            {exploration.agents && <p className="exploration-note">{everyAgent}</p>}
          </>
        )}</ExplorationPanels>
      </AllHistory>
    </>
  );
}

export function ReviewTopic({ data, days, dateRange, history, analysis, patternTarget, onWiden, onRated, onOpenSession, onOpenTopic }: TopicProps & {
  days: MetricRange;
  patternTarget: string | null;
  onWiden: () => void;
  onRated: () => void;
  onOpenSession: (sessionId: string) => void;
}) {
  const { insights, changingScope, updatingFindings, disabled, effort, facets, onFacets } = analysis;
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
  return (
    <>
      <TopicHead>Patterns that repeat across sessions, and single sessions worth opening.</TopicHead>
      <SelectedDates range={dateRange ?? history} selection={analysis.selection} counts="sessions">
        <AnalysisPanels analysis={analysis}>{(insights) => (
          <>
            <RecurringPatterns range={dateRange} preset={days} indexKey={insights.facets.indexKey} filtered={facets.effort !== "all" || facets.outliers !== "all"}
              report={insights.efficiency.recurring} data={data} target={patternTarget}
              onWiden={["1", "3", "7", "14"].includes(days) ? onWiden : undefined}
              onRated={onRated} onOpenSession={onOpenSession} />
            <EfficiencyFindings
              updating={updatingFindings}
              insights={insights}
              facets={facets}
              onChange={onFacets}
              onOpenSession={onOpenSession}
              onOpenTopic={onOpenTopic}
              effortBySession={disabled ? new Map() : effort.decoded}
            />
            <OutlierSessions insights={insights} onOpenSession={onOpenSession} />
          </>
        )}</AnalysisPanels>
      </SelectedDates>
    </>
  );
}
