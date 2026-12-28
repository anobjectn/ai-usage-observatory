import { useState, type ReactNode } from "react";
import { CalendarRange, Clock3, Coins, FolderClock, Layers2, Shuffle } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatCompact, formatDate, formatMoney } from "../../app/format";
import { chartAxisProps, chartBarCursor, chartSolidGridProps, chartTickCompact, chartTooltipWrapperStyle } from "../../components/chart-theme";
import { dateRangeLabel, readableDate, shiftDateKey } from "../../time-range";
import type { ExplorationDates, ExplorationProject, ExplorationRatePoint, ExplorationReport, ExplorationSession } from "../../types";
import { datesIn, usageCeiling, usageLevel } from "../../usage-strip";
import { activeAmount, entryOf, money, RankedParts, SelectionLink, SessionLink, share, unmeasured, type Openers } from "./exploration-parts";
import { providerLabel } from "./insights";
import { count, Panel } from "./layout";

type PanelProps = { report: ExplorationReport; openers: Openers };

function Figure({ label, value, children }: { label: string; value: ReactNode; children: ReactNode }) {
  return <div><span>{label}</span><b>{value}</b><small>{children}</small></div>;
}

const sessionName = (session: ExplorationSession, openers: Openers) =>
  <SessionLink id={session.sessionId} onOpenSession={openers.onOpenSession}>{session.project}</SessionLink>;
/** An active tile differs from an idle one even when none of its usage has a price. */
const activeLevel = (value: number, most: number) => Math.max(1, usageLevel(value, most));
/** Past a few months of tiles the gaps alone would be wider than the panel. */
const columns = (tiles: number) => ({ "--usage-columns": tiles, ...(tiles > 90 && { "--usage-gap": 0 }) }) as React.CSSProperties;

const heldBy = { days: "active days", sessions: "sessions", projects: "projects" };

export function ActivityConcentration({ report, openers }: PanelProps) {
  const { metric, largestSessions } = report;
  return (
    <Panel name="concentration" icon={<Layers2 aria-hidden="true" />} overline="CONCENTRATION" title={`What half of your ${metric === "tokens" ? "tokens" : "cost"} came from`}>
      {report.concentration.length === 0 ? <p>{unmeasured(metric)}</p> : (
        <div className="measure-headline">
          {report.concentration.map((row) => (
            <Figure key={row.of} label={heldBy[row.of]} value={row.half?.toLocaleString() ?? "—"}>
              {row.half === null ? <>half is not matched to {heldBy[row.of]}</> : <>of {row.count.toLocaleString()} made half</>}
              {row.topTenth !== null && <>; the top tenth made {share(row.topTenth, 1)}</>}
            </Figure>
          ))}
        </div>
      )}
      {largestSessions && largestSessions.length > 0 && (
        <>
          <h4>Largest sessions</h4>
          <RankedParts whole={report.dates!.total} metric={metric}
            parts={largestSessions.map((session) => ({
              key: session.sessionId, label: session.project, value: session.value,
              detail: `${session.model} · ${dateRangeLabel(session)}`,
            }))}
            nameOf={(part) => sessionName(largestSessions.find((session) => session.sessionId === part.key)!, openers)} />
        </>
      )}
    </Panel>
  );
}

function DayTiles({ session, metric }: { session: ExplorationSession; metric: ExplorationReport["metric"] }) {
  const values = new Map(session.days.map((day) => [day.date, day.value]));
  const most = Math.max(...values.values());
  const dates = datesIn(session);
  return (
    <span className="usage-row" role="img" aria-label={`Active on ${session.days.length} of ${count(dates.length, "day")}`} style={columns(dates.length)}>
      {dates.map((date) => (
        <i key={date} className="usage-tile" data-level={values.has(date) ? activeLevel(values.get(date)!, most) : 0}
          title={`${readableDate(date)} · ${values.has(date) ? activeAmount(values.get(date)!, metric) : "no usage"}`} />
      ))}
    </span>
  );
}

