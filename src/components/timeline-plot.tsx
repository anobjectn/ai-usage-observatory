import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronRight, Pin } from "lucide-react";
import type { ActivityProvider } from "../provider";
import type { QuotaMarker } from "../quota-markers";

export const color = (key: ActivityProvider) => `var(--activity-${key})`;
export const tint = (key: ActivityProvider) => ({ "--agent-ink": color(key) }) as CSSProperties;

export function scaleStep(peak: number, intervals: number) {
  if (peak <= 0) return 1;
  const target = peak / intervals;
  const magnitude = 10 ** Math.floor(Math.log10(target));
  return magnitude * [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((v) => v * magnitude >= target)!;
}

export type PlotGeometry = {
  left: number;
  span: number;
  step: number;
  x: (index: number) => number;
  top: number;
  floor: number;
};

type TimelineProps = {
  rows: { period?: string; hour?: string; label?: string }[];
  ariaLabel: string;
  minStep: number;
  right: number;
  plotHeight: number;
  labelSpace: number;
  markers: QuotaMarker[];
  active: number;
  pinned: boolean;
  onInspect: (index: number) => void;
  onSelect: (index: number, marker?: QuotaMarker) => void;
  children: (geometry: PlotGeometry) => ReactNode;
};

/** Keep bars, hit targets, event badges and the pinned date on one responsive time scale. */
export function TimelinePlot({
  rows, ariaLabel, minStep, right, plotHeight, labelSpace, markers, active, pinned, onInspect, onSelect, children,
}: TimelineProps) {
  const container = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(1000);
  useLayoutEffect(() => {
    const node = container.current!;
    const resize = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width));
    resize.observe(node);
    return () => resize.disconnect();
  }, []);

  const left = available < 520 ? 46 : 58;
  const width = Math.max(available, left + right + rows.length * minStep);
  const span = width - left - right;
  const step = span / rows.length;
  const x = (i: number) => left + (i + 0.5) * step;
  const rowIndex = new Map(rows.map((row, i) => [row.period ?? row.hour!, i]));
  // Stagger badges when several agents reach a limit on one day or on adjacent narrow days.
  const laneEnds: number[] = [left + labelSpace];
  const badges = markers.map((marker, i) => {
    const index = rowIndex.get(marker.x)!;
    const cx = x(index);
    const radius = i >= 99 ? 15 : 11;
    let lane = laneEnds.findIndex((end) => end + radius + 3 <= cx);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = cx + radius;
    return { marker, index, cx, radius, cy: 15 + lane * 30 };
  });
  const top = 40 + Math.max(0, laneEnds.length - 1) * 30;
  const floor = top + plotHeight;
  const interval = Math.max(1, Math.ceil(82 / step));
  const pinX = pinned ? x(active) : null;
  const pinWidth = Math.min(126, Math.max(80, (rows[active]?.label?.length ?? 0) * 7 + 33));
  const pinCenter = pinX === null ? 0 : Math.max(pinWidth / 2, Math.min(width - pinWidth / 2, pinX));
  // A selection from the day picker or an event can be outside the visible plot.
  useLayoutEffect(() => {
    const node = container.current;
    if (!node || pinX === null) return;
    if (pinX < node.scrollLeft + pinWidth / 2 || pinX > node.scrollLeft + node.clientWidth - pinWidth / 2)
      node.scrollLeft = pinX - node.clientWidth / 2;
  }, [pinX, pinWidth, available]);
  const hit = (event: React.MouseEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const pos = (event.clientX - bounds.left) * width / bounds.width;
    return Math.max(0, Math.min(rows.length - 1, Math.floor((pos - left) / step)));
  };
  return (
    <div className="activity-plot" ref={container}>
      <svg width={width} height={floor + 50} viewBox={`0 0 ${width} ${floor + 50}`}
        tabIndex={0} role="slider" aria-label={ariaLabel}
        aria-valuemin={0} aria-valuemax={rows.length} aria-valuenow={active + 1}
        aria-valuetext={active < 0 ? "Whole period" : pinned ? `Pinned ${rows[active].label}` : rows[active].label}
        onPointerMove={(event) => { if (!pinned && event.pointerType !== "touch") onInspect(hit(event)); }}
        onPointerLeave={() => onInspect(-1)}
        onClick={(event) => onSelect(hit(event))}
        onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End", "Escape"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Escape" ? -1 : event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
            : Math.min(rows.length - 1, Math.max(0, active + (event.key === "ArrowLeft" ? -1 : 1)));
          onInspect(-1);
          if (next !== active) onSelect(next);
        }}>
        {active >= 0 && <rect x={x(active) - step / 2} y={top - 12} width={step} height={floor - top + 12} rx={4}
          fill={pinned ? "var(--color-accent)" : "var(--color-text)"} fillOpacity={pinned ? 0.14 : 0.06} />}
        {pinX !== null && <path d={`M${pinX} 28V${floor}`} stroke="var(--color-accent)" strokeWidth={1.5} />}
        {children({ left, span, step, x, top, floor })}
        {!pinned && active >= 0 && !badges.some((b) => b.index === active) && (
          <path d={`M${x(active)} 28V${floor}`} stroke="var(--color-text-muted)" strokeDasharray="3 4" />
        )}
        {/* Several providers can have badges on the same day. Preserve the exact
            event as well as its column, even on a very narrow time scale. */}
        {badges.map(({ marker, cx, cy, index, radius }, i) => (
          <g key={marker.key} data-event={marker.key} aria-label={marker.label} className="activity-plot__event"
            onClick={(event) => { event.stopPropagation(); onSelect(index, marker); }}>
            <path d={`M${cx} ${cy + radius}V${pinned && active === index ? top : floor}`} stroke={color(marker.provider)}
              strokeWidth={active === index ? 1.8 : 1.1} strokeDasharray="4 4" opacity={0.85} />
            <circle cx={cx} cy={cy} r={radius} fill={color(marker.provider)} />
            <text x={cx} y={cy + 4} fill="var(--color-bg)" fontWeight={700} textAnchor="middle">{i + 1}</text>
          </g>
        ))}
        {rows.map((row, i) => (i === rows.length - 1 || (i % interval === 0 && (rows.length - 1 - i) * step > 57)) &&
          (pinX === null || Math.abs(x(i) - pinCenter) > pinWidth / 2 + 34) && (
            <text key={i} textAnchor="middle" x={x(i)} y={floor + 25}>{row.label}</text>
          ))}
        {pinX !== null && (
          <g className="activity-pin" aria-hidden="true">
            <path d={`M${pinX} ${floor}v50`} stroke="var(--color-accent)" strokeWidth={2} />
            <rect x={pinCenter - pinWidth / 2} y={floor + 9} width={pinWidth} height={26} rx={7} fill="var(--color-accent)" />
            <Pin x={pinCenter - pinWidth / 2 + 8} y={floor + 15} size={14} color="var(--color-bg-deep)" />
            <text x={pinCenter + 9} y={floor + 26} textAnchor="middle" fontWeight={650} fill="var(--color-bg-deep)">
              {rows[active].label}
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}

export function markerTime(marker: QuotaMarker, timeZone: string) {
  return marker.entries
    .flatMap((entry) => {
      const plans = entry.planLabels;
      // When every instant in an entry shares one known tier, marker.label already names it;
      // when tiers differ or only some instants know their tier, pair each instant with its own.
      const perInstantPlan = Boolean(plans && new Set(plans).size > 1);
      return entry.timestamps.map((time, index) => ({
        time,
        label: entry.label,
        plan: perInstantPlan ? plans?.[index] ?? null : null,
      }));
    })
    .sort((a, b) => a.time - b.time)
    .map(({ time, label, plan }) => {
      const stamp = new Date(time).toLocaleString(undefined, {
        month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone, timeZoneName: "short",
      });
      const withPlan = plan ? `${stamp} (${plan})` : stamp;
      return marker.kind === "mixed" ? `${label} · ${withPlan}` : withPlan;
    })
    .join(" · ");
}

export function QuotaEvents({ markers, timeZone, activeMarker, selectedPoint, onSelect }: {
  markers: QuotaMarker[];
  timeZone: string;
  activeMarker?: string;
  /** The pinned column. Every event in it is outlined, whichever way it was selected. */
  selectedPoint?: string;
  onSelect: (marker: QuotaMarker) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = container.current;
    if (!list) return;
    const cards = [...list.children].filter((_, i) =>
      activeMarker ? markers[i].key === activeMarker : markers[i].x === selectedPoint);
    if (!cards.length) return;
    // Scroll only this list, never the page or the plot. The list stacks on phones.
    const first = cards[0].getBoundingClientRect();
    const last = cards.at(-1)!.getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    // Center the cards, or start at the first one when they do not all fit.
    const shift = (start: number, end: number, size: number) =>
      start >= 0 && end <= size ? 0 : start - Math.max(0, (size - (end - start)) / 2);
    const left = shift(first.left - bounds.left, last.right - bounds.left, list.clientWidth);
    const top = shift(first.top - bounds.top, last.bottom - bounds.top, list.clientHeight);
    if (left || top) list.scrollBy({ left, top });
    // A refresh replaces `markers`; only a new selection should move the list.
  }, [activeMarker, selectedPoint]);
  return (
    <div className="activity-events" role="group" aria-label="Focus on a quota event" ref={container}>
      {markers.map((marker, i) => (
        <button type="button" key={marker.key} style={tint(marker.provider)} aria-pressed={activeMarker === marker.key}
          aria-current={marker.x === selectedPoint || undefined}
          onClick={() => onSelect(marker)}>
          <b>{i + 1}</b>
          <span>{marker.label}<small>{markerTime(marker, timeZone)}</small></span>
          <ChevronRight aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
