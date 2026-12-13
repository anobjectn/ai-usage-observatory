import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calculateSessionQuotaContext, getSessionQuotaContext, windowsForModels, type ContextPolicyInput } from "./session-quota-context";
import { collectAntigravity, resetAntigravityCache } from "./antigravity";
import { appendConversation, writeConversation } from "./antigravity-fixture";
import { db } from "./store";
import { markEffortIndexed, setEffortEnabled } from "./effort-store";
import { getEpisodesOverlapping } from "./session-evidence";
import { testAntigravityDirectory } from "./test-setup";
import type { QuotaObservation } from "../src/types";

const episode = { startAt: 10 * 60_000, endAt: 20 * 60_000 };

function input(overrides: Partial<ContextPolicyInput> = {}): ContextPolicyInput {
  return {
    sessionId: "session",
    provider: "anthropic",
    basis: "bracketed_account_delta",
    episodes: [episode],
    points: [],
    otherSessions: [],
    earliestObservationAt: 0,
    sourceState: "connected",
    ...overrides,
  };
}

function windowPoint(observedAt: number, usedPercent: number, cycleId = "reset:3600000") {
  return {
    id: "fiveHour",
    kind: "window" as const,
    observedAt,
    usedPercent,
    usedUnits: null,
    limitUnits: null,
    cycleId,
    unit: "percentage_points" as const,
  };
}

