import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PatternExplanation, patternScope, patternTitle } from "../src/views/data/pattern-copy";
import { RecurringPatterns } from "../src/views/data/recurring";
import { practiceGuides } from "../tests/fixtures/practice-guides";
import { dashboardFixture } from "../tests/fixtures/dashboard";
import { efficiencyPatterns } from "./efficiency-patterns";
import { buildInsights, resolveScope } from "./insights";
import { setEffortEnabled } from "./effort-store";
import { db } from "./store";

const data = dashboardFixture();
const family = "claude-example";
const rate = { input: 0.00001, output: 0.00002, cacheRead: 0.000001, cacheWrite5m: 0.00001, cacheWrite1h: null };
const prices = { rateCard: { ...data.rateCard, models: { [family]: rate } }, unpricedModels: [] };

function group(name = "demo", high = 4, count = 10, lowInput = 25_000, highInput = 75_000) {
  return Array.from({ length: count }, (_, i) => {
    const day = `2026-07-0${1 + i % 3}`;
    const inputTokens = i < high ? highInput : lowInput;
    const raw = inputTokens + 201_000;
    const totalCost = inputTokens * rate.input + 200_000 * rate.cacheRead + 1_000 * rate.output;
    const buckets = { inputTokens, outputTokens: 1_000, cacheReadTokens: 200_000, cacheCreationTokens: 0 };
    return {
      ...data.sessions[0], ...buckets, sessionId: name + i, agent: "claude", provider: "anthropic" as const,
      period: day, day, family, raw, totalTokens: raw, totalCost, modelsUsed: [family],
      metadata: { lastActivity: `${day}T12:00:00Z` }, cwd: `/private/${name}`, pathTags: [name],
      modelBreakdowns: [{ ...buckets, modelName: family, cost: totalCost }],
    };
  });
}

const events = new Map(group().map((row, i) => [row.sessionId, i < 4 ? 12 : 2]));

