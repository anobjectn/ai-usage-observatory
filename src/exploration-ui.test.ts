import { expect, test } from "bun:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DashboardData, ExplorationReport, ExplorationSession, QuotaHistory } from "./types";
import { AllowanceTopic } from "./views/data/allowance";
import { TimeTopic, WorkTopic } from "./views/data/exploration";
import { LongSessions, ModelAdoption } from "./views/data/exploration-history";
import { ModelsTopic } from "./views/data/intelligence";
import { SelectedDates } from "./views/data/layout";

const openers = { onOpen: () => {}, onOpenSession: () => {} };
const session = (overrides: Partial<ExplorationSession> = {}): ExplorationSession => ({
  sessionId: "s1", from: "2026-01-01", to: "2026-01-02", project: "app", model: "claude-opus-5", value: 20,
  days: [{ date: "2026-01-01", value: 10 }, { date: "2026-01-02", value: 10 }], ...overrides,
});
const dates = { from: "2026-01-01", to: "2026-01-31", total: 20, activeDays: 2, placed: 1 };
const report: ExplorationReport = {
  metric: "tokens", detail: "ready", indexed: true, dates, history: dates, changes: null, periods: [],
  concentration: [{ of: "sessions", count: 1, half: 1, topTenth: null }], largestSessions: [session()],
  multiDay: { count: 1, of: 1, share: 1, longest: 2, sessions: [session()] },
  rhythm: null, rate: { bucket: "day", points: [] }, lifecycle: null, adoption: { bucket: "week", buckets: [], models: [], more: 0 },
};
type State = ComponentProps<typeof WorkTopic>["exploration"];
const topic = (Topic: typeof WorkTopic, changed: Partial<ExplorationReport> = {}, state: Partial<State> = {}) => renderToStaticMarkup(createElement(Topic, {
  data: { collectedAt: "2026-01-31T12:00:00.000Z", timeZone: "UTC" } as DashboardData, dateRange: null, onOpenTopic: () => {}, ...openers,
  exploration: {
    report: { ...report, ...changed }, range: null, error: null, retry: async () => {}, updating: false, outdated: false,
    view: { metric: "tokens", by: "project" }, change: () => {}, pathTag: "all", agents: false, models: false, ...state,
  },
})).replaceAll("&gt;", ">");

const models = (state: Partial<State>, changed: Partial<ExplorationReport> = {}, disabled = false, warpOnly = false) => {
  const analysis = {
    warpOnly,
    selection: "All time", insights: null, error: null, facets: {}, onFacets: () => {}, scope: "", disabled, withheld: false,
    agentEffort: { data: null, error: null }, effort: { status: { enabled: !disabled }, projectRows: null, project: null },
  } as unknown as ComponentProps<typeof ModelsTopic>["analysis"];
  const Models = (props: ComponentProps<typeof WorkTopic>) => ModelsTopic({ ...props, data: { ...props.data, projects: [] }, history: null, analysis });
  return topic(Models, changed, state);
};

test("headings and notes keep the dates of the figures below them while other dates load", () => {
  const selected = { from: "2026-01-01", to: "2026-01-31" };
  const changes: ExplorationReport["changes"] = {
    current: { ...selected, value: 20 }, previous: { from: "2025-12-01", to: "2025-12-31", value: 10 }, previousComplete: true, projects: null, models: [],
  };
  expect(topic(WorkTopic, {}, { range: selected, updating: true })).toContain("31 days</b>");
  expect(topic(TimeTopic, { changes }, { range: selected, updating: true })).not.toContain("compares the latest 30 days");
  expect(topic(TimeTopic, { changes })).toContain("compares the latest 30 days");
});

test("a long session's tiles fit their panel, and each opens its session", () => {
  const rows = (long: ExplorationSession) => renderToStaticMarkup(createElement(LongSessions, { report: { ...report, multiDay: { ...report.multiDay!, sessions: [long] } }, openers }));
  expect(rows(session())).toContain("--usage-columns:2\"");
  expect(rows(session({ to: "2026-09-07" }))).toContain("--usage-columns:250;--usage-gap:0\"");
  expect(rows(session())).toContain("session=s1");
});

