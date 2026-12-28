import { useEffect, useState, type ReactNode } from "react";
import { Activity, ArrowLeftRight, Trophy } from "lucide-react";
import { modelEntry, type AgentEntry } from "../../agent-filter";
import { formatCompact, formatMoney } from "../../app/format";
import {
  savedExplorationView, saveExplorationView, selectionHref, sessionHref,
  type ExplorationView, type OpenSelection, type OpenTopic, type Selection,
} from "../../app/preferences";
import { useConditional } from "../../hooks/use-effort";
import { dateKeyInTimeZone } from "../../reporting-time";
import { dateRangeLabel, type DateRange } from "../../time-range";
import type {
  DashboardData, ExplorationBreakdown, ExplorationChange, ExplorationDimension, ExplorationMetric, ExplorationPart, ExplorationPeriod,
  ExplorationReport,
} from "../../types";
import { Segmented } from "../chrome";
import { ActivityConcentration, LongSessions, ProjectLifecycle, WorkingRhythm } from "./exploration-history";
import { AllHistory, count, Panel, plainClick, SelectedDates, TopicHead, TopicLink } from "./layout";

export type Openers = { onOpen: OpenSelection; onOpenSession: (sessionId: string) => void };

export const amount = (value: number, metric: ExplorationMetric) =>
  metric === "tokens" ? formatCompact(value) : value >= 1000 ? `$${formatCompact(value)}` : formatMoney(value);
/** For what is listed because it was active: without a cost, it has no price rather than a price of zero. */
export const activeAmount = (value: number, metric: ExplorationMetric) => metric === "cost" && value === 0 ? "no price" : amount(value, metric);
/** Why a figure is empty although there was activity. */
export const unmeasured = (metric: ExplorationMetric) =>
  metric === "cost" ? "None of this usage has a price." : "None of this usage has tokens outside the cache, which is hidden.";
export const share = (part: number, whole: number) => {
  const percent = whole > 0 ? part / whole * 100 : 0;
  return percent > 0 && percent < 1 ? "<1%" : percent > 99 && percent < 100 ? ">99%" : `${Math.round(percent)}%`;
};
/** The Agent filter entry behind a model key. Only Antigravity's Gemini has one of its own. */
export const entryOf = (key: string) => key.startsWith("antigravity:") ? key as AgentEntry : modelEntry(key);

export function SelectionLink({ to, onOpen, children }: { to: Selection; onOpen: OpenSelection; children: ReactNode }) {
  return (
    <a href={selectionHref(to)} onClick={(event) => { if (plainClick(event)) { event.preventDefault(); onOpen(to); } }}>{children}</a>
  );
}

export function SessionLink({ id, onOpenSession, children }: { id: string; onOpenSession: (id: string) => void; children: ReactNode }) {
  return (
    <a href={sessionHref(id)} onClick={(event) => { if (plainClick(event)) { event.preventDefault(); onOpenSession(id); } }}>{children}</a>
  );
}

/** Parts of a whole as labelled bars. One hue: the label names the part, the bar only sizes it. */
export function RankedParts({ parts, whole, metric, nameOf, note }: {
  parts: ExplorationPart[];
  whole: number;
  metric: ExplorationMetric;
  nameOf: (part: ExplorationPart) => ReactNode;
  note?: ReactNode;
}) {
  return (
    <>
      <ol className="ranked-parts">
        {parts.map((part) => (
          <li key={part.key}>
            <span className="ranked-parts__name">{nameOf(part)}{part.detail && <small>{part.detail}</small>}</span>
            <span className="ranked-parts__value"><b>{share(part.value, whole)}</b> {amount(part.value, metric)}</span>
            <i style={{ width: `${whole > 0 ? Math.min(100, part.value / whole * 100) : 0}%` }} />
          </li>
        ))}
      </ol>
      {note && <p className="exploration-note">{note}</p>}
    </>
  );
}

