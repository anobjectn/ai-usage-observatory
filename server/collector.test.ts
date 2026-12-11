import { describe, expect, test } from "bun:test";
import { buildSnapshot, createSnapshotCoordinator } from "./collector";
import type { collectQuota } from "./quota";
import { db, emptyAnnotation, setVerdict } from "./store";
import { dashboardFixture } from "../tests/fixtures/dashboard";

type QuotaResult = Awaited<ReturnType<typeof collectQuota>>;

function makeQuota(collectedAt: string, sourceState: QuotaResult["sourceState"] = "connected"): QuotaResult {
  return {
    available: sourceState === "connected",
    source: "http://127.0.0.1:8787",
    sourceState,
    history: {
      available: false,
      trackingSince: null,
      windows: [],
      series: [],
      codexBankedResets: { usedCount: 0, used: [] },
    },
    ...(sourceState === "connected" ? {} : { error: `State ${sourceState}` }),
    collectedAt,
  };
}

function makeSnapshot(collectedAt: string, quota: QuotaResult) {
  const base = dashboardFixture();
  return {
    ...base,
    collectedAt,
    timeZone: "UTC",
    quotas: quota,
    sources: [
      { name: "ccusage", status: "healthy" as const, detail: "ok", kind: "local analytics" },
      { name: "quota-service", status: quota.sourceState === "connected" ? "healthy" as const : "degraded" as const, detail: quota.sourceState, kind: "provider quota" },
    ],
    sessions: [
      { ...base.sessions[0]!, sessionId: "collector-fixture-session", annotation: emptyAnnotation() },
    ],
  };
}