describe("recurring input", () => {
  test("full-session medians, disjoint examples, stability and opaque IDs", () => {
    const rows = group();
    const report = efficiencyPatterns([...rows, rows[0]], prices, events);
    expect(report).toEqual(efficiencyPatterns(rows.toReversed(), prices, events));
    expect(JSON.stringify(report)).not.toContain("/private/");
    expect(report.patterns[0]).toMatchObject({ sessions: 10, project: "demo", input: {
      matches: 4, dates: 3, baseline: 25_000, cutoff: 50_000, median: 75_000, checkpoint: true,
      workflow: { high: { events: 12, perEvent: 6250 }, rest: { events: 2, perEvent: 12500 } },
      examples: [{ id: "demo2" }, { id: "demo5" }],
    } });
  });

  test("the shared headline states the exact cutoff even when twice the median is lower", () => {
    const rows = group("demo", 4, 11, 10_000);
    rows[4].inputTokens = 30_000;
    const [pattern] = efficiencyPatterns(rows, prices, events).patterns;
    expect(pattern.input?.baseline).toBe(10_000);
    expect(patternTitle(pattern)).toBe("4 of 11 sessions used at least 50,000 input tokens");
  });

  test("minimums, a same-day burst, and a single extreme cannot create a checkpoint", () => {
    const check = (rows: ReturnType<typeof group>) => efficiencyPatterns(rows, prices, events).patterns[0]?.input;
    expect(check(group("demo", 3, 7))).toBeUndefined();
    expect(check(group("demo", 3, 8))?.checkpoint).toBe(false);
    expect(check(group("demo", 1, 10, 25_000, 99_000_000))).toBeUndefined();
    expect(check(group("demo", 4, 10, 10_000, 49_999))).toBeUndefined();
    expect(check(group("demo", 4, 10, 25_000, 50_000))?.checkpoint).toBe(true);
    expect(check(group("demo", 4, 10, 0))).toBeUndefined();
    expect(check(group().map((r, i) => i < 4 ? { ...r, day: "2026-07-01" } : r))).toBeUndefined();
    expect(check(group("demo", 3))?.checkpoint).toBe(false);
  });

  test("event count and per-event boundaries use medians of individual sessions", () => {
    const rows = group("demo", 4, 10, 25_000, 50_000);
    const result = (counts: number[]) => efficiencyPatterns(rows, prices,
      new Map(rows.map((r, i) => [r.sessionId, counts[i] ?? 2]))).patterns[0].input!;
    expect(result([4, 4, 4, 4]).checkpoint).toBe(true);
    expect(result([3, 3, 5, 5])).toMatchObject({
      checkpoint: false, workflow: { high: { events: 4 }, rest: { events: 2, perEvent: 12_500 } },
    });
    expect(result([3, 3, 5, 5]).workflow!.high.perEvent).toBeGreaterThan(12_500);
  });

  test("missing observations, larger input per event and Codex never imply a longer workflow", () => {
    const partial = new Map(events);
    partial.delete("demo9");
    expect(efficiencyPatterns(group(), prices, partial).patterns[0].input?.examples.map(e => e.events)).toEqual([null, null]);
    for (const map of [new Map(), partial, new Map(group().map((s, i) => [s.sessionId, i < 4 ? 4 : 2]))]) {
      expect(efficiencyPatterns(group(), prices, map).patterns[0].input?.checkpoint).toBe(false);
    }
    expect(efficiencyPatterns(group().map(s => ({ ...s, provider: "codex" })), prices, events).patterns[0].input?.workflow).toBeNull();
  });

  test("a repeated pattern can use cache writes without pricing and cannot merge same-named directories", () => {
    const rows = group().map(row => ({
      ...row, inputTokens: 0, cacheCreationTokens: row.inputTokens,
      modelBreakdowns: row.modelBreakdowns.map(m => ({ ...m, inputTokens: 0, cacheCreationTokens: m.inputTokens })),
    }));
    const result = efficiencyPatterns(rows, { ...prices, unpricedModels: [family] }, events);
    expect(result.coverage.pricedGroups).toBe(0);
    expect(result.patterns[0].input?.matches).toBe(4);
    expect(efficiencyPatterns(rows.map((r, i) => i < 5 ? r : { ...r, cwd: "/other/demo" }), prices, events).count).toBe(0);
  });

  test("exclude mixed, unknown, synthetic and missing data, keep deterministic bounded results", () => {
    const extra = group("extra");
    extra[0].modelBreakdowns.push({ ...extra[0].modelBreakdowns[0], modelName: "second" });
    extra[1].modelBreakdowns[0].modelName = "unknown";
    extra[2].modelBreakdowns[0].modelName = "<synthetic>";
    extra[3].cwd = "";
    const rows = [...extra, ...Array.from({ length: 8 }, (_, i) => group("group" + i)).flat(), ...group()];
    const result = efficiencyPatterns(rows, prices, events);
    expect(result.coverage).toMatchObject({ mixed: { sessions: 1 }, nonInteractive: { sessions: 2 }, missing: { sessions: 1 }, small: { sessions: 6 } });
    expect(result.count).toBe(9);
    expect(result.patterns).toHaveLength(6);
    expect(result.patterns[0].project).toBe("demo");
  });

  test("a worktree's pattern names its repository", () => {
    const rows = group().map((row) => ({ ...row, cwd: "/work/my-app/.claude/worktrees/fix-login" }));
    expect(efficiencyPatterns(rows, prices, events).patterns[0].project).toBe("my-app");
  });

  test("disabled indexing never presents unrestricted sessions as effort matches", () => {
    const snapshot = { ...data, ...prices, sessions: group() };
    const report = (effort: string) => buildInsights(snapshot, resolveScope(new URLSearchParams({ range: "all", effort })));
    db.run("SAVEPOINT disabled_effort");
    try {
      setEffortEnabled(false);
      expect(report("all").efficiency.recurring.count).toBe(1);
      for (const effort of ["mixed", "unknown", "value:high"]) {
        const result = report(effort);
        expect(result.facets).toMatchObject({ effortAvailable: false, sessionsShown: 0 });
        expect(result.efficiency.recurring.count).toBe(0);
      }
    } finally {
      db.run("ROLLBACK TO disabled_effort");
      db.run("RELEASE disabled_effort");
    }
  });

  test("normalize directory aliases without leaking Windows paths or merging dated runs", () => {
    const rows = group().map((row, index) => ({ ...row,
      cwd: index % 2 ? "C:/private/2026-07-01/./task-2/" : "C:\\private\\2026-07-01\\task-2",
    }));
    const report = efficiencyPatterns(rows, prices, events);
    expect(report.patterns[0]).toMatchObject({ automation: true, project: "task", sessions: 10 });
    expect(JSON.stringify(report)).not.toContain("private");
    expect(efficiencyPatterns(rows.map((row, i) => i % 2 ? row : { ...row, cwd: "C:/private/2026-07-02/task-2" }), prices, events).count).toBe(0);
    expect(efficiencyPatterns(rows.map((row, i) => ({ ...row, cwd: i % 2 ? "/work/repo " : "/work/repo" })), prices, events).count).toBe(0);
    for (const other of ["/work/team\\repo", "\\\\work\\team\\repo", "//work/team/repo"]) {
      const distinct = group().map((row, i) => ({ ...row, cwd: i % 2 ? other : "/work/team/repo" }));
      expect(efficiencyPatterns(distinct, prices, events).coverage.small.sessions).toBe(10);
    }
    const mixed = group().map((row, i) => ({ ...row, cwd: i % 2 ? "/\\work/team\\repo" : "/\\work/team/repo" }));
    expect(efficiencyPatterns(mixed, prices, events).coverage.small.sessions).toBe(10);
    expect(efficiencyPatterns(rows.map(row => ({ ...row, cwd: "../../" })), prices, events).coverage.missing.sessions).toBe(10);
  });

  test("example activity units match the provider and singular counts", () => {
    const claudeRows = group();
    const claudeCounts = new Map(claudeRows.map((row, i) => [row.sessionId, i < 4 ? 12 : 1]));
    const claudeHtml = renderToStaticMarkup(createElement(RecurringPatterns, {
      report: efficiencyPatterns(claudeRows, prices, claudeCounts),
      data, range: null, preset: "all", indexKey: "1-ready", target: null, onOpenSession: () => {}, onRated: () => {},
    }));
    expect(claudeHtml).toContain("Claude recorded no cache writes");
    expect(claudeHtml).toContain("pause after the first working result");
    expect(claudeHtml).toContain(`href="${practiceGuides.anthropic.checkpoint}"`);
    expect(claudeHtml).toContain('referrerPolicy="no-referrer"');
    expect(claudeHtml).toContain("12 events");
    expect(claudeHtml).toContain("1 event<");
    expect(claudeHtml).not.toContain("1 events");

    const antigravityRows = group().map(row => ({ ...row, agent: "antigravity", provider: "antigravity" as const }));
    const antigravityHtml = renderToStaticMarkup(createElement(RecurringPatterns, {
      report: efficiencyPatterns(antigravityRows, prices, claudeCounts),
      data, range: null, preset: "all", indexKey: "1-ready", target: null, onOpenSession: () => {}, onRated: () => {},
    }));
    expect(antigravityHtml).toContain("12 calls");
    expect(antigravityHtml).toContain("1 call<");
    expect(antigravityHtml).not.toContain("12 events");
    expect(antigravityHtml).not.toContain("1 events");
    const singles = new Map(claudeRows.map(row => [row.sessionId, 1]));
    for (const rows of [claudeRows, antigravityRows]) {
      const html = renderToStaticMarkup(createElement(RecurringPatterns, {
        report: efficiencyPatterns(rows, prices, singles),
        data, range: null, preset: "7", indexKey: "1-ready", target: null, onOpenSession: () => {}, onRated: () => {},
      }));
      expect(html).toContain("Last 7 days");
      expect(html).toContain("Compare the two task summaries");
      expect(html).not.toContain("pause after the first working result");
      expect(html).toContain(rows === claudeRows ? "1 assistant usage event each" : "1 model call each");
    }
  });

  test("rounded activity medians do not imply a visible difference", () => {
    const rows = group("rounding", 4, 10, 24_999, 50_000);
    const counts = new Map(rows.map((row, i) => [row.sessionId, i < 4 ? 4 : 2]));
    const pattern = efficiencyPatterns(rows, prices, counts).patterns[0];
    const html = renderToStaticMarkup(createElement(PatternExplanation, { pattern }));
    expect(html).toContain("about the same in both sets (12.5K tokens)");
  });

  test("checkpoint ties use the stable key regardless of cost eligibility", () => {
    const rows = [...group("a", 4, 10, 25_000, 55_000), ...group("b", 4, 10, 10_000, 50_000), ...group("other", 0, 30, 5_000)];
    const counts = new Map(rows.map(row => [row.sessionId, row.inputTokens >= 50_000 ? 12 : 2]));
    const ranked = efficiencyPatterns(rows, prices, counts).patterns;
    expect(ranked.filter(p => p.input?.checkpoint)).toHaveLength(2);
    expect(ranked.filter(p => p.cost)).toHaveLength(1);
    expect(ranked.map(p => p.id)).toEqual(ranked.map(p => p.id).sort());
    expect(efficiencyPatterns(rows.toReversed(), { ...prices, unpricedModels: [family] }, counts).patterns.map(p => p.id))
      .toEqual(ranked.map(p => p.id));
    // The later match on the same reporting date outranks the stable ID.
    const later = rows.find(row => row.cwd === "/private/" + ranked[1].project && row.sessionId.endsWith("2"))!;
    later.metadata.lastActivity = later.day + "T15:00:00Z";
    expect(efficiencyPatterns(rows, prices, counts).patterns[0].id).toBe(ranked[1].id);
  });

  test("count each session once and use local last activity with a period fallback", () => {
    const rows = group();
    rows[0].metadata.lastActivity = "2026-07-02T01:00:00Z";
    rows[1].metadata.lastActivity = "";
    rows[1].period = "2026/07/01";
    const snapshot = { ...data, ...prices, timeZone: "America/New_York", sessions: [...rows, ...rows] };
    const result = buildInsights(snapshot, resolveScope(new URLSearchParams("range=custom&from=2026-07-01&to=2026-07-03")));
    expect(result.facets.sessionsShown).toBe(10);
    expect(result.efficiency.recurring.patterns[0].input).toMatchObject({ dates: 2, matches: 4 });
    const day = buildInsights(snapshot, resolveScope(new URLSearchParams("range=custom&from=2026-07-01&to=2026-07-01")));
    expect(day.facets.sessionsShown).toBe(5);
    expect(day.efficiency.recurring.count).toBe(0);
  });

  test("the API honors path, date and agent filters, independent of paging, rule and cache visibility", () => {
    const snapshot = { ...data, ...prices, sessions: [...group(), ...group("unrelated")] };
    const report = (query: string) => buildInsights(snapshot, resolveScope(new URLSearchParams("range=all&pathTag=demo&" + query))).efficiency.recurring;
    expect(report("").count).toBe(1);
    expect(report("finding=cold-cache&findingPage=90&cache=exclude")).toEqual(report(""));
    expect(report("providers=codex").count).toBe(0);
    expect(report("from=2026-07-03&to=2026-07-03").count).toBe(0);
  });
});

