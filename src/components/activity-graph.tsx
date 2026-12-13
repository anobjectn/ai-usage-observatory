import { TimelinePlot, QuotaEvents, scaleStep, markerTime, color, tint, type PlotGeometry } from "./timeline-plot";
import { useState, type CSSProperties, type ReactNode } from "react";
import { CalendarDays, Clock3 } from "lucide-react";
import { formatCompact, formatMoney, formatTokensShort, providerSeries, remainingLabel } from "../app/format";
import { savedHeadroomLines, saveHeadroomLines, type HeadroomLineKey } from "../app/preferences";
import type { ActivityProvider } from "../provider";
import type { DailyHeadroom, HeadroomProvider } from "../quota-headroom";
import type { QuotaMarker } from "../quota-markers";
import { dateRangeLabel } from "../time-range";
import { useActivitySettings, type Layout } from "./activity-settings";
import { Segmented } from "../views/chrome";

export type ActivityFocus = { point: string; marker?: string; fromCard?: boolean } | null;
export type GraphPoint = Record<ActivityProvider, number> & {
  period?: string;
  hour?: string;
  label?: string;
  costs?: Partial<Record<ActivityProvider, number>>;
  headroom?: DailyHeadroom;
  fiveHourHeadroom?: DailyHeadroom;
};

type Provider = (typeof providerSeries)[number];
type Window = "headroom" | "fiveHourHeadroom";
const windows: Window[] = ["headroom", "fiveHourHeadroom"];
const lineKeys: Record<Window, Record<HeadroomProvider, HeadroomLineKey>> = {
  headroom: { anthropic: "headroomAnthropic", codex: "headroomCodex", antigravity: "headroomAntigravity" },
  fiveHourHeadroom: {
    anthropic: "fiveHourHeadroomAnthropic",
    codex: "fiveHourHeadroomCodex",
    antigravity: "fiveHourHeadroomAntigravity",
  },
};
const pointKey = (row: GraphPoint) => row.period ?? row.hour!;
const amount = (row: GraphPoint, key: ActivityProvider, cost: boolean) =>
  cost ? row.costs?.[key] ?? 0 : row[key];
const percent = (value: number | null | undefined) => value == null ? "—" : remainingLabel(value);
const headroom = (row: GraphPoint, key: ActivityProvider, window: Window) =>
  key === "warp" ? null : row[window]?.[key] ?? null;

type Line = { key: HeadroomProvider; window: Window; id: HeadroomLineKey };
type PlotProps = {
  rows: GraphPoint[];
  providers: Provider[];
  lines: Line[];
  markers: QuotaMarker[];
  layout: Layout;
  cost: boolean;
  active: number;
  pinned: boolean;
  onInspect: (index: number) => void;
  onSelect: (index: number, marker?: QuotaMarker) => void;
};

/** One x coordinate per period across all panels. Every usage bar starts at the same
 * zero in its panel, and agent panels always use the same numeric scale. */