const dimensionNames: Record<ExplorationDimension, [one: string, many: string]> = {
  project: ["project", "projects"], model: ["model", "models"], session: ["session", "sessions"], effort: ["effort level", "effort levels"],
};
const unknownNames: Record<ExplorationDimension, string> = {
  project: "not matched to a project", model: "without a model name", session: "not matched to a session", effort: "no effort recorded",
};

function breakdownNote(breakdown: ExplorationBreakdown, by: ExplorationDimension, whole: number) {
  const more = breakdown.count - breakdown.parts.length;
  return [
    more > 0 ? `${count(more, "other")} · ${share(breakdown.rest, whole)}` : null,
    breakdown.unmatched > 0 ? `${unknownNames[by]} · ${share(breakdown.unmatched, whole)}` : null,
  ].filter(Boolean).join("; ") || null;
}

const periodNames = new Map([[1, "Biggest day"], [7, "Biggest 7 days"], [30, "Biggest 30 days"]]);
const weekday = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: "long" });

function PeriodCard({ period, by, report, openers }: { period: ExplorationPeriod; by: ExplorationDimension; report: ExplorationReport; openers: Openers }) {
  const { metric } = report;
  const range = { from: period.from, to: period.to };
  const breakdown = period.breakdowns[by] ?? period.breakdowns.model!;
  const shownBy = period.breakdowns[by] ? by : "model";
  const nameOf = (part: ExplorationPart) =>
    shownBy === "project" ? <SelectionLink to={{ view: "projects", range, project: part.label }} onOpen={openers.onOpen}>{part.label}</SelectionLink>
      : shownBy === "model" ? <SelectionLink to={{ view: "explorer", range, agent: [entryOf(part.key)] }} onOpen={openers.onOpen}>{part.label}</SelectionLink>
        : shownBy === "session" ? <SessionLink id={part.key} onOpenSession={openers.onOpenSession}>{part.label}</SessionLink>
          : part.label;
  return (
    <section className="period-card">
      <h4>{periodNames.get(period.days)}</h4>
      <p className="period-card__dates">
        <SelectionLink to={{ view: "explorer", range }} onOpen={openers.onOpen}>{dateRangeLabel(range)}</SelectionLink>
        {period.days === 1 && <span>{weekday(period.from)}</span>}
      </p>
      <p className="period-card__value">
        <b>{amount(period.value, metric)}</b>
        <span>{share(period.value, report.history!.total)} of all {metric === "tokens" ? "tokens" : "cost"} · {count(breakdown.count, ...dimensionNames[shownBy])}</span>
      </p>
      <RankedParts parts={breakdown.parts} whole={period.value} metric={metric} nameOf={nameOf} note={breakdownNote(breakdown, shownBy, period.value)} />
      {period.next.length > 0 && (
        <p className="exploration-note period-card__next">
          Next: {period.next.map((span, index) => (
            <span key={span.from}>{index > 0 && ", "}<SelectionLink to={{ view: "explorer", range: { from: span.from, to: span.to } }} onOpen={openers.onOpen}>{dateRangeLabel(span)}</SelectionLink> ({amount(span.value, metric)})</span>
          ))}
        </p>
      )}
    </section>
  );
}

function BiggestPeriods({ report, by, onBy, openers }: { report: ExplorationReport; by: ExplorationDimension; onBy: (by: ExplorationDimension) => void; openers: Openers }) {
  const missing = [...periodNames.keys()].filter((days) => !report.periods.some((period) => period.days === days));
  return (
    <Panel name="periods" wide icon={<Trophy aria-hidden="true" />} overline="BIGGEST PERIODS" title="When you used the most, and on what"
      controls={report.detail !== "off" && report.periods.length > 0 && (
        <Segmented label="Break up by" value={by} onChange={(value) => onBy(value as ExplorationDimension)} options={[
          { value: "project", label: "Projects" }, { value: "model", label: "Models" },
          { value: "session", label: "Sessions" }, { value: "effort", label: "Effort" },
        ]} />
      )}>
      {report.periods.length > 0 && (
        <div className="period-cards">
          {report.periods.map((period) => <PeriodCard key={period.days} period={period} by={by} report={report} openers={openers} />)}
        </div>
      )}
      <footer>
        {!report.history!.total ? unmeasured(report.metric) : report.periods.length === 0 ? "Your history is too short to compare one period with another." : <>
          Periods can start on any day, so a busy stretch is never cut in half by a calendar week or month.
          {missing.length > 0 && ` Your history is too short to compare spans of ${missing.map((days) => count(days, "day")).join(" or ")}.`}
        </>}
      </footer>
    </Panel>
  );
}