describe("input cost share", () => {
  const target = group("target", 0, 10, 50_000);
  const peers = group("peer", 0, 8, 10_000);
  const report = (rows: ReturnType<typeof group>) => efficiencyPatterns(rows, prices, new Map());
  test("requires its own priced, disjoint peer baseline and survives removing the largest cost", () => {
    const cost = report([...target, ...peers]).patterns[0].cost!;
    expect(cost.peers).toBe(8);
    expect(cost.median).toBeCloseTo(0.5 / 0.72);
    expect(cost.baseline).toBeCloseTo(0.1 / 0.32);
    expect(cost.direct).toBeCloseTo(5);
    expect(report([...target, ...peers.slice(1)]).count).toBe(0);
    expect(report([...target.slice(2), ...peers]).count).toBe(0);
    expect(report([...target, ...group("other", 0, 10, 50_000)]).count).toBe(0);
    expect(report([...target, ...peers.map(s => ({ ...s, cwd: "/other/target" }))]).count).toBe(0);
    expect(report([...target, ...peers.map(s => ({ ...s, cwd: "/other/target/.claude/worktrees/fix" }))]).count).toBe(0);
  });
  test("accepts a quarter of tokens, and reserves a slot for the largest eligible cost gap", () => {
    const edge = group("edge", 0, 10, 67_000);
    expect(report([...edge, ...peers]).count).toBe(1);
    expect(report([...group("over", 0, 10, 67_001), ...peers]).count).toBe(0);
    const other = Array.from({ length: 7 }, (_, i) => group("input" + i, 4, 10, 10_000)).flat();
    // A group with both signals ranks higher on input, but has a smaller cost gap.
    const both = group("both", 3, 10, 25_000, 60_000);
    const result = report([...other, ...both, ...edge, ...peers]);
    expect(result.count).toBe(9);
    expect(result.patterns).toHaveLength(6);
    expect(result.patterns.at(-1)).toMatchObject({ project: "edge", input: null, cost: { median: expect.any(Number) } });
  });

  test("includes exact 50% shares and ten-point gaps but rejects real shortfalls", () => {
    const rates = { ...rate, input: 3e-6, cacheRead: 3e-7, output: 15e-6 };
    const boundary = (input: number) => {
      const rows = [...group("target", 0, 10, input), ...group("peer", 0, 8, 5000)].map(row => {
        const cacheReadTokens = row.cwd.endsWith("target") ? 440_000 : 200_000;
        const totalCost = row.inputTokens * rates.input + cacheReadTokens * rates.cacheRead + row.outputTokens * rates.output;
        const raw = row.inputTokens + cacheReadTokens + row.outputTokens;
        return { ...row, cacheReadTokens, raw, totalTokens: raw, totalCost,
          modelBreakdowns: [{ ...row.modelBreakdowns[0], cacheReadTokens, cost: totalCost }] };
      });
      return efficiencyPatterns(rows, { ...prices, rateCard: { ...prices.rateCard, models: { [family]: rates } } }, events);
    };
    expect(boundary(49_000).patterns[0].cost?.median).toBeCloseTo(0.5);
    expect(boundary(48_999).count).toBe(0);
    const half = group("half", 0, 8, 22_000);
    expect(report([...group("target", 0, 10, 33_000), ...half]).count).toBe(1);
    expect(report([...group("target", 0, 10, 32_999), ...half]).count).toBe(0);
    expect(report([...group("target", 6, 10, 21_999, 22_000), ...peers]).count).toBe(0);
    expect(report([...group("target", 4, 10, 21_999, 30_000), ...peers]).count).toBe(0);
  });

  test("the peer median skips every matching checkout and counts only remaining dates", () => {
    const same = group("alternate", 0, 4, 18_000).map(row => ({ ...row, cwd: "/other/TARGET" }));
    const middle = group("middle", 0, 4, 14_000);
    const low = group("low", 0, 4, 9000);
    const rows = [...target, ...same, ...low, ...middle];
    expect(report(rows).patterns[0].cost?.baseline).toBeCloseTo((9 / 31 + 14 / 36) / 2);
    expect(report([...rows, ...group("extra", 0, 1, 12_000)]).patterns[0].cost?.baseline).toBeCloseTo(12 / 34);
    expect(report([...target, ...same, ...peers.map(row => ({ ...row, day: "2026-07-01" }))]).count).toBe(0);
  });

  const render = (result: ReturnType<typeof report>) => renderToStaticMarkup(createElement(RecurringPatterns, {
    report: result, data, range: null, preset: "all", indexKey: "1-ready", target: null, onOpenSession: () => {}, onRated: () => {},
  }));

  test("same-name folders have distinct private labels and example links to the correct sessions", () => {
    const second = group("second", 0, 10, 45_000).map(row => ({ ...row, cwd: "/other/target" }));
    const rows = [...target, ...second, ...peers];
    const result = report(rows);
    const labels = result.patterns.map(patternScope);
    expect(new Set(labels).size).toBe(2);
    expect(report(rows.toReversed()).patterns.map(patternScope)).toEqual(labels);
    const html = render(result);
    expect(html).not.toContain("/other/");
    expect(html).not.toContain("/private/");
    for (const [i, pattern] of result.patterns.entries()) {
      expect(html).toContain(labels[i]);
      expect(pattern.input).toBeNull();
      const [local, peer] = pattern.cost!.examples!;
      const id = local.id;
      expect(peer.id).toBe("peer2");
      expect(html).toContain("session=" + peer.id);
      expect((i === 0 ? target : second).some(row => row.sessionId === id)).toBe(true);
      expect(html).toContain("session=" + id);
    }
  });

  test("coverage distinguishes target groups from pooled peers and explains the positive median", () => {
    const result = report([...target, ...group("a", 0, 4, 10_000), ...group("b", 0, 4, 10_000)]);
    expect(result.coverage.small.sessions).toBe(8);
    expect(result.patterns[0].cost?.peers).toBe(8);
    const html = render(result);
    expect(html).toContain("10 sessions in 1 group<");
    expect(html).not.toContain("1 groups");
    expect(html).toContain("Even small groups can contribute");
    expect(html).toContain("percentage points higher");
    expect(html).toContain("Check the token mix");
    expect(html).toContain("Do not estimate savings.");
    expect(html).toContain("group median is above zero");
  });

  test("cost copy includes Antigravity writes recorded on either side of the comparison", () => {
    const model = "gemini-4-neon";
    for (const targetWrites of [true, false]) {
      const rows = [...target, ...peers].map(row => {
        const buckets = targetWrites || row.cwd.endsWith("peer")
          ? { inputTokens: 0, cacheCreationTokens: row.inputTokens } : {};
        return { ...row, ...buckets, agent: "antigravity", provider: "antigravity" as const,
          family: model, modelsUsed: [model],
          modelBreakdowns: [{ ...row.modelBreakdowns[0], ...buckets, modelName: model }] };
      });
      const report = efficiencyPatterns(rows, { ...prices, rateCard: { ...prices.rateCard, models: { [model]: rate } } }, events);
      const html = render(report);
      expect(html).toContain("Uncached input and recorded cache writes accounted");
      expect(html).toContain(targetWrites ? "cache writes $5.00" : "cache writes $0.00");
    }
  });

  test("unpriced peers in small directories are visible even when every target is priced", () => {
    const pool = [...group("a", 0, 4, 10_000), ...group("b", 0, 4, 10_000)];
    pool[0].modelBreakdowns[0].cost = 0;
    const result = report([...target, ...pool]);
    expect(result.coverage).toMatchObject({ groups: 1, pricedGroups: 1, missingPeerPrices: 1 });
    expect(result.patterns).toHaveLength(0);
    expect(render(result)).toContain("Peer costs are missing or inconsistent for 1 group");
  });

  test("one missing price or inconsistent contributor suppresses the comparison on either side", () => {
    const rows = [...target, ...peers];
    for (const index of [0, target.length]) {
      expect(report(rows.map((s, i) => i === index ? { ...s, totalCost: 10 } : s)).count).toBe(0);
      const mismatch = report(rows.map((s, i) => i === index ? { ...s, totalTokens: 1 } : s));
      expect(mismatch.count).toBe(0);
      if (index === target.length) expect(render(mismatch)).toContain("Peer costs are missing or inconsistent");
      expect(report(rows.map((s, i) => i === index ? { ...s, cacheReadTokens: 1 } : s)).count).toBe(0);
    }
    expect(efficiencyPatterns(rows, { ...prices, unpricedModels: [family] }, new Map()).count).toBe(0);
  });
});