export function LongSessions({ report, openers }: PanelProps) {
  const { metric } = report;
  const { count: long, of, share: held, longest, sessions } = report.multiDay!;
  return (
    <Panel name="long-sessions" icon={<CalendarRange aria-hidden="true" />} overline="LONG-RUNNING SESSIONS" title="Work that returned to the same session">
      <div className="measure-headline">
        <Figure label="On two or more days" value={long.toLocaleString()}>{share(long, of)} of {count(of, "session")}</Figure>
        <Figure label={metric === "tokens" ? "Their tokens" : "Their cost"} value={held === null ? "—" : share(held, 1)}>of what every session used</Figure>
        <Figure label="Longest" value={long ? count(longest, "day") : "None"}>with activity in one session</Figure>
      </div>
      {sessions.length > 0 && (
        <ol className="session-spans">
          {sessions.map((session) => (
            <li key={session.sessionId}>
              <span className="ranked-parts__name">{sessionName(session, openers)}<small>{session.model}</small></span>
              <span className="ranked-parts__value"><b>{count(session.days.length, "day")}</b> {activeAmount(session.value, metric)}</span>
              <DayTiles session={session} metric={metric} />
              <small>{dateRangeLabel(session)}</small>
            </li>
          ))}
        </ol>
      )}
      <footer>Ordered by days with activity. Each tile is one day of the session; brighter means more.</footer>
    </Panel>
  );
}

const perMillion = (value: number | null) => value === null ? "—" : money(value);

function RateTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: ExplorationRatePoint }> }) {
  const point = active ? payload?.[0]?.payload : null;
  if (!point) return null;
  return (
    <div className="exploration-tooltip">
      <b>{dateRangeLabel(point)}</b>
      <span>{perMillion(point.perMillion)} per 1M tokens</span>
      <span>{formatCompact(point.tokens)} tokens · {money(point.cost)}</span>
      <span>{share(point.cacheReadShare ?? 0, 1)} cache reads</span>
      {point.topModel && <span>Mostly {point.topModel}</span>}
    </div>
  );
}