function ChangeList({ title, rows, metric, linkOf }: { title: string; rows: ExplorationChange[]; metric: ExplorationMetric; linkOf: (row: ExplorationChange) => ReactNode }) {
  const largest = Math.max(...rows.map((row) => Math.abs(row.current - row.previous)));
  return (
    <section>
      <h4>{title}</h4>
      {rows.length === 0 ? <p className="exploration-note">No change between the two periods.</p> : (
        <ol className="change-list">
          {rows.map((row) => {
            const change = row.current - row.previous;
            return (
              <li key={row.key} data-direction={change > 0 ? "up" : "down"}>
                <span className="ranked-parts__name">{linkOf(row)}</span>
                <span className="change-list__values">{amount(row.previous, metric)} → {amount(row.current, metric)}</span>
                <b>{change > 0 ? "+" : "−"}{amount(Math.abs(change), metric)}</b>
                <span className="change-list__track" aria-hidden="true"><i style={{ width: `${Math.abs(change) / largest * 50}%` }} /></span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function WhatChanged({ report, allTime, today, openers }: { report: ExplorationReport; allTime: boolean; today: string | null; openers: Openers }) {
  const { changes, metric } = report;
  // A row that has stopped has nothing to show in the current period; open the one it left.
  const rangeOf = (row: ExplorationChange): DateRange => {
    const { from, to } = row.current > 0 ? changes!.current : changes!.previous;
    return { from, to };
  };
  const measured = changes && (changes.current.value > 0 || changes.previous.value > 0);
  return (
    <Panel name="changes" wide icon={<ArrowLeftRight aria-hidden="true" />} overline="WHAT CHANGED"
      title={changes ? <>{dateRangeLabel(changes.current)} against {dateRangeLabel(changes.previous)}</> : "The selected dates against the period before"}
      controls={measured && <span className="measure-chip">{amount(changes.previous.value, metric)} → {amount(changes.current.value, metric)}</span>}>
      {!changes ? <p>{report.dates ? "Nothing was collected before these dates, so there is no earlier period to compare." : "Nothing was collected in these dates."}</p>
        : !measured ? <p>Neither period has any {metric === "cost" ? "cost" : "tokens to show"}.</p> : (
        <>
          <div className="change-columns">
            {changes.projects && (
              <ChangeList title="Projects" rows={changes.projects} metric={metric} linkOf={(row) => row.key
                ? <SelectionLink to={{ view: "projects", range: rangeOf(row), project: row.label }} onOpen={openers.onOpen}>{row.label}</SelectionLink> : row.label} />
            )}
            <ChangeList title="Models" rows={changes.models} metric={metric} linkOf={(row) => row.key
              ? <SelectionLink to={{ view: "explorer", range: rangeOf(row), agent: [entryOf(row.key)] }} onOpen={openers.onOpen}>{row.label}</SelectionLink> : row.label} />
          </div>
          <footer>
            Largest differences first.
            {allTime && " All time has no earlier period, so this compares the latest 30 days with the 30 before."}
            {changes.current.to === today && " Today is still in progress."}
            {!changes.previousComplete && " Collection began part way through the earlier period, so it is understated."}
          </footer>
        </>
      )}
    </Panel>
  );
}

export type ExplorationFilters = {
  dateRange: DateRange | null;
  providers: string[];
  modelFamilies: string[];
  pathTag: string;
  showCache: boolean;
};

/** The history report behind Time, Projects & sessions, and part of Models & cost. */
export function useExploration({ dateRange, providers, modelFamilies, pathTag, showCache }: ExplorationFilters, data: DashboardData, index: { version?: number; phase?: string; disabled: boolean }, enabled: boolean) {
  const [view, setView] = useState(savedExplorationView);
  const change = (next: Partial<ExplorationView>) => {
    setView({ ...view, ...next });
    saveExplorationView({ ...view, ...next });
  };
  const params = new URLSearchParams({ metric: view.metric, pathTag, cache: showCache ? "include" : "exclude" });
  if (dateRange) {
    params.set("from", dateRange.from);
    params.set("to", dateRange.to);
  }
  if (providers.length) params.set("providers", providers.join(","));
  if (modelFamilies.length) params.set("modelFamilies", modelFamilies.join(","));
  const url = `/api/exploration?${params}`;
  const { data: loaded, error, load, drop, loadedUrl } = useConditional<ExplorationReport>(enabled ? url : null);
  // Turning indexing off, or deleting the index, drops what it supplied for good, even if the next
  // read fails or indexing comes back first. This must run before that read.
  const revoked = index.disabled && loaded?.indexed;
  useEffect(() => { if (revoked) drop(); }, [revoked, drop]);
  useEffect(() => { void load(); }, [load, data.collectedAt, index.version, index.phase, index.disabled]);
  // Another selection's report stays while this one's loads, but not once that has failed.
  const report = revoked || (error && loadedUrl !== url) ? null : loaded;
  // The dates the report answers.
  const asked = new URLSearchParams(loadedUrl?.split("?")[1]);
  const range = asked.has("from") ? { from: asked.get("from")!, to: asked.get("to")! } : null;
  return { report, range, error, retry: load, updating: !error && loadedUrl !== url, view, change, pathTag, agents: providers.length > 0, models: modelFamilies.length > 0 };
}

export type ExplorationState = ReturnType<typeof useExploration>;

export function MeasureControl({ exploration: { report, updating, view, change } }: { exploration: ExplorationState }) {
  return (
    <div className="exploration-controls">
      {updating && report && <span role="status">Updating…</span>}
      <Segmented label="Measure" value={view.metric} onChange={(metric) => change({ metric: metric as ExplorationMetric })}
        options={[{ value: "tokens", label: "Tokens" }, { value: "cost", label: "Cost" }]} />
    </div>
  );
}

/** Loading, failure and emptiness, then the panels once there is something to show. `without` stands
 * in for them until then: what needs no report. */
export function ExplorationPanels({ exploration, without, children }: { exploration: ExplorationState; without?: ReactNode; children: (report: ExplorationReport) => ReactNode }) {
  const { report, error, retry, updating, pathTag } = exploration;
  const shown = report?.history?.activeDays ? report : null;
  return (
    <div className="exploration" aria-busy={updating}>
      {error && (
        <p className="data-empty" role="alert">
          {report ? "These figures could not be updated" : "Your usage history is unavailable"} ({error}).{" "}
          <button type="button" className="text-link" onClick={() => void retry()}>Try again</button>
        </p>
      )}
      {!report && !error && <div className="exploration-loading"><Activity className="spin" aria-hidden="true" /> Reading your usage history…</div>}
      {report && !shown && <p className="data-empty">{report.detail === "off" && pathTag !== "all" ? "The Path filter needs effort indexing here." : "No usage matches these filters."}</p>}
      {shown ? children(shown) : without}
    </div>
  );
}

/** What the effort index leaves unknown about projects, sessions and effort. */
function IndexNotice({ report, onOpenTopic }: { report: ExplorationReport; onOpenTopic: OpenTopic }) {
  const partial = [
    { of: "the selected dates", placed: report.dates?.placed ?? 1 }, { of: "all history", placed: report.history?.placed ?? 1 },
  ].filter(({ placed }) => placed < 1);
  return (
    <>
      {report.detail === "off" && (
        <p className="exploration-notice">
          Effort indexing is off, so projects, sessions and effort cannot be told apart.{" "}
          <TopicLink className="text-link" topic="sources" anchor="effort-index" onOpenTopic={onOpenTopic}>Indexing settings</TopicLink>
        </p>
      )}
      {report.detail === "failed" && <p className="exploration-notice">The last indexing run failed, so projects and sessions may be out of date.</p>}
      {report.detail === "indexing" && <p className="exploration-notice">Indexing is still running. Projects and sessions fill in as it finishes.</p>}
      {partial.length > 0 && (
        <p className={partial.some(({ placed }) => placed < 0.97) ? "exploration-notice" : "exploration-note"}>
          A project is known for {partial.map(({ of, placed }) => `${share(placed, 1)} of ${of}`).join(" and ")}. The rest matches no recorded session, or one without a folder.
        </p>
      )}
    </>
  );
}

/** Where an opened view counts more, or on other days, than the figure that links to it. */
const LinkNote = ({ exploration: { agents, models, pathTag } }: { exploration: ExplorationState }) => (
  <p className="exploration-note">
    Projects, and project lists in Explorer, date a whole session by its last day, so their daily figures can differ.
    {(agents || models || pathTag !== "all") && " Projects ignores the Agent and Path filters."}
    {agents && " A model opens for every agent that ran it."}
  </p>
);

type TopicProps = Openers & { data: DashboardData; dateRange: DateRange | null; exploration: ExplorationState; onOpenTopic: OpenTopic };

export function TimeTopic({ data, exploration, onOpenTopic, ...openers }: TopicProps) {
  return (
    <>
      <TopicHead controls={<MeasureControl exploration={exploration} />}>When you used the most, what changed, and which hours you work.</TopicHead>
      <ExplorationPanels exploration={exploration}>{(report) => (
        <>
          <IndexNotice report={report} onOpenTopic={onOpenTopic} />
          <SelectedDates range={exploration.range ?? report.dates} counts="usage">
            <div className="measure-grid">
              <WhatChanged report={report} allTime={!exploration.range} today={dateKeyInTimeZone(data.collectedAt, data.timeZone)} openers={openers} />
              {report.rhythm && <WorkingRhythm rhythm={report.rhythm} from={report.dates!.from} timeZone={data.timeZone} wholeDays={exploration.models} />}
            </div>
          </SelectedDates>
          <AllHistory range={report.history}>
            <div className="measure-grid">
              <BiggestPeriods report={report} by={exploration.view.by} onBy={(by) => exploration.change({ by })} openers={openers} />
            </div>
          </AllHistory>
          <LinkNote exploration={exploration} />
        </>
      )}</ExplorationPanels>
    </>
  );
}

export function WorkTopic({ exploration, onOpenTopic, onOpen, onOpenSession }: TopicProps) {
  const openers = { onOpen, onOpenSession };
  return (
    <>
      <TopicHead controls={<MeasureControl exploration={exploration} />}>How evenly your use is spread, which sessions kept going, and which projects are new or quiet.</TopicHead>
      <ExplorationPanels exploration={exploration}>{(report) => (
        <>
          <IndexNotice report={report} onOpenTopic={onOpenTopic} />
          <SelectedDates range={exploration.range ?? report.dates} counts="usage">
            {!report.dates?.activeDays ? <p className="data-empty">No usage in these dates.</p> : (
              <div className="measure-grid">
                <ActivityConcentration report={report} openers={openers} />
                {report.multiDay && report.multiDay.of > 0 && <LongSessions report={report} openers={openers} />}
              </div>
            )}
          </SelectedDates>
          {report.lifecycle && (
            <AllHistory range={report.history}>
              <div className="measure-grid"><ProjectLifecycle report={report} openers={openers} /></div>
            </AllHistory>
          )}
          <LinkNote exploration={exploration} />
        </>
      )}</ExplorationPanels>
    </>
  );
}
