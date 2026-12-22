import { useMemo, useState, type ReactNode } from "react";
import { Pin, PinOff } from "lucide-react";
import { formatCompact, periodTickLabel } from "../app/format";
import type { ActivityFocus } from "./activity-graph";
import type { QuotaMarker } from "../quota-markers";
import { QuotaEvents, scaleStep, TimelinePlot, type PlotGeometry } from "./timeline-plot";

type Day = { date: string; values: Record<string, number>; runs?: number };
type Series = { key: string; color: string };

type DayChartProps<T extends Day> = {
  selection: [ActivityFocus, (next: ActivityFocus) => void];
  points: T[];
  series: Series[];
  label: string;
  unit: string;
  stacked?: boolean;
  events?: { markers: QuotaMarker[]; timeZone: string };
  summary: (rows: T[]) => ReactNode;
  children: (rows: T[]) => ReactNode;
};

/** Only the selected date is held. Refreshes and changes of basis always use live rows. */
export function DayChart<T extends Day>({
  selection, points, series, label, unit, stacked = false, events, summary, children,
}: DayChartProps<T>) {
  const [pin, setPin] = selection;
  const [hover, setHover] = useState(-1);
  const rows = useMemo(() => points.map(({ date }) => ({ period: date, label: periodTickLabel(date) })), [points]);
  const index = pin ? points.findIndex((point) => point.date === pin.point) : -1;
  const pinned = index >= 0;
  const active = pinned ? index : points[hover] ? hover : -1;
  const selected = active >= 0 ? [points[active]] : points;
  const select = (i: number, marker?: QuotaMarker) => {
    setHover(-1);
    const clear = marker ? marker.key === pin?.marker : i === index;
    setPin(clear || !points[i] ? null : { point: points[i].date, marker: marker?.key });
  };
  const runs = points.some((point) => point.runs != null);
  const peak = points.reduce((max, point) => {
    const values = series.map(({ key }) => point.values[key] ?? 0);
    return stacked ? Math.max(max, values.reduce((a, b) => a + b, 0)) : Math.max(max, ...values);
  }, 0);
  const ticks = 4;
  const increment = Math.ceil(scaleStep(peak, ticks));
  const runIncrement = Math.ceil(scaleStep(points.reduce((max, point) => Math.max(max, point.runs ?? 0), 0), ticks));

  function draw({ left, span, step, x, top, floor }: PlotGeometry) {
    const height = floor - top;
    const width = Math.min(stacked ? 42 : 26, step * 0.72 / (stacked ? 1 : series.length));
    const runY = (point: Day) => floor - height * (point.runs ?? 0) / (ticks * runIncrement);
    return (
      <>
        <text x={left} y={19}>{unit}</text>
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const y = floor - height * i / ticks;
          return (
            <g key={i}>
              <path d={`M${left} ${y}h${span}`} stroke={i ? "var(--color-border)" : "var(--color-neutral-mark)"}
                strokeDasharray={i ? "3 5" : undefined} />
              <text x={left - 10} textAnchor="end" y={y + 4}>{formatCompact(i * increment)}</text>
              {runs && <text x={left + span + 9} y={y + 4} fill="var(--color-highlight)">{formatCompact(i * runIncrement)}</text>}
            </g>
          );
        })}
        {points.map((point, i) => {
          let bottom = floor;
          return series.map(({ key, color }, j) => {
            const h = height * (point.values[key] ?? 0) / (ticks * increment);
            if (!h) return null;
            const center = x(i) + (stacked ? 0 : (j - (series.length - 1) / 2) * width * 1.22);
            const y = bottom - h;
            if (stacked) bottom = y;
            return <rect key={`${i}:${key}`} data-series={key} x={center - width / 2} y={y}
              width={width} height={h} fill={color} opacity={active === i ? 1 : 0.86} />;
          });
        })}
        {runs && (
          <g stroke="var(--color-highlight)" fill="none">
            <polyline points={points.map((point, i) => `${x(i)},${runY(point)}`).join(" ")}
              strokeWidth={2} strokeLinejoin="round" />
            {points.map((point, i) => (step > 12 || i === active) && (
              <circle key={i} cx={x(i)} cy={runY(point)} r={active === i ? 4 : 2.5}
                strokeWidth={2} fill="var(--color-bg)" />
            ))}
          </g>
        )}
      </>
    );
  }

  if (!points.length) return null;
  const spansYears = points[0].date.slice(0, 4) !== points.at(-1)!.date.slice(0, 4);
  return (
    <div className="activity-graph day-chart" data-pinned={pinned}>
      <TimelinePlot rows={rows} active={active} pinned={pinned} onInspect={setHover} onSelect={select}
        minStep={stacked ? 5 : 2 * series.length + 2} plotHeight={184} right={runs ? 44 : 39}
        labelSpace={unit.length * 8} ariaLabel={`Inspect ${label} by day`} markers={events?.markers ?? []}>
        {draw}
      </TimelinePlot>
      {events && events.markers.length > 0 && (
        <div className="activity-inspection">
          <QuotaEvents {...events} activeMarker={pinned ? pin?.marker : undefined}
            selectedPoint={pinned ? pin?.point : undefined}
            onSelect={(marker) => select(points.findIndex((point) => point.date === marker.x), marker)} />
        </div>
      )}
      <section className="activity-detail" aria-label={`${label} details`}>
        <header>
          <label className="activity-scope">
            {pinned && <span><Pin aria-hidden="true" />Pinned</span>}
            <select aria-label={`${label} day`} value={points[active]?.date ?? ""}
              onChange={({ target }) => select(points.findIndex((point) => point.date === target.value))}>
              <option value="">All days</option>
              {rows.map((row) => (
                <option key={row.period} value={row.period}>{row.label}{spansYears && ` ${row.period.slice(0, 4)}`}</option>
              ))}
            </select>
          </label>
          <div className="activity-total" aria-live="polite">{summary(selected)}</div>
          {pinned ? (
            <button type="button" onClick={() => select(-1)}><PinOff aria-hidden="true" />Show all days</button>
          ) : <small>Select a day to pin it</small>}
        </header>
        {children(selected)}
      </section>
    </div>
  );
}
