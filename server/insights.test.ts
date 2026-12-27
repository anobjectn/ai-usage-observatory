import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { geminiGuides, practiceGuides } from "../tests/fixtures/practice-guides";
import { AgentFollowUp } from "../src/views/data/agent-follow-up";
import { EfficiencyFindings } from "../src/views/data/efficiency";
import { investigationPrompt } from "../src/views/data/investigation";
import { OutlierSessions } from "../src/views/data/outliers";
import type { DashboardData, Session } from "../src/types";
import { buildInsights, resolveScope } from "./insights";
import { summarizeQuotaHistory } from "./quota";

describe("insights scope", () => {
  test("clamps the analysis window and keeps unsupported filters harmless", () => {
    const scope = resolveScope(new URLSearchParams("range=500&providers=bogus&outliers=wat&finding=nope&policy=wat&findingPage=-3"));
    expect(scope).toMatchObject({ rangeDays: 120, providers: [], outliers: "all", finding: "all", findingPage: 1, policy: "capture" });
    expect(scope.providersExcluded).toBeUndefined();
  });
  test("a selection of only excluded providers means nothing, not everything", () => {
    expect(resolveScope(new URLSearchParams("providers=other"))).toMatchObject({ providers: [], providersExcluded: true });
    expect(resolveScope(new URLSearchParams("providers=warp,other"))).toMatchObject({ providers: [], providersExcluded: true });
    expect(resolveScope(new URLSearchParams("providers=other,codex"))).toMatchObject({ providers: ["codex"] });
    expect(resolveScope(new URLSearchParams("providers=other,codex")).providersExcluded).toBeUndefined();
    expect(resolveScope(new URLSearchParams("")).providersExcluded).toBeUndefined();
  });
  test("accepts all time as an unbounded analysis window", () => {
    expect(resolveScope(new URLSearchParams("range=all"))).toMatchObject({ rangeDays: null });
  });
  test("accepts both Agent-filter grains and the finding facet", () => {
    expect(resolveScope(new URLSearchParams("providers=anthropic&modelFamilies=claude-opus-5,gpt-5.6-sol&finding=split-session")))
      .toMatchObject({ providers: ["anthropic"], modelFamilies: ["claude-opus-5", "gpt-5.6-sol"], finding: "split-session" });
  });
  test("accepts exact custom bounds", () => {
    expect(resolveScope(new URLSearchParams("range=custom&from=2026-07-01&to=2026-07-10")))
      .toMatchObject({ fromDate: "2026-07-01", toDate: "2026-07-10" });
  });
});

function session(id: string, agent: string, model: string, buckets: Partial<Session>): Session {
  const row = { inputTokens: 1_000, outputTokens: 10_000, cacheReadTokens: 500_000, cacheCreationTokens: 50_000, ...buckets };
  return {
    agent, period: "2026-07-20", sessionId: id, cwd: "/Users/x/demo", pathTags: [], annotation: { tags: [], note: "", verdict: null },
    inputTokens: row.inputTokens!, outputTokens: row.outputTokens!, cacheReadTokens: row.cacheReadTokens!, cacheCreationTokens: row.cacheCreationTokens!,
    totalTokens: row.inputTokens! + row.outputTokens! + row.cacheReadTokens! + row.cacheCreationTokens!,
    totalCost: 1, modelsUsed: [model],
    modelBreakdowns: [{ modelName: model, inputTokens: row.inputTokens!, outputTokens: row.outputTokens!, cacheReadTokens: row.cacheReadTokens!, cacheCreationTokens: row.cacheCreationTokens!, cost: 1 }],
    metadata: { lastActivity: new Date().toISOString() },
  };
}
const dashboard = (sessions: Session[]): DashboardData => ({ ...({} as DashboardData), sessions, models: [], unpricedModels: [], quotas: { available: false, collectedAt: "" } });

