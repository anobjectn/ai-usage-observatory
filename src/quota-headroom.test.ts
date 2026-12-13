import { describe, expect, test } from "bun:test";
import type { DashboardData, QuotaProvider } from "./types";
import { providerHeadroom, timelineHeadroomSeries } from "./quota-headroom";

function quotas(providers: QuotaProvider[]): DashboardData["quotas"] {
  return { available: true, usage: { generatedAt: 0, providers }, collectedAt: "2026-07-19T00:00:00Z" };
}

function provider(provider: "anthropic" | "codex", status: QuotaProvider["status"], fiveHour: number | null, weekly: number | null, model?: number): QuotaProvider {
  return {
    provider,
    status,
    source: "test",
    snapshot: {
      kind: "window",
      fiveHour: fiveHour === null ? null : { usedPercent: fiveHour, resetsAt: null },
      weekly: weekly === null ? null : { usedPercent: weekly, resetsAt: null },
      modelWindows: model === undefined ? undefined : { model: { usedPercent: model, resetsAt: null } },
    },
  };
}

function warpProvider(status: QuotaProvider["status"], usedPercent: number): QuotaProvider {
  return {
    provider: "warp",
    status,
    source: "test",
    snapshot: { kind: "pool", pool: { used: usedPercent, limit: 100, usedPercent, refreshesAt: null } },
  };
}

describe("providerHeadroom", () => {
  test("uses the most constrained provider window", () => {
    const result = providerHeadroom(quotas([provider("anthropic", "ok", 25, 60, 80)]));
    expect(result[0]).toEqual({ provider: "anthropic", percent: 20, state: "current" });
  });

  test("clamps exhausted and over-quota providers to zero", () => {
    const result = providerHeadroom(quotas([provider("codex", "ok", 101, 45)]));
    expect(result[1].percent).toBe(0);
  });

  test("preserves stale headroom while marking its state", () => {
    const result = providerHeadroom(quotas([provider("codex", "stale", 40, 55)]));
    expect(result[1]).toEqual({ provider: "openai", percent: 45, state: "stale" });
  });

  test("derives Warp headroom from its request pool", () => {
    const result = providerHeadroom(quotas([warpProvider("ok", 72)]));
    expect(result[2]).toEqual({ provider: "warp", percent: 28, state: "current" });
  });

  test("does not interpret unavailable data as exhaustion", () => {
    const unavailable = provider("anthropic", "unavailable", 100, 100);
    const result = providerHeadroom(quotas([unavailable]));
    expect(result).toEqual([
      { provider: "anthropic", percent: null, state: "unknown" },
      { provider: "openai", percent: null, state: "unknown" },
      { provider: "warp", percent: null, state: "unknown" },
    ]);
  });
});

