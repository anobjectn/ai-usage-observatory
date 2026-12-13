import { selectionProvider, type AgentSelection } from "./agent-filter";
import type { ActivityProvider } from "./provider";
import { dateKeyInTimeZone } from "./reporting-time";
import { rangeLength, shiftDateKey, type DateRange } from "./time-range";
import type { QuotaHistory } from "./types";

/** Dates, headroom and event markers must all use the same provider scope.
 * An explicit selection with no quota provider has no matching history. */
export function quotaScope(agent: AgentSelection | undefined, activeProvider: ActivityProvider | null) {
  if (activeProvider) return new Set([activeProvider]);
  if (!agent?.length) return null;
  return new Set(agent.map(entry => selectionProvider([entry])).filter(provider => provider !== null));
}

export function activityQuotaHistory(
  history: QuotaHistory | undefined, providers: ReadonlySet<ActivityProvider> | null,
): QuotaHistory | undefined {
  if (!history?.available) return undefined;
  if (!providers) return history;
  return {
    ...history,
    series: history.series?.filter(point => providers.has(point.provider)),
    windows: history.windows.filter(window => providers.has(window.provider)),
    codexBankedResets: providers.has("codex") ? history.codexBankedResets : { usedCount: 0, used: [] },
  };
}

/** All time spans the selected activity and its quota evidence. Explicit intervals
 * also include quiet edges. Avoid allocating a column per day for extreme URLs. */
export function activityDates(
  periods: string[], range: DateRange | null, timeZone: string, history?: QuotaHistory, now = new Date(),
) {
  const maxPaddedDays = 3660;
  const today = dateKeyInTimeZone(now, timeZone);
  const wide = range && rangeLength(range) > maxPaddedDays;
  const recorded = new Set(range ? periods.filter(day => day >= range.from && day <= range.to) : periods);
  if (history && (!range || wide || (today && range.to > today))) {
    const include = (time: number) => {
      const date = dateKeyInTimeZone(new Date(time), timeZone);
      if (date && (!range || (date >= range.from && date <= range.to))) recorded.add(date);
    };
    history.series?.forEach(point => include(point.capturedAt));
    history.windows.forEach(window => window.reachedAt.forEach(include));
    history.codexBankedResets.used.forEach(reset => include(reset.usedAt));
  }
  const days = [...recorded].sort();
  if (wide) return days;
  const first = days[0];
  const last = days.at(-1);
  const from = range?.from ?? first;
  let to = range?.to ?? last;
  if (!from || !to) return [];
  // Trim only empty future dates. A recorded day may be ahead of the local clock.
  if (today && to > today) to = last && last > today ? last : today;
  if (from > to) return [];
  const length = rangeLength({ from, to });
  if (length > maxPaddedDays) return days;
  return Array.from({ length }, (_, index) => shiftDateKey(from, index));
}