export function CostRate({ report, openers }: PanelProps) {
  const { bucket, points } = report.rate;
  const priced = points.filter((point) => point.perMillion !== null);
  const label = (from: string) => bucket === "month"
    ? new Date(`${from}T12:00:00`).toLocaleDateString(undefined, { month: "short" }) : readableDate(from);
  return (
    <Panel name="rate" icon={<Coins aria-hidden="true" />} overline="COST PER 1M TOKENS" title={`What a million tokens cost, by ${bucket}`}>
      {priced.length === 0 ? <p>{unmeasured("cost")}</p> : (
        <>
          <div className="exploration-chart" role="img" aria-label={`Cost per million tokens by ${bucket}, from ${perMillion(Math.min(...priced.map((point) => point.perMillion!)))} to ${perMillion(Math.max(...priced.map((point) => point.perMillion!)))}. The table below has every value.`}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={points} margin={{ top: 8, right: 4, left: -8, bottom: 0 }} accessibilityLayer={false}>
                <CartesianGrid {...chartSolidGridProps} vertical={false} />
                <XAxis dataKey="from" tickFormatter={label} tick={chartTickCompact} {...chartAxisProps} minTickGap={12} />
                <YAxis tickFormatter={(value: number) => formatMoney(value)} tick={chartTickCompact} {...chartAxisProps} />
                <Tooltip cursor={chartBarCursor} content={<RateTooltip />} wrapperStyle={chartTooltipWrapperStyle} />
                <Bar dataKey="perMillion" fill="var(--color-accent)" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <details className="exploration-table">
            <summary>Show the figures</summary>
            <div className="measure-scroll">
              <table className="measure-table">
                <thead><tr><th scope="col">From</th><th scope="col">$ / 1M</th><th scope="col">Tokens</th><th scope="col">Cost</th><th scope="col">Cache reads</th><th scope="col">Mostly</th></tr></thead>
                <tbody>
                  {priced.toReversed().map((point) => (
                    <tr key={point.from}>
                      <th scope="row"><SelectionLink to={{ view: "explorer", range: { from: point.from, to: point.to } }} onOpen={openers.onOpen}>{readableDate(point.from, true)}</SelectionLink></th>
                      <td>{perMillion(point.perMillion)}</td>
                      <td>{formatCompact(point.tokens)}</td>
                      <td>{money(point.cost)}</td>
                      <td>{share(point.cacheReadShare ?? 0, 1)}</td>
                      <td>{point.topModel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
      <footer>API-equivalent cost over all tokens, cache included. Models without a price and Warp are left out. More cache reads lower the rate; pricier models raise it.</footer>
    </Panel>
  );
}

const hourName = (hour: number) => new Date(2024, 0, 1, hour).toLocaleTimeString(undefined, { hour: "numeric" });
/** 2024-01-01 was a Monday. */
const dayName = (row: number, weekday: "short" | "long") => new Date(`${shiftDateKey("2024-01-01", row)}T12:00:00`).toLocaleDateString(undefined, { weekday });
const hours = (minutes: number) => `${(minutes / 60).toLocaleString(undefined, { maximumFractionDigits: minutes < 600 ? 1 : 0 })} h`;

type RhythmProps = {
  report: ExplorationReport; timeZone: string;
  /** What the heading above the panel says. */
  dates: ExplorationDates | null;
  /** With a model selected: records do not say which model was at work. */
  wholeDays: boolean;
};

const noHours: Record<ExplorationReport["detail"], string> = {
  off: "Active hours need effort indexing, except Warp’s and, without a model selected, Antigravity’s.",
  indexing: "No activity in these dates has been read yet. Indexing is still running.",
  failed: "No activity in these dates has been read. The last indexing run failed, so some may be missing.",
  ready: "No activity was recorded in these dates.",
};

export function WorkingRhythm({ report, ...props }: RhythmProps) {
  return (
    <Panel name="rhythm" wide icon={<Clock3 aria-hidden="true" />} overline="WORKING RHYTHM" title="When sessions were active">
      {report.rhythm ? <Rhythm {...props} rhythm={report.rhythm} detail={report.detail} /> : <p>{noHours[report.detail]}</p>}
    </Panel>
  );
}

function Rhythm({ rhythm, detail, dates, timeZone, wholeDays }: Omit<RhythmProps, "report"> & { rhythm: NonNullable<ExplorationReport["rhythm"]>; detail: ExplorationReport["detail"] }) {
  const [inspected, setInspected] = useState<[number, number] | null>(null);
  const cells = rhythm.grid.flatMap((row, day) => row.map((minutes, hour) => ({ day, hour, minutes })));
  const busiest = cells.reduce((best, cell) => cell.minutes > best.minutes ? cell : best);
  // Hours differ far less than daily tokens do, so even steps separate them better than usageLevel's square root.
  const level = (minutes: number) => Math.ceil(5 * minutes / busiest.minutes);
  const late = dates ? rhythm.since.filter((entry) => entry.date > dates.from) : [];
  const shown = inspected ? cells.find((cell) => cell.day === inspected[0] && cell.hour === inspected[1])! : busiest;
  return (
    <>
      <div className="rhythm-columns">
        <div className="measure-headline">
          <Figure label="Active time" value={hours(rhythm.activeMinutes)}>with at least one session</Figure>
          <Figure label="In parallel" value={share(rhythm.parallelShare, 1)}>of it with two or more</Figure>
          <Figure label="Most at once" value={count(rhythm.peak.sessions, "session")}>{formatDate(new Date(rhythm.peak.at).toISOString(), timeZone)}</Figure>
        </div>
        <div>
          <div className="rhythm" role="img" aria-label={`Active time by weekday and hour. Busiest: ${dayName(busiest.day, "long")} at ${hourName(busiest.hour)}, ${hours(busiest.minutes)}.`}
            onPointerOver={(event) => {
              const cell = (event.target as HTMLElement).dataset;
              if (cell.day && cell.hour) setInspected([Number(cell.day), Number(cell.hour)]);
            }}
            // A finger leaves as soon as it lifts, which would clear the hour it tapped.
            onPointerLeave={(event) => { if (event.pointerType === "mouse") setInspected(null); }}>
            {rhythm.grid.map((row, day) => (
              <div key={day}>
                <span>{dayName(day, "short")}</span>
                {row.map((minutes, hour) => <i key={hour} className="usage-tile" data-day={day} data-hour={hour} data-level={level(minutes)} />)}
              </div>
            ))}
            <div className="rhythm__hours"><span />{[0, 6, 12, 18].map((hour) => <span key={hour} style={{ gridColumn: `${hour + 2} / span 6` }}>{hourName(hour)}</span>)}</div>
          </div>
          <p className="exploration-note" aria-hidden="true">{inspected ? "" : "Busiest: "}{dayName(shown.day, "long")}, {hourName(shown.hour)} · {hours(shown.minutes)} active</p>
          <details className="exploration-table">
            <summary>Show the figures</summary>
            <div className="measure-scroll">
              <table className="measure-table" aria-label="Hours active, by weekday and hour of the day">
                <thead><tr><th scope="col">Day</th>{rhythm.grid[0]!.map((_, hour) => <th key={hour} scope="col">{hourName(hour)}</th>)}</tr></thead>
                <tbody>
                  {rhythm.grid.map((row, day) => (
                    <tr key={day}>
                      <th scope="row">{dayName(day, "long")}</th>
                      {row.map((minutes, hour) => <td key={hour}>{minutes ? hours(minutes) : "—"}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      </div>
      <footer>
        A session counts as active in each ten minutes it recorded something.
        {wholeDays && " Records do not name a model, so a session counts for the whole of each day it used a selected one."}
        {detail === "off" && ` With effort indexing off, only Warp ${wholeDays ? "counts" : "and Antigravity count"}.`}
        {late.length > 0 && ` Records begin ${late.map((entry) =>
          `${readableDate(entry.date, true)} for ${entry.provider === "warp" ? "Warp" : providerLabel(entry.provider)}`).join(", ")}.`}
      </footer>
    </>
  );
}

export function ModelAdoption({ report, openers, controls }: PanelProps & { controls: ReactNode }) {
  const { metric, adoption, history } = report;
  const ceiling = usageCeiling(adoption.models.flatMap((model) => model.buckets.map(Number)));
  const recent = history ? shiftDateKey(history.to, -29) : "";
  return (
    <Panel name="adoption" wide controls={controls} icon={<Shuffle aria-hidden="true" />} overline="MODEL ADOPTION" title="When each model came into use, and what followed it">
      {adoption.models.length === 0 && <p>None of this usage names its model.</p>}
      <ol className="adoption" style={columns(adoption.buckets.length)}>
        {adoption.models.map((model) => (
          <li key={model.key}>
            <span className="ranked-parts__name">
              <SelectionLink to={{ view: "explorer", range: { from: model.from, to: model.to }, agent: [entryOf(model.key)] }} onOpen={openers.onOpen}>{model.label}</SelectionLink>
              <small>{model.to >= recent ? `since ${readableDate(model.from, true)}` : dateRangeLabel(model)}</small>
            </span>
            <span className="usage-row" role="img" aria-label={`Used on ${count(model.activeDays, "day")}, ${dateRangeLabel(model)}`}>
              {model.buckets.map((value, index) => (
                <i key={adoption.buckets[index]!.from} className="usage-tile" data-level={value === null ? 0 : activeLevel(value, ceiling)}
                  title={`${dateRangeLabel(adoption.buckets[index]!)} · ${value === null ? "no usage" : activeAmount(value, metric)}`} />
              ))}
            </span>
            <span className="adoption__value"><b>{activeAmount(model.value, metric)}</b><small>{model.next ? `then ${model.next}` : count(model.activeDays, "active day")}</small></span>
          </li>
        ))}
      </ol>
      <footer>
        One tile per {adoption.bucket}; brighter means more. “Then” names the model its main agent used most in the 30 days after the last use.
        {adoption.more > 0 && ` ${count(adoption.more, "smaller model")} not shown.`}
      </footer>
    </Panel>
  );
}

function ProjectSpans({ title, projects, metric, openers, empty }: { title: string; projects: ExplorationProject[]; metric: ExplorationReport["metric"]; openers: Openers; empty: string }) {
  return (
    <section>
      <h4>{title}</h4>
      {projects.length === 0 ? <p className="exploration-note">{empty}</p> : (
        <ol className="project-spans">
          {projects.map((project) => (
            <li key={project.key}>
              <span className="ranked-parts__name">
                {project.key ? <SelectionLink to={{ view: "projects", range: { from: project.from, to: project.to }, project: project.label }} onOpen={openers.onOpen}>{project.label}</SelectionLink> : project.label}
                <small>{dateRangeLabel(project)} · {count(project.activeDays, "active day")}</small>
              </span>
              <b>{activeAmount(project.value, metric)}</b>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function ProjectLifecycle({ report, openers }: PanelProps) {
  const { metric } = report;
  const lifecycle = report.lifecycle!;
  return (
    <Panel name="lifecycle" wide icon={<FolderClock aria-hidden="true" />} overline="PROJECT LIFECYCLE" title="What started, what stopped, and what was only tried once">
      {lifecycle.total === 0 ? <p>None of this usage matches a project.</p> : (
        <>
          <div className="measure-headline">
            <Figure label="Projects" value={lifecycle.total.toLocaleString()}>with any activity</Figure>
            <Figure label="One day only" value={lifecycle.oneDay.toLocaleString()}>{share(lifecycle.oneDay, lifecycle.total)} of projects</Figure>
            <Figure label="Gone quiet" value={lifecycle.quiet.toLocaleString()}>no activity in the last 30 days</Figure>
            <Figure label="New" value={lifecycle.fresh.toLocaleString()}>first seen in the last 30 days</Figure>
          </div>
          <div className="change-columns">
            <ProjectSpans title="Largest gone quiet" projects={lifecycle.quietest} metric={metric} openers={openers} empty="Every project was active in the last 30 days." />
            <ProjectSpans title="Largest new" projects={lifecycle.freshest} metric={metric} openers={openers} empty="No project started in the last 30 days." />
          </div>
        </>
      )}
      <footer>The last 30 days end on the latest collected day.</footer>
    </Panel>
  );
}
