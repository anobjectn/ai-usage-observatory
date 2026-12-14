import { expect, test } from "bun:test";
import { shiftDateKey } from "../src/time-range";
import type { Session } from "../src/types";
import { antigravityQuotaFixture, dashboardFixture } from "../tests/fixtures/dashboard";
import { buildEffortComboBoard, resolveEffortScope } from "./effort-api";
import { getEffortCatalog, setEffortCatalog } from "./effort-index";
import { setEffortEnabled, setEffortError } from "./effort-store";
import { buildInsights, resolveScope } from "./insights";
import { db } from "./store";

// Deliberately enriched with positive cases. These windows exercise the gates, not population rates.
const end = "2026-07-31";
const rate = { input: 1e-5, output: 2e-5, cacheRead: 1e-6, cacheWrite5m: 1e-5, cacheWrite1h: null };
const models = { claude: "claude-example", codex: "gpt-example", antigravity: "gemini-example" };

function cohort(name: string, age: number, high: number, agent: keyof typeof models = "claude"): Session[] {
  const modelName = models[agent];
  return Array.from({ length: 10 }, (_, i) => {
    const day = shiftDateKey(end, -age - i % 3);
    const inputTokens = i < high ? 50_000 : 14_000;
    const buckets = { inputTokens, outputTokens: 1_000, cacheReadTokens: 200_000, cacheCreationTokens: 0 };
    const totalCost = inputTokens * rate.input + buckets.outputTokens * rate.output + buckets.cacheReadTokens * rate.cacheRead;
    return {
      ...buckets, sessionId: `replay-${name}-${i}`, agent, cwd: `/fixture/${name}`, pathTags: [name],
      period: day, metadata: { lastActivity: `${day}T12:00:00Z` }, modelsUsed: [modelName],
      totalTokens: inputTokens + 201_000, totalCost, modelBreakdowns: [{ ...buckets, modelName, cost: totalCost }],
      annotation: { tags: [], note: "", verdict: null },
    };
  });
}

function seed(session: Session) {
  const { sessionId, cwd, agent, period, inputTokens, totalTokens } = session;
  db.run(`INSERT INTO session_paths (session_id, agent, native_session_key, source_file, cwd, source_mtime, source_size)
    VALUES (?, ?, ?, ?, ?, 1, 1)`, [sessionId, agent, sessionId, `/fixture/${sessionId}`, cwd]);
  db.run(`INSERT INTO session_effort_state (session_id, parser_version, source_size, source_mtime, last_offset,
    resume_hash, coverage_state, last_indexed_at) VALUES (?, 1, 1, 1, 1, 'fixture', 'complete', 'now')`, [sessionId]);
  db.run(`INSERT INTO session_effort_usage (session_id, occurred_on, model, effort, observations,
    total_tokens, input_tokens, cache_read_tokens, output_tokens) VALUES (?, ?, ?, 'high', ?, ?, ?, 200000, 1000)`,
    [sessionId, period, session.modelsUsed[0], inputTokens === 50_000 ? 12 : 2, totalTokens, inputTokens]);
}