test("usage without a price is shown as activity, not as free or as nothing", () => {
  const coverage = { ...dates, total: 0, placed: null };
  const unpriced: Partial<ExplorationReport> = {
    metric: "cost", dates: coverage, history: coverage, concentration: [], largestSessions: [],
    multiDay: { ...report.multiDay!, share: null, sessions: [session({ value: 0 })] },
    changes: { current: { from: "2026-01-02", to: "2026-01-31", value: 0 }, previous: { from: "2025-12-03", to: "2026-01-01", value: 0 }, previousComplete: false, projects: [], models: [] },
  };
  const work = topic(WorkTopic, unpriced);
  expect(work).toContain("<b>2 days</b> cost unknown");
  expect(work).toContain("None of this usage has a known cost.");
  expect(work).not.toContain("No usage");
  const time = topic(TimeTopic, unpriced);
  expect(time).toContain("Neither period has any cost.");
  expect(time).not.toContain("too short");
  for (const markup of [work, time]) expect(markup).not.toContain("$0.00");
  expect(topic(WorkTopic, { ...unpriced, metric: "tokens" })).toContain("tokens outside the cache");
});

test("usage without a model name still opens every topic", () => {
  expect(topic(WorkTopic)).toContain("LONG-RUNNING SESSIONS");
  expect(renderToStaticMarkup(createElement(ModelAdoption, { report, openers, controls: null }))).toContain("None of this usage names its model.");
  expect(topic(WorkTopic, { dates: { ...dates, activeDays: 0 } })).toContain("No usage in these dates.");
  expect(topic(WorkTopic, { history: { ...dates, activeDays: 0 } })).toContain("No usage matches these filters.");
});

test("active hours are shown without usage, and say why they are missing", () => {
  const rhythm: ExplorationReport["rhythm"] = {
    from: "2025-12-30", to: "2026-02-02", grid: Array.from({ length: 7 }, () => Array<number>(24).fill(10)), activeMinutes: 1_680, parallelShare: 0, peak: { sessions: 1, at: 0 }, since: [],
  };
  const unmatched = topic(TimeTopic, { rhythm, history: { ...dates, activeDays: 0 } });
  expect(unmatched).toContain("No usage matches these filters.");
  expect(unmatched).toContain("28 h");
  expect(unmatched).not.toContain("BIGGEST PERIODS");
  // The heading covers every hour below it, before and after the days with usage.
  for (const markup of [unmatched, topic(TimeTopic, { rhythm })]) expect(markup).toContain("<b>Dec 30, 2025–Feb 2, 2026 · 35 days</b>");
  expect(topic(TimeTopic, { rhythm, dates: null }, { range: { from: "2025-12-30", to: "2025-12-30" } })).toContain("28 h");
  expect(topic(TimeTopic)).toContain("No activity was recorded in these dates.");
  expect(topic(TimeTopic, { detail: "off" })).toContain("Active hours need effort indexing, except Warp’s and");
  expect(topic(TimeTopic, { detail: "off", rhythm })).toContain("only Warp and Antigravity count");
  expect(topic(TimeTopic, { detail: "off", rhythm }, { models: true })).toContain("only Warp counts");
  for (const [detail, said] of [["indexing", "still running"], ["failed", "run failed"]] as const) {
    expect(topic(TimeTopic, { detail, rhythm, history: { ...dates, activeDays: 0 } })).toContain(said);
  }
  for (const detail of ["indexing", "failed"] as const) {
    expect(topic(TimeTopic, { detail })).toContain("sessions and active hours");
    expect(topic(TimeTopic, { detail })).not.toContain("No activity was recorded");
  }
});

test("missing projects are stated, never read as all active", () => {
  const none = { total: 0, oneDay: 0, quiet: 0, fresh: 0, quietest: [], freshest: [] };
  const markup = topic(WorkTopic, { lifecycle: none, history: { ...dates, placed: 0 } });
  expect(markup).toContain("None of this usage matches a project.");
  expect(markup).not.toContain("Every project was active");
  expect(markup).toContain('class="exploration-notice">A project is known for 0% of all history.');
  // A small gap is still stated, but quietly.
  expect(topic(WorkTopic, { dates: { ...dates, placed: 0.99 }, history: { ...dates, placed: 0.997 } }))
    .toContain('class="exploration-note">A project is known for 99% of the selected dates and >99% of all history.');
  expect(topic(WorkTopic)).not.toContain("A project is known");
});

