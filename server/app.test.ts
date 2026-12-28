import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { getEffortCatalog, setEffortCatalog } from "./effort-index";
import { setEffortEnabled } from "./effort-store";
import { createRequestHandler } from "./app";
import type { getSnapshot } from "./collector";
import { db, getAnnotation, getAnnotationVersion, listRules, setVerdict } from "./store";
import { dashboardFixture } from "../tests/fixtures/dashboard";

let snapshot = dashboardFixture();
const read = async () => ({ ...snapshot, sessions: snapshot.sessions.map((session) => ({ ...session, annotation: getAnnotation(session.sessionId) })) }) as unknown as Awaited<ReturnType<typeof getSnapshot>>;
const readQuotas = async () => snapshot.quotas as unknown as Awaited<ReturnType<typeof import("./quota").collectQuota>>;
const handle = createRequestHandler({ getSnapshot: read, refresh: read, refreshQuotas: readQuotas });
const originalHosts = process.env.USAGE_OBSERVATORY_ALLOWED_HOSTS;
beforeEach(() => { snapshot = dashboardFixture(); delete process.env.USAGE_OBSERVATORY_ALLOWED_HOSTS; });
afterEach(() => {
  if (originalHosts === undefined) delete process.env.USAGE_OBSERVATORY_ALLOWED_HOSTS;
  else process.env.USAGE_OBSERVATORY_ALLOWED_HOSTS = originalHosts;
});

