import { useMemo } from "react";
import { Clock3, Gauge, Tag } from "lucide-react";
import type { DashboardData } from "../types";
import { PageTitle } from "./chrome";
import { agentSelectionParams, type AgentSelection } from "../agent-filter";
import { availableDateRange, type DateRange, type MetricRange } from "../time-range";
import type { DataTopic, OpenSelection, OpenTopic } from "../app/preferences";
import { DateStamp } from "../app/format";
import { AllowanceTopic } from "./data/allowance";
import { EffortProvenance } from "./data/effort";
import { TimeTopic, useExploration, WorkTopic } from "./data/exploration";
import { type Analysis, ModelsTopic, ReviewTopic, useAnalysis } from "./data/intelligence";
import { type DataFacets } from "./data/insights";
import { DateBand, TopicHead, TopicNav } from "./data/layout";

function SourcesTopic({ data, analysis, onRules }: { data: DashboardData; analysis: Analysis; onRules: () => void }) {
  return (
    <>
      <TopicHead controls={<button className="secondary-button" onClick={onRules}><Tag /> Path rules</button>}>
        What the app reads, how fresh it is, and what it stores. No filter applies here.
      </TopicHead>
      <DateBand title="Latest collection" dates={<DateStamp value={data.collectedAt} timeZone={data.timeZone} />} note={`Days follow the ${data.timeZone} calendar.`}>
        <section className="panel">
          <div className="panel-heading">
            <div>
              <span className="overline">DATA SOURCE HEALTH</span>
              <h3>Collection boundaries</h3>
            </div>
          </div>
          <div className="source-list">
            {data.sources.map((source) => (
              <div key={source.name}>
                <span className={`status-dot ${source.status}`} />
                <div>
                  <b>{source.name}</b>
                  <small>{source.kind}</small>
                </div>
                <p>{source.detail}</p>
                <span className={`status-label ${source.status}`}>
                  {source.status}
                </span>
              </div>
            ))}
          </div>
        </section>
        <section className="sources-grid">
          <article className="panel distinction">
            <span className="source-symbol provider">
              <Gauge />
            </span>
            <span className="overline">PROVIDER QUOTA</span>
            <h3>
              {data.quotas.sourceState === "disabled" ? "Not enabled"
                : data.quotas.sourceState === "history_only" ? "History only"
                  : data.quotas.sourceState === "degraded" ? "Partially connected"
                    : data.quotas.available ? "Connected" : "Not connected"}
            </h3>
            <p>
              {data.quotas.sourceState === "disabled"
                ? "Optional provider allowance collection is off."
                : data.quotas.sourceState === "history_only"
                  ? "Read-only local history is available, but live quota-service is unreachable."
                  : data.quotas.sourceState === "degraded"
                    ? "quota-service responded, but one or more live endpoints failed. Available readings are retained."
                    : data.quotas.available
                      ? "Authoritative allowance data from quota-service."
                      : "Configured quota-service is unreachable. Analytics continue normally."}
            </p>
            <span className="method-chip">
              <i /> provider reported
            </span>
          </article>
          <article className="panel distinction">
            <span className="source-symbol local">
              <Clock3 />
            </span>
            <span className="overline">LOCAL ACTIVITY BLOCK</span>
            <h3>
              {data.blocks.find((b) => b.isActive)
                ? "Active window"
                : "Recent window"}
            </h3>
            <p>Reconstructed by ccusage from local {data.blockScope} records.</p>
            <span className="method-chip local">
              <i /> locally calculated
            </span>
          </article>
        </section>
        {analysis.withheld && analysis.effort.status?.enabled
          ? <p role="status" className="effort-empty">Indexing is off. Waiting for the latest privacy settings.</p>
          : <EffortProvenance effort={analysis.effort} />}
      </DateBand>
    </>
  );
}

export function Sources({
  data,
  topic,
  onOpenTopic,
  onRules,
  onUpdateWebCredits,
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
  onOpen,
}: {
  data: DashboardData;
  topic: DataTopic;
  onOpenTopic: OpenTopic;
  onRules: () => void;
  onUpdateWebCredits: () => void;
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
  onOpen: OpenSelection;
}) {
  const { providers, modelFamilies } = useMemo(() => agentSelectionParams(agent), [agent]);
  const history = useMemo(() => availableDateRange(data.daily), [data.daily]);
  const filters = { dateRange, providers, modelFamilies, pathTag, showCache };
  const analysis = useAnalysis({
    ...filters, data, days, facets, onFacets,
    // Sources reads them only to learn that another tab turned the index off.
    uses: { insights: topic !== "time" && topic !== "work", models: topic === "models", sessions: topic === "review" },
  });
  const exploration = useExploration(filters, data, { version: analysis.effort.status?.indexVersion, phase: analysis.effort.status?.phase, disabled: analysis.disabled }, topic === "time" || topic === "work" || topic === "models");
  const openers = { onOpen, onOpenSession };
  const shared = { data, dateRange, onOpenTopic };
  return (
    <div className="view-stack page-enter">
      <PageTitle
        eyebrow="USAGE DATA"
        title="Patterns, limits and sources"
        description="Choose a topic. Each group of figures starts with the dates it covers. Select a date, project, model or session to open it."
      />
      <TopicNav topic={topic} onOpenTopic={onOpenTopic} />
      <div className="data-topic" data-topic={topic} key={topic}>
        {topic === "time" ? <TimeTopic {...shared} {...openers} exploration={exploration} />
          : topic === "work" ? <WorkTopic {...shared} {...openers} exploration={exploration} />
            : topic === "models" ? <ModelsTopic {...shared} {...openers} history={history} analysis={analysis} exploration={exploration} />
              : topic === "review" ? <ReviewTopic {...shared} history={history} days={days} analysis={analysis} patternTarget={patternTarget} onWiden={onWiden} onRated={onRated} onOpenSession={onOpenSession} />
                : topic === "allowance" ? <AllowanceTopic data={data} analysis={analysis} onUpdateWebCredits={onUpdateWebCredits} />
                  : <SourcesTopic data={data} analysis={analysis} onRules={onRules} />}
      </div>
    </div>
  );
}
