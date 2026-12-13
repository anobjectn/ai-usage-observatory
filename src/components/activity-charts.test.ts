import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup as render } from "react-dom/server";
import { dailyHeadroomQuotaSeries } from "../../server/quota";
import { timelineHeadroomSeries } from "../quota-headroom";
import { antigravityDailyRows, antigravityQuotaHistory, dashboardFixture, warpGeminiSessionFixture } from "../../tests/fixtures/dashboard";
import { type AgentSelection, selectionProvider } from "../agent-filter";
import { remainingLabel } from "../app/format";
import { Explorer } from "../views/explorer";
import { HourlyProviderTimeline, ProviderTimeline } from "./activity-charts";

const history = antigravityQuotaHistory(Date.parse("2026-07-11T18:00:00Z"));
const warp = warpGeminiSessionFixture("2026-07-10T15:00:00Z");
const period = "2026-07-10";
const common = { timeZone: "UTC", emptyText: "No usage", quotaHistory: history };

test("a Google Gemini or unknown agent filter never pulls in Antigravity on either time scale", () => {
  const selections: AgentSelection[] = [
    ["model:gemini-3-flash"], ["agent:copilot"], ["agent:codex", "model:gemini-3-flash"],
  ];
  for (const agent of selections) {
    const props = { ...common, agent, activeProvider: selectionProvider(agent) };
    for (const sessions of [[], [warp]]) {
      const daily = render(createElement(ProviderTimeline, {
        ...props, rows: sessions.map(session => ({ ...session, period })), projectActivity: [], headroomOverlay: true,
      }));
      const hourly = render(createElement(HourlyProviderTimeline, { ...props, sessions, date: period }));
      for (const html of [daily, hourly]) {
        expect(html).not.toContain('data-provider="antigravity"');
        expect(html).not.toContain(":antigravity:quota");
        if (!sessions.length) expect(html).toContain("No usage");
      }
    }
  }
});

test("All time ignores unrelated older usage but includes quota-only dates for the selected provider", () => {
  const data = dashboardFixture();
  data.daily[0].period = "2020-01-01";
  data.quotas.history = history;
  const html = render(createElement(Explorer, {
    data, rows: [], sessions: [], agent: ["agent:antigravity"], pathTag: "all", metricRange: "all",
    customRange: null, dateRange: null, metric: "totalTokens", setMetric: () => {},
  }));
  expect(html).toContain('aria-valuemax="4"');
  expect(html).toContain('data-event="2026-07-10:antigravity:quota"');
});

test("recorded future days survive trimming while empty future dates do not", () => {
  const [first, second, end] = antigravityDailyRows(Date.now() + 4 * 86_400_000);
  const html = render(createElement(ProviderTimeline, {
    ...common, rows: [first, second], activeProvider: null, projectActivity: [], quotaHistory: undefined,
    dateRange: { from: first.period, to: end.period },
  }));
  expect(html).toContain('aria-valuemax="2"');
  expect(html.match(/<rect data-provider="antigravity"/g)).toHaveLength(2);
});

test("quota-only lines leave the visible bar centered on its date", () => {
  const props = {
    ...common, activeProvider: null, rows: [{ ...warp, period }], headroomOverlay: true,
    projectActivity: [], dateRange: { from: period, to: period },
  };
  const withQuota = render(createElement(ProviderTimeline, props));
  const withoutQuota = render(createElement(ProviderTimeline, { ...props, quotaHistory: undefined }));
  const bar = (html: string) => html.match(/<rect data-provider="warp" x="([^"]+)"/)?.[1];
  expect(withQuota).toContain('data-window="headroom" data-provider="antigravity"');
  expect(bar(withQuota)).toBeDefined();
  expect(bar(withQuota)).toEqual(bar(withoutQuota));
});

test("charts and dials distinguish fractional headroom from empty and full windows", () => {
  for (const [usedPercent, label] of [[99.9, "<1%"], [99.4, "<1%"], [0.1, ">99%"], [100, "0%"], [0, "100%"]] as const) {
    expect(remainingLabel(100 - usedPercent)).toBe(label);
    const quotaHistory = { ...history, series: history.series!.map(point => ({ ...point, usedPercent })) };
    const html = render(createElement(HourlyProviderTimeline, {
      ...common, quotaHistory, activeProvider: null, date: period, sessions: [], agent: [],
    }));
    expect(html).toContain("Last weekly " + label.replace("<", "&lt;").replace(">", "&gt;"));
  }
});

test("hourly activity plots the two daily dashboard samples at their capture hours", () => {
  const raw = ["09", "10"].flatMap((hour, i) => {
    const capturedAt = Date.parse(period + "T" + hour + ":15:00Z");
    const point = { capturedAt, provider: "codex" as const, resetsAt: null };
    return [
      { ...point, window: "weekly" as const, cycleId: "w", usedPercent: [20, 30][i] },
      { ...point, window: "fiveHour" as const, cycleId: "f", usedPercent: [80, 40][i] },
    ];
  });
  const series = dailyHeadroomQuotaSeries(raw, "UTC");
  expect(series).toHaveLength(2);
  const quotaHistory = { ...history, windows: [], series };
  const samples = (window: "weekly" | "fiveHour") =>
    Array.from(timelineHeadroomSeries(quotaHistory, ["9", "10"], "UTC", window, period),
      ([hour, values]) => [hour, values.codex]);
  expect(samples("weekly")).toEqual([["10", 70]]);
  expect(samples("fiveHour")).toEqual([["9", 20]]);
  const html = render(createElement(HourlyProviderTimeline, {
    ...common, quotaHistory, activeProvider: null, date: period, sessions: [], agent: [],
  }));
  expect(html).toContain("the day’s last weekly reading and lowest 5-hour balance");
  expect(html).toContain("Week at day’s end");
  expect(html).toContain("5h daily low");
  expect(html).toContain("Last weekly 70%");
  expect(html).toContain("5h low 20%");
  const lines = html.match(/<g data-window="[^"]+" data-provider="codex".*?<\/g>/g);
  expect(lines?.map(line => line.match(/<circle/g)?.length)).toEqual([1, 1]);
});
