import { rangeLength, shiftDateKey, type DateRange } from "./time-range";

/** 0 is a collected day without usage; 1–5 follow the day's tokens. */
export type UsageLevel = 0 | 1 | 2 | 3 | 4 | 5;

const levels = 5;
const yearDays = 365;
const fallbackDays = 30;

/** The token count at which a day reaches full brightness: the 98th percentile of active days, so
 * one exceptional day cannot dim all the others. */
export function usageCeiling(totals: number[]) {
  const active = totals.filter((total) => total > 0).sort((a, b) => a - b);
  return active.length ? active[Math.floor(0.98 * (active.length - 1))] : 0;
}

/** Daily totals span several orders of magnitude, so levels are even steps of the square root. A
 * linear scale would leave most days at the first level. */
export function usageLevel(total: number, ceiling: number): UsageLevel {
  if (total <= 0 || ceiling <= 0) return 0;
  return Math.max(1, Math.min(levels, Math.ceil(levels * Math.sqrt(total / ceiling)))) as UsageLevel;
}

/** The token count above which a day shows the given level. */
export const usageLevelFloor = (level: number, ceiling: number) => ceiling * ((level - 1) / levels) ** 2;

export const contains = (range: DateRange, date: string) => date >= range.from && date <= range.to;

export function datesIn(range: DateRange) {
  return Array.from({ length: Math.max(0, rangeLength(range)) }, (_, index) => shiftDateKey(range.from, index));
}

/** One selected day has no neighbors to compare, so the strip keeps showing the period it was
 * chosen from, or the 30 days around it when the day came from the date picker. */
export function stripRange(selected: DateRange, previous: DateRange | null, latest: string): DateRange {
  if (selected.from !== selected.to) return selected;
  if (previous && previous.from !== previous.to && contains(previous, selected.from)) return previous;
  const recent = { from: shiftDateKey(latest, 1 - fallbackDays), to: latest };
  return contains(recent, selected.from)
    ? recent
    : { from: shiftDateKey(selected.from, 1 - fallbackDays), to: selected.from };
}

/** The part of a long range that fits in one row: its latest days, moved back only far enough to
 * keep a selected day in view. */
export function fitRange(range: DateRange, maxDays: number, selectedDay: string | null): DateRange {
  if (rangeLength(range) <= maxDays) return range;
  const latestFrom = shiftDateKey(range.to, 1 - maxDays);
  if (!selectedDay || !contains(range, selectedDay) || selectedDay >= latestFrom) return { from: latestFrom, to: range.to };
  const from = shiftDateKey(selectedDay, 1 - maxDays);
  return from >= range.from ? { from, to: selectedDay } : { from: range.from, to: shiftDateKey(range.from, maxDays - 1) };
}

/** The 365 days to draw: up to the latest collected day, or an earlier page when the range ended
 * before that. Pages step back by whole weeks, so two pages share a day. `shown` is the page on
 * screen: it stays while it holds the range's end, so choosing a day never moves the grid under it. */
export function yearRange(range: DateRange, latest: string, shown: DateRange | null = null): DateRange {
  const onPage = shown && contains(shown, range.to) && (rangeLength({ from: shown.to, to: latest }) - 1) % 364 === 0;
  if (onPage) return shown;
  const daysBack = Math.max(0, rangeLength({ from: range.to, to: latest }) - 1);
  const to = shiftDateKey(latest, -364 * Math.floor(daysBack / 364));
  return { from: shiftDateKey(to, 1 - yearDays), to };
}

/** Rows run Monday to Sunday, as in the date picker's calendar weeks. */
export const weekdayRow = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;

/** Outlines a run of days in a grid of week columns, in units of one cell. */
export function rangeOutline(year: DateRange, range: DateRange) {
  const from = range.from > year.from ? range.from : year.from;
  const to = range.to < year.to ? range.to : year.to;
  if (from > to) return null;
  const offset = weekdayRow(year.from);
  const start = offset + rangeLength({ from: year.from, to: from }) - 1;
  const end = offset + rangeLength({ from: year.from, to }) - 1;
  const [firstWeek, firstRow] = [Math.floor(start / 7), start % 7];
  const [lastWeek, lastRow] = [Math.floor(end / 7), end % 7];
  if (firstWeek === lastWeek) return `M${firstWeek} ${firstRow}H${firstWeek + 1}V${lastRow + 1}H${firstWeek}Z`;
  const top = firstRow === 0 ? `M${firstWeek} 0` : `M${firstWeek} ${firstRow}H${firstWeek + 1}V0`;
  const bottom = lastRow === 6 ? `V7` : `V${lastRow + 1}H${lastWeek}V7`;
  return `${top}H${lastWeek + 1}${bottom}H${firstWeek}Z`;
}

/** Evenly spaced positions for axis labels, always including both ends. */
export function tickIndexes(count: number, maxTicks: number) {
  const ticks = Math.min(count, Math.max(2, maxTicks));
  if (ticks < 2) return count ? [0] : [];
  return Array.from({ length: ticks }, (_, index) => Math.round(index * (count - 1) / (ticks - 1)));
}