describe("snapshot coordinator quota precedence and non-blocking reads", () => {
  test("refreshQuotas on an empty cache is a safe no-op and older quotas never replace newer ones", async () => {
    let nextQuota = makeQuota("2026-12-08T12:00:00.000Z");
    const coordinator = createSnapshotCoordinator({
      buildSnapshot: async () => makeSnapshot("2026-12-08T12:00:00.000Z", makeQuota("2026-12-08T12:00:05.000Z")),
      collectQuota: async () => nextQuota,
      now: () => Date.parse("2026-12-08T12:00:10.000Z"),
    });

    // No snapshot cached yet: refreshQuotas must not throw.
    await coordinator.refreshQuotas();

    await coordinator.refresh();
    // Attempt to commit an older quota reading (12:00:00 < 12:00:05).
    nextQuota = makeQuota("2026-12-08T12:00:00.000Z", "degraded");
    await coordinator.refreshQuotas();

    const snap = await coordinator.getSnapshot();
    expect(snap.quotas.collectedAt).toBe("2026-12-08T12:00:05.000Z");
    expect(snap.quotas.sourceState).toBe("connected");
    expect(snap.sources.find((s) => s.name === "quota-service")?.status).toBe("healthy");
  });

  test("a full refresh finishing after a standalone quota refresh keeps the newer quotas and source row", async () => {
    let releaseFull!: () => void;
    const fullGate = new Promise<void>((resolve) => { releaseFull = resolve; });
    let buildCount = 0;

    const coordinator = createSnapshotCoordinator({
      buildSnapshot: async () => {
        buildCount += 1;
        if (buildCount === 1) {
          return makeSnapshot("2026-12-08T12:00:00.000Z", makeQuota("2026-12-08T12:00:00.000Z", "degraded"));
        }
        // Second full refresh captured quotas at 12:01:00, then spent time on ccusage.
        await fullGate;
        return makeSnapshot("2026-12-08T12:01:10.000Z", makeQuota("2026-12-08T12:01:00.000Z", "degraded"));
      },
      collectQuota: async () => makeQuota("2026-12-08T12:01:05.000Z", "connected"),
      now: () => Date.parse("2026-12-08T12:01:12.000Z"),
    });

    await coordinator.refresh();
    const fullPromise = coordinator.refresh({ forceQuotas: true });
    // Standalone quota refresh commits a newer 12:01:05 connected reading while ccusage is still running.
    await coordinator.refreshQuotas();

    // Release the slower full refresh whose quotas were collected earlier (12:01:00 degraded).
    releaseFull();
    const merged = await fullPromise;
    expect(merged.collectedAt).toBe("2026-12-08T12:01:10.000Z");
    expect(merged.quotas.collectedAt).toBe("2026-12-08T12:01:05.000Z");
    expect(merged.quotas.sourceState).toBe("connected");
    expect(merged.sources.find((s) => s.name === "quota-service")?.status).toBe("healthy");
  });

  test("getSnapshot returns immediately with updated quotas while a full refresh runs on a stale (>60 s) snapshot, and overlays mid-refresh verdict edits", async () => {
    let releaseFull!: () => void;
    const fullGate = new Promise<void>((resolve) => { releaseFull = resolve; });
    let buildCount = 0;
    let clock = Date.parse("2026-12-08T12:00:00.000Z");

    const coordinator = createSnapshotCoordinator({
      buildSnapshot: async () => {
        buildCount += 1;
        if (buildCount === 1) {
          return makeSnapshot("2026-12-08T12:00:00.000Z", makeQuota("2026-12-08T12:00:00.000Z", "degraded"));
        }
        await fullGate;
        return makeSnapshot("2026-12-08T12:01:30.000Z", makeQuota("2026-12-08T12:01:20.000Z", "connected"));
      },
      collectQuota: async () => makeQuota("2026-12-08T12:01:25.000Z", "connected"),
      now: () => clock,
    });

    try {
      await coordinator.refresh();
      // Advance clock 75 s so cached snapshot is stale (>= 60 s).
      clock = Date.parse("2026-12-08T12:01:15.000Z");

      let fullFinished = false;
      const fullPromise = coordinator.refresh({ forceQuotas: true }).then((result) => {
        fullFinished = true;
        return result;
      });
      await coordinator.refreshQuotas();
      setVerdict("collector-fixture-session", "good");

      // Quick-phase GET /api/dashboard?cached=1 opts into cached reads while full refresh is pending.
      const midRefresh = await coordinator.getSnapshot({ allowCachedDuringRefresh: true });
      expect(fullFinished).toBe(false);
      expect(midRefresh.refresh.inProgress).toBe(true);
      expect(midRefresh.quotas.collectedAt).toBe("2026-12-08T12:01:25.000Z");
      expect(midRefresh.quotas.sourceState).toBe("connected");
      expect(midRefresh.sessions[0]?.annotation.verdict).toBe("good");

      // Ordinary GET /api/dashboard on a stale snapshot still joins refreshPromise so it never
      // overtakes and discards the newer snapshot being built.
      let ordinaryResolved = false;
      const ordinaryPromise = coordinator.getSnapshot().then((result) => {
        ordinaryResolved = true;
        return result;
      });
      await Promise.resolve();
      expect(ordinaryResolved).toBe(false);

      releaseFull();
      await fullPromise;
      const afterFull = await ordinaryPromise;
      expect(fullFinished).toBe(true);
      expect(afterFull.refresh.inProgress).toBe(false);
      expect(afterFull.collectedAt).toBe("2026-12-08T12:01:30.000Z");
      expect(afterFull.quotas.collectedAt).toBe("2026-12-08T12:01:25.000Z");
      expect(afterFull.sessions[0]?.annotation.verdict).toBe("good");
    } finally {
      releaseFull();
      db.query("DELETE FROM annotations WHERE session_id = 'collector-fixture-session'").run();
    }
  });

  test("warm-snapshot skipQuotas refresh finishes while quota refresh is held, and standalone forced refresh joining polite build still forces quotas", async () => {
    const { createRequestHandler } = await import("./app");
    let releaseQuota!: () => void;
    const quotaGate = new Promise<void>((resolve) => { releaseQuota = resolve; });
    let buildCalls = 0;
    let quotaCalls = 0;

    const coordinator = createSnapshotCoordinator({
      buildSnapshot: async (options, cachedQuotas) => {
        buildCalls += 1;
        const quota = options.reuseCachedQuotas && cachedQuotas
          ? cachedQuotas
          : makeQuota("2026-12-08T12:00:00.000Z", "degraded");
        return makeSnapshot(
          buildCalls === 1 ? "2026-12-08T12:00:00.000Z" : "2026-12-08T12:02:00.000Z",
          quota,
        );
      },
      collectQuota: async () => {
        quotaCalls += 1;
        await quotaGate;
        return makeQuota("2026-12-08T12:02:05.000Z", "connected");
      },
      now: () => Date.parse("2026-12-08T12:02:06.000Z"),
    });

    await coordinator.refresh();
    const handler = createRequestHandler({
      getSnapshot: coordinator.getSnapshot as unknown as typeof import("./collector").getSnapshot,
      refresh: coordinator.refresh as unknown as typeof import("./collector").refresh,
      refreshQuotas: coordinator.refreshQuotas,
    });

    // Fire both routes in parallel on a warm snapshot while upstream quotas are held.
    const quotaPost = handler(new Request("http://127.0.0.1:4318/api/quotas/refresh", {
      method: "POST",
      headers: { host: "127.0.0.1:4318" },
    }));
    const analyticsPost = await handler(new Request("http://127.0.0.1:4318/api/refresh?skipQuotas=1", {
      method: "POST",
      headers: { host: "127.0.0.1:4318" },
    }));
    // Analytics POST returns 204 immediately without waiting on held quotas.
    expect(analyticsPost.status).toBe(204);
    expect(quotaCalls).toBe(1);
    const afterAnalytics = await coordinator.getSnapshot();
    expect(afterAnalytics.collectedAt).toBe("2026-12-08T12:02:00.000Z");
    expect(afterAnalytics.quotas.sourceState).toBe("degraded");

    // Releasing quotas commits the live quota reading while preserving the fresh analytics.
    releaseQuota();
    expect((await quotaPost).status).toBe(204);
    const afterQuota = await coordinator.getSnapshot();
    expect(afterQuota.collectedAt).toBe("2026-12-08T12:02:00.000Z");
    expect(afterQuota.quotas.collectedAt).toBe("2026-12-08T12:02:05.000Z");
    expect(afterQuota.quotas.sourceState).toBe("connected");

    // Standalone forced POST /api/refresh joining a polite build must still trigger forced quotas.
    let releasePolite!: () => void;
    const politeGate = new Promise<void>((resolve) => { releasePolite = resolve; });
    let forcedQuotaCalls = 0;
    const joinCoordinator = createSnapshotCoordinator({
      buildSnapshot: async () => {
        await politeGate;
        return makeSnapshot("2026-12-08T12:05:00.000Z", makeQuota("2026-12-08T12:04:00.000Z", "degraded"));
      },
      collectQuota: async (opts) => {
        if (opts.force) forcedQuotaCalls += 1;
        return makeQuota("2026-12-08T12:05:05.000Z", "connected");
      },
      now: () => Date.parse("2026-12-08T12:05:10.000Z"),
    });
    const politeGet = joinCoordinator.getSnapshot();
    const standaloneForced = joinCoordinator.refresh({ forceQuotas: true });
    releasePolite();
    await politeGet;
    const forcedSnap = await standaloneForced;
    expect(forcedQuotaCalls).toBe(1);
    expect(forcedSnap.quotas.collectedAt).toBe("2026-12-08T12:05:05.000Z");
    expect(forcedSnap.quotas.sourceState).toBe("connected");
  });

  test("concurrent forced refreshes share work, warm Refresh never blocks on held polite quotas, and failed stale refresh serves cached error immediately", async () => {
    // 1. Two concurrent cold refresh({ forceQuotas: true }) calls share one forced build
    //    and make ZERO extra standalone collectQuota calls; two warm forced calls share
    //    one analytics build and one forced collectQuota call.
    let releaseForced!: () => void;
    const forcedGate = new Promise<void>((resolve) => { releaseForced = resolve; });
    let releaseWarmQuota!: () => void;
    const warmQuotaGate = new Promise<void>((resolve) => { releaseWarmQuota = resolve; });
    let extraQuotaCalls = 0;
    let forcedBuildCalls = 0;
    const forcedCoord = createSnapshotCoordinator({
      buildSnapshot: async () => {
        forcedBuildCalls += 1;
        if (forcedBuildCalls === 1) await forcedGate;
        return makeSnapshot("2026-12-08T13:00:00.000Z", makeQuota("2026-12-08T13:00:00.000Z", "connected"));
      },
      collectQuota: async () => {
        extraQuotaCalls += 1;
        await warmQuotaGate;
        return makeQuota("2026-12-08T13:00:05.000Z", "connected");
      },
      now: () => Date.parse("2026-12-08T13:00:10.000Z"),
    });
    const firstForced = forcedCoord.refresh({ forceQuotas: true });
    const secondForced = forcedCoord.refresh({ forceQuotas: true });
    releaseForced();
    await Promise.all([firstForced, secondForced]);
    expect(forcedBuildCalls).toBe(1);
    expect(extraQuotaCalls).toBe(0);

    const warmForced1 = forcedCoord.refresh({ forceQuotas: true });
    const warmForced2 = forcedCoord.refresh({ forceQuotas: true });
    releaseWarmQuota();
    await Promise.all([warmForced1, warmForced2]);
    expect(forcedBuildCalls).toBe(2);
    expect(extraQuotaCalls).toBe(1);

    // 2. A stale background GET whose polite collectQuota is held open must NOT block
    //    warm reuseCachedQuotas Refresh because warm analytics builds never wait on quotas.
    let clock = Date.parse("2026-12-08T13:00:00.000Z");
    let releasePoliteQuota!: () => void;
    const politeQuotaGate = new Promise<void>((resolve) => { releasePoliteQuota = resolve; });
    let buildNumber = 0;
    const bgCoord = createSnapshotCoordinator({
      buildSnapshot: async (options, cachedQuotas) => {
        buildNumber += 1;
        if (buildNumber === 1) {
          return makeSnapshot("2026-12-08T13:00:00.000Z", makeQuota("2026-12-08T13:00:00.000Z", "degraded"));
        }
        expect(options.reuseCachedQuotas).toBe(true);
        return makeSnapshot("2026-12-08T13:01:10.000Z", cachedQuotas ?? makeQuota("2026-12-08T13:00:00.000Z", "degraded"));
      },
      collectQuota: async () => {
        await politeQuotaGate;
        return makeQuota("2026-12-08T13:01:20.000Z", "connected");
      },
      now: () => clock,
    });
    await bgCoord.refresh();
    clock = Date.parse("2026-12-08T13:01:10.000Z"); // 70 s later -> stale
    const bgGet = bgCoord.getSnapshot();
    // Warm skipQuotas refresh finishes immediately while bgGet's polite collectQuota is held.
    const warmAnalytics = await bgCoord.refresh({ forceQuotas: true, reuseCachedQuotas: true });
    expect(warmAnalytics.collectedAt).toBe("2026-12-08T13:01:10.000Z");
    expect(buildNumber).toBe(2);
    // Releasing the held polite quota commits the newer connected reading while keeping analytics.
    releasePoliteQuota();
    await bgGet;
    const finalSnap = await bgCoord.getSnapshot({ allowCached: true });
    expect(finalSnap.collectedAt).toBe("2026-12-08T13:01:10.000Z");
    expect(finalSnap.quotas.collectedAt).toBe("2026-12-08T13:01:20.000Z");
    expect(finalSnap.quotas.sourceState).toBe("connected");

    // 3. After a failed warm analytics refresh on a stale (>60 s) snapshot,
    //    getSnapshot({ allowCached: true }) returns the retained snapshot + stale error
    //    immediately without starting another build.
    let staleClock = Date.parse("2026-12-08T14:00:00.000Z");
    let failBuilds = 0;
    const failCoord = createSnapshotCoordinator({
      buildSnapshot: async () => {
        failBuilds += 1;
        if (failBuilds === 1) {
          return makeSnapshot("2026-12-08T14:00:00.000Z", makeQuota("2026-12-08T14:00:00.000Z", "connected"));
        }
        throw new Error("ccusage exploded");
      },
      collectQuota: async () => makeQuota("2026-12-08T14:00:00.000Z", "connected"),
      now: () => staleClock,
    });
    await failCoord.refresh();
    staleClock = Date.parse("2026-12-08T14:01:15.000Z"); // 75 s later -> stale
    await failCoord.refresh({ forceQuotas: true, reuseCachedQuotas: true });
    expect(failBuilds).toBe(2);
    const cachedAfterFail = await failCoord.getSnapshot({ allowCached: true });
    expect(failBuilds).toBe(2);
    expect(cachedAfterFail.refresh.stale).toBe(true);
    expect(cachedAfterFail.refresh.lastError).toBe("ccusage exploded");
  });

  test("analytics builds stay strictly single-flight across mutations/polls, and Claude Web credit imports publish independently on cold start and analytics outages", async () => {
    // 1. Overlapping warm Refresh, stale background poll, and mutation save (forceQuotas: false)
    //    NEVER run two buildSnapshot calls concurrently (preventing indexSessionPaths() races),
    //    while the mutation save still runs after the active build and captures the saved rule.
    let clock = Date.parse("2026-12-08T16:00:00.000Z");
    let activeBuilds = 0;
    let maxConcurrentBuilds = 0;
    let totalBuilds = 0;
    let savedRuleVersion = 1;
    let releaseWarm!: () => void;
    const warmGate = new Promise<void>((resolve) => { releaseWarm = resolve; });
    const serialCoord = createSnapshotCoordinator({
      buildSnapshot: async () => {
        activeBuilds += 1;
        maxConcurrentBuilds = Math.max(maxConcurrentBuilds, activeBuilds);
        totalBuilds += 1;
        const version = savedRuleVersion;
        try {
          if (totalBuilds === 2) await warmGate;
          return makeSnapshot(
            `2026-12-08T16:0${version}:00.000Z`,
            makeQuota("2026-12-08T16:00:00.000Z", "connected"),
          );
        } finally {
          activeBuilds -= 1;
        }
      },
      collectQuota: async () => makeQuota("2026-12-08T16:00:00.000Z", "connected"),
      now: () => clock,
    });
    await serialCoord.refresh(); // #1 -> 16:01:00
    clock = Date.parse("2026-12-08T16:02:10.000Z"); // stale
    const warmRun = serialCoord.refresh({ forceQuotas: true, reuseCachedQuotas: true }); // #2 (held)
    const stalePoll = serialCoord.getSnapshot(); // joins #2
    savedRuleVersion = 2;
    const mutationSave = serialCoord.refresh({ forceQuotas: false }); // waits for #2, then runs #3
    releaseWarm();
    await Promise.all([warmRun, stalePoll, mutationSave]);
    expect(maxConcurrentBuilds).toBe(1);
    expect(totalBuilds).toBe(3);
    expect((await serialCoord.getSnapshot({ allowCached: true })).collectedAt).toBe("2026-12-08T16:02:00.000Z");

    // 2. Credit imports through the real request handler and real collectQuota:
    //    (a) cold start with a held initial build & pre-import GET /usage returns balance 2
    //        and merges balance 2 into the cold snapshot when it completes;
    //    (b) warm snapshot with a standing analytics failure still commits balance 3
    //        independently of analytics while preserving stale=true.
    const { createRequestHandler } = await import("./app");
    const { collectQuota: realCollectQuota, resetQuotaServiceStateForTests } = await import("./quota");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const originalFetch = globalThis.fetch;
    const prevQuotaEnabled = process.env.QUOTA_SERVICE_ENABLED;
    const prevQuotaDbPath = process.env.QUOTA_DB_PATH;
    process.env.QUOTA_SERVICE_ENABLED = "1";
    process.env.QUOTA_DB_PATH = join(tmpdir(), `missing-quota-${crypto.randomUUID()}.sqlite`);
    resetQuotaServiceStateForTests();

    let producerBalance = 1;
    let preImportUsageStarted!: () => void;
    const preImportStartedPromise = new Promise<void>((resolve) => { preImportUsageStarted = resolve; });
    let releasePreImportUsage!: () => void;
    const preImportUsageGate = new Promise<void>((resolve) => { releasePreImportUsage = resolve; });
    let importAccepted!: () => void;
    const importAcceptedPromise = new Promise<void>((resolve) => { importAccepted = resolve; });
    let usageFetchCount = 0;
    let releaseColdBuild!: () => void;
    const coldBuildGate = new Promise<void>((resolve) => { releaseColdBuild = resolve; });
    let importBuildCount = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/anthropic-web-import") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { currentBalance: number };
        producerBalance = body.currentBalance;
        importAccepted();
        return new Response(JSON.stringify({ ok: true, snapshot: { balance: producerBalance } }), {
          status: 200, headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/usage")) {
        usageFetchCount += 1;
        const captured = producerBalance;
        if (usageFetchCount === 1) {
          preImportUsageStarted();
          await preImportUsageGate;
        }
        return new Response(JSON.stringify({
          generatedAt: usageFetchCount * 1000,
          providers: [{ provider: "anthropic", status: "ok", anthropicWebCredits: { balance: captured } }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    const importCoord = createSnapshotCoordinator({
      buildSnapshot: async (options) => {
        importBuildCount += 1;
        if (importBuildCount === 1) {
          const initialQuotas = await realCollectQuota({ force: options.forceQuotas === true });
          await coldBuildGate;
          return makeSnapshot("2026-12-08T19:00:00.000Z", initialQuotas);
        }
        throw new Error("ccusage offline");
      },
      collectQuota: realCollectQuota,
      now: () => Date.parse("2026-12-08T19:00:10.000Z"),
    });

    const readBalance = (quotas: { usage?: { providers?: Array<{ anthropicWebCredits?: { balance?: number } }> } }) =>
      quotas.usage?.providers?.[0]?.anthropicWebCredits?.balance;

    try {
      const handler = createRequestHandler({
        getSnapshot: importCoord.getSnapshot as unknown as typeof import("./collector").getSnapshot,
        refresh: importCoord.refresh as unknown as typeof import("./collector").refresh,
        refreshQuotas: importCoord.refreshQuotas,
      });

      // (a) Cold start: initial build started and captured balance 1 in held pre-import /usage.
      const coldStart = importCoord.refresh();
      await preImportStartedPromise;
      const coldImportPromise = handler(new Request("http://127.0.0.1:4318/api/quotas/anthropic-web-import", {
        method: "POST",
        headers: { host: "127.0.0.1:4318", "content-type": "application/json" },
        body: JSON.stringify({ currentBalance: 2 }),
      }));
      // Wait until the producer accepted balance 2 while pre-import /usage is still held,
      // then release pre-import /usage so fresh: true chains after it and fetches balance 2.
      await importAcceptedPromise;
      await Promise.resolve();
      releasePreImportUsage();
      const coldImportRes = await coldImportPromise;
      expect(coldImportRes.status).toBe(200);
      expect(usageFetchCount).toBe(2);
      const coldImportBody = await coldImportRes.json() as { quotas: { usage?: { providers?: Array<{ anthropicWebCredits?: { balance?: number } }> } } };
      expect(readBalance(coldImportBody.quotas)).toBe(2);

      // Now release the cold build (whose own initialQuotas had balance 1); it must merge balance 2!
      releaseColdBuild();
      await coldStart;
      const afterCold = await handler(new Request("http://127.0.0.1:4318/api/dashboard?cached=1", {
        headers: { host: "127.0.0.1:4318" },
      }));
      const afterColdBody = await afterCold.json() as { quotas: { usage?: { providers?: Array<{ anthropicWebCredits?: { balance?: number } }> } } };
      expect(readBalance(afterColdBody.quotas)).toBe(2);

      // (b) Warm snapshot with failing analytics: import commits balance 3 independently
      //     (zero analytics rebuilds!) while preserving refresh.stale = true.
      await importCoord.refresh({ forceQuotas: true, reuseCachedQuotas: true }); // #2 -> fails
      expect(importCoord.getRefreshState().stale).toBe(true);
      const buildsBeforeWarmImport = importBuildCount;
      const warmImportRes = await handler(new Request("http://127.0.0.1:4318/api/quotas/anthropic-web-import", {
        method: "POST",
        headers: { host: "127.0.0.1:4318", "content-type": "application/json" },
        body: JSON.stringify({ currentBalance: 3 }),
      }));
      expect(warmImportRes.status).toBe(200);
      expect(importBuildCount).toBe(buildsBeforeWarmImport); // 0 analytics rebuilds!
      const warmImportBody = await warmImportRes.json() as { quotas: { usage?: { providers?: Array<{ anthropicWebCredits?: { balance?: number } }> } } };
      expect(readBalance(warmImportBody.quotas)).toBe(3);

      const afterWarm = await handler(new Request("http://127.0.0.1:4318/api/dashboard?cached=1", {
        headers: { host: "127.0.0.1:4318" },
      }));
      const afterWarmBody = await afterWarm.json() as {
        refresh: { stale: boolean; lastError: string | null };
        quotas: { usage?: { providers?: Array<{ anthropicWebCredits?: { balance?: number } }> } };
      };
      expect(afterWarmBody.refresh.stale).toBe(true);
      expect(afterWarmBody.refresh.lastError).toBe("ccusage offline");
      expect(readBalance(afterWarmBody.quotas)).toBe(3);
    } finally {
      globalThis.fetch = originalFetch;
      resetQuotaServiceStateForTests();
      if (prevQuotaEnabled === undefined) delete process.env.QUOTA_SERVICE_ENABLED;
      else process.env.QUOTA_SERVICE_ENABLED = prevQuotaEnabled;
      if (prevQuotaDbPath === undefined) delete process.env.QUOTA_DB_PATH;
      else process.env.QUOTA_DB_PATH = prevQuotaDbPath;
    }
  });

  test("failed analytics build keeps single-flight lock until path indexing settles", async () => {
    let activeScans = 0;
    let maxConcurrentScans = 0;
    let scanCalls = 0;
    let releaseFirstScan!: () => void;
    const firstScanGate = new Promise<void>((resolve) => { releaseFirstScan = resolve; });
    let ccusageCalls = 0;

    const coord = createSnapshotCoordinator({
      buildSnapshot: (options, cachedQuotas) => buildSnapshot(options, cachedQuotas, {
        indexSessionPaths: async () => {
          scanCalls += 1;
          activeScans += 1;
          maxConcurrentScans = Math.max(maxConcurrentScans, activeScans);
          try {
            if (scanCalls === 1) await firstScanGate;
            return {
              catalog: [],
              changed: [],
              removedSessionIds: [],
              attributionOnly: [],
              duplicateTranscripts: { pairs: 0, stalePlain: [] },
              indexed: 0,
            };
          } finally {
            activeScans -= 1;
          }
        },
        collectCcusageCached: async () => {
          ccusageCalls += 1;
          throw new Error("should not run ccusage after sibling failure");
        },
        collectQuota: async () => makeQuota("2026-12-08T20:00:00.000Z", "connected"),
        collectWarp: async () => ({
          available: false,
          sourceFile: "",
          observedAt: null,
          sessionCount: 0,
          queryCount: 0,
          linkedQueryCount: 0,
          totals: { credits: 0, queries: 0, sessions: 0 },
          schema: { tables: [], missing: [] },
          sessions: [],
        }) as unknown as Awaited<ReturnType<typeof import("./warp").collectWarp>>,
        ensureRateCard: async () => {
          throw new Error("rate card unavailable");
        },
        collectAntigravity: () => ({
          available: false,
          source: "none",
          conversationCount: 0,
          matchedConversationCount: 0,
          unmatchedConversationCount: 0,
          conversations: [],
          effortSources: [],
          missingSessionIds: [],
        }) as unknown as ReturnType<typeof import("./antigravity").collectAntigravity>,
      }),
      collectQuota: async () => makeQuota("2026-12-08T20:00:00.000Z", "connected"),
    });

    let firstSettled = false;
    const first = coord.refresh().then(
      () => { firstSettled = true; },
      () => { firstSettled = true; },
    );
    // Let ensureRateCard reject immediately; first must stay pending while scan #1 is open.
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(firstSettled).toBe(false);
    expect(coord.getRefreshState().inProgress).toBe(true);

    // Concurrent retry joins the still-locked build rather than starting a second scan.
    const joined = coord.refresh().catch((err: unknown) => err);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(scanCalls).toBe(1);
    expect(maxConcurrentScans).toBe(1);

    releaseFirstScan();
    await first;
    const joinedErr = await joined;
    expect(joinedErr).toBeInstanceOf(Error);
    expect(ccusageCalls).toBe(0);
    expect(maxConcurrentScans).toBe(1);
    expect(coord.getRefreshState().inProgress).toBe(false);
  });

  test("credit import publishes acknowledged balance when follow-up /usage times out, invalidates same-ms ETag, fires onQuotaSnapshot, and respects newer cold-build quotas", async () => {
    const { createRequestHandler } = await import("./app");
    const { collectQuota: realCollectQuota, resetQuotaServiceStateForTests } = await import("./quota");
    const originalFetch = globalThis.fetch;
    const prevQuotaEnabled = process.env.QUOTA_SERVICE_ENABLED;
    const prevQuotaDbPath = process.env.QUOTA_DB_PATH;
    process.env.QUOTA_SERVICE_ENABLED = "1";
    process.env.QUOTA_DB_PATH = "/tmp/aiuo-nonexistent-quota-timeout-overlay.db";
    resetQuotaServiceStateForTests();

    let usageShouldTimeout = false;
    let currentBalance = 1;
    let updatedAt = 1796959000000;
    const quotaSnapshotCallbacks: Array<number | null | undefined> = [];

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/anthropic-web-import") && init?.method === "POST") {
        const parsed = JSON.parse(String(init.body ?? "{}")) as { currentBalance: number };
        currentBalance = parsed.currentBalance;
        updatedAt += 1000;
        const credits = {
          source: "claude_web_manual",
          capturedAt: updatedAt,
          updatedAt,
          currentBalance,
          balanceCredits: null,
          currency: "USD",
          autoReloadEnabled: false,
          nextExpiresAt: null,
          nextExpiresOn: null,
          promotionalTranches: [],
          campaign: null,
          purchases: null,
        };
        return new Response(JSON.stringify({ ok: true, snapshot: credits, anthropicWebCredits: credits }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/usage")) {
        if (usageShouldTimeout) {
          const timeoutError = new Error("The operation timed out");
          timeoutError.name = "TimeoutError";
          throw timeoutError;
        }
        return new Response(JSON.stringify({
          generatedAt: updatedAt,
          providers: [
            {
              provider: "codex",
              status: "ok",
              snapshot: { kind: "window", fiveHour: { usedPercent: 10, resetsAt: null }, weekly: null },
            },
            {
              provider: "anthropic",
              status: "ok",
              snapshot: { kind: "window", fiveHour: { usedPercent: 20, resetsAt: null }, weekly: null },
              anthropicWebCredits: {
                source: "claude_web_manual",
                capturedAt: updatedAt,
                updatedAt,
                currentBalance,
                balanceCredits: null,
                currency: "USD",
                autoReloadEnabled: false,
                nextExpiresAt: null,
                nextExpiresOn: null,
                promotionalTranches: [],
                campaign: null,
                purchases: null,
              },
            },
          ],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/resets")) {
        if (usageShouldTimeout) {
          const timeoutError = new Error("The operation timed out");
          timeoutError.name = "TimeoutError";
          throw timeoutError;
        }
        return new Response(JSON.stringify({ generatedAt: updatedAt, windows: [], codexBankedResetCredits: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/status")) {
        if (usageShouldTimeout) {
          const timeoutError = new Error("The operation timed out");
          timeoutError.name = "TimeoutError";
          throw timeoutError;
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    try {
      const fixedCollectedAt = "2026-12-08T21:00:00.000Z";
      const coord = createSnapshotCoordinator({
        buildSnapshot: async (options) => {
          const initialQuotas = await realCollectQuota({ force: options.forceQuotas === true });
          return makeSnapshot(fixedCollectedAt, { ...initialQuotas, collectedAt: fixedCollectedAt });
        },
        // Pin `collectedAt` so both commits share the exact same millisecond, exercising
        // monotonic `getQuotaRevision()` ETag invalidation as well as the timeout overlay.
        collectQuota: async (options) => {
          const result = await realCollectQuota(options);
          return { ...result, collectedAt: fixedCollectedAt };
        },
        onQuotaSnapshot: (updated) => {
          const usage = updated.quotas.usage as { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance?: number | null } }> } | undefined;
          const anthropic = usage?.providers?.find((p) => p.provider === "anthropic");
          quotaSnapshotCallbacks.push(anthropic?.anthropicWebCredits?.currentBalance);
        },
        now: () => Date.parse(fixedCollectedAt),
      });

      const handler = createRequestHandler({
        getSnapshot: coord.getSnapshot as unknown as typeof import("./collector").getSnapshot,
        refresh: coord.refresh as unknown as typeof import("./collector").refresh,
        refreshQuotas: coord.refreshQuotas,
      });

      await coord.refresh();
      const firstDash = await handler(new Request("http://127.0.0.1:4318/api/dashboard?cached=1", {
        headers: { host: "127.0.0.1:4318" },
      }));
      const firstEtag = firstDash.headers.get("ETag")!;
      expect(firstEtag).toBeTruthy();

      // Now make /usage, /resets, /status time out while POST /anthropic-web-import accepts balance 2.
      usageShouldTimeout = true;
      const importRes = await handler(new Request("http://127.0.0.1:4318/api/quotas/anthropic-web-import", {
        method: "POST",
        headers: { host: "127.0.0.1:4318", "content-type": "application/json" },
        body: JSON.stringify({ currentBalance: 2 }),
      }));
      expect(importRes.status).toBe(200);
      const importBody = await importRes.json() as {
        quotas: { usage?: { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> } };
      };
      const importProviders = importBody.quotas.usage?.providers ?? [];
      expect(importProviders.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance).toBe(2);
      expect(importProviders.find((p) => p.provider === "codex")).toBeTruthy();
      expect(quotaSnapshotCallbacks).toEqual([2]);

      // Conditional GET with the prior same-ms ETag MUST return 200 (never 304) with balance 2.
      const secondDash = await handler(new Request("http://127.0.0.1:4318/api/dashboard?cached=1", {
        headers: { host: "127.0.0.1:4318", "if-none-match": firstEtag },
      }));
      expect(secondDash.status).toBe(200);
      expect(secondDash.headers.get("ETag")).not.toBe(firstEtag);
      const secondBody = await secondDash.json() as {
        quotas: { usage?: { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> } };
      };
      expect(secondBody.quotas.usage?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance).toBe(2);

      // Subsequent timed-out poll without acknowledged credits must still retain balance 2.
      await coord.refreshQuotas({ force: false });
      const afterSecondTimeout = await handler(new Request("http://127.0.0.1:4318/api/dashboard?cached=1", {
        headers: { host: "127.0.0.1:4318" },
      }));
      const afterSecondTimeoutBody = await afterSecondTimeout.json() as {
        quotas: { usage?: { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> } };
      };
      expect(afterSecondTimeoutBody.quotas.usage?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance).toBe(2);

      // Delayed older import acknowledgment (balance 2, updatedAt earlier) arriving AFTER a
      // newer import (balance 3, updatedAt later) while servingLastGood=true must NOT roll back 3.
      const import3Res = await handler(new Request("http://127.0.0.1:4318/api/quotas/anthropic-web-import", {
        method: "POST",
        headers: { host: "127.0.0.1:4318", "content-type": "application/json" },
        body: JSON.stringify({ currentBalance: 3 }),
      }));
      expect(import3Res.status).toBe(200);
      const olderAck = {
        source: "claude_web_manual" as const,
        capturedAt: updatedAt - 500,
        updatedAt: updatedAt - 500,
        currentBalance: 2,
        balanceCredits: null,
        currency: "USD",
        autoReloadEnabled: false,
        nextExpiresAt: null,
        nextExpiresOn: null,
        promotionalTranches: [],
        campaign: null,
        purchases: null,
      };
      const delayedResult = await coord.refreshQuotas({ force: false, fresh: true, acknowledgedAnthropicWebCredits: olderAck });
      const delayedBal = (delayedResult.usage as { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> } | undefined)
        ?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance;
      expect(delayedBal).toBe(3);

      // Overlapping same-ms GET: a dashboard or insights GET that captures snapshot revision N before
      // revision N+1 commits must attach revision N's ETag (so revalidation returns 200, never 304).
      let releaseSlowGet!: () => void;
      const slowGetGate = new Promise<void>((resolve) => { releaseSlowGet = resolve; });
      const gatedHandler = createRequestHandler({
        getSnapshot: (async (options?: { allowCached?: boolean; allowCachedDuringRefresh?: boolean }) => {
          const snap = await coord.getSnapshot(options);
          if (options?.allowCached || options?.allowCachedDuringRefresh) await slowGetGate;
          return snap;
        }) as unknown as typeof import("./collector").getSnapshot,
        refresh: coord.refresh as unknown as typeof import("./collector").refresh,
        refreshQuotas: coord.refreshQuotas,
      });
      const overlappingGet = gatedHandler(new Request("http://127.0.0.1:4318/api/dashboard?cached=1", {
        headers: { host: "127.0.0.1:4318" },
      }));
      const overlappingInsights = gatedHandler(new Request("http://127.0.0.1:4318/api/insights", {
        headers: { host: "127.0.0.1:4318" },
      }));
      await new Promise((resolve) => setTimeout(resolve, 10));
      // Commit balance 4 in the exact same millisecond while both GETs are still awaiting.
      await gatedHandler(new Request("http://127.0.0.1:4318/api/quotas/anthropic-web-import", {
        method: "POST",
        headers: { host: "127.0.0.1:4318", "content-type": "application/json" },
        body: JSON.stringify({ currentBalance: 4 }),
      }));
      releaseSlowGet();
      const staleBodyRes = await overlappingGet;
      const staleBodyEtag = staleBodyRes.headers.get("ETag")!;
      const staleInsightsRes = await overlappingInsights;
      const staleInsightsEtag = staleInsightsRes.headers.get("ETag")!;
      const staleBody = await staleBodyRes.json() as {
        quotaRevision?: number;
        quotas: { usage?: { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> } };
      };
      expect(staleBody.quotas.usage?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance).toBe(3);
      // Conditional GET using the ETag from the overlapping balance-3 body MUST return 200 with balance 4!
      const revalidated = await handler(new Request("http://127.0.0.1:4318/api/dashboard?cached=1", {
        headers: { host: "127.0.0.1:4318", "if-none-match": staleBodyEtag },
      }));
      expect(revalidated.status).toBe(200);
      expect(revalidated.headers.get("ETag")).not.toBe(staleBodyEtag);
      const revalidatedBody = await revalidated.json() as {
        quotaRevision?: number;
        quotas: { usage?: { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> } };
      };
      expect(revalidatedBody.quotaRevision).toBeGreaterThan(staleBody.quotaRevision ?? 0);
      expect(revalidatedBody.quotas.usage?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance).toBe(4);
      // Same-ms /api/insights revalidation using the overlapping ETag must also return 200 with a new ETag.
      const revalidatedInsights = await handler(new Request("http://127.0.0.1:4318/api/insights", {
        headers: { host: "127.0.0.1:4318", "if-none-match": staleInsightsEtag },
      }));
      expect(revalidatedInsights.status).toBe(200);
      expect(revalidatedInsights.headers.get("ETag")).not.toBe(staleInsightsEtag);

      // Cold-start tie-break: if a cold build's own quota reading finishes strictly newer than
      // an earlier in-flight refreshQuotas commit, the build keeps its strictly newer reading.
      let releaseCold!: () => void;
      const coldGate = new Promise<void>((resolve) => { releaseCold = resolve; });
      const coldCoord = createSnapshotCoordinator({
        buildSnapshot: async () => {
          await coldGate;
          return makeSnapshot("2026-12-08T22:00:05.000Z", makeQuota("2026-12-08T22:00:05.000Z", "connected"));
        },
        collectQuota: async () => makeQuota("2026-12-08T22:00:02.000Z", "degraded"),
      });
      const coldRun = coldCoord.refresh({ forceQuotas: true });
      await coldCoord.refreshQuotas({ force: false, fresh: true }); // commits 22:00:02Z first
      releaseCold();
      const coldResult = await coldRun;
      expect(coldResult.quotas.collectedAt).toBe("2026-12-08T22:00:05.000Z");
      expect(coldResult.quotas.sourceState).toBe("connected");

      // Import route reconciliation regressions (using unwrapped realCollectQuota):
      // (a) Post-import live /usage omitting anthropic removes anthropic on both the import
      //     response and the next outage;
      // (b) Post-import live /usage returning authoritative bal 20 @ 1050 supersedes a legacy
      //     provisional ack with higher capturedAt 2000 @ bal 10 on both the import response
      //     and the next outage.
      resetQuotaServiceStateForTests();
      let routeMode: "remove-anthropic" | "legacy-superseded" | "outage" = "remove-anthropic";
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith("/anthropic-web-import") && init?.method === "POST") {
          const parsed = JSON.parse(String(init.body ?? "{}")) as { currentBalance: number; legacy?: boolean };
          if (parsed.legacy) {
            return new Response(JSON.stringify({ ok: true, snapshot: { capturedAt: 2000, currentBalance: parsed.currentBalance } }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          const credits = {
            source: "claude_web_manual",
            capturedAt: 1000,
            updatedAt: 1000,
            currentBalance: parsed.currentBalance,
            balanceCredits: null,
            currency: "USD",
            autoReloadEnabled: false,
            nextExpiresAt: null,
            nextExpiresOn: null,
            promotionalTranches: [],
            campaign: null,
            purchases: null,
          };
          return new Response(JSON.stringify({ ok: true, snapshot: credits, anthropicWebCredits: credits }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (routeMode === "outage") {
          const err = new Error("timed out");
          err.name = "TimeoutError";
          throw err;
        }
        if (url.endsWith("/usage")) {
          if (routeMode === "remove-anthropic") {
            return new Response(JSON.stringify({
              generatedAt: 1050,
              providers: [{ provider: "codex", status: "ok", snapshot: { kind: "window", fiveHour: { usedPercent: 5, resetsAt: null }, weekly: null } }],
            }), { status: 200, headers: { "content-type": "application/json" } });
          }
          return new Response(JSON.stringify({
            generatedAt: 1050,
            providers: [{
              provider: "anthropic",
              status: "ok",
              snapshot: { kind: "window", fiveHour: { usedPercent: 10, resetsAt: null }, weekly: null },
              anthropicWebCredits: {
                source: "claude_web_manual",
                capturedAt: 1050,
                updatedAt: 1050,
                currentBalance: 20,
                balanceCredits: null,
                currency: "USD",
                autoReloadEnabled: false,
                nextExpiresAt: null,
                nextExpiresOn: null,
                promotionalTranches: [],
                campaign: null,
                purchases: null,
              },
            }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
      }) as unknown as typeof fetch;

      const routeCoord = createSnapshotCoordinator({
        buildSnapshot: async (options) => makeSnapshot("2026-12-08T23:00:00.000Z", await realCollectQuota({ force: options.forceQuotas === true })),
        collectQuota: realCollectQuota,
      });
      const routeHandler = createRequestHandler({
        getSnapshot: routeCoord.getSnapshot as unknown as typeof import("./collector").getSnapshot,
        refresh: routeCoord.refresh as unknown as typeof import("./collector").refresh,
        refreshQuotas: routeCoord.refreshQuotas,
      });

      // (a) Post-import /usage omits anthropic -> removed on both import response and next outage.
      routeMode = "remove-anthropic";
      const removedImportRes = await routeHandler(new Request("http://127.0.0.1:4318/api/quotas/anthropic-web-import", {
        method: "POST",
        headers: { host: "127.0.0.1:4318", "content-type": "application/json" },
        body: JSON.stringify({ currentBalance: 10 }),
      }));
      expect(removedImportRes.status).toBe(200);
      const removedImportBody = await removedImportRes.json() as { quotas: { usage?: { providers?: Array<{ provider: string }> } } };
      expect(removedImportBody.quotas.usage?.providers?.map((p) => p.provider)).toEqual(["codex"]);
      routeMode = "outage";
      const outageAfterRemove = await routeCoord.refreshQuotas({ force: false });
      expect((outageAfterRemove.usage as { providers?: Array<{ provider: string }> })?.providers?.map((p) => p.provider)).toEqual(["codex"]);

      // (b) Legacy provisional ack (capturedAt 2000, bal 10) superseded by live /usage (updatedAt 1050, bal 20)
      //     on both the import response and the next outage.
      resetQuotaServiceStateForTests();
      routeMode = "legacy-superseded";
      const legacyImportRes = await routeHandler(new Request("http://127.0.0.1:4318/api/quotas/anthropic-web-import", {
        method: "POST",
        headers: { host: "127.0.0.1:4318", "content-type": "application/json" },
        body: JSON.stringify({ currentBalance: 10, legacy: true }),
      }));
      expect(legacyImportRes.status).toBe(200);
      const legacyImportBody = await legacyImportRes.json() as {
        quotas: { usage?: { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> } };
      };
      expect(legacyImportBody.quotas.usage?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance).toBe(20);
      routeMode = "outage";
      const outageAfterLegacy = await routeCoord.refreshQuotas({ force: false });
      const outageLegacyBal = (outageAfterLegacy.usage as { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> })
        ?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance;
      expect(outageLegacyBal).toBe(20);

      // (c) Legacy producer with date-only capturedAt ("2026-12-10" -> midnight) submitted after
      //     a same-day 15:00 live reading (bal 10) + follow-up /usage timeout -> publishes bal 20
      //     and retains bal 20 through subsequent outages.
      resetQuotaServiceStateForTests();
      const sameDayAfternoon = Date.parse("2026-12-10T15:00:00.000Z");
      const sameDayMidnight = Date.parse("2026-12-10T00:00:00.000Z");
      let legacyDateMode: "live-afternoon" | "outage" = "live-afternoon";
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith("/anthropic-web-import") && init?.method === "POST") {
          const parsed = JSON.parse(String(init.body ?? "{}")) as { currentBalance: number; capturedAt?: string };
          return new Response(JSON.stringify({
            ok: true,
            snapshot: { capturedAt: parsed.capturedAt ? Date.parse(parsed.capturedAt) : sameDayMidnight, currentBalance: parsed.currentBalance },
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (legacyDateMode === "outage") {
          const err = new Error("timed out");
          err.name = "TimeoutError";
          throw err;
        }
        if (url.endsWith("/usage")) {
          return new Response(JSON.stringify({
            generatedAt: sameDayAfternoon,
            providers: [{
              provider: "anthropic",
              status: "ok",
              snapshot: { kind: "window", fiveHour: { usedPercent: 10, resetsAt: null }, weekly: null },
              anthropicWebCredits: {
                source: "claude_web_manual",
                capturedAt: sameDayAfternoon,
                updatedAt: sameDayAfternoon,
                currentBalance: 10,
                balanceCredits: null,
                currency: "USD",
                autoReloadEnabled: false,
                nextExpiresAt: null,
                nextExpiresOn: null,
                promotionalTranches: [],
                campaign: null,
                purchases: null,
              },
            }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
      }) as unknown as typeof fetch;

      await routeCoord.refreshQuotas({ force: false }); // seed live bal 10 @ 15:00 UTC
      legacyDateMode = "outage";
      const dateOnlyImportRes = await routeHandler(new Request("http://127.0.0.1:4318/api/quotas/anthropic-web-import", {
        method: "POST",
        headers: { host: "127.0.0.1:4318", "content-type": "application/json" },
        body: JSON.stringify({ currentBalance: 20, capturedAt: "2026-12-10" }),
      }));
      expect(dateOnlyImportRes.status).toBe(200);
      const dateOnlyBody = await dateOnlyImportRes.json() as {
        quotas: { usage?: { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> } };
      };
      expect(dateOnlyBody.quotas.usage?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance).toBe(20);
      const dateOnlyNextOutage = await routeCoord.refreshQuotas({ force: false });
      const dateOnlyNextBal = (dateOnlyNextOutage.usage as { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> })
        ?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance;
      expect(dateOnlyNextBal).toBe(20);

      // (d) Held pre-import poll reading bal 10 @ 1000 while legacy import acknowledges bal 20
      //     with tying capturedAt 1000, followed by /usage timeout -> overlapping poll, import
      //     response, and next outage all return 20.
      resetQuotaServiceStateForTests();
      let releaseHeldResets!: () => void;
      const heldResetsGate = new Promise<void>((resolve) => { releaseHeldResets = resolve; });
      let tieMode: "hold-poll" | "outage" = "hold-poll";
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith("/anthropic-web-import") && init?.method === "POST") {
          return new Response(JSON.stringify({ ok: true, snapshot: { capturedAt: 1000, currentBalance: 20 } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (tieMode === "outage") {
          const err = new Error("timed out");
          err.name = "TimeoutError";
          throw err;
        }
        if (url.endsWith("/usage")) {
          return new Response(JSON.stringify({
            generatedAt: 1000,
            providers: [{
              provider: "anthropic",
              status: "ok",
              snapshot: { kind: "window", fiveHour: { usedPercent: 10, resetsAt: null }, weekly: null },
              anthropicWebCredits: {
                source: "claude_web_manual",
                capturedAt: 1000,
                updatedAt: 1000,
                currentBalance: 10,
                balanceCredits: null,
                currency: "USD",
                autoReloadEnabled: false,
                nextExpiresAt: null,
                nextExpiresOn: null,
                promotionalTranches: [],
                campaign: null,
                purchases: null,
              },
            }],
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        if (url.endsWith("/resets")) await heldResetsGate;
        return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
      }) as unknown as typeof fetch;

      const heldPollPromise = routeCoord.refreshQuotas({ force: false });
      await new Promise((resolve) => setTimeout(resolve, 10));
      tieMode = "outage";
      const tieImportPromise = routeHandler(new Request("http://127.0.0.1:4318/api/quotas/anthropic-web-import", {
        method: "POST",
        headers: { host: "127.0.0.1:4318", "content-type": "application/json" },
        body: JSON.stringify({ currentBalance: 20 }),
      }));
      await new Promise((resolve) => setTimeout(resolve, 10));
      releaseHeldResets();
      const heldPollResult = await heldPollPromise;
      const heldPollBal = (heldPollResult.usage as { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> })
        ?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance;
      expect(heldPollBal).toBe(20);
      const tieImportRes = await tieImportPromise;
      expect(tieImportRes.status).toBe(200);
      const tieImportBody = await tieImportRes.json() as {
        quotas: { usage?: { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> } };
      };
      expect(tieImportBody.quotas.usage?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance).toBe(20);
      const tieNextOutage = await routeCoord.refreshQuotas({ force: false });
      const tieNextBal = (tieNextOutage.usage as { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> })
        ?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance;
      expect(tieNextBal).toBe(20);
    } finally {
      globalThis.fetch = originalFetch;
      resetQuotaServiceStateForTests();
      if (prevQuotaEnabled === undefined) delete process.env.QUOTA_SERVICE_ENABLED;
      else process.env.QUOTA_SERVICE_ENABLED = prevQuotaEnabled;
      if (prevQuotaDbPath === undefined) delete process.env.QUOTA_DB_PATH;
      else process.env.QUOTA_DB_PATH = prevQuotaDbPath;
    }
  });
});
