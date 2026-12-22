import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dailyQuotaMarkers } from "../quota-markers";
import { DayChart } from "./day-chart";
import { markerTime } from "./timeline-plot";

test("Projects numbers distant events left to right in one lane and pairs times with their windows", () => {
  const dates = [1, 2, 3, 4, 5].map((day) => `2026-07-0${day}`);
  const early = Date.parse("2026-07-02T09:00:00Z");
  const late = Date.parse("2026-07-02T18:00:00Z");
  const last = Date.parse("2026-07-05T12:00:00Z");
  const markers = dailyQuotaMarkers({
    available: true, trackingSince: early,
    windows: [
      { provider: "anthropic", window: "fiveHour", reachedCount: 1, lastReachedAt: last, reachedAt: [last] },
      { provider: "codex", window: "fiveHour", reachedCount: 1, lastReachedAt: late, reachedAt: [late] },
      { provider: "codex", window: "weekly", reachedCount: 1, lastReachedAt: early, reachedAt: [early] },
    ],
    codexBankedResets: { usedCount: 0, used: [] },
  }, dates, null, "UTC");
  const html = renderToStaticMarkup(createElement(DayChart, {
    selection: [null, () => {}], points: dates.map(date => ({ date, values: { codex: 3 } })),
    series: [{ key: "codex", color: "red" }], label: "Projects", unit: "Tokens",
    events: { markers, timeZone: "UTC" }, summary: () => null, children: () => null,
  }));
  expect(html.match(/<circle [^>]*cy="15"/g)).toHaveLength(2);
  expect(markers.map(m => m.x)).toEqual([dates[1], dates[4]]);
  const first = markerTime(markers[0], "UTC");
  expect(first).toStartWith("weekly quota reached");
  expect(first).toContain("5h quota reached");
  expect(html).toContain(first);
});

test("markerTime adds per-instant tiers only when reaches in one entry have differing tiers", () => {
  const firstAt = Date.parse("2026-07-02T09:00:00Z");
  const secondAt = Date.parse("2026-07-02T18:00:00Z");
  const sameTier = dailyQuotaMarkers({
    available: true,
    trackingSince: firstAt,
    windows: [{
      provider: "codex",
      window: "fiveHour",
      reachedCount: 2,
      lastReachedAt: secondAt,
      reachedAt: [secondAt, firstAt],
      reaches: [
        { reachedAt: secondAt, plan: { id: "plus", label: "plus", source: "provider", effectiveFrom: null } },
        { reachedAt: firstAt, plan: { id: "plus", label: "plus", source: "provider", effectiveFrom: null } },
      ],
    }],
    codexBankedResets: { usedCount: 0, used: [] },
  }, ["2026-07-02"], null, "UTC");
  expect(sameTier[0]?.label).toBe("Codex 5h quota reached ×2 (Plus)");
  expect(markerTime(sameTier[0]!, "UTC")).not.toContain("(Plus)");

  const mixedTier = dailyQuotaMarkers({
    available: true,
    trackingSince: firstAt,
    windows: [{
      provider: "anthropic",
      window: "fiveHour",
      reachedCount: 2,
      lastReachedAt: secondAt,
      reachedAt: [secondAt, firstAt],
      reaches: [
        { reachedAt: secondAt, plan: { id: "max_20x", label: "Claude Max 20x", source: "configured", effectiveFrom: secondAt } },
        { reachedAt: firstAt, plan: { id: "max_5x", label: "max_5x", source: "provider", effectiveFrom: null } },
      ],
    }],
    codexBankedResets: { usedCount: 0, used: [] },
  }, ["2026-07-02"], null, "UTC");
  expect(mixedTier[0]?.label).toBe("Claude 5h quota reached ×2 (Max 5x, Claude Max 20x)");
  const stamped = markerTime(mixedTier[0]!, "UTC");
  expect(stamped).toContain("(Max 5x)");
  expect(stamped).toContain("(Claude Max 20x)");
  expect(stamped.indexOf("(Max 5x)")).toBeLessThan(stamped.indexOf("(Claude Max 20x)"));
});
