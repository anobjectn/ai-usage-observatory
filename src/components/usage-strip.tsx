import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type SyntheticEvent } from "react";
import { ChevronDown } from "lucide-react";
import type { MetricRow } from "../types";
import { formatCompact, formatMoney } from "../app/format";
import { savedUsageYearOpen, saveUsageYearOpen } from "../app/preferences";
import { readableDate, rangeLength, shiftDateKey, type DateRange } from "../time-range";
import {
  contains, datesIn, fitRange, rangeOutline, stripRange, tickIndexes, usageCeiling, usageLevel, usageLevelFloor, weekdayRow, yearRange,
} from "../usage-strip";

const levels = [0, 1, 2, 3, 4, 5] as const;
/** The narrowest tile and gap that still read as one day in the single row. */
const tilePitch = 11;
const tickWidth = 96;

/** `cached` says that a day without visible tokens still read or wrote cache, which is hidden. */
type Day = { date: string; collected: boolean; tokens: number; cost: number; cached: boolean };

const inUtc = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
const dayName = (date: string) => inUtc(date, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
const dayUsage = (day: Day) => day.tokens > 0 ? `${formatCompact(day.tokens)} tokens · ${formatMoney(day.cost)}`
  : day.cached ? `only cache use · ${formatMoney(day.cost)}` : "no usage";

/** One keyboard stop per grid. Arrow keys move by day, and by week across the year's columns. */
const DayTiles = memo(function DayTiles({ days, ceiling, selectedDay, columns, label, onSelect, onInspect }: {
  days: Day[];
  ceiling: number;
  selectedDay: string | null;
  columns: "days" | "weeks";
  label: string;
  onSelect: (date: string) => void;
  onInspect: (date: string | null) => void;
}) {
  const [focusDate, setFocusDate] = useState<string | null>(null);
  const selectable = (date: string | null) => Boolean(date && days.some((day) => day.collected && day.date === date));
  const stop = selectable(focusDate) ? focusDate
    : selectable(selectedDay) ? selectedDay
      : days.findLast((day) => day.collected)?.date;
  const dateOf = (event: SyntheticEvent) => (event.target as HTMLElement).closest<HTMLElement>("[data-date]")?.dataset.date ?? null;
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const date = dateOf(event);
    if (!date || event.altKey || event.ctrlKey || event.metaKey) return;
    const collected = days.filter((day) => day.collected);
    const across = columns === "weeks" ? 7 : 1;
    const target = event.key === "ArrowLeft" ? shiftDateKey(date, -across)
      : event.key === "ArrowRight" ? shiftDateKey(date, across)
        : columns === "weeks" && event.key === "ArrowUp" ? shiftDateKey(date, -1)
          : columns === "weeks" && event.key === "ArrowDown" ? shiftDateKey(date, 1)
            : event.key === "Home" ? collected[0]?.date
              : event.key === "End" ? collected.at(-1)?.date
                : null;
    if (!target) return;
    event.preventDefault();
    event.currentTarget.querySelector<HTMLElement>(`button[data-date="${target}"]`)?.focus();
  };
  return (
    <div
      className={`usage-tiles usage-tiles--${columns}`}
      role="group"
      aria-label={label}
      onPointerOver={(event) => onInspect(dateOf(event))}
      onPointerLeave={() => onInspect(null)}
      onFocus={(event) => { setFocusDate(dateOf(event)); onInspect(dateOf(event)); }}
      onBlur={() => onInspect(null)}
      onKeyDown={move}
    >
      {days.map((day, index) => {
        const style = columns === "weeks" && index === 0 ? { gridRowStart: weekdayRow(day.date) + 1 } : undefined;
        return day.collected ? (
          <button
            key={day.date}
            type="button"
            className="usage-tile"
            data-date={day.date}
            data-level={usageLevel(day.tokens, ceiling)}
            aria-label={`${dayName(day.date)}, ${dayUsage(day)}`}
            aria-pressed={day.date === selectedDay}
            tabIndex={day.date === stop ? 0 : -1}
            style={style}
            onClick={() => onSelect(day.date)}
          />
        ) : <i key={day.date} className="usage-tile" data-level="none" aria-hidden="true" style={style} />;
      })}
    </div>
  );
});