function Plot({ rows, providers, lines, markers, layout, cost, active, pinned, onInspect, onSelect }: PlotProps) {
  const agents = layout === "agents";
  // Quota-only providers keep their lines and legend without shifting usage bars.
  const barProviders = providers.filter(({ key }) => rows.some(row => amount(row, key, cost) > 0));
  const separate = layout === "separate" && lines.length > 0;
  const height = agents ? 112 : separate ? 158 : 249;
  const gap = 52;
  const plotHeight = height + (agents ? (providers.length - 1) * (height + gap) : separate ? gap + 112 : 0);
  function draw({ left, span, step, x, top, floor }: PlotGeometry) {
    const ticks = cost ? 4 : 3;
    const peak = rows.reduce((max, row) => Math.max(max, ...providers.map((p) => amount(row, p.key, cost))), 0);
    const unit = scaleStep(peak, ticks);
    const axis = (y: number, h: number, quota: boolean, opposite = false) => {
      const count = quota ? 2 : ticks;
      return Array.from({ length: count + 1 }, (_, i) => {
        const at = y + h * (1 - i / count);
        const amountLabel = cost && unit < 1 ? Number((i * unit).toPrecision(3)).toString() : formatCompact(i * unit);
        const text = quota ? `${i * 50}%` : (cost ? "$" : "") + amountLabel;
        return (
          <g key={i}>
            {!opposite && <path d={`M${left} ${at}h${span}`} stroke={i ? "var(--color-border)" : "var(--color-neutral-mark)"}
              strokeDasharray={i ? "3 5" : undefined} />}
            <text x={opposite ? left + span + 9 : left - 10} y={at + 4} textAnchor={opposite ? "start" : "end"}>{text}</text>
          </g>
        );
      });
    };
    const curves = (y: number, h: number, provider?: ActivityProvider) =>
      lines.filter((line) => !provider || provider === line.key).map(({ key, window, id }) => {
        const short = window === "fiveHourHeadroom";
        const values = rows.map((row) => headroom(row, key, window));
        const cy = (v: number) => y + h * (1 - v / 100);
        const path = values.map((v, i) => v === null ? "" :
          `${values[i - 1] == null ? "M" : "L"}${x(i)} ${cy(v)}`).join(" ");
        return (
          <g key={id} data-window={window} data-provider={key} stroke={color(key)} fill="none" strokeLinecap="round" strokeLinejoin="round">
            {!separate && <path d={path} stroke="var(--color-bg)" strokeWidth={5} strokeOpacity={0.8} strokeDasharray={short ? "2 5" : undefined} />}
            <path d={path} strokeWidth={short ? 2.4 : 2.1} strokeDasharray={short ? "2 5" : undefined} />
            {values.map((v, i) => v !== null && (active === i || !v || values[i - 1] == null || values[i + 1] == null) && (
              <circle key={i} cx={x(i)} cy={cy(v)} r={active === i ? 4.6 : 3.2} strokeWidth={2}
                fill={short ? "var(--color-bg)" : color(key)} stroke={short ? color(key) : "var(--color-bg)"} />
            ))}
          </g>
        );
      });
    return (
      <>
        {(agents ? providers : [null]).map((provider, panel) => {
          const y = top + (height + gap) * panel;
          const series = provider ? [provider] : barProviders;
          const barWidth = Math.min(provider ? 19 : 26, step * 0.72 / Math.max(1, series.length));
          const canDraw = lines.some((line) => !provider || provider.key === line.key);
          return (
            <g key={provider?.key ?? "usage"} data-panel={provider?.key ?? "usage"}>
              <text x={left} y={panel ? y - 15 : 19} fontSize={13} fill={provider ? color(provider.key) : undefined}>
                {provider?.label ?? (cost ? "API cost" : "Tokens")}
              </text>
              {axis(y, height, false)}
              {rows.map((row, i) => series.map(({ key }, j) => {
                const h = amount(row, key, cost) * height / (ticks * unit);
                if (h <= 0) return null;
                const center = x(i) + (j - (series.length - 1) / 2) * barWidth * 1.22;
                return <rect key={`${i}:${key}`} data-provider={key} x={center - barWidth / 2} y={y + height - h}
                  width={barWidth} height={h} rx={Math.min(1.5, barWidth / 4)} fill={color(key)}
                  opacity={i === active ? 1 : !separate && canDraw ? 0.68 : 0.92} />;
              }))}
              {!separate && canDraw && <>{axis(y, height, true, true)}{curves(y, height, provider?.key)}</>}
            </g>
          );
        })}
        {separate && (
          <g data-panel="headroom">
            <text x={left} y={floor - 132} fontSize={13}>Headroom remaining</text>
            {axis(floor - 112, 112, true)}
            {curves(floor - 112, 112)}
          </g>
        )}
      </>
    );
  }
  return (
    <TimelinePlot rows={rows} markers={markers} active={active} pinned={pinned}
      onInspect={onInspect} onSelect={onSelect} plotHeight={plotHeight}
      ariaLabel={rows[0].hour != null ? "Inspect activity by hour" : "Inspect activity by day"}
      minStep={agents ? 5 : 2 * barProviders.length + 2} right={!separate && lines.length ? 48 : 28}
      labelSpace={agents ? 82 : 62}>
      {draw}
    </TimelinePlot>
  );
}