test("cache hits include writes in incoming traffic at every level", () => {
  const row = session("cache", "claude", "claude-opus-5", { inputTokens: 100, cacheCreationTokens: 300, cacheReadTokens: 600 });
  const { volume, cacheComposition } = buildInsights(dashboard([row]), resolveScope(new URLSearchParams("range=all")));
  for (const item of [volume, volume.providers[0], volume.models[0], cacheComposition, cacheComposition.providers[0]]) {
    expect(item.cacheHitRate).toBeCloseTo(0.6);
  }
});

describe("allowance profiles", () => {
  test("keeps allowance profiles on the whole corpus when the time range narrows", () => {
    const recentClaude = session("recent-claude", "claude", "claude-opus-5", {});
    const historicalCodex = {
      ...session("historical-codex", "codex", "gpt-5.6-sol", { cacheCreationTokens: 0 }),
      metadata: { lastActivity: "2025-01-01T00:00:00.000Z" },
    };
    const all = buildInsights(dashboard([recentClaude, historicalCodex]), resolveScope(new URLSearchParams("range=all")));
    const recent = buildInsights(dashboard([recentClaude, historicalCodex]), resolveScope(new URLSearchParams("range=1")));

    expect(recent.profiles).toEqual(all.profiles);
    expect(recent.profiles.map((profile) => profile.id)).toEqual([
      "allowance-capture-anthropic",
      "allowance-capture-codex",
    ]);
    expect(
      recent.profiles.map((profile) => profile.components.find((component) => component.id === "headroom")?.evidence.sessions),
    ).toEqual([1, 1]);
    expect(recent.volume.providers.map((entry) => entry.provider)).toEqual(["anthropic"]);
  });
});

describe("custom date scope", () => {
  test("includes both endpoints and excludes sessions outside them", () => {
    const first = { ...session("first", "claude", "claude-opus-5", {}), metadata: { lastActivity: "2026-07-01T12:00:00.000Z" } };
    const last = { ...session("last", "claude", "claude-opus-5", {}), metadata: { lastActivity: "2026-07-10T12:00:00.000Z" } };
    const outside = { ...session("outside", "claude", "claude-opus-5", {}), metadata: { lastActivity: "2026-07-11T12:00:00.000Z" } };
    const insights = buildInsights(
      dashboard([first, last, outside]),
      resolveScope(new URLSearchParams("range=custom&from=2026-07-01&to=2026-07-10")),
    );
    expect(insights.facets.sessionsInScope).toBe(2);
  });
});

