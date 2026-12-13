import { dateKeyInTimeZone, hourInTimeZone, systemTimeZone } from "./reporting-time";
import type { DashboardData, QuotaHistory, QuotaProvider, WindowQuotaSnapshot } from "./types";

export type ProviderHeadroom = {
  provider: "anthropic" | "openai" | "warp" | "antigravity";
  percent: number | null;
  state: "current" | "stale" | "unknown";
};

function constrainedHeadroom(provider: QuotaProvider | undefined) {
  if (!provider?.snapshot || !["ok", "stale"].includes(provider.status)) return null;
  if (provider.snapshot.kind === "pool") {
    return Math.max(0, Math.min(100, 100 - provider.snapshot.pool.usedPercent));
  }
  const snapshot = provider.snapshot as WindowQuotaSnapshot;
  // Antigravity's model windows limit other models (Argon, the partner pool), so its headroom is
  // its primary windows' alone.
  const modelWindows = provider.provider === "antigravity" ? [] : Object.values(snapshot.modelWindows ?? {});
  const windows = [snapshot.fiveHour, snapshot.weekly, ...modelWindows]
    .filter((window): window is NonNullable<typeof window> => window !== null);
  if (!windows.length) return null;
  const highestUsage = Math.max(...windows.map((window) => window.usedPercent));
  return Math.max(0, Math.min(100, 100 - highestUsage));
}

/** Antigravity's lines read its declared five-hour and weekly windows only; its model windows
 * limit other models and never enter the series. */
export type DailyHeadroom = { anthropic: number | null; codex: number | null; antigravity: number | null };
export type HeadroomProvider = keyof DailyHeadroom;

/** Window headroom (100 − used%) per calendar day in the reporting timezone.
 * Weekly headroom is the day's last observation. Five-hour headroom is the
 * day's lowest observation: the window cycles several times inside one daily
 * bucket, so its last reading would alias badly, but its low point shows how
 * close the day came to the short limit. Days without an observation stay
 * absent — the chart bridges gaps visually rather than inventing readings. */
export function dailyHeadroomSeries(
  history: QuotaHistory | undefined,
  periods: string[],
  timeZone = systemTimeZone(),
  window: "weekly" | "fiveHour" = "weekly",
): Map<string, DailyHeadroom> {
  return timelineHeadroomSeries(history, periods, timeZone, window);
}

/** For a single day, use the same reporting-zone hours as session activity and quota events. */
export function timelineHeadroomSeries(
  history: QuotaHistory | undefined,
  periods: string[],
  timeZone: string,
  window: "weekly" | "fiveHour",
  hourlyDate?: string,
): Map<string, DailyHeadroom> {
  const result = new Map<string, DailyHeadroom>();
  if (!history?.series?.length || periods.length === 0) return result;
  const wanted = new Set(periods);
  const chosen = new Map<string, { capturedAt: number; usedPercent: number }>();
  for (const point of history.series) {
    if (point.window !== window) continue;
    const instant = new Date(point.capturedAt);
    const day = dateKeyInTimeZone(instant, timeZone);
    if (!day || (hourlyDate && hourlyDate !== day)) continue;
    const period = hourlyDate ? String(hourInTimeZone(instant, timeZone)) : day;
    if (!wanted.has(period)) continue;
    const key = `${point.provider}\0${period}`;
    const current = chosen.get(key);
    const replaces = !current
      || (window === "weekly"
        ? point.capturedAt > current.capturedAt
        : point.usedPercent > current.usedPercent);
    if (replaces) {
      chosen.set(key, { capturedAt: point.capturedAt, usedPercent: point.usedPercent });
    }
  }
  for (const [key, point] of chosen) {
    const [provider, day] = key.split("\0") as [HeadroomProvider, string];
    const entry = result.get(day) ?? { anthropic: null, codex: null, antigravity: null };
    entry[provider] = Math.max(0, Math.min(100, 100 - point.usedPercent));
    result.set(day, entry);
  }
  return result;
}

export function providerHeadroom(quotas: DashboardData["quotas"]): ProviderHeadroom[] {
  const providers = new Map(quotas.usage?.providers.map((provider) => [provider.provider, provider]) ?? []);
  // Antigravity's ring appears only once quota-service reports it.
  const rings: ReadonlyArray<readonly [ProviderHeadroom["provider"], QuotaProvider["provider"]]> = [
    ["anthropic", "anthropic"],
    ["openai", "codex"],
    ["warp", "warp"],
    ...(providers.has("antigravity") ? [["antigravity", "antigravity"] as const] : []),
  ];
  return rings.map(([provider, quotaKey]) => {
    const quota = providers.get(quotaKey);
    const percent = constrainedHeadroom(quota);
    return {
      provider,
      percent,
      state: percent === null ? "unknown" : quota?.status === "stale" ? "stale" : "current",
    };
  });
}
