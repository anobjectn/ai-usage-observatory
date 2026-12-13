import { expect, test } from "bun:test";
import { dashboardFixture } from "../tests/fixtures/dashboard";
import { activityTotals, timelineProjects } from "./activity-detail";
import { effortByModel } from "./effort-model";
import type { EffortComboDayRow, ProjectActivity } from "./types";

const project = (provider: ProjectActivity["provider"], tokens: number): ProjectActivity => ({
  date: "2026-01-01", provider, projectId: "/one", projectName: "One", tokens, cost: 1, sessions: 1, models: [],
});

test("project rows combine dates and providers without inflating overall counts", () => {
  const claude = { inputTokens: 12, outputTokens: 3, cacheReadTokens: 4, cacheCreationTokens: 1 };
  const codex = { inputTokens: 2, outputTokens: 1, cacheReadTokens: 2, cacheCreationTokens: 0 };
  const rows = [
    { anthropic: 40, codex: 10, projectGroups: { anthropic: [project("anthropic", 30)], codex: [project("codex", 10)] },
      tokenTypes: {
        anthropic: { ...claude, inputTokens: 32 },
        codex: { ...codex, inputTokens: 7 },
      } },
    { anthropic: 20, codex: 5, projectGroups: { anthropic: [project("anthropic", 20)], codex: [] },
      tokenTypes: { anthropic: claude, codex } },
  ];
  expect(activityTotals(rows, ["anthropic", "codex"])).toEqual({
    total: 75, counts: { anthropic: 60, codex: 15 },
    types: { inputTokens: 53, outputTokens: 8, cacheReadTokens: 12, cacheCreationTokens: 2 },
    byProvider: {
      anthropic: { inputTokens: 44, outputTokens: 6, cacheReadTokens: 8, cacheCreationTokens: 2 },
      codex: { inputTokens: 9, outputTokens: 2, cacheReadTokens: 4, cacheCreationTokens: 0 },
    },
    projects: [{ id: "/one", name: "One", total: 60, counts: { anthropic: 50, codex: 10 }, byProvider: {} }],
  });
  expect(activityTotals(rows, ["codex"]).projects[0]?.total).toBe(10);
});

test("whole agents and selected model families are unioned in project detail", () => {
  const activity = [project("anthropic", 20), {
    ...project("codex", 33),
    models: [{ model: "gpt-5", tokens: 30, cost: 1 }, { model: "o3", tokens: 3, cost: 0.2 }],
  }];
  expect(timelineProjects(activity, ["agent:claude", "model:o3"], "all", [], "UTC").map((p) => p.tokens)).toEqual([20, 3]);
  expect(timelineProjects(activity, [], "tag", [], "UTC")).toEqual([]);
});

test("project token types follow the reporting day and selected models, and require matching totals", () => {
  const model = { modelName: "o3", inputTokens: 2, outputTokens: 5, cacheReadTokens: 6, cacheCreationTokens: 0, cost: 1 };
  const original = dashboardFixture().sessions[0]!;
  const session = { ...original, cwd: "/one/", metadata: { lastActivity: "2026-01-02T01:30:00Z" },
    modelBreakdowns: [...original.modelBreakdowns, model] };
  const entry = { ...project("codex", 163), models: [
    { model: "gpt-fixture", tokens: 150, cost: 1 }, { model: "o3", tokens: 13, cost: 1 },
  ] };
  const selected = timelineProjects([entry], ["model:o3"], "all", [session], "America/New_York")[0]!;
  expect(selected.tokenTypes).toEqual({ inputTokens: 2, outputTokens: 5, cacheReadTokens: 6, cacheCreationTokens: 0 });
  expect(timelineProjects([entry], ["model:o3"], "all", [session], "UTC")[0]!.tokenTypes).toBeUndefined();
  expect(timelineProjects([entry], [], "all", [session], "America/New_York")[0]!.tokenTypes).toBeUndefined();
  const point = { projectGroups: { codex: [selected], warp: [project("warp", 10)] } };
  const combined = activityTotals([point, point], ["codex", "warp"]).projects[0]!;
  expect(combined.total).toBe(46);
  expect(combined.byProvider.codex?.outputTokens).toBe(10);
  expect(combined.byProvider.warp).toBeUndefined();
});

test("model effort ranks families and all recorded levels after combining days and kinds", () => {
  const rows = [
    { suppressed: false, buckets: [
      { family: "a", effort: "low", tokens: 5, kind: "interactive" },
      { family: "a", effort: "high", tokens: 6 },
      { family: "b", effort: "medium", tokens: 12 },
      { family: "b", effort: "", tokens: 99 },
    ] },
    { suppressed: false, buckets: [{ family: "a", effort: "low", tokens: 4, kind: "automated" }] },
    { suppressed: true, buckets: [{ family: "b", effort: "high", tokens: 100 }] },
  ] as EffortComboDayRow[];
  expect(effortByModel(rows)).toEqual([
    { family: "a", tokens: 15, levels: [{ effort: "low", tokens: 9 }, { effort: "high", tokens: 6 }] },
    { family: "b", tokens: 12, levels: [{ effort: "medium", tokens: 12 }] },
  ]);
});