function request(path: string, method = "GET", payload?: unknown, headers: Record<string, string> = {}) {
  return handle(new Request(`http://127.0.0.1:4318${path}`, {
    method, headers: { host: "127.0.0.1:4318", ...(payload === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  }));
}

describe("API mutation boundary", () => {
  for (const [path, method] of [
    ["/api/rules", "POST"], ["/api/rules/1", "PUT"], ["/api/rules/1", "DELETE"],
    ["/api/refresh", "POST"], ["/api/quotas/refresh", "POST"], ["/api/settings", "PUT"], ["/api/effort/settings", "PUT"],
    ["/api/effort/derived", "DELETE"], ["/api/sessions/fixture/annotations", "PUT"],
    ["/api/sessions/fixture/verdict", "PUT"], ["/api/sessions/fixture/external-open", "POST"],
    ["/api/quotas/anthropic-web-import", "POST"], ["/api/advice/1/dismiss", "POST"],
    ["/api/session-quota-contexts", "POST"],
  ]) {
    test(`rejects a cross-site ${method} to ${path}`, async () => {
      const response = await request(path, method, {}, { origin: "https://unrelated.example", "sec-fetch-site": "cross-site", "content-type": "text/plain" });
      expect(response.status).toBe(403);
    });
  }

  test("rejects non-JSON bodies before writing a rule", async () => {
    const count = listRules().length;
    const response = await request("/api/rules", "POST", { pattern: "**", tag: "fixture", kind: "glob" }, { "content-type": "text/plain" });
    expect(response.status).toBe(415);
    expect(listRules()).toHaveLength(count);
  });

  test("permits local CLI, Vite browser, and configured remote browser requests", async () => {
    expect((await request("/api/refresh", "POST")).status).toBe(204);
    expect((await request("/api/refresh", "POST", undefined, { origin: "http://127.0.0.1:5173", "sec-fetch-site": "same-origin" })).status).toBe(204);
    process.env.USAGE_OBSERVATORY_ALLOWED_HOSTS = "fixture.tailnet.ts.net";
    expect((await request("/api/refresh", "POST", undefined, { host: "fixture.tailnet.ts.net", origin: "https://fixture.tailnet.ts.net" })).status).toBe(204);
    expect((await request("/api/refresh", "POST", undefined, { host: "fixture.tailnet.ts.net" })).status).toBe(403);
  });
});

describe("API input validation", () => {
  for (const path of ["/api/rules", "/api/effort/settings", "/api/session-quota-contexts", "/api/quotas/anthropic-web-import", "/api/advice/1/snooze"]) {
    for (const value of [null, [], "text", 1]) {
      test(`${path} rejects ${JSON.stringify(value)} with 400`, async () => {
        expect((await request(path, path === "/api/effort/settings" ? "PUT" : "POST", value)).status).toBe(400);
      });
    }
  }
  test("malformed JSON has a validation response", async () => {
    const response = await handle(new Request("http://127.0.0.1:4318/api/rules", { method: "POST", headers: { host: "127.0.0.1:4318", "content-type": "application/json" }, body: "{" }));
    expect(response.status).toBe(400);
  });
  test("creation and update reject missing fields and malformed regexes", async () => {
    for (const [method, path] of [["POST", "/api/rules"], ["PUT", "/api/rules/1"]]) {
      for (const value of [{}, { pattern: "[", kind: "regex", tag: "fixture" }, { pattern: "**", kind: "invalid", tag: "fixture" }, { pattern: "**", kind: "glob", tag: {} }]) {
        expect((await request(path, method, value)).status).toBe(400);
      }
    }
  });
  test("valid rule creation and update use the same contract", async () => {
    const created = await request("/api/rules", "POST", { pattern: "**/fixture", kind: "glob", tag: "fixture" });
    expect(created.status).toBe(201);
    const rule = await created.json();
    expect(listRules().find((entry) => entry.id === rule.id)).toMatchObject({ pattern: "**/fixture", kind: "glob", tag: "fixture" });
    expect((await request(`/api/rules/${rule.id}`, "PUT", { pattern: "fixture$", kind: "regex", tag: "fixture-updated" })).status).toBe(200);
    expect(listRules().find((entry) => entry.id === rule.id)).toMatchObject({ pattern: "fixture$", kind: "regex", tag: "fixture-updated" });
    db.query("DELETE FROM path_rules WHERE id = ?").run(rule.id);
  });
  test("invalid annotation, verdict, settings, and pagination values do not produce 500", async () => {
    for (const [path, value] of [["/api/sessions/fixture/annotations", { tags: [1] }], ["/api/sessions/fixture/verdict", {}], ["/api/settings", { monthlyBudget: {} }]]) {
      expect((await request(String(path), "PUT", value)).status).toBe(400);
    }
    for (const query of ["page=NaN", "limit=0", "page=1.5", "limit=Infinity"]) expect((await request(`/api/sessions?${query}`)).status).toBe(400);
  });
});

test("dashboard ETags expose failure, recovery, and annotation changes", async () => {
  const initial = await request("/api/dashboard");
  const healthyTag = initial.headers.get("etag")!;
  expect((await request("/api/dashboard", "GET", undefined, { "if-none-match": healthyTag })).status).toBe(304);
  snapshot.refresh = { inProgress: false, stale: true, lastError: "Fixture collection failed" };
  const failed = await request("/api/dashboard", "GET", undefined, { "if-none-match": healthyTag });
  expect(failed.status).toBe(200);
  expect((await failed.json()).refresh.stale).toBe(true);
  const failedTag = failed.headers.get("etag")!;
  snapshot.refresh = { inProgress: false, stale: false, lastError: null };
  expect((await request("/api/dashboard", "GET", undefined, { "if-none-match": failedTag })).status).toBe(200);
  const revision = getAnnotationVersion();
  setVerdict("fixture-session", "good");
  expect(getAnnotationVersion()).toBeGreaterThan(revision);
  const rated = await request("/api/dashboard", "GET", undefined, { "if-none-match": healthyTag });
  expect(rated.status).toBe(200);
  expect((await rated.json()).sessions[0].annotation.verdict).toBe("good");
  db.query("DELETE FROM annotations WHERE session_id = 'fixture-session'").run();
});

describe("advice lifecycle", () => {
  const finding = { ruleId: "fixture-rule@1", dedupeKey: "all", severity: "notice" as const, scope: { scope: "all" }, evidence: { n: 1 } };

  test("retired cache advice resolves on collection and keeps its history", async () => {
    const { upsertAdvice, listAdvice } = await import("./store");
    const { reconcileAdvice } = await import("./advice");
    const saved = upsertAdvice({ ...finding, ruleId: "cache-write-amortization@1" });
    reconcileAdvice({ profiles: [], outliers: { count: 0, tokenShare: 0 } });
    expect(listAdvice().find(entry => entry.id === saved.id)).toMatchObject({ state: "resolved", evidence: finding.evidence });
  });

  test("an action on an unknown advice id is a 404 and records nothing", async () => {
    const before = (db.query("SELECT COUNT(*) AS count FROM usage_advice_events").get() as { count: number }).count;
    const response = await request("/api/advice/999999/dismiss", "POST", {});
    expect(response.status).toBe(404);
    expect((db.query("SELECT COUNT(*) AS count FROM usage_advice_events").get() as { count: number }).count).toBe(before);
  });

  test("an ended snooze is active again, and advice that stops firing is resolved", async () => {
    const { upsertAdvice, listAdvice } = await import("./store");
    const { reconcileAdvice } = await import("./advice");
    const stored = upsertAdvice(finding);
    const snooze = await request(`/api/advice/${stored.id}/snooze`, "POST", { snoozedUntil: "2000-01-01T05:00:00+05:00" });
    expect(await snooze.json()).toMatchObject({ state: "snoozed", snoozedUntil: "2000-01-01T00:00:00.000Z" });
    expect(listAdvice("active").map((advice) => advice.id)).toContain(stored.id);

    // The fixture rule is not one findAdvice() produces, so a clean evaluation resolves it.
    reconcileAdvice({ profiles: [], outliers: { count: 0, tokenShare: 0 } });
    expect(listAdvice().find((advice) => advice.id === stored.id)?.state).toBe("resolved");
    // It becomes active again when it fires again.
    expect(upsertAdvice(finding).state).toBe("active");
  });
});

test("a malformed percent-encoded session id is a 400", async () => {
  expect((await request("/api/sessions/%E0%A4%A/annotations", "PUT", { tags: [], note: "" })).status).toBe(400);
  expect((await request("/api/sessions/%/detail")).status).toBe(400);
});

test("rate changes, withheld prices and index deletion invalidate conditional reads", async () => {
  db.run("SAVEPOINT pricing_revision");
  try {
    const tags = async () => Promise.all(["/api/dashboard", "/api/insights"].map(async path =>
      (await request(path)).headers.get("etag")!));
    const original = await tags();
    snapshot.rateCard.models.fixture = { input: 1, cacheRead: 1, output: 1, cacheWrite5m: 1, cacheWrite1h: null };
    const priced = await tags();
    snapshot.rateCard.fetchedAt = "2026-07-07T00:00:00Z";
    const refreshed = await tags();
    expect(refreshed[0]).not.toBe(priced[0]);
    expect(refreshed[1]).toBe(priced[1]);
    snapshot.unpricedModels.push("fixture");
    const withheld = await tags();
    for (const i of [0, 1]) {
      expect(priced[i]).not.toBe(original[i]);
      expect(withheld[i]).not.toBe(priced[i]);
    }
    const check = (tag: string) => request("/api/insights", "GET", undefined, { "if-none-match": tag });
    expect((await check(withheld[1])).status).toBe(304);
    await request("/api/effort/derived", "DELETE");
    expect((await check(withheld[1])).status).toBe(200);
  } finally {
    db.run("ROLLBACK TO pricing_revision");
    db.run("RELEASE pricing_revision");
  }
});

test("exploration answers a conditional read until its scope, prices or index change", async () => {
  db.run("SAVEPOINT exploration_etag");
  try {
    const first = await request("/api/exploration?metric=cost");
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ metric: "cost", detail: "off", indexed: false, history: { activeDays: 1 } });
    const tag = first.headers.get("etag")!;
    const check = async (query = "metric=cost") => (await request(`/api/exploration?${query}`, "GET", undefined, { "if-none-match": tag })).status;
    expect(await check()).toBe(304);
    for (const query of ["metric=tokens", "metric=cost&providers=codex", "metric=cost&from=2026-01-01&to=2026-01-02", "metric=cost&cache=exclude"]) expect(await check(query)).toBe(200);
    snapshot.unpricedModels.push("fixture");
    expect(await check()).toBe(200);
    snapshot.unpricedModels.pop();
    setEffortEnabled(true);
    expect(await check()).toBe(200);
  } finally {
    db.run("ROLLBACK TO exploration_etag");
    db.run("RELEASE exploration_etag");
  }
});

