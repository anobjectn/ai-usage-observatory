import { expect, test } from "bun:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DashboardData, ExplorationReport, ExplorationSession } from "./types";
import { WorkTopic } from "./views/data/exploration";
import { LongSessions } from "./views/data/exploration-history";

const openers = { onOpen: () => {}, onOpenSession: () => {} };
const session = (overrides: Partial<ExplorationSession> = {}): ExplorationSession => ({
  sessionId: "s1", from: "2026-01-01", to: "2026-01-02", project: "app", model: "claude-opus-5", value: 20, listed: true,
  days: [{ date: "2026-01-01", value: 10 }, { date: "2026-01-02", value: 10 }], ...overrides,
});
const dates = { from: "2026-01-01", to: "2026-01-31", total: 20, matched: 1 };
const report: ExplorationReport = {
  metric: "tokens", detail: "ready", indexed: true, dates, history: dates, changes: null, periods: [],
  concentration: [{ of: "sessions", count: 1, half: 1, topTenth: null }], largestSessions: [session()],
  multiDay: { count: 1, of: 1, share: 1, longest: 2, sessions: [session()] },
  rhythm: null, rate: { bucket: "day", points: [] }, lifecycle: null,
  adoption: { bucket: "week", buckets: [], models: [{ key: "claude-opus-5", label: "claude-opus-5" }], more: 0 } as unknown as ExplorationReport["adoption"],
};

test("the heading keeps the dates of the figures below it while other dates load or fail", () => {
  const exploration: ComponentProps<typeof WorkTopic>["exploration"] = {
    report, range: { from: "2026-01-01", to: "2026-01-31" }, error: "Server returned 503", retry: async () => {}, updating: false,
    view: { metric: "tokens", by: "project" }, change: () => {}, pathTag: "all", agentFilter: false,
  };
  const markup = renderToStaticMarkup(createElement(WorkTopic, {
    data: {} as DashboardData, dateRange: { from: "2026-03-01", to: "2026-03-02" }, exploration, onOpenTopic: () => {}, ...openers,
  }));
  expect(markup).toContain("31 days</b>");
  expect(markup).not.toContain("Mar 1");
});

test("a long session's tiles fit their panel, and only a listed session is a link", () => {
  const rows = (long: ExplorationSession) => renderToStaticMarkup(createElement(LongSessions, { report: { ...report, multiDay: { ...report.multiDay!, sessions: [long] } }, openers }));
  expect(rows(session())).toContain("--usage-columns:2\"");
  expect(rows(session({ to: "2026-09-07" }))).toContain("--usage-columns:250;--usage-gap:0\"");
  expect(rows(session())).toContain("session=s1");
  expect(rows(session({ listed: false }))).not.toContain("session=s1");
});

test("activity without a price is not shown as free", () => {
  const long = { ...report.multiDay!, sessions: [session({ value: 0 })] };
  const markup = renderToStaticMarkup(createElement(LongSessions, { report: { ...report, metric: "cost", multiDay: long }, openers }));
  expect(markup).toContain("<b>2 days</b> no price");
  expect(markup).not.toContain("$0.00");
});