function Reading({ rows, index, providers, cost }: {
  rows: GraphPoint[]; index: number; providers: Provider[]; cost: boolean;
}) {
  const selected = rows[index];
  const hourly = rows[0].hour != null;
  const scope = selected ? [selected] : rows;
  const format = cost ? formatMoney : formatTokensShort;
  const totals = providers.map((p) => scope.reduce((sum, row) => sum + amount(row, p.key, cost), 0));
  return (
    <div className="activity-reading" style={{ "--agent-count": providers.length } as CSSProperties}>
      <div>
        <span><CalendarDays aria-hidden="true" />{selected?.label ?? (rows[0].hour == null ? "All days" : "All hours")}</span>
        <b>{format(totals.reduce((sum, n) => sum + n, 0))}</b>
      </div>
      {providers.map(({ key, label }, i) => {
        const weekly = scope.findLast((row) => headroom(row, key, "headroom") !== null);
        const lows = scope.map((row) => headroom(row, key, "fiveHourHeadroom")).filter((v) => v !== null);
        return (
          <div key={key}>
            <span><i style={{ background: color(key) }} />{label}<b>{format(totals[i])}</b></span>
            {key === "warp" ? <small>Monthly plan</small> : (
              <small>{selected ? (hourly ? "Week at hour’s end" : "Week at close") : "Last weekly"} {percent(weekly && headroom(weekly, key, "headroom"))}
                {"　·　"}{hourly && selected ? "5h hourly low" : "5h low"} {percent(lows.length ? Math.min(...lows) : null)}</small>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ActivityGraph({
  rows, providers, markers, scope, timeZone, hourlyDate, focus, setFocus, hover, setHover, children,
}: {
  rows: GraphPoint[];
  providers: Provider[];
  markers: QuotaMarker[];
  scope: ReadonlySet<ActivityProvider> | null;
  timeZone: string;
  hourlyDate?: string;
  children: ReactNode;
  focus: ActivityFocus;
  setFocus: (value: ActivityFocus) => void;
  hover: number;
  setHover: (index: number) => void;
}) {
  const { layout, setLayout, cost, setCost, events, setEvents, headroom: saved, setHeadroom } = useActivitySettings();
  const [shown, setShown] = useState(savedHeadroomLines);
  const active = focus ? rows.findIndex((row) => pointKey(row) === focus.point) : rows[hover] ? hover : -1;
  const pinned = !!focus && active >= 0;
  const activeMarker = markers.find((marker) => marker.key === focus?.marker);
  const selectedEvent = events && rows[active] && (activeMarker?.x === pointKey(rows[active])
    ? activeMarker : markers.find((marker) => marker.x === pointKey(rows[active])));
  // An excluded choice is dormant until the Agent filter includes it again.
  const choice = saved !== "all" && scope && !scope.has(saved) ? "all" : saved;
  // Event buttons temporarily focus a provider without changing the saved choice.
  // Keep that choice available even when the period has no readings for it.
  const who = focus?.fromCard && activeMarker ? activeMarker.provider : choice;
  const candidates = providerSeries.filter((p): p is Exclude<Provider, { key: "warp" }> =>
    p.key !== "warp" && (p.key === choice || p.key === who || providers.some(({ key }) => key === p.key)));
  const lines = candidates.flatMap(({ key }) =>
    windows.filter((window) => rows.some((row) => headroom(row, key, window) !== null))
      .map((window) => ({ key, window, id: lineKeys[window][key] })));
  const agents = candidates.filter(({ key }) => key === who || key === choice || lines.some((line) => line.key === key));
  const scoped = lines.filter((line) => layout === "agents" || who === "all" || line.key === who);
  const visible = scoped.filter((line) => shown.includes(line.id));
  const toggle = (keys: HeadroomLineKey[], on: boolean) => {
    const next = on ? [...new Set([...shown, ...keys])] : shown.filter((key) => !keys.includes(key));
    setShown(next);
    saveHeadroomLines(next);
  };
  const select = (i: number, marker?: QuotaMarker, source: "plot" | "card" = "plot") => {
    setHover(-1);
    const point = rows[i] && pointKey(rows[i]);
    const clear = marker ? marker.key === focus?.marker : point === focus?.point;
    setFocus(!point || clear ? null : { point, marker: marker?.key, fromCard: source === "card" });
  };
  const range = dateRangeLabel({ from: hourlyDate ?? rows[0].period!, to: hourlyDate ?? rows.at(-1)!.period! });
  return (
    <div className="activity-graph" data-pinned={pinned}>
      <div className="activity-toolbar">
        <h2>{hourlyDate ? "Hourly activity" : "Daily activity"}</h2>
        <span>{range}</span>
        <Segmented label="Activity measure" value={cost ? "cost" : "tokens"} onChange={(v) => setCost(v === "cost")}
          options={[{ value: "tokens", label: "Tokens" }, { value: "cost", label: "Cost" }]} />
        <Segmented label="Chart style" value={layout} onChange={(v) => setLayout(v as Layout)}
          options={[{ value: "separate", label: "Separate" }, { value: "overlay", label: "Overlay" }, { value: "agents", label: "By agent" }]} />
      </div>
      {hourlyDate && <p className="caption">Sessions are grouped by their last activity hour and may differ from daily usage. Each hour shows the last weekly reading and the lowest 5-hour balance recorded in that hour.</p>}
      <div className="activity-legend">
        {providers.map(({ key, label }) => (
          <span key={key}><i style={{ background: color(key) }} />{label}
            <b>{(cost ? formatMoney : formatTokensShort)(rows.reduce((sum, row) => sum + amount(row, key, cost), 0))}</b>
          </span>
        ))}
        <div>
          {windows.map((win) => {
            const keys = scoped.filter((line) => line.window === win).map((line) => line.id);
            if (!keys.length) return null;
            const all = keys.every((id) => shown.includes(id));
            return (
              <button key={win} type="button" data-window={win}
                aria-pressed={all || (keys.some((id) => shown.includes(id)) ? "mixed" : false)}
                onClick={() => toggle(keys, !all)}>
                <i />{win === "headroom"
                  ? (hourlyDate ? "Week at hour’s end" : "Week at day’s end")
                  : (hourlyDate ? "5h hourly low" : "5h daily low")}
              </button>
            );
          })}
          {markers.length > 0 && <button type="button" aria-pressed={events} onClick={() => {
            if (focus?.marker) setFocus(focus.fromCard ? null : { point: focus.point });
            setEvents(!events);
          }}><i />Quota events</button>}
        </div>
      </div>
      <div className="activity-tools">
        {layout === "agents" ? <span>All agents share the same {cost ? "cost" : "token"} scale.</span> :
          (agents.length > 0 || who === "all") && <>
            <span>Headroom</span>
            {[...agents, { key: "all", label: "All agents" } as const].map(({ key, label }) => (
              <button type="button" key={key} style={key === "all" ? undefined : tint(key)} aria-pressed={who === key}
                onClick={() => {
                  setHeadroom(key);
                  if (focus?.fromCard) setFocus({ point: focus.point });
                }}>{label}</button>
            ))}
            {!scoped.length && <small role="status">No readings for this period</small>}
          </>}
        <span>{pinned ? "Select again to unpin" : `Select ${hourlyDate ? "an hour" : "a day"} to pin it`}</span>
      </div>
      <Plot rows={rows} providers={providers} lines={visible} markers={events ? markers : []} layout={layout}
        cost={cost} active={active} pinned={pinned} onInspect={setHover} onSelect={select} />
      <div className="activity-inspection">
        <Reading rows={rows} index={active} providers={providers} cost={cost} />
        {events && markers.length > 0 && (
          <QuotaEvents markers={markers} timeZone={timeZone} activeMarker={activeMarker?.key}
            onSelect={(marker) => select(rows.findIndex((row) => pointKey(row) === marker.x), marker, "card")} />
        )}
        {selectedEvent && (
          <div className="activity-event-note">
            <Clock3 aria-hidden="true" />
            <b>{selectedEvent.label}</b>
            <span>{markerTime(selectedEvent, timeZone)}</span>
            {!hourlyDate && <span>Week at close {percent(headroom(rows[active], selectedEvent.provider, "headroom"))}
              {" · "}5h low {percent(headroom(rows[active], selectedEvent.provider, "fiveHourHeadroom"))}</span>}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}
