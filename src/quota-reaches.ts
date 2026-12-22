import { dateKeyInTimeZone, hourInTimeZone, systemTimeZone } from "./reporting-time";
import type { QuotaPlan, QuotaReach } from "./types";

export type ReachWeekBucket = {
  /** Calendar key (YYYY-MM-DD) of the Monday opening the week, in the reporting timezone. */
  key: string;
  /** Short label for the week's Monday, e.g. "Aug 24". */
  label: string;
  count: number;
};

export type ReachHourBucket = { hour: number; count: number };

export type ReachTierBucket = {
  key: string;
  label: string;
  source: QuotaReach["plan"]["source"];
  count: number;
};

/** Codex reports some compound plan ids without a separator (its `ProLite`, `ProMax` variants). */
const joinedPlanIds: Record<string, string> = { prolite: "Pro Lite", promax: "Pro Max" };

export function quotaPlanLabel(label: string | null): string {
  if (!label) return "Unknown";
  if (label !== label.toLowerCase()) return label;
  if (joinedPlanIds[label]) return joinedPlanIds[label];
  return label
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

/** Formats a reach's recorded subscription tier name when known, or null when missing/unknown. */
export function quotaReachPlanLabel(plan: QuotaPlan | null | undefined): string | null {
  if (!plan || plan.source === "unknown") return null;
  const raw = plan.label?.trim() || plan.id?.trim() || "";
  return raw ? quotaPlanLabel(raw) : null;
}

/** Pairs each reach instant with its recorded plan when available, preserving `reachedAt` order
 * and degrading cleanly to `unknown` when historical payloads omit `reaches`. */
export function windowReachRecords(window: {
  reachedAt: number[];
  reaches?: QuotaReach[];
}): QuotaReach[] {
  if (!window.reaches?.length) {
    return window.reachedAt.map((reachedAt) => ({
      reachedAt,
      plan: { id: null, label: null, source: "unknown" as const, effectiveFrom: null },
    }));
  }
  if (!window.reachedAt.length) return window.reaches;
  const byTime = new Map<number, QuotaReach[]>();
  for (const reach of window.reaches) {
    const existing = byTime.get(reach.reachedAt);
    if (existing) existing.push(reach);
    else byTime.set(reach.reachedAt, [reach]);
  }
  return window.reachedAt.map((reachedAt) =>
    byTime.get(reachedAt)?.shift() ?? {
      reachedAt,
      plan: { id: null, label: null, source: "unknown" as const, effectiveFrom: null },
    },
  );
}

/** Compact summary of reaches by then-active tier (e.g. "Max 5x 3 · Plus 1"),
 * or null when no reach carries a recorded tier. */
export function reachTierSummary(reaches: QuotaReach[]): string | null {
  const counts = new Map<string, number>();
  let known = 0;
  for (const reach of reaches) {
    const label = quotaReachPlanLabel(reach.plan);
    if (label) {
      known += 1;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    } else {
      counts.set("Unknown", (counts.get("Unknown") ?? 0) + 1);
    }
  }
  if (known === 0) return null;
  return [...counts.entries()]
    .sort((left, right) => {
      if (left[0] === "Unknown" && right[0] !== "Unknown") return 1;
      if (right[0] === "Unknown" && left[0] !== "Unknown") return -1;
      return right[1] - left[1] || left[0].localeCompare(right[0]);
    })
    .map(([label, count]) => `${label} ${count}`)
    .join(" · ");
}

/** Counts reaches under the recorded plan in effect when each quota cycle first hit its wall.
 * Provenance remains part of the key because a configured label is not provider evidence. */
export function reachTierBuckets(reaches: QuotaReach[]): ReachTierBucket[] {
  const buckets = new Map<string, ReachTierBucket>();
  for (const reach of reaches) {
    const plan = reach.plan;
    const key = plan.id && plan.label
      ? `${plan.source}\0${plan.id}\0${plan.label}`
      : "unknown";
    const current = buckets.get(key) ?? {
      key,
      label: quotaPlanLabel(plan.label),
      source: plan.id && plan.label ? plan.source : "unknown" as const,
      count: 0,
    };
    current.count += 1;
    buckets.set(key, current);
  }
  return [...buckets.values()].sort((left, right) =>
    right.count - left.count || left.label.localeCompare(right.label),
  );
}

function mondayKeyOf(dateKey: string): string {
  // The key is already a timezone-resolved calendar date, so UTC math on it is safe.
  const date = new Date(`${dateKey}T00:00:00Z`);
  const day = date.getUTCDay();
  const back = (day + 6) % 7;
  date.setUTCDate(date.getUTCDate() - back);
  return date.toISOString().slice(0, 10);
}

function weekLabel(mondayKey: string): string {
  const date = new Date(`${mondayKey}T00:00:00Z`);
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** A continuous strip of the trailing `weeks` calendar weeks (oldest first), each
 * carrying how many quota reaches landed in it. Empty weeks stay in the strip so
 * a change in cadence is visible as a change in bar height, not a missing bar. */
export function reachWeekBuckets(
  reachedAt: number[],
  timeZone = systemTimeZone(),
  now = Date.now(),
  weeks = 8,
): ReachWeekBucket[] {
  const nowKey = dateKeyInTimeZone(new Date(now).toISOString(), timeZone);
  if (!nowKey) return [];
  const currentMonday = mondayKeyOf(nowKey);
  const counts = new Map<string, number>();
  for (const instant of reachedAt) {
    const key = dateKeyInTimeZone(new Date(instant).toISOString(), timeZone);
    if (!key) continue;
    const monday = mondayKeyOf(key);
    counts.set(monday, (counts.get(monday) ?? 0) + 1);
  }
  const strip: ReachWeekBucket[] = [];
  const cursor = new Date(`${currentMonday}T00:00:00Z`);
  cursor.setUTCDate(cursor.getUTCDate() - 7 * (weeks - 1));
  for (let index = 0; index < weeks; index++) {
    const key = cursor.toISOString().slice(0, 10);
    strip.push({ key, label: weekLabel(key), count: counts.get(key) ?? 0 });
    cursor.setUTCDate(cursor.getUTCDate() + 7);
  }
  return strip;
}

/** Reaches by wall-clock hour in the reporting timezone — 24 buckets, hour 0 first. */
export function reachHourBuckets(
  reachedAt: number[],
  timeZone = systemTimeZone(),
): ReachHourBucket[] {
  const buckets = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }));
  for (const instant of reachedAt) {
    const hour = hourInTimeZone(new Date(instant), timeZone);
    if (hour !== null) buckets[hour].count += 1;
  }
  return buckets;
}

/** One sentence summarizing the clock pattern, or null when there is no signal.
 * Uses a centered three-hour window so "around 5 PM" absorbs 4-6 PM reaches. */
export function reachClockSummary(
  hours: ReachHourBucket[],
  minimum = 3,
): string | null {
  const total = hours.reduce((sum, bucket) => sum + bucket.count, 0);
  if (total < minimum) return null;
  let bestStart = 0;
  let bestCount = -1;
  for (let start = 0; start < 24; start++) {
    const count =
      hours[start].count +
      hours[(start + 1) % 24].count +
      hours[(start + 2) % 24].count;
    if (count > bestCount) {
      bestCount = count;
      bestStart = start;
    }
  }
  if (bestCount <= 0) return null;
  const share = Math.round((bestCount / total) * 100);
  if (share < 34) return null;
  const format = (hour: number) => {
    const normalized = ((hour % 24) + 24) % 24;
    const suffix = normalized < 12 ? "a" : "p";
    const twelve = normalized % 12 === 0 ? 12 : normalized % 12;
    return `${twelve}${suffix}`;
  };
  return `${share}% of reaches land between ${format(bestStart)} and ${format(bestStart + 3)}`;
}