test("effort that was not recorded is named as such", () => {
  const effort = { count: 1, parts: [{ key: "high", label: "High", value: 10 }], rest: 0, unmatched: 10 };
  const periods = [{ days: 1, from: "2026-01-01", to: "2026-01-01", value: 20, next: [], breakdowns: { project: null, model: effort, session: null, effort } }];
  const markup = topic(TimeTopic, { periods }, { view: { metric: "tokens", by: "effort" } });
  expect(markup).toContain("no effort recorded · 50%");
  expect(markup).toContain("1 effort level");
});

test("the note about linked views follows each part of the Agent filter", () => {
  const [projects, everyAgent] = ["Projects ignores the Agent and Path filters.", "A model opens for every agent"];
  expect(topic(WorkTopic)).not.toContain(projects);
  expect(topic(WorkTopic, {}, { models: true })).toContain(projects);
  expect(topic(WorkTopic, {}, { models: true })).not.toContain(everyAgent);
  expect(topic(WorkTopic, {}, { agents: true })).toContain(everyAgent);
  expect(models({ agents: true })).toContain(everyAgent);
  expect(models({})).not.toContain(everyAgent);
});

test("all history without collected days is not called unused", () => {
  // Effort by agent comes from the index, so it can have figures when the days do not.
  expect(models({}, { dates: null, history: null })).toContain("<h2>All history</h2><b>All time</b>");
  // A kept report is headed by its own days, whatever was collected since.
  expect(models({ error: "503" })).toContain("<h2>All history</h2><b>Jan 1–Jan 31, 2026 · 31 days</b>");
});

test("Warp alone is not told to turn indexing on", () => {
  expect(models({}, {}, true)).toContain("Enable transcript-derived effort indexing");
  const warp = models({}, {}, true, true);
  expect(warp).toContain("Warp does not record effort.");
  expect(warp).not.toContain("Enable transcript-derived effort indexing");
});

test("figures of an earlier selection cannot be opened with the next one's filters", () => {
  expect(topic(TimeTopic, {}, { updating: true, outdated: true })).toContain('inert=""');
  expect(topic(TimeTopic, {}, { updating: true })).not.toContain("inert");
});

test("an amount below a cent is not free, and an active day without a price is not idle", () => {
  const small = topic(WorkTopic, { metric: "cost", multiDay: { ...report.multiDay!, sessions: [session({ value: 4e-7, days: [{ date: "2026-01-01", value: 0 }, { date: "2026-01-02", value: 4e-7 }] })] } });
  expect(small).toContain("&lt;$0.01");
  expect(small).not.toContain("$0.00");
  expect(small).toContain('data-level="1" title="Jan 1 · cost unknown"');
});

test("a date filter without collected days is named, not called empty", () => {
  const heading = (selection?: string) => renderToStaticMarkup(createElement(SelectedDates, { range: null, selection, counts: "sessions", children: null }));
  expect(heading("Last 7 days")).toContain("<b>Last 7 days</b>");
  expect(heading()).toContain("<b>No usage yet</b>");
});

test("quota history ends on its last record of any kind", () => {
  const at = (date: string) => Date.parse(`${date}T12:00:00.000Z`);
  const history: QuotaHistory = {
    available: true, trackingSince: at("2026-01-01"), series: [],
    windows: [{ provider: "codex", window: "weekly", reachedCount: 1, lastReachedAt: at("2026-02-01"), reachedAt: [at("2026-02-01")] }],
    codexBankedResets: { usedCount: 1, used: [{ id: "r", title: "Reset", usedAt: at("2026-03-17") }] },
  };
  const data = { timeZone: "UTC", quotas: { available: false, history }, warp: { daily: [], available: false } } as unknown as DashboardData;
  const analysis = { insights: null, error: null, facets: {}, onFacets: () => {} } as unknown as ComponentProps<typeof AllowanceTopic>["analysis"];
  expect(renderToStaticMarkup(createElement(AllowanceTopic, { data, analysis, onUpdateWebCredits: () => {} }))).toContain("76 days</b>");
});

test("the measure can be switched back after a failed read", () => {
  expect(models({ report: null, error: "503" })).toContain('aria-label="Measure"');
  expect(models({}).match(/aria-label="Measure"/g)).toHaveLength(1);
});

test("an estimated cost split is called an estimate", () => {
  expect(topic(WorkTopic, { metric: "cost" })).toContain("is an estimate");
  expect(topic(WorkTopic)).not.toContain("is an estimate");
});
