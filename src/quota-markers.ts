import type { QuotaHistory } from "./types";
import { quotaReachPlanLabel, windowReachRecords } from "./quota-reaches";
import { dateKeyInTimeZone, hourInTimeZone, systemTimeZone } from "./reporting-time";

export type QuotaMarker = {
  key: string;
  x: string;
  kind: MarkerKind | "mixed";
  provider: MarkerProvider;
  label: string;
  /** One row per event kind in this bucket, so a tooltip can restate what the
   * in-chart marker label says and add the instants behind it. */
  entries: QuotaMarkerEntry[];
};

export type QuotaMarkerEntry = {
  kind: MarkerKind;
  /** Suffix shared with the marker label, e.g. "weekly quota reached". */
  label: string;
  count: number;
  /** Ascending; one instant per reach or applied reset. */
  timestamps: number[];
  /** Then-active subscription tier name per timestamp (parallel to `timestamps`), omitted when unknown. */
  planLabels?: Array<string | null>;
};

type MarkerKind = "quota" | "weekly" | "reset";
/** Providers whose quota history records reaches. Warp's pool has none. */
export type MarkerProvider = "anthropic" | "codex" | "antigravity";
type ProviderFilter = MarkerProvider | "warp" | null;

/** The agent names a marker spells out, in the order markers sharing one point are listed. */
export const markerProviderNames: Record<MarkerProvider, string> = {
  anthropic: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
};
const markerProviderOrder: MarkerProvider[] = ["anthropic", "codex", "antigravity"];
type MarkerEvent = {
  timestamp: number;
  kind: MarkerKind;
  provider: MarkerProvider;
  planLabel: string | null;
};

const kindLabels: Record<MarkerKind, string> = {
  quota: "5h quota reached",
  weekly: "weekly quota reached",
  reset: "reset applied",
};

function events(history?: QuotaHistory): MarkerEvent[] {
  if (!history?.available) return [];
  // Reaches cover Claude, Codex and Antigravity's primary windows; banked resets are Codex's alone.
  const quotaEvents = history.windows.flatMap((window) =>
    windowReachRecords(window).map((reach) => ({
      timestamp: reach.reachedAt,
      kind: window.window === "weekly" ? ("weekly" as const) : ("quota" as const),
      provider: window.provider,
      planLabel: quotaReachPlanLabel(reach.plan),
    })),
  );
  const resetEvents = history.codexBankedResets.used.map((reset) => ({
    timestamp: reset.usedAt,
    kind: "reset" as const,
    provider: "codex" as const,
    planLabel: null,
  }));
  return [...quotaEvents, ...resetEvents];
}

function entryPlanSuffix(entry: QuotaMarkerEntry): string {
  if (!entry.planLabels) return "";
  const known = entry.planLabels.filter((plan): plan is string => plan !== null);
  if (known.length !== entry.timestamps.length) return "";
  const distinct = [...new Set(known)];
  return distinct.length ? ` (${distinct.join(", ")})` : "";
}

function groupMarkers(
  history: QuotaHistory | undefined,
  bucketFor: (timestamp: number) => string | null,
  providerFilter: ProviderFilter,
): QuotaMarker[] {
  const buckets = new Map<string, Map<MarkerKind, Array<{ timestamp: number; planLabel: string | null }>>>();
  for (const event of events(history)) {
    if (providerFilter !== null && event.provider !== providerFilter) continue;
    const x = bucketFor(event.timestamp);
    if (x === null) continue;
    const key = `${x}:${event.provider}`;
    const bucket = buckets.get(key) ?? new Map<MarkerKind, Array<{ timestamp: number; planLabel: string | null }>>();
    bucket.set(event.kind, [
      ...(bucket.get(event.kind) ?? []),
      { timestamp: event.timestamp, planLabel: event.planLabel },
    ]);
    buckets.set(key, bucket);
  }
  return [...buckets.entries()].map(([bucketKey, kinds]): QuotaMarker => {
    const separator = bucketKey.lastIndexOf(":");
    const x = bucketKey.slice(0, separator);
    const provider = bucketKey.slice(separator + 1) as MarkerProvider;
    const name = markerProviderNames[provider];
    const entries = (["quota", "weekly", "reset"] as const)
      .filter((candidate) => kinds.get(candidate)?.length)
      .map((candidate) => {
        const ordered = [...kinds.get(candidate)!].sort((left, right) => left.timestamp - right.timestamp);
        const timestamps = ordered.map((item) => item.timestamp);
        const planLabels = ordered.map((item) => item.planLabel);
        const hasKnownPlan = planLabels.some((plan) => plan !== null);
        return {
          kind: candidate,
          label: kindLabels[candidate],
          count: timestamps.length,
          timestamps,
          ...(hasKnownPlan ? { planLabels } : {}),
        };
      });
    const kind = entries.length > 1 ? "mixed" : entries[0]?.kind ?? "quota";
    return {
      key: `${x}:${provider}:${kind}`,
      x,
      kind,
      provider,
      label: entries
        .map((entry) => `${name} ${entry.label}${entry.count > 1 ? ` ×${entry.count}` : ""}${entryPlanSuffix(entry)}`)
        .join(" · "),
      entries,
    };
  }).sort((a, b) => {
    // Badge lanes, numbering and the event strip all follow the same time axis.
    const order = a.x.includes("-") ? a.x.localeCompare(b.x) : Number(a.x) - Number(b.x);
    return order || markerProviderOrder.indexOf(a.provider) - markerProviderOrder.indexOf(b.provider);
  });
}

export function dailyQuotaMarkers(
  history: QuotaHistory | undefined,
  periods: string[],
  providerFilter: ProviderFilter = null,
  timeZone = systemTimeZone(),
) {
  const visible = new Set(periods);
  return groupMarkers(history, (timestamp) => {
    const day = dateKeyInTimeZone(new Date(timestamp), timeZone);
    return day !== null && visible.has(day) ? day : null;
  }, providerFilter);
}

export function hourlyQuotaMarkers(
  history: QuotaHistory | undefined,
  day: string,
  providerFilter: ProviderFilter = null,
  timeZone = systemTimeZone(),
) {
  return groupMarkers(history, (timestamp) => {
    const instant = new Date(timestamp);
    if (dateKeyInTimeZone(instant, timeZone) !== day) return null;
    const hour = hourInTimeZone(instant, timeZone);
    return hour === null ? null : String(hour);
  }, providerFilter);
}