/** Daily token use as tiles in the accent color: one row for the chosen period, or the full year.
 * `rows` holds every collected day after the agent and path filters. A `range` of one day is not
 * always a selected day: it can be all there is. */
export function UsageStrip({ rows, collected, range, selectedDay, previousRange, returnLabel, onSelectDay, onReturn }: {
  rows: MetricRow[];
  collected: DateRange;
  range: DateRange;
  selectedDay: string | null;
  previousRange: DateRange | null;
  returnLabel: string;
  onSelectDay: (date: string) => void;
  onReturn: () => void;
}) {
  const [open, setOpen] = useState(savedUsageYearOpen);
  // The year's 365 tiles are created on first use, then kept so that closing can animate.
  const [yearMounted, setYearMounted] = useState(open);
  const [inspected, setInspected] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const yearScroll = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const measure = () => setWidth(node.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const base = stripRange(range, previousRange, collected.to);
  const fitted = fitRange(base, Math.max(7, Math.floor(width / tilePitch)), selectedDay);
  const page = useRef<DateRange | null>(null);
  const year = yearRange(range, collected.to, page.current);
  const byDate = useMemo(() => new Map(rows.map((row) => [row.period, row])), [rows]);
  const describe = useCallback((date: string): Day => {
    const row = byDate.get(date);
    return {
      date,
      collected: contains(collected, date),
      tokens: row?.totalTokens ?? 0,
      cost: row?.totalCost ?? 0,
      cached: Boolean(row && (row.cacheReadTokens + row.cacheCreationTokens > 0 || row.modelBreakdowns.some((model) => model.cacheHidden))),
    };
  }, [byDate, collected.from, collected.to]);
  const stripDays = useMemo(() => datesIn(fitted).map(describe), [describe, fitted.from, fitted.to]);
  const yearDays = useMemo(() => datesIn(year).map(describe), [describe, year.from, year.to]);
  // Both views share the year's scale, so a day keeps its color when the strip expands. A period can
  // reach back past the year; its own days set the scale when the year has no usage.
  const ceiling = useMemo(() => {
    const [byYear, byStrip] = [yearDays, stripDays].map((days) => usageCeiling(days.map((day) => day.tokens)));
    return byYear || byStrip;
  }, [yearDays, stripDays]);

  const weeks = Math.ceil((weekdayRow(year.from) + yearDays.length) / 7);
  const weekOf = (date: string) => Math.floor((weekdayRow(year.from) + rangeLength({ from: year.from, to: date }) - 1) / 7);
  const outline = selectedDay ? null : rangeOutline(year, range);
  // On a narrow screen the year scrolls sideways. Open it at the period it outlines.
  const lastWeek = weekOf(range.to < year.to ? range.to : year.to);
  useLayoutEffect(() => {
    const node = yearScroll.current;
    if (!node || !open) return;
    node.scrollLeft = node.scrollWidth * (lastWeek + 2) / weeks - node.clientWidth;
  }, [open, width, lastWeek, weeks]);

  const toggle = () => {
    setYearMounted(true);
    setOpen(!open);
    saveUsageYearOpen(!open);
  };
  const latestReturn = useRef({ onReturn, onSelectDay });
  useLayoutEffect(() => {
    page.current = year;
    latestReturn.current = { onReturn, onSelectDay };
  });
  const select = useCallback((date: string) => {
    if (date === selectedDay) latestReturn.current.onReturn();
    else latestReturn.current.onSelectDay(date);
  }, [selectedDay]);

  const shown = open ? yearDays : stripDays;
  const busiest = shown.reduce<Day | null>((best, day) => day.tokens > (best?.tokens ?? 0) ? day : best, null);
  const reading = inspected ?? selectedDay;
  const clipped = !open && rangeLength(fitted) < rangeLength(base)
    ? `${rangeLength(fitted)} of ${rangeLength(base)} days shown`
    : null;
  const ticks = tickIndexes(stripDays.length, Math.min(7, Math.floor(width / tickWidth)));

  return (
    <div className="usage-strip" ref={root}>
      <div className="usage-strip__fold" data-open={!open} inert={open}>
        <div>
          <div className="usage-strip__row" style={{ "--usage-columns": stripDays.length } as React.CSSProperties}>
            <DayTiles days={stripDays} ceiling={ceiling} selectedDay={selectedDay} columns="days"
              label="Daily token use" onSelect={select} onInspect={setInspected} />
            <div className="usage-strip__axis" aria-hidden="true">
              {ticks.map((index) => (
                <span key={index} style={{ gridColumnStart: index + 1 }}>{readableDate(stripDays[index].date)}</span>
              ))}
            </div>
          </div>
        </div>
      </div>
      {yearMounted && (
        <div className="usage-strip__fold" id="usage-year" data-open={open} inert={!open}>
          <div>
            <div className="usage-year__scroll" ref={yearScroll}>
              <div className="usage-year" style={{ "--usage-columns": weeks } as React.CSSProperties}>
                <div className="usage-year__months" aria-hidden="true">
                  {yearDays.filter((day) => day.date.endsWith("-01")).map((day) => (
                    <span key={day.date} data-end={weekOf(day.date) >= weeks - 2} style={{ gridColumnStart: weekOf(day.date) + 1 }}>
                      {inUtc(day.date, { month: "short" })}
                    </span>
                  ))}
                </div>
                <div className="usage-year__weekdays" aria-hidden="true">
                  {/* 2024-01-01 was a Monday. */}
                  {[0, 2, 4].map((row) => (
                    <span key={row} style={{ gridRowStart: row + 1 }}>{inUtc(shiftDateKey("2024-01-01", row), { weekday: "short" })}</span>
                  ))}
                </div>
                <div className="usage-year__days">
                  <DayTiles days={yearDays} ceiling={ceiling} selectedDay={selectedDay} columns="weeks"
                    label={`Daily token use, ${readableDate(year.from, true)} to ${readableDate(year.to, true)}`}
                    onSelect={select} onInspect={setInspected} />
                  {outline && (
                    <svg viewBox={`0 0 ${weeks} 7`} preserveAspectRatio="none" aria-hidden="true"><path d={outline} /></svg>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      <div className="usage-strip__footer">
        <p>
          {reading ? <><b>{dayName(reading)}</b> · {contains(collected, reading) ? dayUsage(describe(reading)) : "no data collected"}</>
            : busiest ? <>Busiest day: <b>{readableDate(busiest.date)}</b> · {formatCompact(busiest.tokens)} tokens{clipped && ` · ${clipped}`}</>
              : <>{shown.some((day) => day.cached) ? "Only cache use" : "No usage"} in {clipped ? `the latest days · ${clipped}` : "this period"}</>}
        </p>
        {selectedDay && (
          <button type="button" className="usage-strip__return" onClick={onReturn}>Back to {returnLabel}</button>
        )}
        {ceiling > 0 && (
          <div className="usage-strip__legend" role="img"
            aria-label={`Brighter tiles mean more tokens. The brightest are over ${formatCompact(usageLevelFloor(5, ceiling))}.`}>
            <span>0</span>
            {levels.map((level) => (
              <i key={level} className="usage-tile" data-level={level}
                title={level === 0 ? "No tokens"
                  : level === 5 ? `Over ${formatCompact(usageLevelFloor(5, ceiling))} tokens`
                    : `Up to ${formatCompact(usageLevelFloor(level + 1, ceiling))} tokens`} />
            ))}
            <span>&gt;{formatCompact(usageLevelFloor(5, ceiling))}</span>
          </div>
        )}
        <button type="button" className="usage-strip__toggle" aria-expanded={open}
          aria-controls={yearMounted ? "usage-year" : undefined} onClick={toggle}>
          Full year <ChevronDown aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