test("the insights ETag changes when pending activity changes the phase at the same index version", async () => {
  const catalog = getEffortCatalog();
  db.run("SAVEPOINT insights_phase");
  try {
    setEffortEnabled(true);
    setEffortCatalog([]);
    const tag = (await request("/api/insights")).headers.get("etag")!;
    const check = () => request("/api/insights", "GET", undefined, { "if-none-match": tag });
    expect((await check()).status).toBe(304);
    setEffortCatalog([{ agent: "claude", sessionId: "pending-fixture", sourceFile: "fixture", sourceIdentity: null, mtimeMs: 1, size: 100 }]);
    expect((await check()).status).toBe(200);
    setEffortCatalog([]);
    expect((await check()).status).toBe(304);
  } finally {
    setEffortCatalog(catalog);
    db.run("ROLLBACK TO insights_phase");
    db.run("RELEASE insights_phase");
  }
});

test("POST /api/refresh and POST /api/quotas/refresh return 204 and invalidate dashboard & insights ETags", async () => {
  let refreshCalls = 0;
  let quotaCalls = 0;
  // Two five-hour observations on the same day must be down-sampled to the single peak point on GET /api/dashboard.
  const day = Date.UTC(2026, 11, 8, 12, 0, 0);
  snapshot = {
    ...snapshot,
    timeZone: "UTC",
    quotas: {
      ...snapshot.quotas,
      history: {
        ...snapshot.quotas.history!,
        series: [
          { provider: "anthropic", window: "fiveHour", capturedAt: day, usedPercent: 10, resetsAt: day + 3_600_000, cycleId: "1" },
          { provider: "anthropic", window: "fiveHour", capturedAt: day + 600_000, usedPercent: 45, resetsAt: day + 3_600_000, cycleId: "1" },
        ],
      },
    },
  };
  const customHandle = createRequestHandler({
    getSnapshot: read,
    refresh: async () => {
      refreshCalls += 1;
      return read();
    },
    refreshQuotas: async () => {
      quotaCalls += 1;
      snapshot = { ...snapshot, quotas: { ...snapshot.quotas, collectedAt: "2026-12-08T19:05:00.000Z" } };
      return snapshot.quotas as unknown as Awaited<ReturnType<typeof import("./quota").collectQuota>>;
    },
  });
  const refreshResponse = await customHandle(new Request("http://127.0.0.1:4318/api/refresh", {
    method: "POST",
    headers: { host: "127.0.0.1:4318" },
  }));
  expect(refreshResponse.status).toBe(204);
  expect(refreshResponse.headers.get("cache-control")).toBe("no-store");
  expect(await refreshResponse.text()).toBe("");
  expect(refreshCalls).toBe(1);

  const dashBefore = await customHandle(new Request("http://127.0.0.1:4318/api/dashboard", {
    headers: { host: "127.0.0.1:4318" },
  }));
  expect(dashBefore.status).toBe(200);
  const dashEtagBefore = dashBefore.headers.get("etag")!;
  const dashBody = await dashBefore.json() as {
    quotas: { history: { series: Array<{ usedPercent: number }> } };
  };
  expect(dashBody.quotas.history.series).toHaveLength(1);
  expect(dashBody.quotas.history.series[0]?.usedPercent).toBe(45);
  expect((await customHandle(new Request("http://127.0.0.1:4318/api/dashboard", {
    headers: { host: "127.0.0.1:4318", "if-none-match": dashEtagBefore },
  }))).status).toBe(304);

  const insightsBefore = await customHandle(new Request("http://127.0.0.1:4318/api/insights", {
    headers: { host: "127.0.0.1:4318" },
  }));
  const insightsEtagBefore = insightsBefore.headers.get("etag")!;

  const quotaResponse = await customHandle(new Request("http://127.0.0.1:4318/api/quotas/refresh", {
    method: "POST",
    headers: { host: "127.0.0.1:4318" },
  }));
  expect(quotaResponse.status).toBe(204);
  expect(quotaCalls).toBe(1);

  // Updating quotas.collectedAt must invalidate both /api/dashboard and /api/insights ETags.
  expect((await customHandle(new Request("http://127.0.0.1:4318/api/dashboard", {
    headers: { host: "127.0.0.1:4318", "if-none-match": dashEtagBefore },
  }))).status).toBe(200);
  expect((await customHandle(new Request("http://127.0.0.1:4318/api/insights", {
    headers: { host: "127.0.0.1:4318", "if-none-match": insightsEtagBefore },
  }))).status).toBe(200);

  // Query flags map cleanly to coordinator refresh and dashboard read options.
  const observedRefreshOptions: Array<{ forceQuotas?: boolean; reuseCachedQuotas?: boolean }> = [];
  const observedSnapshotOptions: Array<{ allowCached?: boolean; allowCachedDuringRefresh?: boolean } | undefined> = [];
  const optsHandle = createRequestHandler({
    getSnapshot: async (opts) => { observedSnapshotOptions.push(opts); return read(); },
    refresh: async (opts) => { observedRefreshOptions.push(opts ?? {}); return read(); },
    refreshQuotas: readQuotas,
  });
  expect((await optsHandle(new Request("http://127.0.0.1:4318/api/dashboard", {
    headers: { host: "127.0.0.1:4318" },
  }))).status).toBe(200);
  expect((await optsHandle(new Request("http://127.0.0.1:4318/api/dashboard?cached=1", {
    headers: { host: "127.0.0.1:4318" },
  }))).status).toBe(200);
  expect(observedSnapshotOptions).toEqual([undefined, { allowCached: true }]);
  expect((await optsHandle(new Request("http://127.0.0.1:4318/api/refresh?forceQuotas=0", {
    method: "POST", headers: { host: "127.0.0.1:4318" },
  }))).status).toBe(204);
  expect((await optsHandle(new Request("http://127.0.0.1:4318/api/refresh?skipQuotas=1", {
    method: "POST", headers: { host: "127.0.0.1:4318" },
  }))).status).toBe(204);
  expect(observedRefreshOptions).toEqual([
    { forceQuotas: false, reuseCachedQuotas: false },
    { forceQuotas: true, reuseCachedQuotas: true },
  ]);
});