describe("timelineHeadroomSeries", () => {
  const TZ = "America/New_York";
  const at = (iso: string) => new Date(iso).getTime();

  function history(series: NonNullable<import("./types").QuotaHistory["series"]>) {
    return {
      available: true,
      trackingSince: null,
      windows: [],
      series,
      codexBankedResets: { usedCount: 0, used: [] },
    } satisfies import("./types").QuotaHistory;
  }

  test("a historical hour uses its local day, latest weekly reading and lowest short headroom", () => {
    const readings = history(["weekly", "fiveHour"].flatMap((window) =>
      ["2026-08-29T03:10:00Z", "2026-08-29T03:55:00Z", "2026-08-30T03:00:00Z"].map((iso, index) => ({
        provider: "codex" as const, window: window as "weekly" | "fiveHour", capturedAt: at(iso),
        usedPercent: [95, 20, 100][index], resetsAt: null, cycleId: "a",
      }))));
    const hourly = (window: "weekly" | "fiveHour") =>
      timelineHeadroomSeries(readings, ["22", "23"], TZ, window, "2026-08-28");
    expect(hourly("weekly").get("23")?.codex).toBe(80);
    expect(hourly("fiveHour").get("23")?.codex).toBe(5);
    expect(hourly("weekly").has("22")).toBe(false);
  });

  test("keeps each day's last weekly observation per provider as headroom", () => {
    const map = timelineHeadroomSeries(
      history([
        { provider: "anthropic", window: "weekly", capturedAt: at("2026-08-28T10:00:00-04:00"), usedPercent: 20, resetsAt: null, cycleId: "a" },
        { provider: "anthropic", window: "weekly", capturedAt: at("2026-08-28T22:00:00-04:00"), usedPercent: 34, resetsAt: null, cycleId: "a" },
        { provider: "anthropic", window: "fiveHour", capturedAt: at("2026-08-28T23:00:00-04:00"), usedPercent: 99, resetsAt: null, cycleId: "b" },
        { provider: "codex", window: "weekly", capturedAt: at("2026-08-28T21:00:00-04:00"), usedPercent: 81, resetsAt: null, cycleId: "c" },
      ]),
      ["2026-08-28", "2026-08-29"],
      TZ,
    );
    expect(map.get("2026-08-28")).toEqual({ anthropic: 66, codex: 19, antigravity: null });
    // No observation on the 29th: the day stays absent instead of inventing one.
    expect(map.has("2026-08-29")).toBe(false);
  });

  test("buckets observations by the reporting timezone, not UTC", () => {
    const map = timelineHeadroomSeries(
      history([
        // 03:00 UTC on the 29th is still Aug 28 in New York.
        { provider: "codex", window: "weekly", capturedAt: at("2026-08-29T03:00:00Z"), usedPercent: 50, resetsAt: null, cycleId: "c" },
      ]),
      ["2026-08-28"],
      TZ,
    );
    expect(map.get("2026-08-28")).toEqual({ anthropic: null, codex: 50, antigravity: null });
  });

  test("keeps each day's lowest five-hour observation per provider as headroom", () => {
    const map = timelineHeadroomSeries(
      history([
        { provider: "anthropic", window: "fiveHour", capturedAt: at("2026-08-28T09:00:00-04:00"), usedPercent: 40, resetsAt: null, cycleId: "a" },
        { provider: "anthropic", window: "fiveHour", capturedAt: at("2026-08-28T13:00:00-04:00"), usedPercent: 92, resetsAt: null, cycleId: "a" },
        // A later, lower reading after a reset must not replace the day's low point.
        { provider: "anthropic", window: "fiveHour", capturedAt: at("2026-08-28T20:00:00-04:00"), usedPercent: 10, resetsAt: null, cycleId: "b" },
        { provider: "anthropic", window: "weekly", capturedAt: at("2026-08-28T21:00:00-04:00"), usedPercent: 99, resetsAt: null, cycleId: "c" },
        { provider: "codex", window: "fiveHour", capturedAt: at("2026-08-28T15:00:00-04:00"), usedPercent: 105, resetsAt: null, cycleId: "d" },
      ]),
      ["2026-08-28"],
      TZ,
      "fiveHour",
    );
    expect(map.get("2026-08-28")).toEqual({ anthropic: 8, codex: 0, antigravity: null });
  });

  test("gives Antigravity its own weekly and five-hour headroom beside Claude and Codex", () => {
    const series = history([
      { provider: "antigravity", window: "weekly", capturedAt: at("2026-08-28T09:00:00-04:00"), usedPercent: 30.5, resetsAt: null, cycleId: "w" },
      { provider: "antigravity", window: "weekly", capturedAt: at("2026-08-28T21:00:00-04:00"), usedPercent: 39.6, resetsAt: null, cycleId: "w" },
      { provider: "antigravity", window: "fiveHour", capturedAt: at("2026-08-28T11:00:00-04:00"), usedPercent: 72.4, resetsAt: null, cycleId: "f" },
      { provider: "antigravity", window: "fiveHour", capturedAt: at("2026-08-28T18:00:00-04:00"), usedPercent: 12, resetsAt: null, cycleId: "g" },
      { provider: "anthropic", window: "weekly", capturedAt: at("2026-08-28T20:00:00-04:00"), usedPercent: 50, resetsAt: null, cycleId: "a" },
    ]);
    expect(timelineHeadroomSeries(series, ["2026-08-28"], TZ).get("2026-08-28"))
      .toEqual({ anthropic: 50, codex: null, antigravity: 60.4 });
    expect(timelineHeadroomSeries(series, ["2026-08-28"], TZ, "fiveHour").get("2026-08-28")?.antigravity)
      .toBeCloseTo(27.6, 5);
  });

  test("returns an empty map without a series", () => {
    expect(timelineHeadroomSeries(undefined, ["2026-08-28"], TZ).size).toBe(0);
  });
});
