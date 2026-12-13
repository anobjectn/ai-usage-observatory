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