describe("efficiency findings", () => {
  const baseline = Array.from({ length: 8 }, (_, index) => session(`typical-${index}`, "claude", "claude-opus-5", {}));

  test("flags a thread whose context carry far exceeds its cohort median", () => {
    const rows = [...baseline, session("heavy", "claude", "claude-opus-5", { outputTokens: 10_000, cacheReadTokens: 40_000_000, cacheCreationTokens: 400_000 })];
    const insights = buildInsights(dashboard(rows), resolveScope(new URLSearchParams()));
    const flagged = insights.efficiency.groups.filter((group) => group.findings.some((finding) => finding.ruleId === "split-session"));
    expect(flagged.map((group) => group.sessionId)).toEqual(["heavy"]);
    expect(flagged[0].findings).toHaveLength(1);
    const finding = flagged[0].findings[0];
    expect(finding.cacheReadComparison).toEqual({ perOutput: 4_000, groupMedian: 50 });
    const prompt = investigationPrompt({ group: flagged[0], finding }, new URL("http://localhost/"));
    expect(prompt).toContain("Cache reads per output token · This session 4,000 · Group median 50");
    expect(flagged[0].findings[0].metrics.some(metric => metric.label.startsWith("Output share"))).toBe(true);
    expect(JSON.stringify(insights.efficiency)).not.toContain("recoverable");
  });

  test("a period-only finding reports its day without inventing a timestamp", () => {
    const rows = Array.from({ length: 5 }, (_, index) => ({
      ...session(`period-${index}`, "claude", "claude-opus-5", { cacheCreationTokens: 600_000 }),
      period: index === 0 ? "2026/07/01" : "2026-07-01", metadata: { lastActivity: "" },
    }));
    const scope = resolveScope(new URLSearchParams("range=custom&from=2026-07-01&to=2026-07-01&finding=cold-cache"));
    const insights = buildInsights(dashboard(rows), scope);
    const { groups } = insights.efficiency;
    expect(groups).toHaveLength(rows.length);
    const html = renderToStaticMarkup(createElement(EfficiencyFindings, {
      insights, facets: scope, updating: false, effortBySession: new Map(),
      onChange: () => {}, onOpenSession: () => {}, onOpenTopic: () => {},
    }));
    const day = new Date(2026, 6, 1).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    expect(html).toContain(`<time dateTime="2026-07-01">${day}</time>`);
    expect(html).not.toContain("no timestamp");
    for (const group of groups) {
      expect(group.date).toBeNull();
      const prompt = investigationPrompt({ group, finding: group.findings[0] }, new URL("http://localhost/"));
      expect(prompt).toContain("Reporting date 2026-07-01");
      expect(prompt).not.toMatch(/Last activity|2026-07-01T/);
    }
  });

  test("Antigravity cache guidance uses complete contributors regardless of cache display", () => {
    const model = "gemini-2.5-pro";
    const peers = [model, "other"].flatMap(name =>
      Array.from({ length: 5 }, (_, i) => session(name + "-peer-" + i, "antigravity", name, {})));
    const row = session("target", "antigravity", model, {
      inputTokens: 80_000, outputTokens: 1_000, cacheReadTokens: 10_000, cacheCreationTokens: 60_000,
    });
    const main = row.modelBreakdowns[0];
    const other = { ...main, inputTokens: 0, outputTokens: 0, modelName: "other" };
    const guide = (cache: string, modelBreakdowns: Session["modelBreakdowns"]) => {
      const scope = resolveScope(new URLSearchParams({ cache, finding: "cold-cache" }));
      const { groups } = buildInsights(dashboard([...peers, { ...row, modelBreakdowns }]), scope).efficiency;
      expect(groups).toHaveLength(1);
      const group = groups[0];
      const finding = group.findings[0];
      const html = renderToStaticMarkup(createElement(AgentFollowUp, {
        topic: finding.ruleId, provider: group.provider, model: group.model, evidence: { group, finding },
      }));
      return html.match(/href="([^"]+)"/)?.[1];
    };
    for (const cache of ["exclude", "include"]) {
      expect(guide(cache, [main])).toBe(geminiGuides["cold-cache"]);
      expect(guide(cache, [{ ...main, cacheCreationTokens: 0 }, { ...other, cacheReadTokens: 0 }])).toBe(practiceGuides.antigravity["cold-cache"]);
      expect(guide(cache, [{ ...main, cacheReadTokens: 1 }])).toBe(practiceGuides.antigravity["cold-cache"]);
      expect(guide(cache, [{ ...main, modelName: "other", cacheReadTokens: 0, cacheCreationTokens: 0 },
        { ...other, modelName: model }])).toBe(geminiGuides["cold-cache"]);
    }
  });

  test("cumulative writes alone never diagnose a full window or estimate turns", () => {
    const rows = [...baseline, session("long", "claude", "claude-opus-5", { cacheCreationTokens: 600_000, cacheReadTokens: 800_000 })];
    const insights = buildInsights(dashboard(rows), resolveScope(new URLSearchParams()));
    expect(insights.efficiency.groups).toHaveLength(0);
    expect(insights.cacheComposition.providers[0].largestCacheWrites).toBe(600_000);
    for (const id of ["missed-clear", "output-starved", "model-tier-mismatch"]) {
      expect(resolveScope(new URLSearchParams(`finding=${id}&findingPage=5`))).toMatchObject({ finding: "all", findingPage: 1 });
    }
  });

  test("variants count as a family before the 20 percent test and sessions sort by recency", () => {
    const row = session("multi", "claude", "claude-opus-5", { inputTokens: 1_000_000, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: 0 });
    row.modelBreakdowns = ["claude-opus-5", "other-latest", "other-20260101"].map((modelName, index) =>
      ({ ...row.modelBreakdowns[0], modelName, inputTokens: index ? 100_000 : 800_000 }));
    const later = session("later", "claude", "claude-opus-5", { cacheReadTokens: 50_000 });
    row.metadata = { lastActivity: "2025-01-01T00:00:00Z" };
    const insights = buildInsights(dashboard([...baseline, row, later]), resolveScope(new URLSearchParams("range=all")));
    expect(insights.efficiency.groups.map(group => group.sessionId)).toEqual(["later", "multi"]);
    expect(insights.efficiency.groups[1].findings[0]).toMatchObject({ ruleId: "model-switch", metrics: [{ value: "80%" }, { label: "other", value: "20%" }] });
  });

  test("reports Codex cache writes as unavailable rather than zero", () => {
    const rows = Array.from({ length: 8 }, (_, index) => session(`codex-${index}`, "codex", "gpt-5.6-sol", { cacheCreationTokens: 0 }));
    const insights = buildInsights(dashboard(rows), resolveScope(new URLSearchParams("providers=codex")));
    const codex = insights.cacheComposition.providers.find((entry) => entry.provider === "codex");
    expect(codex?.cacheWritesReported).toBe(false);
    expect(codex?.medianCacheWrites).toBeNull();
    expect(codex?.amplification).toBeNull();
    expect(insights.efficiency.groups.some((group) => group.findings.some((finding) => finding.ruleId === "cold-cache"))).toBe(false);
  });

  test("outlier selection precedes grouping and a partial model price stays unknown", () => {
    const rows = Array.from({ length: 10 }, (_, i) =>
      session("outlier-" + i, "claude", "claude-example", { outputTokens: i === 9 ? 1_000_000 : 1_000 + i }));
    const snapshot = { ...dashboard(rows), unpricedModels: ["claude-example"] };
    const result = buildInsights(snapshot, resolveScope(new URLSearchParams("outliers=only")));
    expect(result.outliers.sessions).toMatchObject([{ sessionId: "outlier-9", cost: null }]);
    const html = renderToStaticMarkup(createElement(OutlierSessions, { insights: result, onOpenSession: () => {} }));
    expect(html).toContain("Unpriced");
    expect(result.efficiency.recurring.coverage.small.sessions).toBe(1);
    expect(buildInsights(snapshot, resolveScope(new URLSearchParams("outliers=typical"))).facets.sessionsShown).toBe(9);
  });

  test("findings and outliers keep pathTag fallback when cwd is absent without leaking Windows paths", () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      ...session("proj-" + i, "claude", "claude-example", { outputTokens: i === 9 ? 1_000_000 : 1_000 + i }),
      cwd: i === 9 ? null : "C:\\private\\repo",
      pathTags: i === 9 ? ["work"] : [],
    }));
    const result = buildInsights(dashboard(rows), resolveScope(new URLSearchParams("range=all")));
    expect(result.outliers.sessions).toMatchObject([{ sessionId: "proj-9", project: "work" }]);
    expect(result.efficiency.recurring.coverage.missing.sessions).toBe(1);
    expect(JSON.stringify(result)).not.toContain("private");
    rows[9]!.pathTags = ["/private/repo"];
    const hidden = buildInsights(dashboard(rows), resolveScope(new URLSearchParams("range=all")));
    expect(hidden.outliers.sessions[0]?.project).toBe("unknown");
  });

  test("the finding facet narrows the list without changing the measurements", () => {
    const rows = [...baseline, session("long", "claude", "claude-opus-5", { cacheCreationTokens: 600_000, cacheReadTokens: 30_000_000 })];
    const all = buildInsights(dashboard(rows), resolveScope(new URLSearchParams()));
    const filtered = buildInsights(dashboard(rows), resolveScope(new URLSearchParams("finding=split-session")));
    expect(filtered.efficiency.groups).toHaveLength(1);
    expect(filtered.efficiency.groups.every((group) => group.findings.every((finding) => finding.ruleId === "split-session"))).toBe(true);
    expect(filtered.efficiency.totals).toEqual(all.efficiency.totals);
    expect(filtered.volume.processed).toBe(all.volume.processed);
  });

  // The model grain now scopes like the provider grain does — it narrows before outlier detection
  // rather than after. Cohorts are keyed by family already, so the selected family's cohort is
  // still evaluated whole and its z-scores are unchanged; only unrelated cohorts disappear.
  test("the model-family grain of the Agent filter leaves that family's cohort whole", () => {
    const rows = [...baseline, ...Array.from({ length: 8 }, (_, index) => session(`haiku-${index}`, "claude", "claude-haiku-4-5", {}))];
    const scoped = buildInsights(dashboard(rows), resolveScope(new URLSearchParams("modelFamilies=claude-haiku-4-5")));
    expect(scoped.facets.sessionsInScope).toBe(8);
    expect(scoped.facets.sessionsShown).toBe(8);
    expect(scoped.volume.models.map((model) => model.model)).toEqual(["claude-haiku-4-5"]);
    // Eight is exactly the cohort minimum, so the family is tested rather than skipped as too small.
    expect(scoped.outliers.cohortsEvaluated).toBe(1);
    expect(scoped.outliers.cohortsSkipped).toBe(0);
  });

  test("both Agent-filter grains are unioned rather than intersected", () => {
    const rows = [
      ...baseline,
      ...Array.from({ length: 3 }, (_, index) => session(`codex-${index}`, "codex", "gpt-5.6-sol", { cacheCreationTokens: 0 })),
      ...Array.from({ length: 2 }, (_, index) => session(`terra-${index}`, "codex", "gpt-5.6-terra", { cacheCreationTokens: 0 })),
    ];
    // "Everything Claude, plus gpt-5.6-sol" — not the empty set of Claude sessions running a Codex model.
    const scope = resolveScope(new URLSearchParams("providers=anthropic&modelFamilies=gpt-5.6-sol"));
    const insights = buildInsights(dashboard(rows), scope);
    expect(insights.facets.sessionsInScope).toBe(11);
    expect(insights.volume.models.map((model) => model.model).sort()).toEqual(["claude-opus-5", "gpt-5.6-sol"]);
  });
});

