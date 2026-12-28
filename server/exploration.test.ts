import { describe, expect, test } from "bun:test";
import type { DashboardData, MetricRow, ModelBreakdown, Session } from "../src/types";
import { setEffortEnabled, type UsageIndexRow } from "./effort-store";
import { getActivitySlots } from "./session-evidence";
import { db } from "./store";
import {
  buildExploration, concentration, explorationEvidence, largestSpans, resolveExplorationScope, type ExplorationEvidence, type ExplorationScope,
} from "./exploration";

type Use = {
  day: string; session?: string | null; model?: string; agent?: string; tokens: number; cost?: number; cacheRead?: number; cacheWrite?: number; output?: number;
  effort?: string | null; indexed?: number;
};

const scope = (overrides: Partial<ExplorationScope> = {}): ExplorationScope => ({
  selected: null, metric: "tokens", providers: [], modelFamilies: [], pathTag: "all", cache: "include", ...overrides,
});

const noUse = () => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 0, totalCost: 0 });
/** As ccusage does: one total per model for a day, and for a session over all its days. */
function addUse(row: Session | MetricRow, model: string, tokens: Omit<ModelBreakdown, "modelName" | "cost">, { tokens: total, cost = 0 }: Use) {
  let own = row.modelBreakdowns.find((entry) => entry.modelName === model);
  if (!own) row.modelBreakdowns.push(own = { modelName: model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, cost: 0 });
  for (const target of [row, own]) for (const bucket of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens"] as const) target[bucket] += tokens[bucket];
  own.cost += cost;
  row.totalTokens += total;
  row.totalCost += cost;
}

/** Each use becomes ccusage's daily total and, unless `session` is null, a matching index row.
 * `indexed` makes the index disagree with ccusage. */
function history(uses: Use[], range: { from: string; to: string }, folders: Record<string, string> = {}) {
  const days = new Map<string, any>();
  const usage: UsageIndexRow[] = [];
  const sessions = new Map<string, Session>();
  for (const use of uses) {
    const [agent, model] = [use.agent ?? "claude", use.model ?? "claude-opus-5"];
    const [outputTokens, cacheReadTokens, cacheCreationTokens] = [use.output ?? 0, use.cacheRead ?? 0, use.cacheWrite ?? 0];
    const tokens = { inputTokens: use.tokens - outputTokens - cacheReadTokens - cacheCreationTokens, outputTokens, cacheReadTokens, cacheCreationTokens };
    const day = days.get(use.day) ?? { agent: "all", period: use.day, modelBreakdowns: [], agents: [] };
    days.set(use.day, day);
    if (!day.agents.some((row: { agent: string }) => row.agent === agent)) day.agents.push({ agent, period: use.day, ...noUse(), modelBreakdowns: [] });
    addUse(day.agents.find((row: { agent: string }) => row.agent === agent), model, tokens, use);
    if (!use.session) continue;
    const cwd = folders[use.session] ?? `/work/${use.session}`;
    if (agent !== "warp") usage.push({ sessionId: use.session, agent, cwd, day: use.day, model, effort: use.effort ?? null, ...tokens, inputTokens: use.indexed ?? tokens.inputTokens });
    const session = sessions.get(use.session) ?? { sessionId: use.session, agent, cwd, pathTags: [use.session], ...noUse(), modelBreakdowns: [] } as unknown as Session;
    session.metadata = { ...session.metadata, lastActivity: `${use.day}T12:00:00.000Z` };
    addUse(session, model, tokens, use);
    sessions.set(use.session, session);
  }
  for (const day of [range.from, range.to]) if (!days.has(day)) days.set(day, { agent: "all", period: day, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 0, totalCost: 0, modelBreakdowns: [], agents: [] });
  const data = {
    timeZone: "UTC", collectedAt: `${range.to}T18:00:00.000Z`, unpricedModels: [], rateCard: { models: {} }, sessions: [...sessions.values()],
    daily: [...days.values()].sort((a, b) => a.period.localeCompare(b.period)),
  } as unknown as DashboardData;
  const evidence: ExplorationEvidence = { detail: "ready", usage, slots: [] };
  return { data, evidence, report: (overrides: Partial<ExplorationScope> = {}, changed: Partial<ExplorationEvidence> = {}) => buildExploration(data, scope(overrides), { ...evidence, ...changed }) };
}

const year = { from: "2026-01-01", to: "2026-04-10" };

test("the scope ignores an invalid range and unknown options", () => {
  expect(resolveExplorationScope(new URLSearchParams("from=2026-02-30&to=2026-03-01&metric=y"))).toMatchObject({ selected: null, metric: "tokens", cache: "include" });
  expect(resolveExplorationScope(new URLSearchParams("from=2026-02-01&to=2026-03-01&metric=cost&cache=exclude")))
    .toMatchObject({ selected: { from: "2026-02-01", to: "2026-03-01" }, metric: "cost", cache: "exclude" });
});

describe("largest spans", () => {
  const range = { from: "2026-01-01", to: "2026-01-20" };
  test("start on any day and share none", () => {
    const spans = largestSpans(new Map([["2026-01-03", 5], ["2026-01-09", 9], ["2026-01-10", 8], ["2026-01-18", 4]]), range, 7);
    expect(spans[0]).toMatchObject({ value: 17 });
    for (const [index, span] of spans.entries()) for (const other of spans.slice(index + 1)) expect(span.to < other.from || span.from > other.to).toBe(true);
  });
  test("equal spans prefer the latest, and a span needs a longer range", () => {
    expect(largestSpans(new Map([["2026-01-02", 5], ["2026-01-12", 5]]), range, 1)[0]!.from).toBe("2026-01-12");
    expect(largestSpans(new Map([["2026-01-02", 5]]), range, 20)).toEqual([]);
  });
});

test("concentration counts how few make half and skips a tenth of a short list", () => {
  expect(concentration([50, 20, 10, 10, 5, 1, 1, 1, 1, 1], 100)).toEqual({ count: 10, half: 1, topTenth: 0.5 });
  expect(concentration([1, 1, 1, 0], 3)).toEqual({ count: 3, half: 2, topTenth: null });
  expect(concentration([], 0)).toEqual({ count: 0, half: null, topTenth: null });
  // Those known hold a tenth of the usage, so they cannot say what made half of it.
  expect(concentration([10], 100)).toEqual({ count: 1, half: null, topTenth: null });
});

describe("splitting ccusage's totals", () => {
  test("usage the index did not see stays unmatched", () => {
    const { report } = history([{ day: "2026-02-01", session: "a", tokens: 1_000, indexed: 600 }], year);
    const day = report().periods[0]!;
    expect(day.value).toBe(1_000);
    expect(day.breakdowns.project).toMatchObject({ parts: [{ label: "a", value: 600 }], unmatched: 400 });
    expect(day.breakdowns.model).toMatchObject({ parts: [{ value: 1_000 }], unmatched: 0 });
    expect(report().history!.placed).toBe(0.6);
  });
  test("an index that counted more is scaled down to ccusage", () => {
    const { report } = history([{ day: "2026-02-01", session: "a", tokens: 1_000, indexed: 4_000 }], year);
    expect(report().periods[0]!.breakdowns.project).toMatchObject({ parts: [{ value: 1_000 }], unmatched: 0 });
  });
  test("tokens are split type by type, so a part never holds more cache reads than tokens", () => {
    const { report } = history([
      { day: "2026-02-01", session: "a", tokens: 9_000, cacheRead: 9_000, cost: 1 }, { day: "2026-02-01", session: "b", tokens: 1_000, indexed: 91_000, cost: 1 },
    ], year);
    expect(report({ pathTag: "a" }).rate.points.find((point) => point.tokens > 0)).toMatchObject({ tokens: 9_000, cacheReadShare: 1 });
  });
  test("parts are whole tokens that add up to ccusage's total", () => {
    const { report } = history([{ day: "2026-02-01", session: "a", tokens: 1, indexed: 2 }, { day: "2026-02-01", session: "b", tokens: 2, indexed: 2 }], year);
    const { value, breakdowns } = report().periods[0]!;
    expect(value).toBe(3);
    expect(breakdowns.project!.parts.map((part) => part.value)).toEqual([2, 1]);
  });
  test("cost the index cannot place stays unmatched, and still counts toward the rate", () => {
    const { data, evidence, report } = history([{ day: "2026-02-01", session: "a", tokens: 1_000_000, output: 1_000_000, cost: 5 }], year);
    data.rateCard.models = { "claude-opus-5": { input: 1e-6, output: 5e-6, cacheRead: 1e-7, cacheWrite5m: 1.25e-6, cacheWrite1h: 2e-6 } } as unknown as DashboardData["rateCard"]["models"];
    evidence.usage[0] = { ...evidence.usage[0]!, inputTokens: 1_000_000, outputTokens: 0 };
    expect(report({ metric: "cost" }).periods[0]).toMatchObject({ value: 5, breakdowns: { project: { count: 0, unmatched: 5 } } });
    expect(report().rate.points.find((point) => point.tokens > 0)).toMatchObject({ cost: 5, perMillion: 5 });
  });
  test("cache writes weigh what they cost, for 5 minutes or an hour", () => {
    const { data, report } = history([
      { day: "2026-02-01", session: "input", tokens: 1_000_000, cost: 1 }, { day: "2026-02-01", session: "hour", tokens: 1_000_000, cacheWrite: 1_000_000, cost: 2 },
    ], year);
    data.rateCard.models = { "claude-opus-5": { input: 1e-6, output: 5e-6, cacheRead: 1e-7, cacheWrite5m: 1.25e-6, cacheWrite1h: 2e-6 } } as unknown as DashboardData["rateCard"]["models"];
    expect(report({ metric: "cost" }).periods[0]!.breakdowns.project!.parts).toMatchObject([{ label: "hour", value: 2 }, { label: "input", value: 1 }]);
  });
  test("without rates that explain it, cost follows what ccusage charged each session", () => {
    const split = (session: Omit<Use, "day">, rest: Omit<Use, "day">, rate?: object) => {
      const { data, report } = history([session, rest].map((use) => ({ ...use, day: "2026-02-01" })), year);
      if (rate) data.rateCard.models = { "claude-opus-5": rate } as unknown as DashboardData["rateCard"]["models"];
      const { value, breakdowns } = report({ metric: "cost" }).periods[0]!;
      return [value, breakdowns.project!.parts.map((part) => part.value), breakdowns.project!.unmatched];
    };
    const input = { session: "input", tokens: 1_000_000 };
    // As many tokens each, but the session accounts for only $1 of the $6.
    expect(split({ ...input, cost: 1 }, { session: null, tokens: 1_000_000, output: 1_000_000, cost: 5 })).toEqual([6, [1], 5]);
    // These rates put the input alone at the whole cost, and cache writes at more than nothing.
    expect(split({ ...input, cost: 0.4 }, { session: null, tokens: 1_000_000, cacheWrite: 1_000_000, cost: 0.6 }, { input: 1e-6, output: 5e-6, cacheRead: 1e-7, cacheWrite5m: 1.25e-6, cacheWrite1h: 2e-6 }))
      .toEqual([1, [0.4], 0.6]);
    expect(split({ ...input, cost: 1 }, { session: "output", tokens: 1_000_000, output: 1_000_000, cost: 5 })).toEqual([6, [5, 1], 0]);
  });
  test("a session never gets more than ccusage charged it", () => {
    // Its days cost as much as each other, but nearly all its tokens are on the first.
    const { evidence, report } = history([
      { day: "2026-02-01", session: "long", tokens: 99_000_000, cacheRead: 99_000_000, cost: 30 },
      { day: "2026-02-02", session: "long", tokens: 1_000_000, output: 1_000_000, cost: 25 }, { day: "2026-02-02", session: "short", tokens: 1_000_000, cost: 5 },
    ], year);
    const second = { selected: { from: "2026-02-02", to: "2026-02-02" }, metric: "cost" as const };
    const costs = (value = report(second)) => value.largestSessions!.map((session) => [session.sessionId, Number(session.value.toFixed(2))]);
    expect(costs()).toEqual([["short", 5], ["long", 0.55]]);
    expect(report(second).dates!.total).toBe(30);
    // An index that counts more tokens, or splits them by effort, claims no more of the charge.
    evidence.usage.push({ ...evidence.usage[2]!, effort: "high" });
    expect(costs()[0]).toEqual(["short", 5]);
  });
  test("a day the rates explain uses up its part of a session's charge", () => {
    const { data, report } = history([
      { day: "2026-02-01", session: "long", tokens: 1_000_000, output: 1_000_000, cost: 5 },
      { day: "2026-02-02", session: "long", tokens: 99_000_000, cacheRead: 99_000_000, cost: 20 }, { day: "2026-02-02", session: "short", tokens: 1_000_000, cost: 10 },
    ], year);
    data.rateCard.models = { "claude-opus-5": { input: 1e-6, output: 5e-6, cacheRead: 1e-7, cacheWrite5m: 1.25e-6, cacheWrite1h: 2e-6 } } as unknown as DashboardData["rateCard"]["models"];
    expect(report({ metric: "cost" }).largestSessions!.map((session) => [session.sessionId, session.value])).toEqual([["long", 25], ["short", 10]]);
  });
  test("cost of a session ccusage has not charged for the model stays unmatched", () => {
    const { data, report } = history([{ day: "2026-02-01", session: "a", tokens: 10, cost: 1 }, { day: "2026-02-01", session: "b", tokens: 10, cost: 5 }], year);
    data.sessions[1]!.modelBreakdowns = [];
    expect(report({ metric: "cost" }).periods[0]!.breakdowns.project).toMatchObject({ parts: [{ label: "a", value: 1 }], unmatched: 5 });
  });
  test("a measured share of one-hour writes decides whether the rates explain a cost", () => {
    const { data, report } = history([{ day: "2026-02-01", session: "input", tokens: 1_000_000, cost: 1.2 }, { day: "2026-02-01", session: "writes", tokens: 1_000_000, cacheWrite: 1_000_000, cost: 1.8 }], year);
    data.rateCard.models = { "claude-opus-5": { input: 1e-6, output: 5e-6, cacheRead: 1e-7, cacheWrite5m: 1.25e-6, cacheWrite1h: 2e-6 } } as unknown as DashboardData["rateCard"]["models"];
    const values = () => report({ metric: "cost" }).periods[0]!.breakdowns.project!.parts.map((part) => part.value);
    expect(values()).toEqual([2, 1]);
    data.daily.find((day) => day.period === "2026-02-01")!.agents![0]!.modelBreakdowns[0]!.cacheCreation1hTokens = 0;
    expect(values()).toEqual([1.8, 1.2]);
  });
  test("the smallest cost without a model is kept apart", () => {
    const { data, report } = history([{ day: "2026-02-01", session: "a", tokens: 1, cost: 2e-7 }], year);
    Object.assign(data.daily.find((day) => day.period === "2026-02-01")!.agents![0]!, { inputTokens: 2, totalTokens: 2, totalCost: 4e-7 });
    expect(report({ metric: "cost" }).periods[0]!.breakdowns.model).toMatchObject({ parts: [{ value: 2e-7 }], unmatched: 2e-7 });
  });
  test("a day's own total holds over what its models add up to", () => {
    for (const [tokens, cost] of [[1_500, 15], [1_000, 6], [400, 10]] as const) {
      const { data, report } = history([{ day: "2026-02-01", session: "a", tokens, cost }], year);
      Object.assign(data.daily.find((day) => day.period === "2026-02-01")!.agents![0]!, { inputTokens: 1_000, totalTokens: 1_000, totalCost: 10 });
      expect([report().history!.total, report({ metric: "cost" }).history!.total]).toEqual([1_000, 10]);
    }
  });
  test("what models add up to in floating point leaves no unnamed cost", () => {
    const { data, report } = history([{ day: "2026-02-01", session: "a", tokens: 10, cost: 0.1 }, { day: "2026-02-01", session: "b", model: "claude-dear", tokens: 10, cost: 0.2 }], year);
    data.daily.find((day) => day.period === "2026-02-01")!.agents![0]!.totalCost = 0.3;
    expect(report({ metric: "cost" }).periods[0]).toMatchObject({ value: 0.3, breakdowns: { model: { count: 2, unmatched: 0 } } });
  });
  test("the smallest price still has a rate", () => {
    const { report } = history([{ day: "2026-02-01", session: "a", tokens: 1, cost: 2e-7 }], year);
    expect(report().rate.points.find((point) => point.tokens > 0)!.perMillion).toBeCloseTo(0.2);
  });
  test("a session that has left ccusage's totals explains none of them", () => {
    const { evidence, report } = history([{ day: "2026-02-01", tokens: 1_000 }, { day: "2026-02-02", session: "current", tokens: 10 }], year);
    evidence.usage.push({ ...evidence.usage[0]!, sessionId: "gone", cwd: "/work/gone", day: "2026-02-01", inputTokens: 1_000 });
    expect(report().periods[0]!.breakdowns.project).toMatchObject({ count: 0, unmatched: 1_000 });
  });
  test("a model Warp does not name is not a model", () => {
    const { report } = history([{ day: "2026-02-01", session: "w", agent: "warp", model: "Unknown model", tokens: 10 }], year);
    expect(report().adoption.models).toEqual([]);
    expect(report().periods[0]!.breakdowns).toMatchObject({ model: { count: 0, unmatched: 10 }, project: { parts: [{ label: "w", value: 10 }] } });
  });
  test("usage without a recorded effort is not an effort level", () => {
    const { report } = history([{ day: "2026-02-01", session: "a", tokens: 10, effort: "high" }, { day: "2026-02-01", session: "b", tokens: 30 }], year);
    expect(report().periods[0]!.breakdowns.effort).toMatchObject({ count: 1, parts: [{ label: "High", value: 10 }], unmatched: 30 });
  });
  test("a day without a model breakdown keeps its total", () => {
    const { data, report } = history([{ day: "2026-02-01", tokens: 10_000 }, { day: "2026-02-02", tokens: 2_000 }], year);
    data.daily.find((day) => day.period === "2026-02-01")!.agents![0]!.modelBreakdowns = [];
    expect(report().history!.total).toBe(12_000);
    expect(report().periods[0]).toMatchObject({ from: "2026-02-01", value: 10_000, breakdowns: { model: { count: 0, unmatched: 10_000 } } });
    expect(report().adoption.models.map((model) => model.label)).toEqual(["claude-opus-5"]);
  });
  test("sessions without a folder are not one project", () => {
    const { report } = history([{ day: "2026-02-01", session: "a", tokens: 10 }, { day: "2026-02-02", session: "b", tokens: 10 }], year, { a: "", b: "/" });
    expect(report().lifecycle!.total).toBe(0);
    expect(report().periods[0]!.breakdowns).toMatchObject({ project: { count: 0, unmatched: 10 }, session: { parts: [{ label: "Unknown folder" }] } });
    expect(report().history).toMatchObject({ total: 20, placed: 0 });
  });
  test("cost follows ccusage's cost, and cache can be left out of tokens", () => {
    const { report } = history([{ day: "2026-02-01", session: "a", tokens: 1_000, cacheRead: 900, cost: 2.5 }], year);
    expect(report({ metric: "cost" }).periods[0]!.value).toBe(2.5);
    expect(report({ cache: "exclude" }).history!.total).toBe(100);
  });
  test("worktrees count toward their repository", () => {
    const { report } = history([
      { day: "2026-02-01", session: "a", tokens: 10 }, { day: "2026-02-01", session: "b", tokens: 20 },
    ], year, { a: "/work/app", b: "/work/app/.claude/worktrees/fix" });
    expect(report().periods[0]!.breakdowns.project!.parts).toEqual([{ key: "app", label: "app", value: 30 }]);
  });
  test("the agent, model and path filters narrow every figure", () => {
    const { report } = history([
      { day: "2026-02-01", session: "a", tokens: 10 }, { day: "2026-02-01", session: "b", agent: "codex", model: "gpt-5.5", tokens: 20 },
    ], year);
    expect(report({ providers: ["codex"] }).history!.total).toBe(20);
    expect(report({ pathTag: "a" }).history!.total).toBe(10);
    expect(report({ pathTag: "a" }).history!.placed).toBeNull();
  });
});

describe("without the effort index", () => {
  const uses: Use[] = [{ day: "2026-02-01", session: "a", tokens: 10 }];
  test("models remain and session-based panels say nothing", () => {
    const off = history(uses, year).report({}, { detail: "off", usage: [] });
    expect(off).toMatchObject({ detail: "off", history: { total: 10 }, largestSessions: null, multiDay: null, lifecycle: null, rhythm: null });
    expect(off.periods[0]!.breakdowns).toMatchObject({ project: null, session: null, effort: null, model: { count: 1 } });
    expect(off.concentration.map((row) => row.of)).toEqual(["days"]);
  });
  test("a path filter cannot be answered", () => {
    expect(history(uses, year).report({ pathTag: "a" }, { detail: "off", usage: [] }).history!.total).toBe(0);
  });
  test("Warp never needed it", () => {
    const { report } = history([{ day: "2026-02-01", session: "w", agent: "warp", model: "gpt-5.5", tokens: 10 }, { day: "2026-02-02", session: "a", tokens: 10 }], year);
    // An unfinished or failed run leaves nothing of Warp out either.
    for (const detail of ["indexing", "failed", "off"] as const) {
      expect(report({ providers: ["warp"] }, { detail }).detail).toBe("ready");
      expect(report({}, { detail }).detail).toBe(detail);
    }
    const warp = report({ providers: ["warp"] }, { detail: "off" });
    expect(warp.periods[0]!.breakdowns.project!.parts[0]).toMatchObject({ label: "w", value: 10 });
  });
});

test("a selection narrows what it says it narrows, and nothing else", () => {
  const { report } = history([
    { day: "2026-02-01", session: "early", tokens: 900, cost: 9 }, { day: "2026-02-20", session: "late", tokens: 100, cost: 1, indexed: 50 },
  ], year);
  const selected = { from: "2026-02-15", to: "2026-02-28" };
  const all = report();
  const narrowed = report({ selected });
  for (const panel of ["periods", "rate", "lifecycle", "adoption", "history"] as const) expect(narrowed[panel]).toEqual(all[panel]);
  expect(narrowed.history).toMatchObject({ ...year, total: 1_000, placed: 0.95 });
  expect(narrowed.dates).toMatchObject({ ...selected, total: 100, placed: 0.5 });
  expect(narrowed.largestSessions!.map((session) => session.sessionId)).toEqual(["late"]);
  expect(narrowed.multiDay!.of).toBe(1);
  expect(narrowed.concentration.find((row) => row.of === "sessions")!.count).toBe(1);
  expect(all.concentration.find((row) => row.of === "sessions")!.count).toBe(2);
});

describe("what changed", () => {
  const { report } = history([
    { day: "2026-02-03", session: "old", tokens: 100 }, { day: "2026-02-03", session: "both", tokens: 50 },
    { day: "2026-02-12", session: "both", tokens: 60 }, { day: "2026-02-12", session: "new", tokens: 500 },
  ], year);
  test("compares the selection with the equal period before it, largest difference first", () => {
    const { changes } = report({ selected: { from: "2026-02-10", to: "2026-02-19" } });
    expect(changes).toMatchObject({
      current: { value: 560 }, previous: { from: "2026-01-31", to: "2026-02-09", value: 150 }, previousComplete: true,
      projects: [{ label: "new", previous: 0, current: 500 }, { label: "old", previous: 100, current: 0 }, { label: "both", previous: 50, current: 60 }],
    });
  });
  test("compares the latest 30 days when nothing is selected", () => {
    expect(report().changes!.current).toMatchObject({ from: "2026-03-12", to: "2026-04-10" });
  });
  test("says how much of a change has no project", () => {
    const { report } = history([{ day: "2026-02-03", tokens: 100 }, { day: "2026-02-12", tokens: 900 }], year);
    expect(report({ selected: { from: "2026-02-10", to: "2026-02-19" } }).changes!.projects)
      .toEqual([{ key: "", label: "Not matched to a project", previous: 100, current: 900 }]);
  });
  test("leaves out days after the last collected one", () => {
    expect(report({ selected: { from: "2026-04-11", to: "2026-04-12" } }).changes).toBeNull();
    expect(report({ selected: { from: "2026-04-09", to: "2026-04-30" } }).changes).toMatchObject({
      current: { from: "2026-04-09", to: "2026-04-10" }, previous: { from: "2026-04-07", to: "2026-04-08" },
    });
  });
  test("needs collected days before the selection", () => {
    expect(report({ selected: { from: "2026-01-01", to: "2026-01-10" } }).changes).toBeNull();
    expect(report({ selected: { from: "2026-01-06", to: "2026-01-15" } }).changes!.previousComplete).toBe(false);
  });
});

test("long-running sessions are ordered by active days, not elapsed days", () => {
  const { report } = history([
    ...["2026-02-01", "2026-02-02", "2026-02-03"].map((day) => ({ day, session: "steady", tokens: 10 })),
    { day: "2026-01-05", session: "returned", tokens: 40 }, { day: "2026-03-05", session: "returned", tokens: 20 },
    { day: "2026-02-02", session: "once", tokens: 10 },
  ], year);
  expect(report().multiDay).toMatchObject({
    count: 2, of: 3, share: 0.9, longest: 3,
    sessions: [{ sessionId: "steady" }, { sessionId: "returned", from: "2026-01-05", to: "2026-03-05", days: [{ value: 40 }, { value: 20 }] }],
  });
});

test("cost per million leaves out usage without a price", () => {
  const { data, report } = history([
    { day: "2026-02-02", session: "a", tokens: 1_000_000, cacheRead: 750_000, cost: 3 },
    { day: "2026-02-02", session: "b", model: "mystery", tokens: 9_000_000 },
    { day: "2026-02-02", session: "w", agent: "warp", model: "gpt-5.5", tokens: 9_000_000, cost: 1 },
  ], year);
  data.unpricedModels = ["mystery"];
  const { bucket, points } = report().rate;
  expect(bucket).toBe("week");
  expect(points.filter((point) => point.perMillion !== null)).toEqual([
    { from: "2026-02-02", to: "2026-02-08", tokens: 1_000_000, cost: 3, perMillion: 3, cacheReadShare: 0.75, topModel: "claude-opus-5" },
  ]);
});

test("activity does not depend on prices", () => {
  const { report } = history([
    { day: "2026-02-01", session: "r", tokens: 10, cost: 1 }, { day: "2026-04-01", session: "r", model: "mystery", tokens: 10 },
    { day: "2026-04-02", session: "w", agent: "warp", model: "gpt-5.5", tokens: 10 },
  ], year);
  const [tokens, cost] = [report(), report({ metric: "cost" })];
  for (const field of ["total", "oneDay", "quiet", "fresh"] as const) expect(cost.lifecycle![field]).toBe(tokens.lifecycle![field]);
  expect(cost.multiDay).toMatchObject({ count: 1, of: 2, longest: 2 });
  expect([cost.history!.activeDays, tokens.history!.activeDays]).toEqual([3, 3]);
  expect(cost.adoption.models.map((model) => [model.label, model.from, model.to])).toEqual(tokens.adoption.models.map((model) => [model.label, model.from, model.to]));
  expect(cost.adoption.models.find((model) => model.label === "mystery")!.buckets.filter((value) => value !== null)).toEqual([0]);
});

test("without a price, the most used models and projects are listed", () => {
  const small = Array.from({ length: 14 }, (_, index) => ({ day: "2026-01-02", session: `small-${index}`, model: `free-${String.fromCharCode(97 + index)}`, tokens: 1 }));
  const { adoption, lifecycle } = history([...small, { day: "2026-01-02", session: "large", model: "free-z", tokens: 100 }], year).report({ metric: "cost" });
  expect(adoption.models.map((model) => model.label)).toContain("free-z");
  expect(lifecycle!.quietest[0]!.label).toBe("large");
});

test("the leading model of a rate is the one with the most tokens, whatever is measured", () => {
  const { report } = history([
    { day: "2026-02-01", session: "a", tokens: 10_000, cacheRead: 10_000, cost: 1 }, { day: "2026-02-01", session: "b", model: "claude-dear", tokens: 1_000, output: 1_000, cost: 5 },
  ], year);
  for (const change of [{}, { metric: "cost" as const }, { cache: "exclude" as const }]) {
    expect(report(change).rate.points.find((point) => point.tokens > 0)!.topModel).toBe("claude-opus-5");
  }
});

test("a history can end on the last calendar date", () => {
  const { rate, adoption } = history([{ day: "9999-12-31", tokens: 1 }], { from: "9999-12-31", to: "9999-12-31" }).report();
  expect(rate.points).toHaveLength(1);
  expect(adoption.buckets).toEqual([{ from: "9999-12-31", to: "9999-12-31" }]);
});

test("project lifecycle covers all history whatever is selected", () => {
  const { report } = history([
    { day: "2026-01-02", session: "quiet", tokens: 10 }, { day: "2026-01-20", session: "quiet", tokens: 10 },
    { day: "2026-02-01", session: "tried", tokens: 5 },
    { day: "2026-01-10", session: "steady", tokens: 5 }, { day: "2026-04-01", session: "steady", tokens: 5 },
    { day: "2026-04-02", session: "fresh", tokens: 5 },
  ], year);
  expect(report({ selected: { from: "2026-04-01", to: "2026-04-10" } }).lifecycle).toMatchObject({
    total: 4, oneDay: 2, quiet: 2, fresh: 1, quietest: [{ label: "quiet", value: 20, activeDays: 2 }, { label: "tried" }], freshest: [{ label: "fresh" }],
  });
});

test("model adoption names what its main agent used next, once that is known", () => {
  const { report } = history([
    { day: "2026-01-05", session: "a", tokens: 100, model: "claude-opus-5" },
    // One stray day in another agent must not decide what followed.
    { day: "2026-01-06", session: "w", agent: "warp", tokens: 1, model: "claude-opus-5" },
    { day: "2026-01-10", session: "b", tokens: 50, model: "claude-opus-6" },
    { day: "2026-01-11", session: "c", agent: "codex", tokens: 900, model: "gpt-5.5" },
    { day: "2026-04-09", session: "b", tokens: 50, model: "claude-opus-6" },
  ], year);
  const { bucket, buckets, models } = report().adoption;
  expect(bucket).toBe("week");
  expect(models[0]).toMatchObject({ label: "claude-opus-5", from: "2026-01-05", to: "2026-01-06", next: "claude-opus-6" });
  expect(models.find((model) => model.label === "claude-opus-6")).toMatchObject({ activeDays: 2, next: null });
  expect(models[0]!.buckets).toHaveLength(buckets.length);
});

test("working rhythm counts sessions together, not a session's own helpers", () => {
  const slot = (sessionId: string, time: string) => ({ sessionId, provider: "anthropic" as const, startAt: Date.parse(`${time}:00.000Z`) });
  const { report } = history([{ day: "2026-02-02", session: "a", tokens: 1 }, { day: "2026-02-02", session: "b", tokens: 1 }], year);
  // 2026-02-02 is a Monday. The second "a" is a subagent folded into its parent.
  const slots = [slot("a", "2026-02-02T09:00"), slot("a", "2026-02-02T09:00"), slot("a", "2026-02-02T09:10"), slot("b", "2026-02-02T09:10"), slot("other", "2026-02-02T09:10")];
  const { rhythm } = report({}, { slots });
  expect(rhythm).toMatchObject({ activeMinutes: 20, parallelShare: 0.5, peak: { sessions: 2, at: slots[2]!.startAt }, since: [{ provider: "anthropic", date: "2026-02-02" }] });
  expect(rhythm!.grid[0]![9]).toBe(20);
  expect(rhythm!.grid.flat().reduce((sum, minutes) => sum + minutes, 0)).toBe(20);
});

test("activity slots never cross midnight in the reporting time zone", () => {
  // Kathmandu is 5 h 45 min ahead of UTC: this is 00:01 on January 2.
  const at = Date.parse("2026-01-01T18:16:00.000Z");
  db.query("INSERT OR REPLACE INTO session_activity_events VALUES ('slot-test', 'anthropic', ?)").run(at);
  setEffortEnabled(true);
  try {
    const slotIn = (timeZone: string) => getActivitySlots(600_000, timeZone).find((slot) => slot.sessionId === "slot-test")?.startAt;
    expect(slotIn("Asia/Kathmandu")).toBe(at - 60_000);
    expect(slotIn("UTC")).toBe(at - 6 * 60_000);
    expect(explorationEvidence("error").detail).toBe("failed");
    // Warp records its activity itself; the rest is left out with the index.
    db.query("INSERT OR REPLACE INTO session_activity_events VALUES ('warp-slot-test', 'warp', ?)").run(at);
    setEffortEnabled(false);
    const off = explorationEvidence("disabled");
    expect(off).toMatchObject({ detail: "off", usage: [] });
    expect(off.slots.map((slot) => slot.sessionId).filter((id) => id.endsWith("slot-test"))).toEqual(["warp-slot-test"]);
  } finally {
    setEffortEnabled(false);
    db.query("DELETE FROM session_activity_events WHERE session_id IN ('slot-test', 'warp-slot-test')").run();
  }
});

test("working rhythm keeps the days on which a session used the selected model", () => {
  const { report } = history([{ day: "2026-02-02", session: "a", tokens: 1, model: "claude-x" }, { day: "2026-02-03", session: "a", tokens: 1, model: "claude-y" }], year);
  const slots = ["2026-02-02", "2026-02-03"].map((day) => ({ sessionId: "a", provider: "anthropic" as const, startAt: Date.parse(`${day}T09:00Z`) }));
  expect(report({ modelFamilies: ["claude-x"] }, { slots }).rhythm).toMatchObject({ activeMinutes: 10 });
  expect(report({ modelFamilies: ["claude-x"], selected: { from: "2026-02-03", to: "2026-02-03" } }, { slots }).rhythm).toBeNull();
});

test("working rhythm counts recorded activity on days without matching usage", () => {
  // Warp dates a conversation's usage by its last day, but records activity on each.
  const { report } = history([{ day: "2026-02-03", session: "w", agent: "warp", model: "gpt-5.5", tokens: 100 }, { day: "2026-02-03", session: "a", tokens: 1, indexed: 0 }], year);
  const slots = [["w", "warp", "2026-02-02"], ["w", "warp", "2026-02-03"], ["a", "anthropic", "2026-02-02"], ["gone", "anthropic", "2026-01-02"]]
    .map(([sessionId, provider, day], index) => ({ sessionId: sessionId!, provider: provider as "warp", startAt: Date.parse(`${day}T09:${index}0Z`) }));
  const minutes = (overrides: Partial<ExplorationScope>) => report(overrides, { slots }).rhythm?.activeMinutes;
  expect(minutes({})).toBe(30);
  expect(minutes({ providers: ["warp"] })).toBe(20);
  expect(minutes({ modelFamilies: ["gpt-5.5"] })).toBe(20);
  expect(minutes({ pathTag: "a" })).toBe(10);
  expect(report({}, { slots }).rhythm!.since).toContainEqual({ provider: "anthropic", date: "2026-02-02" });
});

test("working rhythm covers activity before the first day with usage", () => {
  const { report } = history([{ day: "2026-01-02", session: "w", agent: "warp", tokens: 100 }], { from: "2026-01-02", to: "2026-01-31" });
  const slots = ["2026-01-01", "2026-01-02"].map((day) => ({ sessionId: "w", provider: "warp" as const, startAt: Date.parse(`${day}T09:00Z`) }));
  expect(report({}, { slots }).rhythm).toMatchObject({ from: "2026-01-01", activeMinutes: 20 });
  const before = report({ selected: { from: "2026-01-01", to: "2026-01-01" } }, { slots });
  expect(before).toMatchObject({ dates: null, rhythm: { from: "2026-01-01", activeMinutes: 10 } });
});

test("a filter does not move the date the records begin", () => {
  const { report } = history([{ day: "2026-01-02", session: "old", tokens: 1 }, { day: "2026-03-20", session: "new", tokens: 1 }], year);
  const slots = [["old", "2026-01-02"], ["new", "2026-03-20"]].map(([sessionId, day]) => ({ sessionId: sessionId!, provider: "anthropic" as const, startAt: Date.parse(`${day}T09:00Z`) }));
  for (const pathTag of ["all", "new"]) expect(report({ pathTag }, { slots }).rhythm!.since).toEqual([{ provider: "anthropic", date: "2026-01-02" }]);
});

test("an empty history has nothing to explore", () => {
  const { data, evidence } = history([], year);
  data.daily = [];
  expect(buildExploration(data, scope(), evidence)).toMatchObject({ history: null, dates: null, periods: [], changes: null, adoption: { models: [] } });
});