test("synthetic 7/30/120-day replay separates input, activity, cost, quota and review outcomes", () => {
  const catalog = getEffortCatalog();
  db.run("SAVEPOINT replay");
  try {
    setEffortCatalog([]);
    setEffortEnabled(true);
    const controls = Array.from({ length: 5 }, (_, i) => cohort("steady" + i, i, 0)).flat();
    const sessions = [
      ...controls, ...cohort("checkpoint", 7, 4), ...cohort("fragile", 17, 3), ...cohort("cost", 27, 10),
      ...cohort("calls", 30, 4, "antigravity"), ...cohort("turns", 60, 4, "codex"), ...cohort("partial", 117, 4),
    ];
    for (const session of sessions) if (session.sessionId !== "replay-partial-9") seed(session);
    const data = dashboardFixture();
    const snapshot = {
      ...data, sessions, quotas: antigravityQuotaFixture(),
      rateCard: { ...data.rateCard, models: Object.fromEntries(Object.values(models).map(model => [model, rate])) },
    };
    const replay = (days: number, extra = "") => buildInsights(snapshot, resolveScope(new URLSearchParams(
      `range=${days}&from=${shiftDateKey(end, 1 - days)}&to=${end}${extra}`,
    )));
    for (const [days, groups, inputs, checkpoints, costs] of [
      [7, 5, 0, 0, 0], [30, 8, 2, 1, 1], [120, 11, 5, 2, 1],
    ]) {
      const report = replay(days);
      const { patterns, coverage, count } = report.efficiency.recurring;
      expect(coverage).toMatchObject({ groups, pricedGroups: groups, eligible: { sessions: groups * 10 } });
      expect(count).toBe(patterns.length); // No hidden candidates at the display limit.
      expect(patterns.filter(p => p.input)).toHaveLength(inputs);
      expect(patterns.filter(p => p.input?.checkpoint)).toHaveLength(checkpoints);
      expect(patterns.filter(p => p.cost)).toHaveLength(costs);
      expect(report.efficiency.totals.flaggedSessions).toBe(0);
      expect(replay(days, "&cache=exclude&finding=cold-cache&findingPage=99").efficiency.recurring)
        .toEqual(report.efficiency.recurring);
    }

    const full = replay(120);
    const patterns = full.efficiency.recurring.patterns;
    expect(patterns.filter(p => p.input?.checkpoint).map(p => p.project)).toEqual(["checkpoint", "calls"]);
    expect(patterns.filter(p => p.input && !p.input.workflow).map(p => p.project).sort()).toEqual(["partial", "turns"]);
    expect(patterns.find(p => p.project === "fragile")?.input?.checkpoint).toBe(false);
    const comparison = patterns.find(p => p.cost)!;
    expect(comparison.project).toBe("cost");
    const [local, peer] = comparison.cost!.examples!;
    const directory = (id: string) => sessions.find(row => row.sessionId === id)!.cwd;
    expect(directory(local.id)).toBe("/fixture/cost");
    expect(directory(peer.id)).not.toBe("/fixture/cost");
    expect(local.share).toBeCloseTo(comparison.cost!.median);
    expect(peer.share).toBeCloseTo(comparison.cost!.baseline);

    // Reconcile the whole session even when all four bucket counts still match.
    db.run("SAVEPOINT inconsistent_total");
    db.run("UPDATE session_effort_usage SET total_tokens = total_tokens + 1 WHERE session_id = 'replay-checkpoint-0'");
    const inconsistent = replay(120).efficiency.recurring.patterns.find(p => p.project === "checkpoint");
    expect(inconsistent?.input?.workflow).toBeNull();
    db.run("ROLLBACK TO inconsistent_total");
    db.run("RELEASE inconsistent_total");
    expect(replay(120, "&effort=value:high&providers=antigravity").efficiency.recurring.patterns[0].input?.workflow)
      .toMatchObject({ high: { events: 12 }, rest: { events: 2 } });
    expect(replay(120, "&outliers=only").efficiency.recurring.count).toBe(0);
    expect(replay(120, "&pathTag=steady0").profiles).toEqual(full.profiles);

    // The 120-day input rate exceeds one quarter. Remove the planted high inputs
    // in mixed-size groups while retaining dates, activity counts, and the cost-only group.
    db.run("SAVEPOINT counterfactual");
    const steady = sessions.map(row => {
      if (row.inputTokens !== 50_000 || row.pathTags.includes("cost")) return row;
      const inputTokens = 14_000;
      const totalCost = inputTokens * rate.input + row.outputTokens * rate.output + row.cacheReadTokens * rate.cacheRead;
      db.run("UPDATE session_effort_usage SET input_tokens = ?, total_tokens = ? WHERE session_id = ?",
        [inputTokens, 215_000, row.sessionId]);
      return { ...row, inputTokens, totalCost, totalTokens: 215_000,
        modelBreakdowns: [{ ...row.modelBreakdowns[0], inputTokens, cost: totalCost }] };
    });
    const control = buildInsights({ ...snapshot, sessions: steady }, full.scope).efficiency.recurring;
    expect(control.coverage.groups).toBe(11);
    expect(control.patterns.map(p => p.project)).toEqual(["cost"]);
    expect(control.patterns[0].input).toBeNull();
    db.run("ROLLBACK TO counterfactual");
    db.run("RELEASE counterfactual");

    // Change only directory membership. All the individual rules, ratings and quota inputs are unchanged.
    const dispersed = { ...snapshot, sessions: sessions.map(row => ({ ...row, cwd: "/fixture/" + row.sessionId })) };
    expect(buildInsights(dispersed, full.scope).efficiency.recurring.count).toBe(0);
    const board = (data: typeof snapshot) => buildEffortComboBoard(data, resolveEffortScope(new URLSearchParams("basis=sessions")));
    const outcomes = (data: typeof snapshot) => board(data).rows.map(row => [row.flagRate, row.verdict, row.medianCostPerLedSession]);
    expect(outcomes(snapshot)).toEqual(outcomes(dispersed));
    expect(board(snapshot).rows.every(row => row.flagRate === 0)).toBe(true);
    setEffortError("fixture error");
    expect(replay(120).efficiency.recurring.patterns.some(p => p.input?.workflow)).toBe(false);
    setEffortEnabled(false);
    const disabled = replay(120);
    expect(disabled.profiles).toEqual(full.profiles);
    expect(disabled.efficiency.recurring.patterns.some(p => p.input?.checkpoint)).toBe(false);
    expect(disabled.efficiency.recurring.count).toBe(6);
  } finally {
    setEffortCatalog(catalog);
    db.run("ROLLBACK TO replay");
    db.run("RELEASE replay");
  }
});