describe("session quota policy", () => {
  test("disabled transcript evidence stays out of examples and overlap with independent providers", async () => {
    db.run("SAVEPOINT private_quota");
    try {
      db.run(`INSERT INTO session_evidence_meta (session_id, provider, source_mtime, updated_at)
        VALUES ('held', 'codex', 1, 'now')`);
      db.run(`INSERT INTO session_activity_events VALUES ('held', 'codex', 123), ('local', 'antigravity', 123)`);
      const overlaps = () => getEpisodesOverlapping(123, 123).map(row => row.sessionId);
      setEffortEnabled(false);
      expect(overlaps()).not.toContain("held");
      expect(overlaps()).toContain("local");
      expect(await getSessionQuotaContext("held")).toMatchObject({ sourceState: "disabled", resources: [] });
      setEffortEnabled(true);
      expect(overlaps()).toContain("held");
    } finally {
      db.run("ROLLBACK TO private_quota");
      db.run("RELEASE private_quota");
    }
  });

  test("reports account movement with bracket coverage and non-additive semantics", () => {
    const result = calculateSessionQuotaContext(input({
      points: [windowPoint(9 * 60_000, 51), windowPoint(21 * 60_000, 100)],
    }));
    expect(result.resources[0]).toMatchObject({
      id: "fiveHour", deltaPercentagePoints: 49, cycleCount: 1, measurable: true,
    });
    expect(result.confidence).toBe("high");
    expect(result.additive).toBe(false);
    expect(result.concurrency.externalActivity).toBe("unknown");
  });

  test("splits reset cycles instead of subtracting a pre-reset value from a post-reset value", () => {
    const result = calculateSessionQuotaContext(input({
      points: [
        windowPoint(9 * 60_000, 10, "reset:a"),
        windowPoint(14 * 60_000, 20, "reset:a"),
        windowPoint(16 * 60_000, 1, "reset:b"),
        windowPoint(21 * 60_000, 5, "reset:b"),
      ],
    }));
    expect(result.resources[0]).toMatchObject({ deltaPercentagePoints: 14, cycleCount: 2 });
    expect(result.resources[0]?.episodes).toHaveLength(2);
    // Each cycle carries the activity span it covers, clipped to the episode, so the two
    // readings of one window can be dated apart.
    expect(result.resources[0]?.episodes.map(({ startAt, endAt }) => [startAt, endAt])).toEqual([
      [10 * 60_000, 14 * 60_000],
      [16 * 60_000, 20 * 60_000],
    ]);
    // The readings that measured each cycle are kept too: the bracket starts before the activity.
    expect(result.resources[0]?.episodes.map(({ observedStartAt, observedEndAt }) => [observedStartAt, observedEndAt])).toEqual([
      [9 * 60_000, 14 * 60_000],
      [16 * 60_000, 21 * 60_000],
    ]);
  });

  test("anchors a fresh cycle to the unstarted window that preceded it", () => {
    const result = calculateSessionQuotaContext(input({
      points: [
        windowPoint(9 * 60_000, 0, "observed:540000"),
        windowPoint(21 * 60_000, 8, "reset:3600000"),
      ],
    }));
    expect(result.resources[0]).toMatchObject({
      deltaPercentagePoints: 8, cycleCount: 1, measurable: true,
    });
    expect(result.reason).toBeNull();
    expect(result.confidence).toBe("high");
  });

  test("resolves a session that never started the window as zero movement", () => {
    const result = calculateSessionQuotaContext(input({
      points: [
        windowPoint(9 * 60_000, 0, "observed:540000"),
        windowPoint(21 * 60_000, 0, "observed:1260000"),
      ],
    }));
    expect(result.resources[0]).toMatchObject({ deltaPercentagePoints: 0, measurable: false });
    expect(result.reason).toBeNull();
  });

  test("folds an unstarted window with a creeping reset instant into one zero-movement result", () => {
    const result = calculateSessionQuotaContext(input({
      points: [
        windowPoint(9 * 60_000, 0, "reset:600000000"),
        windowPoint(12 * 60_000, 0, "reset:600060000"),
        windowPoint(15 * 60_000, 0, "reset:600120000"),
        windowPoint(21 * 60_000, 0, "reset:600180000"),
      ],
    }));
    expect(result.resources[0]!.episodes).toHaveLength(1);
    expect(result.resources[0]).toMatchObject({ deltaPercentagePoints: 0, cycleCount: 1 });
  });

  test("drops zero-usage cycles that trail a real cycle after a reset", () => {
    const result = calculateSessionQuotaContext(input({
      points: [
        windowPoint(9 * 60_000, 25, "reset:900000"),
        windowPoint(14 * 60_000, 31, "reset:900000"),
        windowPoint(16 * 60_000, 0, "reset:600000000"),
        windowPoint(18 * 60_000, 0, "reset:600060000"),
        windowPoint(21 * 60_000, 0, "reset:600120000"),
      ],
    }));
    expect(result.resources[0]!.episodes.map((item) => item.cycleId)).toEqual(["reset:900000"]);
  });

  test("still reports an unreadable cycle when the window carries usage without a reset", () => {
    const result = calculateSessionQuotaContext(input({
      points: [
        windowPoint(9 * 60_000, 12, "observed:540000"),
        windowPoint(21 * 60_000, 20, "observed:1260000"),
      ],
    }));
    expect(result.resources[0]).toMatchObject({
      id: "fiveHour", confidence: "insufficient", deltaPercentagePoints: null,
    });
    expect(result.confidence).toBe("insufficient");
    expect(result.reason).toContain("do not resolve both sides");
  });

  test("rejects a counter decrease inside one cycle", () => {
    const result = calculateSessionQuotaContext(input({
      points: [windowPoint(9 * 60_000, 70), windowPoint(21 * 60_000, 60)],
    }));
    expect(result.confidence).toBe("insufficient");
    expect(result.reason).toContain("decreased");
  });

  test("keeps Warp unit movement but omits percentage movement when the pool limit changes", () => {
    const pool = (observedAt: number, usedUnits: number, limitUnits: number) => ({
      id: "monthly", kind: "pool" as const, observedAt,
      usedPercent: usedUnits / limitUnits * 100, usedUnits, limitUnits,
      cycleId: "reset:monthly", unit: "warp_credit" as const,
    });
    const result = calculateSessionQuotaContext(input({
      provider: "warp",
      points: [pool(9 * 60_000, 100, 1_500), pool(21 * 60_000, 142, 2_000)],
    }));
    expect(result.resources[0]).toMatchObject({
      deltaUnits: 42, deltaPercentagePoints: null, limitChanged: true,
    });
  });

  test("does not pull quota movement across a long paused interval", () => {
    const result = calculateSessionQuotaContext(input({
      points: [windowPoint(9 * 60_000, 10), windowPoint(80 * 60_000, 50)],
    }));
    expect(result.resources[0]).toMatchObject({ confidence: "insufficient", deltaPercentagePoints: null });
    expect(result.confidence).toBe("insufficient");
    expect(result.reason).toContain("do not resolve both sides");
  });

  test("names the missing closing snapshot when the session is still running", () => {
    const endAt = 20 * 60_000;
    const result = calculateSessionQuotaContext(input({
      points: [windowPoint(9 * 60_000, 10)],
      now: endAt + 90_000,
    }));
    expect(result.resources[0]?.reason).toBe("Waiting for the first snapshot after this session's last activity.");
    expect(result.reason).toBe("Waiting for the first snapshot after this session's last activity.");
  });

  test("scales the confidence tiers to the cadence the collector actually achieved", () => {
    // Snapshots every 3.5 minutes: a bracket one poll wide is as tight as this service gets.
    const points = [0, 210_000, 420_000, 630_000, 840_000, 1_050_000, 1_260_000]
      .map((observedAt, index) => windowPoint(observedAt, index));
    const result = calculateSessionQuotaContext(input({ points }));
    expect(result.coverage.observationCadenceMs).toBe(210_000);
    expect(result.confidence).toBe("high");
    expect(result.resources[0]?.confidence).toBe("high");
  });

  test("reports a resolved sibling beside an unresolved one", () => {
    const weekly = (observedAt: number, usedPercent: number) => ({
      ...windowPoint(observedAt, usedPercent, "reset:7200000"), id: "weekly",
    });
    const result = calculateSessionQuotaContext(input({
      points: [
        windowPoint(9 * 60_000, 12, "observed:540000"),
        windowPoint(21 * 60_000, 20, "observed:1260000"),
        weekly(9 * 60_000, 40),
        weekly(21 * 60_000, 43),
      ],
    }));
    expect(result.resources.find((resource) => resource.id === "weekly")).toMatchObject({
      deltaPercentagePoints: 3, confidence: "high",
    });
    expect(result.resources.find((resource) => resource.id === "fiveHour")?.confidence).toBe("insufficient");
    expect(result.confidence).toBe("high");
    expect(result.reason).toBeNull();
  });

  test("reports the closing balance beside the movement", () => {
    const result = calculateSessionQuotaContext(input({
      points: [windowPoint(9 * 60_000, 51), windowPoint(21 * 60_000, 100)],
    }));
    expect(result.resources[0]).toMatchObject({
      endUsedPercent: 100,
      endObservedAt: 21 * 60_000,
      endCycleId: "reset:3600000",
      endGapMs: 60_000,
    });
  });

  test("closing balance comes from the newest cycle when the session spans a reset", () => {
    const result = calculateSessionQuotaContext(input({
      points: [
        windowPoint(9 * 60_000, 10, "reset:a"),
        windowPoint(14 * 60_000, 20, "reset:a"),
        windowPoint(16 * 60_000, 1, "reset:b"),
        windowPoint(21 * 60_000, 5, "reset:b"),
      ],
    }));
    expect(result.resources[0]).toMatchObject({ endUsedPercent: 5, endCycleId: "reset:b" });
  });

  test("closing balance survives the counter decrease that blanks movement", () => {
    const result = calculateSessionQuotaContext(input({
      points: [windowPoint(9 * 60_000, 70), windowPoint(21 * 60_000, 60)],
    }));
    expect(result.confidence).toBe("insufficient");
    expect(result.resources[0]).toMatchObject({
      deltaPercentagePoints: null,
      endUsedPercent: 60,
      endObservedAt: 21 * 60_000,
    });
  });

  test("closing balance is null when no snapshot follows the session within tolerance", () => {
    const result = calculateSessionQuotaContext(input({
      points: [windowPoint(9 * 60_000, 10), windowPoint(80 * 60_000, 50)],
    }));
    expect(result.resources[0]).toMatchObject({ endUsedPercent: null, endObservedAt: null, endGapMs: null });
  });

  test("closing balance reports pool units and the pool limit", () => {
    const pool = (observedAt: number, usedUnits: number, limitUnits: number) => ({
      id: "monthly", kind: "pool" as const, observedAt,
      usedPercent: usedUnits / limitUnits * 100, usedUnits, limitUnits,
      cycleId: "reset:monthly", unit: "warp_credit" as const,
    });
    const result = calculateSessionQuotaContext(input({
      provider: "warp",
      points: [pool(9 * 60_000, 100, 1_500), pool(21 * 60_000, 142, 1_500)],
    }));
    expect(result.resources[0]).toMatchObject({ endUsedUnits: 142, limitUnits: 1_500 });
  });

  test("embedded basis closes at the last observation inside the session", () => {
    const result = calculateSessionQuotaContext(input({
      basis: "embedded_account_observation",
      points: [windowPoint(11 * 60_000, 12), windowPoint(18 * 60_000, 30)],
    }));
    expect(result.resources[0]).toMatchObject({
      endUsedPercent: 30,
      endObservedAt: 18 * 60_000,
      endGapMs: 2 * 60_000,
    });
  });

  test("counts same-provider and cross-provider overlap separately", () => {
    const result = calculateSessionQuotaContext(input({
      points: [windowPoint(9 * 60_000, 10), windowPoint(21 * 60_000, 15)],
      otherSessions: [
        { sessionId: "same", provider: "anthropic", episodes: [{ startAt: 11 * 60_000, endAt: 13 * 60_000 }] },
        { sessionId: "cross", provider: "codex", episodes: [{ startAt: 12 * 60_000, endAt: 14 * 60_000 }] },
      ],
    }));
    expect(result.concurrency).toMatchObject({
      distinctOtherSameProviderSessions: 1,
      maxOtherSameProviderSessions: 1,
      distinctOtherProviderSessions: 1,
      maxOtherProviderSessions: 1,
    });
    expect(result.concurrency.sessions).toEqual(expect.arrayContaining([
      { sessionId: "same", provider: "anthropic", overlapMs: 2 * 60_000 },
      { sessionId: "cross", provider: "codex", overlapMs: 2 * 60_000 },
    ]));
  });
});