describe("quota percent series", () => {
  test("downsamples history by provider, window, and five-minute bucket", () => {
    const history = summarizeQuotaHistory([
      { provider:"anthropic", capturedAt:0, snapshotJson:JSON.stringify({kind:"window",fiveHour:{usedPercent:31,resetsAt:1000},weekly:{usedPercent:55,resetsAt:2000}}) },
      { provider:"anthropic", capturedAt:120_000, snapshotJson:JSON.stringify({kind:"window",fiveHour:{usedPercent:36,resetsAt:1000},weekly:{usedPercent:56,resetsAt:2000}}) },
      { provider:"anthropic", capturedAt:300_000, snapshotJson:JSON.stringify({kind:"window",fiveHour:{usedPercent:40,resetsAt:1000},weekly:{usedPercent:57,resetsAt:2000}}) },
    ], []);
    expect(history.series).toHaveLength(4);
    expect(history.series[0]).toMatchObject({ provider:"anthropic", window:"fiveHour", usedPercent:31, cycleId:"0" });
  });
});

describe("Antigravity in the token panels", () => {
  const neon = (id: string, cost = 0.3) => ({
    ...session(id, "antigravity", "gemini-4-neon", { cacheCreationTokens: 0 }),
    totalCost: cost,
    modelBreakdowns: [{ modelName: "gemini-4-neon", inputTokens: 1_000, outputTokens: 10_000, cacheReadTokens: 500_000, cacheCreationTokens: 0, cost }],
  });

  test("enters volume, cache composition, its ccusage rate, and the allowance cards", () => {
    const insights = buildInsights(dashboard([session("c", "claude", "claude-opus-5", {}), neon("g")]), resolveScope(new URLSearchParams("")));
    expect(insights.volume.providers.map((row) => row.provider)).toEqual(["anthropic", "antigravity"]);
    expect(insights.cacheComposition.providers.find((row) => row.provider === "antigravity")).toMatchObject({ cacheRead: 500_000, cacheWritesReported: false });
    const model = insights.volume.models.find((row) => row.model === "gemini-4-neon")!;
    expect(model).toMatchObject({ provider: "antigravity", priced: true });
    expect(model.ratePerMillion).toBeCloseTo(0.3 / 511_000 * 1e6, 6);
    expect(insights.profiles.map((profile) => profile.id)).toEqual(["allowance-capture-anthropic", "allowance-capture-antigravity"]);
  });

  test("its allowance card is graded from its own primary-window history", () => {
    const day = Date.UTC(2026, 10, 18, 12);
    const reading = (capturedAt: number, fiveHour: number, weekly: number) => ({
      provider: "antigravity", capturedAt,
      snapshotJson: JSON.stringify({
        kind: "window",
        fiveHour: { usedPercent: fiveHour, resetsAt: capturedAt + 3_600_000 },
        weekly: { usedPercent: weekly, resetsAt: day + 5 * 86_400_000 },
        // A model window at 100% limits other models; it must not read as a hard stop here.
        modelWindows: { "Gemini 4 Argon Weekly Limit": { usedPercent: 100, resetsAt: day + 5 * 86_400_000 } },
      }),
    });
    const history = summarizeQuotaHistory([
      reading(day, 20, 60), reading(day + 86_400_000, 45, 75), reading(day + 2 * 86_400_000, 30, 88),
    ], []);
    const data = { ...dashboard([neon("g")]), quotas: { available: true, collectedAt: "", history } };
    const profile = buildInsights(data, resolveScope(new URLSearchParams(""))).profiles.find((item) => item.id.endsWith("antigravity"));
    expect(profile).toMatchObject({ id: "allowance-capture-antigravity", confidence: "medium" });
    expect(profile!.explanation).toContain("Antigravity is scored separately");
    expect(profile!.components.find((component) => component.id === "weekly-utilization")).toMatchObject({ value: 88, evidence: { points: 3 } });
    expect(profile!.components.find((component) => component.id === "hard-stops")).toMatchObject({ value: 0 });
    expect(profile!.components.find((component) => component.id === "pacing")?.value).toBe(45);
    expect(profile!.score).not.toBeNull();
  });

  test("offline, ccusage's unpriced model has no rate", () => {
    const data = { ...dashboard([session("c", "claude", "claude-opus-5", {}), neon("g", 0)]), unpricedModels: ["gemini-4-neon"] };
    const model = buildInsights(data, resolveScope(new URLSearchParams(""))).volume.models.find((row) => row.model === "gemini-4-neon");
    expect(model).toMatchObject({ priced: false, ratePerMillion: null });
  });

  test("the Agent filter can scope the analysis to Antigravity", () => {
    const scope = resolveScope(new URLSearchParams("providers=antigravity"));
    expect(scope.providers).toEqual(["antigravity"]);
    const insights = buildInsights(dashboard([session("c", "claude", "claude-opus-5", {}), neon("g")]), scope);
    expect(insights.facets.sessionsShown).toBe(1);
    expect(insights.volume.providers.map((row) => row.provider)).toEqual(["antigravity"]);
  });
});