describe("Antigravity quota context", () => {
  test("a one-decimal reading moves measurably only past one reporting unit", () => {
    const moved = (delta: number) => calculateSessionQuotaContext(input({
      provider: "antigravity",
      points: [windowPoint(9 * 60_000, 30), windowPoint(21 * 60_000, Math.round((30 + delta) * 10) / 10)],
    })).resources[0]?.measurable;
    expect(moved(0.1)).toBe(false);
    expect(moved(0.2)).toBe(true);
  });

  test("only the windows that limit the session's models are kept", () => {
    const observation = (windows: string[]): QuotaObservation => ({
      schemaVersion: 1, provider: "antigravity", capturedAt: 1, observedAt: 1, timeSource: "provider", status: "ok", source: "antigravity_local",
      plan: { id: "pro", label: "pro", source: "provider", effectiveFrom: null },
      quota: { kind: "windows", windows: windows.map((id) => ({ id, usedPercent: 10, resetsAt: null, cycleId: "reset:1" })) },
    });
    const identity = {
      "Claude and GPT models (5h)": { model: null, family: null },
      "Gemini 4 Argon Weekly Limit": { model: "gemini-4-argon", family: "gemini" },
      "Image generation": { model: null, family: "image" },
    };
    const all = ["fiveHour", "weekly", "model:Claude and GPT models (5h)", "model:Gemini 4 Argon Weekly Limit", "model:Image generation", "model:Gemini Pro (5h)"];
    const kept = (models: string[]) => windowsForModels([observation(all)], identity, models)
      .flatMap((row) => row.quota.kind === "windows" ? row.quota.windows.map((window) => window.id) : []);
    // A window quota-service gave no identity for fails closed: it limits every Gemini model.
    expect(kept(["gemini-4-neon"])).toEqual(["fiveHour", "weekly", "model:Gemini Pro (5h)"]);
    expect(kept(["gemini-4-argon"])).toEqual(["fiveHour", "weekly", "model:Gemini 4 Argon Weekly Limit", "model:Gemini Pro (5h)"]);
    expect(kept(["claude-opus-5-5"])).toEqual(["fiveHour", "weekly", "model:Claude and GPT models (5h)"]);
    expect(windowsForModels([observation(all)], null, ["gemini-4-neon"])
      .flatMap((row) => row.quota.kind === "windows" ? row.quota.windows.map((window) => window.id) : []))
      .toEqual(all);
    // Models unknown (ccusage reported the session, the metadata reader did not): nothing rules
    // out an exact Gemini window, so it stays.
    expect(kept([])).toEqual(["fiveHour", "weekly", "model:Gemini 4 Argon Weekly Limit", "model:Gemini Pro (5h)"]);
    // An observation's own recorded identity wins over the live one, and stands in when there is none.
    const recorded = { ...observation(all), modelWindowIdentity: { ...identity, "Gemini Pro (5h)": { model: "gemini-4-argon", family: "gemini" } } };
    expect(windowsForModels([recorded], null, ["gemini-4-neon"])
      .flatMap((row) => row.quota.kind === "windows" ? row.quota.windows.map((window) => window.id) : []))
      .toEqual(["fiveHour", "weekly"]);
  });

  test("a settled result is computed again when the session's models change", async () => {
    // Older than the 48 h settle window, so the first result would otherwise be kept for good.
    const at = Date.UTC(2025, 1, 2, 12);
    const directory = mkdtempSync(join(tmpdir(), "antigravity-quota-context-"));
    const root = join(directory, "install/antigravity-acp");
    const realFetch = globalThis.fetch;
    db.run("SAVEPOINT quota_cache");
    setEffortEnabled(true);
    db.run("INSERT INTO session_activity_events VALUES ('overlapping-transcript', 'codex', ?)", [at]);
    const realQuotaDb = process.env.QUOTA_DB_PATH;
    process.env.ANTIGRAVITY_DATA_DIRS = root;
    process.env.QUOTA_DB_PATH = join(directory, "missing-quota.sqlite");
    resetAntigravityCache();
    const argon = "Gemini 4 Argon Weekly Limit";
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return Response.json({
        provider: "antigravity", earliestObservationAt: at - 60_000, historyVersion: 1, retentionDays: null, retentionMode: "forever", nextCursor: null,
        observations: [at - 60_000, at + 120_000].map((observedAt, index) => ({
          schemaVersion: 1, observedAt, capturedAt: observedAt, provider: "antigravity", timeSource: "provider", status: "ok", source: "antigravity_local",
          plan: { id: "pro", label: "Google AI Pro", source: "provider", effectiveFrom: null },
          modelWindowIdentity: { [argon]: { model: "gemini-4-argon", family: "gemini" } },
          quota: { kind: "windows", windows: ["fiveHour", `model:${argon}`].map((id) => ({ id, usedPercent: 10 + index, resetsAt: at + 3_600_000, cycleId: "reset:1" })) },
        })),
      });
    }) as unknown as typeof fetch;
    try {
      const usage = { input: 10, output: 2, messageId: "m1" };
      // A usage step whose generation row is not written yet: the model is not known.
      const path = writeConversation(root, "quota-models", { steps: [{ idx: 0, at, finishedAt: at + 60_000, usage }], generations: [] });
      collectAntigravity("UTC");
      const before = await getSessionQuotaContext("antigravity-quota-models");
      expect(before?.resources.map((resource) => resource.id)).toEqual(["fiveHour", `model:${argon}`]);
      expect(calls).toBe(1);

      // The generation row lands later and names Neon; the activity times do not move.
      appendConversation(path, { steps: [], generations: [{ idx: 0, usage, modelId: "gemini-4-neon", label: "Gemini 4 Neon (High)" }] });
      expect(collectAntigravity("UTC").conversations[0]?.models).toEqual(["gemini-4-neon"]);
      const after = await getSessionQuotaContext("antigravity-quota-models");
      // A Neon session cannot spend the Argon pool, so its window leaves, from fresh history.
      expect(after?.resources.map((resource) => resource.id)).toEqual(["fiveHour"]);
      expect(after).not.toBe(before);
      expect(calls).toBe(2);
      expect(after?.concurrency.distinctOtherProviderSessions).toBe(1);
      expect(await getSessionQuotaContext("antigravity-quota-models")).toBe(after);
      db.run("INSERT INTO session_activity_events VALUES ('backfill', 'codex', ?)", [at]);
      markEffortIndexed(true);
      const refreshed = await getSessionQuotaContext("antigravity-quota-models");
      expect(refreshed?.concurrency.distinctOtherProviderSessions).toBe(2);
      setEffortEnabled(false);
      const disabled = await getSessionQuotaContext("antigravity-quota-models");
      expect(disabled?.concurrency.distinctOtherProviderSessions).toBe(0);
      expect(disabled?.resources.map(resource => resource.id)).toEqual(["fiveHour"]);
    } finally {
      db.run("ROLLBACK TO quota_cache");
      db.run("RELEASE quota_cache");
      globalThis.fetch = realFetch;
      if (realQuotaDb === undefined) delete process.env.QUOTA_DB_PATH;
      else process.env.QUOTA_DB_PATH = realQuotaDb;
      process.env.ANTIGRAVITY_DATA_DIRS = testAntigravityDirectory;
      resetAntigravityCache();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
