import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectQuota, collectQuotaLifecycleMarkers, collectRawQuotaHistory, currentModelWindowIdentity, dailyHeadroomQuotaSeries, extractAcknowledgedAnthropicWebCredits, importAnthropicWebCredits, rememberAnthropicWebCredits, resetQuotaServiceStateForTests, resolveQuotaPlan, summarizeQuotaHistory } from "./quota";
import { windowsForModels } from "./session-quota-context";

const realFetch = globalThis.fetch;
const realEnabled = process.env.QUOTA_SERVICE_ENABLED;
const realQuotaDbPath = process.env.QUOTA_DB_PATH;
const realQuotaUrl = process.env.QUOTA_SERVICE_URL;
beforeEach(() => {
  process.env.QUOTA_DB_PATH = join(tmpdir(), `missing-quota-${crypto.randomUUID()}.sqlite`);
});
afterEach(() => {
  resetQuotaServiceStateForTests();
  globalThis.fetch = realFetch;
  if (realEnabled === undefined) delete process.env.QUOTA_SERVICE_ENABLED;
  else process.env.QUOTA_SERVICE_ENABLED = realEnabled;
  if (realQuotaDbPath === undefined) delete process.env.QUOTA_DB_PATH;
  else process.env.QUOTA_DB_PATH = realQuotaDbPath;
  if (realQuotaUrl === undefined) delete process.env.QUOTA_SERVICE_URL;
  else process.env.QUOTA_SERVICE_URL = realQuotaUrl;
});

function validQuotaStub(url: string) {
  if (url.includes("/usage")) return { body: { generatedAt: 1, providers: [] } };
  return { body: {} };
}

function stubFetch(handler: (url: string, init?: RequestInit) => { status?: number; body: unknown }) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const { status = 200, body } = handler(url, init);
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}

test("an optional absent service stays quiet, but explicit or previously connected service outages explain recovery", async () => {
  delete process.env.QUOTA_SERVICE_ENABLED;
  delete process.env.QUOTA_SERVICE_URL;
  process.env.QUOTA_DB_PATH = join(tmpdir(), `missing-quota-${crypto.randomUUID()}.sqlite`);
  const offline = () => { globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch; };
  offline();
  const optional = await collectQuota();
  expect(optional.sourceState).toBe("disabled");
  expect(optional.error).toBeUndefined();

  process.env.QUOTA_SERVICE_ENABLED = "1";
  const expected = await collectQuota();
  expect(expected.sourceState).toBe("unreachable");
  expect(expected.error).toContain("Could not reach quota-service");
  expect(expected.error).toContain("bun run serve");

  delete process.env.QUOTA_SERVICE_ENABLED;
  stubFetch(validQuotaStub);
  expect((await collectQuota()).sourceState).toBe("connected");
  offline();
  expect((await collectQuota()).sourceState).toBe("unreachable");
  stubFetch(validQuotaStub);
  const recovered = await collectQuota();
  expect(recovered.sourceState).toBe("connected");
  expect(recovered.error).toBeUndefined();
});

test("an unrelated HTTP listener stays quiet when quota-service is not configured", async () => {
  delete process.env.QUOTA_SERVICE_ENABLED;
  delete process.env.QUOTA_SERVICE_URL;
  process.env.QUOTA_DB_PATH = join(tmpdir(), `missing-quota-${crypto.randomUUID()}.sqlite`);
  stubFetch((url) => url.includes("/usage") ? { status: 404, body: { error: "not found" } } : { status: 200, body: { ok: true } });
  const result = await collectQuota();
  expect(result.sourceState).toBe("disabled");
  expect(result.available).toBe(false);
  expect(result.error).toBeUndefined();
});

test("a responding configured service with HTTP errors is degraded, not described as stopped", async () => {
  process.env.QUOTA_SERVICE_ENABLED = "1";
  process.env.QUOTA_DB_PATH = join(tmpdir(), `missing-quota-${crypto.randomUUID()}.sqlite`);
  stubFetch(() => ({ status: 503, body: {} }));
  const result = await collectQuota();
  expect(result.sourceState).toBe("degraded");
  expect(result.error).toContain("service status and logs");
  expect(result.error).not.toContain("may be stopped");
});

test("malformed /usage payloads fail gracefully without crashing local analytics", async () => {
  process.env.QUOTA_SERVICE_ENABLED = "1";
  process.env.QUOTA_DB_PATH = join(tmpdir(), `missing-quota-${crypto.randomUUID()}.sqlite`);
  stubFetch((url) => url.includes("/usage") ? { body: {} } : { body: {} });
  const emptyUsage = await collectQuota();
  expect(emptyUsage.sourceState).toBe("degraded");
  expect(emptyUsage.usage).toBeUndefined();
  expect(emptyUsage.error).toContain("/usage: invalid response shape");

  stubFetch((url) => url.includes("/usage") ? { body: { generatedAt: 1, providers: [null] } } : { body: {} });
  const nullProvider = await collectQuota();
  expect(nullProvider.sourceState).toBe("degraded");
  expect(nullProvider.usage).toBeUndefined();
  expect(nullProvider.error).toContain("/usage: invalid response shape");

  stubFetch((url) => {
    if (url.includes("/usage")) {
      return {
        body: {
          generatedAt: 1,
          providers: [{
            provider: "anthropic", status: "ok", source: "anthropic_api",
            snapshot: { kind: "window", modelWindows: { bad: null } },
          }],
        },
      };
    }
    if (url.includes("/resets")) return { body: { codexBankedResetCredits: {} } };
    return { body: {} };
  });
  const malformedNested = await collectQuota();
  expect(malformedNested.sourceState).toBe("degraded");
  expect(malformedNested.usage).toBeUndefined();
  expect(malformedNested.resets).toBeUndefined();
  expect(malformedNested.error).toContain("/usage: invalid response shape");
  expect(malformedNested.error).toContain("/resets: invalid response shape");

  for (const snapshot of [
    { kind: "pool", pool: null },
    { kind: "window", fiveHour: { usedPercent: 10, resetsAt: null } }, // missing weekly
    { kind: "unknown" },
  ]) {
    stubFetch((url) => {
      if (url.includes("/usage")) return { body: { generatedAt: 1, providers: [{ provider: "anthropic", status: "ok", source: "api", snapshot }] } };
      if (url.includes("/resets")) {
        return { body: { codexBankedResetCredits: { credits: [{ id: "c1", title: { bad: true }, status: "available", expiresAt: null }] } } };
      }
      return { body: {} };
    });
    const invalid = await collectQuota();
    expect(invalid.sourceState).toBe("degraded");
    expect(invalid.usage).toBeUndefined();
    expect(invalid.resets).toBeUndefined();
    expect(invalid.error).toContain("/usage: invalid response shape");
    expect(invalid.error).toContain("/resets: invalid response shape");
  }

  for (const badCredit of [
    { id: 123, title: "Bonus", status: "available", expiresAt: null },
    { id: "c1", title: null, status: "available", expiresAt: null },
    { id: "c1", title: "Bonus", status: null, expiresAt: null },
    { id: "c1", title: "Bonus", status: "available" }, // omitted expiresAt
    { id: "c1", title: "Bonus", status: "available", expiresAt: 12345 },
  ]) {
    stubFetch((url) => {
      if (url.includes("/usage")) return { body: { generatedAt: 1, providers: [] } };
      if (url.includes("/resets")) return { body: { codexBankedResetCredits: { credits: [badCredit] } } };
      return { body: {} };
    });
    const badResets = await collectQuota();
    expect(badResets.sourceState).toBe("degraded");
    expect(badResets.resets).toBeUndefined();
    expect(badResets.error).toContain("/resets: invalid response shape");
  }

  stubFetch((url) => {
    if (url.includes("/usage")) return { body: { generatedAt: 1, providers: [] } };
    if (url.includes("/resets")) {
      return {
        body: {
          codexBankedResetCredits: {
            credits: [
              { id: "c1", title: "Bonus", status: "available", expiresAt: null },
              { id: "c2", title: "Promo", status: "available", expiresAt: "2026-12-31T00:00:00Z" },
            ],
          },
        },
      };
    }
    return { body: {} };
  });
  const validResets = await collectQuota();
  expect(validResets.sourceState).toBe("connected");
  expect(validResets.resets).toBeDefined();
});

test("a timeout while reading a response body reports timeout guidance instead of invalid JSON", async () => {
  process.env.QUOTA_SERVICE_ENABLED = "1";
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => {
      const timeout = new Error("The operation timed out");
      timeout.name = "TimeoutError";
      throw timeout;
    },
  })) as unknown as typeof fetch;
  const result = await collectQuota();
  expect(result.sourceState).toBe("unreachable");
  expect(result.error).toContain("timed out");
  expect(result.error).not.toContain("invalid JSON");
});

test("endpoint URLs preserve base paths, merge queries, drop fragments, and distinguish timeouts from refusal", async () => {
  process.env.QUOTA_SERVICE_ENABLED = "1";
  process.env.QUOTA_SERVICE_URL = "http://[::1]:8787/prefix/?token=secret#frag";
  process.env.QUOTA_DB_PATH = join(tmpdir(), `missing-quota-${crypto.randomUUID()}.sqlite`);
  const seenUrls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    seenUrls.push(typeof input === "string" ? input : input.toString());
    const timeout = new Error("The operation timed out");
    timeout.name = "TimeoutError";
    throw timeout;
  }) as unknown as typeof fetch;

  const timedOut = await collectQuota();
  expect(seenUrls.sort()).toEqual([
    "http://[::1]:8787/prefix/resets?token=secret",
    "http://[::1]:8787/prefix/status?token=secret",
    "http://[::1]:8787/prefix/usage?token=secret",
  ]);
  expect(timedOut.source).toBe("http://[::1]:8787/prefix");
  expect(timedOut.sourceState).toBe("unreachable");
  expect(timedOut.error).toContain("timed out");
  expect(timedOut.error).not.toContain("may be stopped");
  expect(timedOut.error).not.toContain("secret");

  globalThis.fetch = (async () => {
    throw Object.assign(new Error("connect failed"), { code: "ECONNREFUSED" });
  }) as unknown as typeof fetch;
  const refused = await collectQuota();
  expect(refused.error).toContain("connection refused");
  expect(refused.error).toContain("bun run serve");
});

test("QUOTA_SERVICE_ENABLED=0 skips live HTTP requests for history, markers, and credit imports", async () => {
  process.env.QUOTA_SERVICE_ENABLED = "0";
  process.env.QUOTA_DB_PATH = join(tmpdir(), `missing-quota-${crypto.randomUUID()}.sqlite`);
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response("{}"); }) as unknown as typeof fetch;

  const history = await collectRawQuotaHistory("anthropic", 0, 1_000);
  const markers = await collectQuotaLifecycleMarkers(0, 1_000);
  const imported = await importAnthropicWebCredits({ currentBalance: 10 });
  expect(history.available).toBe(false);
  expect(markers.available).toBe(false);
  expect(imported.status).toBe(503);
  expect(calls).toBe(0);
});

test("an unreachable live service keeps local history and explains that live collection failed", async () => {
  const path = join(tmpdir(), `quota-outage-${crypto.randomUUID()}.sqlite`);
  const db = new Database(path);
  db.run("CREATE TABLE snapshots (id INTEGER PRIMARY KEY, provider TEXT, status TEXT, captured_at INTEGER, snapshot_json TEXT)");
  db.run("CREATE TABLE reset_credits (id INTEGER PRIMARY KEY, status TEXT, captured_at INTEGER, credits_json TEXT)");
  db.run("INSERT INTO snapshots VALUES (1, 'anthropic', 'ok', 1000, ?)", [
    JSON.stringify({ kind: "window", fiveHour: { usedPercent: 25, resetsAt: 10_000 } }),
  ]);
  db.close();
  process.env.QUOTA_DB_PATH = path;
  globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
  try {
    const result = await collectQuota();
    expect(result).toMatchObject({ available: true, sourceState: "history_only", history: { available: true } });
    expect(result.history.series[0]?.usedPercent).toBe(25);
    expect(result.error).toContain("Could not reach quota-service");
    expect(result.error).toContain("bun run serve");
  } finally { rmSync(path, { force: true }); }
});

test("remote-service guidance avoids local restart instructions and strips URL credentials and query parameters", () => {
  const result = Bun.spawnSync([process.execPath, "-e", `
    import { collectQuota } from ${JSON.stringify(join(import.meta.dir, "quota.ts"))};
    globalThis.fetch = async () => { throw new Error("offline"); };
    const quota = await collectQuota();
    console.log(JSON.stringify({ source: quota.source, error: quota.error, state: quota.sourceState }));
  `], {
    env: {
      ...process.env, QUOTA_SERVICE_ENABLED: "1",
      QUOTA_SERVICE_URL: "https://fixture:fixture-password@quota.example.invalid/quota?api_key=fixture-token",
      QUOTA_DB_PATH: join(tmpdir(), `missing-quota-${crypto.randomUUID()}.sqlite`),
    },
    stdout: "pipe", stderr: "pipe",
  });
  expect(result.exitCode).toBe(0);
  const output = result.stdout.toString();
  const quota = JSON.parse(output);
  expect(quota.state).toBe("unreachable");
  expect(quota.source).toBe("https://quota.example.invalid/quota");
  expect(quota.error).toContain("reachable from the AIUO server");
  expect(quota.error).not.toContain("bun run serve");
  expect(output).not.toContain("fixture-password");
  expect(output).not.toContain("fixture-token");
});

describe("collectQuota field preservation", () => {
  test("passes usageCredits, codexCredits, anthropicWebCredits, timestamps, and rawLimits through untouched", async () => {
    const usage = {
      generatedAt: 1000,
      providers: [
        {
          provider: "anthropic",
          status: "ok",
          source: "anthropic_api",
          dataAgeMs: 42,
          capturedAt: 999,
          snapshot: {
            kind: "window",
            fiveHour: { usedPercent: 10, resetsAt: null },
            weekly: null,
            usageCredits: { enabled: true, spentAmount: 3.5, limitAmount: 50, currency: "USD", resetsAt: null },
            codexCredits: { hasCredits: true, unlimited: false, balance: 1000 },
            extra: { rawLimits: [{ kind: "weekly", percent: 10 }] },
          },
          manualEntries: [],
          anthropicWebCredits: { source: "claude_web_manual", capturedAt: 5, updatedAt: 6, currentBalance: 84.97, currency: "USD", nextExpiresOn: "2026-09-19", promotionalTranches: [] },
        },
      ],
    };
    stubFetch((url) => {
      if (url.endsWith("/usage")) return { body: usage };
      if (url.endsWith("/resets")) return { body: {} };
      return { body: {} };
    });
    const result = await collectQuota();
    const provider = (result.usage as typeof usage).providers[0];
    expect(provider.dataAgeMs).toBe(42);
    expect(provider.capturedAt).toBe(999);
    expect(provider.snapshot.usageCredits).toEqual(usage.providers[0].snapshot.usageCredits);
    expect(provider.snapshot.codexCredits).toEqual(usage.providers[0].snapshot.codexCredits);
    expect(provider.snapshot.extra.rawLimits).toEqual([{ kind: "weekly", percent: 10 }]);
    expect(provider.anthropicWebCredits.nextExpiresOn).toBe("2026-09-19");
  });

  test("keeps successful endpoints and the last valid provider when usage later fails", async () => {
    const reading = {
      provider: "anthropic", status: "ok", source: "anthropic_api", dataAgeMs: 0, capturedAt: 1,
      snapshot: { kind: "window", fiveHour: { usedPercent: 10, resetsAt: null }, weekly: null },
    };
    stubFetch((url) => url.endsWith("/usage") ? { body: { generatedAt: 1, providers: [reading] } } : { body: {} });
    await collectQuota();

    stubFetch((url) => {
      if (url.endsWith("/usage")) return { status: 503, body: {} };
      if (url.endsWith("/resets")) return { body: { codexBankedResetCredits: { credits: [] } } };
      return { body: { ok: true } };
    });
    const result = await collectQuota();
    expect(result.available).toBe(true);
    expect(result.sourceState).toBe("degraded");
    expect(result.resets).toBeDefined();
    expect((result.usage as { providers: Array<Record<string, unknown>> }).providers.find((entry) => entry.provider === "anthropic"))
      .toMatchObject({ snapshot: reading.snapshot });
    expect(result.error).toContain("/usage returned 503");
  });

  test("a provider entry without a snapshot keeps the previous reading, marked stale", async () => {
    const reading = {
      provider: "codex", status: "ok", source: "codex_api", dataAgeMs: 1_000, capturedAt: 50,
      snapshot: { kind: "window", fiveHour: { usedPercent: 40, resetsAt: null }, weekly: null },
    };
    stubFetch((url) => url.endsWith("/usage") ? { body: { generatedAt: 1, providers: [reading] } } : { body: {} });
    await collectQuota();

    const failed = { provider: "codex", status: "unavailable", source: null, snapshot: null, error: "token expired", lastAttemptAt: 99 };
    stubFetch((url) => url.endsWith("/usage") ? { body: { generatedAt: 2, providers: [failed] } } : { body: {} });
    const result = await collectQuota();
    const provider = (result.usage as { providers: Array<Record<string, unknown>> }).providers.find((entry) => entry.provider === "codex")!;
    expect(provider).toMatchObject({ status: "stale", servingLastGood: true, snapshot: reading.snapshot, error: "token expired", lastAttemptAt: 99 });
    expect(provider.dataAgeMs as number).toBeGreaterThanOrEqual(1_000);

    // The failed entry did not replace the cache: a later /usage outage still serves the reading.
    stubFetch((url) => url.endsWith("/usage") ? { status: 503, body: {} } : { body: {} });
    const outage = await collectQuota();
    const cached = (outage.usage as { providers: Array<Record<string, unknown>> }).providers.find((entry) => entry.provider === "codex")!;
    expect(cached).toMatchObject({ status: "stale", servingLastGood: true, snapshot: reading.snapshot });
  });

  test("stays quiet when optional quota collection is explicitly disabled", async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return new Response("{}"); }) as unknown as typeof fetch;
    process.env.QUOTA_SERVICE_ENABLED = "0";
    const result = await collectQuota();
    expect(result.sourceState).toBe("disabled");
    expect(calls).toBe(0);
  });
});

test("raw history adapter prefers the paginated normalized API", async () => {
  stubFetch((url) => {
    expect(url).toContain("/history?");
    return { body: {
      provider: "anthropic",
      earliestObservationAt: 100,
      historyVersion: 7,
      retentionDays: null,
      retentionMode: "forever",
      nextCursor: null,
      observations: [{
        schemaVersion: 1, provider: "anthropic", capturedAt: 200, observedAt: 150,
        timeSource: "provider", status: "ok", source: "anthropic_api",
        plan: { id: null, label: null, source: "unknown", effectiveFrom: null },
        quota: { kind: "windows", windows: [{ id: "fiveHour", usedPercent: 20, resetsAt: 500, cycleId: "reset:480" }] },
      }],
    } };
  });
  const result = await collectRawQuotaHistory("anthropic", 0, 1_000);
  expect(result).toMatchObject({
    available: true, sourceState: "connected", historyVersion: 7, earliestObservationAt: 100,
  });
  expect(result.observations[0]?.observedAt).toBe(150);
});

describe("importAnthropicWebCredits proxy", () => {
  test("forwards a valid import and returns the producer's 2xx body", async () => {
    stubFetch((url, init) => {
      expect(url.endsWith("/anthropic-web-import")).toBe(true);
      expect(init?.method).toBe("POST");
      return { status: 200, body: { ok: true, snapshot: { schemaVersion: 1 } } };
    });
    const result = await importAnthropicWebCredits({ currentBalance: 84.97 });
    expect(result.status).toBe(200);
    expect(result.data).toEqual({ ok: true, snapshot: { schemaVersion: 1 } });
  });

  test("reports a producer non-2xx verbatim without throwing", async () => {
    stubFetch(() => ({ status: 400, body: { ok: false, error: "promoRemaining must be a non-negative number" } }));
    const result = await importAnthropicWebCredits({ promoRemaining: -1 });
    expect(result.status).toBe(400);
    expect(result.data).toEqual({ ok: false, error: "promoRemaining must be a non-negative number" });
  });
});

describe("quota history summary", () => {
  test("prefers a specific provider tier and uses assignments for generic subscription data", () => {
    const assigned = {
      id: "max_20x",
      label: "Claude Max 20x",
      source: "configured" as const,
      effectiveFrom: 2,
    };
    expect(resolveQuotaPlan({ kind: "window", extra: { planType: "max_5x", subscriptionType: "max" } }, assigned)).toEqual({
      id: "max_5x",
      label: "max_5x",
      source: "provider",
      effectiveFrom: null,
    });
    expect(resolveQuotaPlan({ kind: "window", extra: { subscriptionType: "max" } }, assigned)).toEqual(assigned);
    expect(resolveQuotaPlan({ kind: "window", extra: { subscriptionType: "max" } })).toEqual({
      id: "max",
      label: "max",
      source: "provider",
      effectiveFrom: null,
    });
    expect(resolveQuotaPlan({ kind: "window", extra: { planType: "pro", rawPlanName: "Google AI Pro" } }, assigned)).toEqual({
      id: "pro",
      label: "Google AI Pro",
      source: "provider",
      effectiveFrom: null,
    });
    expect(resolveQuotaPlan({ kind: "window", extra: { rawPlanName: "Google AI Ultra" } }, assigned)).toEqual({
      id: "Google AI Ultra",
      label: "Google AI Ultra",
      source: "provider",
      effectiveFrom: null,
    });
    expect(resolveQuotaPlan({ kind: "pool", extra: { planType: "max_5x" } }, assigned)).toEqual(assigned);
  });

  test("a reading without a plan keeps the last reported one unless a newer assignment exists", () => {
    const plan = { id: "ultra", label: "Google AI Ultra", source: "provider" as const, effectiveFrom: null };
    const last = { plan, observedAt: 100 };
    const assignedAt = (effectiveFrom: number) => ({ id: "pro", label: "Pro", source: "configured" as const, effectiveFrom });
    const empty = { kind: "window", extra: {} };
    expect(resolveQuotaPlan(empty, null, last)).toEqual({ ...plan, lastReportedAt: 100 });
    expect(resolveQuotaPlan(empty, assignedAt(50), last)).toEqual({ ...plan, lastReportedAt: 100 });
    expect(resolveQuotaPlan(empty, assignedAt(150), last)).toEqual(assignedAt(150));
    expect(resolveQuotaPlan({ kind: "window", extra: { planType: "pro" } }, null, last)).toMatchObject({ id: "pro" });
  });

  test("counts a reached window once per reset cycle despite timestamp jitter", () => {
    const snapshots = [
      { provider: "anthropic", capturedAt: 1, snapshotJson: JSON.stringify({kind:"window",fiveHour:{usedPercent:100,resetsAt:3_600_001},weekly:{usedPercent:20,resetsAt:604_800_000}}) },
      { provider: "anthropic", capturedAt: 2, snapshotJson: JSON.stringify({kind:"window",fiveHour:{usedPercent:100,resetsAt:3_599_700},weekly:{usedPercent:20,resetsAt:604_800_000}}) },
      { provider: "anthropic", capturedAt: 3, snapshotJson: JSON.stringify({kind:"window",fiveHour:{usedPercent:100,resetsAt:21_600_000},weekly:{usedPercent:100,resetsAt:604_800_000}}) },
    ];
    const summary = summarizeQuotaHistory(snapshots, []);
    const fiveHour = summary.windows.find((item) => item.provider === "anthropic" && item.window === "fiveHour");
    const weekly = summary.windows.find((item) => item.provider === "anthropic" && item.window === "weekly");
    expect(fiveHour?.reachedCount).toBe(2);
    expect(fiveHour?.lastReachedAt).toBe(3);
    expect(fiveHour?.reachedAt).toEqual([3, 1]);
    expect(weekly?.reachedCount).toBe(1);
    expect(weekly?.lastReachedAt).toBe(3);
    expect(weekly?.reachedAt).toEqual([3]);
  });

  test("records the authoritative or assigned account tier at each first-observed reach", () => {
    const snapshots = [
      {
        provider: "anthropic",
        capturedAt: 1,
        snapshotJson: JSON.stringify({ kind: "window", fiveHour: { usedPercent: 100, resetsAt: 3_600_000 }, extra: { subscriptionType: "max" } }),
        plan: { id: "max_5x", label: "Claude Max 5x", source: "configured" as const, effectiveFrom: 1 },
      },
      {
        provider: "anthropic",
        capturedAt: 2,
        snapshotJson: JSON.stringify({ kind: "window", fiveHour: { usedPercent: 100, resetsAt: 7_200_000 }, extra: { planType: "max_20x", subscriptionType: "max" } }),
        plan: { id: "max_5x", label: "Claude Max 5x", source: "configured" as const, effectiveFrom: 1 },
      },
    ];
    const fiveHour = summarizeQuotaHistory(snapshots, []).windows
      .find((item) => item.provider === "anthropic" && item.window === "fiveHour");
    expect(fiveHour?.reaches).toEqual([
      { reachedAt: 2, plan: { id: "max_20x", label: "max_20x", source: "provider", effectiveFrom: null } },
      { reachedAt: 1, plan: { id: "max_5x", label: "Claude Max 5x", source: "configured", effectiveFrom: 1 } },
    ]);
  });

  test("counts an available reset credit that disappears before expiry as used", () => {
    const expiry = new Date(10_000).toISOString();
    const resets = [
      { capturedAt: 1_000, creditsJson: JSON.stringify([{id:"credit-1",title:"Extra reset",status:"available",expiresAt:expiry}]) },
      { capturedAt: 2_000, creditsJson: "[]" },
    ];
    expect(summarizeQuotaHistory([], resets).codexBankedResets).toEqual({
      usedCount: 1,
      used: [{ id: "credit-1", title: "Extra reset", usedAt: 2_000 }],
    });
  });

  test("records reset credits explicitly reported as used", () => {
    const resets = [
      { capturedAt: 3_000, creditsJson: JSON.stringify([{id:"credit-2",title:"Weekly reset",status:"used"}]) },
    ];
    expect(summarizeQuotaHistory([], resets).codexBankedResets.used).toEqual([
      { id: "credit-2", title: "Weekly reset", usedAt: 3_000 },
    ]);
  });
});

test("local history keeps a missing reset instant unknown instead of the epoch", async () => {
  const path = join(tmpdir(), `quota-history-${crypto.randomUUID()}.sqlite`);
  const database = new Database(path);
  database.run(`CREATE TABLE snapshots (id INTEGER PRIMARY KEY, provider TEXT, status TEXT, source TEXT,
    data_as_of INTEGER, captured_at INTEGER, snapshot_json TEXT)`);
  const insert = (provider: string, capturedAt: number, snapshot: unknown) =>
    database.run("INSERT INTO snapshots (provider, status, source, data_as_of, captured_at, snapshot_json) VALUES (?, 'ok', 'fixture', NULL, ?, ?)",
      [provider, capturedAt, JSON.stringify(snapshot)]);
  insert("anthropic", 1_000, { kind: "window", fiveHour: { usedPercent: 10, resetsAt: null }, weekly: { usedPercent: 5 } });
  insert("anthropic", 2_000, { kind: "window", fiveHour: { usedPercent: 20, resetsAt: "" }, weekly: { usedPercent: 6, resetsAt: 600_000 } });
  insert("warp", 3_000, { kind: "pool", pool: { used: 10, limit: 100, usedPercent: 10, refreshesAt: null } });
  database.close();
  const previous = process.env.QUOTA_DB_PATH;
  process.env.QUOTA_DB_PATH = path;
  stubFetch(() => ({ status: 503, body: {} }));
  try {
    const anthropic = await collectRawQuotaHistory("anthropic", 0, 10_000);
    const windows = anthropic.observations.flatMap((row) => row.quota.kind === "windows" ? row.quota.windows : []);
    expect(windows.map((window) => [window.id, window.resetsAt, window.cycleId])).toEqual([
      ["fiveHour", null, "observed:1000"],
      ["weekly", null, "observed:1000"],
      ["fiveHour", null, "observed:2000"],
      ["weekly", 600_000, "reset:600000"],
    ]);
    const warp = await collectRawQuotaHistory("warp", 0, 10_000);
    const pool = warp.observations[0].quota;
    expect(pool.kind === "pool" ? [pool.pool.refreshesAt, pool.pool.cycleId] : null).toEqual([null, "observed:3000"]);
  } finally {
    if (previous === undefined) delete process.env.QUOTA_DB_PATH;
    else process.env.QUOTA_DB_PATH = previous;
    rmSync(path, { force: true });
  }
});

test("headroom down-sample keeps each day's last weekly and highest five-hour point", () => {
  const at = (iso: string) => new Date(iso).getTime();
  const point = (window: "weekly" | "fiveHour", iso: string, usedPercent: number) =>
    ({ provider: "anthropic" as const, window, capturedAt: at(iso), usedPercent, resetsAt: null, cycleId: "c" });
  const result = dailyHeadroomQuotaSeries([
    point("weekly", "2026-08-28T10:00:00-04:00", 20),
    point("weekly", "2026-08-28T22:00:00-04:00", 34),
    point("fiveHour", "2026-08-28T12:00:00-04:00", 91),
    point("fiveHour", "2026-08-28T23:00:00-04:00", 15),
  ], "America/New_York");
  expect(result.map((item) => [item.window, item.usedPercent])).toEqual([
    ["fiveHour", 91],
    ["weekly", 34],
  ]);
});

describe("Antigravity quota", () => {
  const antigravityReading = (fiveHour: number) => ({
    provider: "antigravity", status: "ok", source: "antigravity_local", dataAgeMs: 0, capturedAt: 10,
    snapshot: {
      kind: "window",
      fiveHour: { usedPercent: fiveHour, resetsAt: 9_000 },
      weekly: { usedPercent: 40, resetsAt: 90_000 },
      modelWindows: { "Gemini 4 Argon Weekly Limit": { usedPercent: 0, resetsAt: 90_000 } },
      extra: {
        planType: "pro",
        rawPlanName: "Google AI Pro",
        modelWindowIdentity: { "Gemini 4 Argon Weekly Limit": { model: "gemini-4-argon", family: "gemini" } },
      },
    },
  });

  test("a provider the service stops reporting is not served again from the last-good cache", async () => {
    stubFetch((url) => url.endsWith("/usage") ? { body: { generatedAt: 1, providers: [antigravityReading(10)] } } : { body: {} });
    await collectQuota();
    expect(currentModelWindowIdentity("antigravity")).toEqual({ "Gemini 4 Argon Weekly Limit": { model: "gemini-4-argon", family: "gemini" } });

    stubFetch((url) => url.endsWith("/usage") ? { body: { generatedAt: 2, providers: [] } } : { body: {} });
    await collectQuota();
    stubFetch((url) => url.endsWith("/usage") ? { status: 503, body: {} } : { body: {} });
    const outage = await collectQuota();
    const providers = (outage.usage as { providers: Array<{ provider: string }> } | undefined)?.providers ?? [];
    expect(providers.some((entry) => entry.provider === "antigravity")).toBe(false);
    expect(currentModelWindowIdentity("antigravity")).toBeNull();
  });

  test("history folds Antigravity reaches only once its snapshots exist", () => {
    const without = summarizeQuotaHistory([
      { provider: "anthropic", capturedAt: 1_000, snapshotJson: JSON.stringify({ kind: "window", fiveHour: { usedPercent: 100, resetsAt: 60_000 }, weekly: null }) },
    ], []);
    expect(without.windows.map((window) => window.provider)).not.toContain("antigravity");

    const reached = summarizeQuotaHistory([
      { provider: "antigravity", capturedAt: 1_000, snapshotJson: JSON.stringify(antigravityReading(100).snapshot) },
      { provider: "antigravity", capturedAt: 2_000, snapshotJson: JSON.stringify(antigravityReading(100).snapshot) },
    ], []);
    const fiveHour = reached.windows.find((window) => window.provider === "antigravity" && window.window === "fiveHour");
    expect(fiveHour).toMatchObject({ reachedCount: 1, reachedAt: [1_000] });
    expect(fiveHour?.reaches?.[0]?.plan).toMatchObject({ id: "pro", label: "Google AI Pro", source: "provider" });
    // The headroom overlay carries Antigravity's primary windows, once per five-minute bucket;
    // its model windows limit other models and never enter the series.
    expect(reached.series).toEqual([
      { provider: "antigravity", window: "fiveHour", capturedAt: 1_000, usedPercent: 100, resetsAt: 9_000, cycleId: "0" },
      { provider: "antigravity", window: "weekly", capturedAt: 1_000, usedPercent: 40, resetsAt: 90_000, cycleId: "2" },
    ]);
  });

  test("the slim browser series keeps Antigravity's daily weekly close and five-hour peak", () => {
    const day = Date.UTC(2026, 10, 20, 12);
    const reading = (capturedAt: number, fiveHour: number, weekly: number) => ({
      provider: "antigravity", capturedAt,
      snapshotJson: JSON.stringify({ ...antigravityReading(fiveHour).snapshot, weekly: { usedPercent: weekly, resetsAt: day + 86_400_000 } }),
    });
    const { series } = summarizeQuotaHistory([
      reading(day, 20, 30), reading(day + 3_600_000, 75.5, 31.2), reading(day + 7_200_000, 5, 32.4),
    ], []);
    const slim = dailyHeadroomQuotaSeries(series, "UTC");
    expect(slim.filter((point) => point.provider === "antigravity").map((point) => [point.window, point.usedPercent]))
      .toEqual([["fiveHour", 75.5], ["weekly", 32.4]]);
  });

  async function withLocalHistory(run: () => Promise<void>) {
    const path = join(tmpdir(), `quota-antigravity-${crypto.randomUUID()}.sqlite`);
    const database = new Database(path);
    database.run(`CREATE TABLE snapshots (id INTEGER PRIMARY KEY, provider TEXT, status TEXT, source TEXT,
      data_as_of INTEGER, captured_at INTEGER, snapshot_json TEXT)`);
    for (const observedAt of [150, 300]) {
      database.run("INSERT INTO snapshots (provider, status, source, data_as_of, captured_at, snapshot_json) VALUES ('antigravity', 'ok', 'antigravity_local', ?, ?, ?)",
        [observedAt, observedAt, JSON.stringify(antigravityReading(20).snapshot)]);
    }
    database.close();
    const previous = process.env.QUOTA_DB_PATH;
    process.env.QUOTA_DB_PATH = path;
    try { await run(); } finally {
      if (previous === undefined) delete process.env.QUOTA_DB_PATH;
      else process.env.QUOTA_DB_PATH = previous;
      rmSync(path, { force: true });
    }
  }

  test("a model window /history already returned is not added again from the local database", async () => {
    await withLocalHistory(async () => {
      stubFetch(() => ({ body: {
        provider: "antigravity", earliestObservationAt: 150, historyVersion: 2, retentionDays: null, retentionMode: "forever", nextCursor: null,
        observations: [{
          schemaVersion: 1, provider: "antigravity", capturedAt: 150, observedAt: 150, timeSource: "provider", status: "ok", source: "antigravity_local",
          plan: { id: "pro", label: "pro", source: "provider", effectiveFrom: null },
          quota: { kind: "windows", windows: [
            { id: "fiveHour", usedPercent: 20, resetsAt: 9_000, cycleId: "reset:0" },
            { id: "model:Gemini 4 Argon Weekly Limit", usedPercent: 0, resetsAt: 90_000, cycleId: "reset:120000" },
          ] },
        }],
      } }));
      const result = await collectRawQuotaHistory("antigravity", 0, 1_000);
      expect(result.sourceState).toBe("connected");
      const pairs = result.observations.flatMap((row) => row.quota.kind === "windows" ? row.quota.windows.map((window) => `${row.observedAt} ${window.id}`) : []);
      expect(pairs.sort()).toEqual([
        "150 fiveHour",
        "150 model:Gemini 4 Argon Weekly Limit",
        // Only the local database has the second reading; its model window is kept.
        "300 model:Gemini 4 Argon Weekly Limit",
      ]);
    });
  });

  test("a window /history served keeps the identity the local snapshot recorded for it", async () => {
    // No live identity: the process has seen no /usage report for the provider.
    stubFetch((url) => url.endsWith("/usage") ? { body: { generatedAt: 1, providers: [] } } : { body: {} });
    await collectQuota();
    expect(currentModelWindowIdentity("antigravity")).toBeNull();
    await withLocalHistory(async () => {
      stubFetch(() => ({ body: {
        provider: "antigravity", earliestObservationAt: 150, historyVersion: 2, retentionDays: null, retentionMode: "forever", nextCursor: null,
        observations: [{
          schemaVersion: 1, provider: "antigravity", capturedAt: 150, observedAt: 150, timeSource: "provider", status: "ok", source: "antigravity_local",
          plan: { id: "pro", label: "pro", source: "provider", effectiveFrom: null },
          quota: { kind: "windows", windows: [
            { id: "fiveHour", usedPercent: 20, resetsAt: 9_000, cycleId: "reset:0" },
            { id: "model:Gemini 4 Argon Weekly Limit", usedPercent: 0, resetsAt: 90_000, cycleId: "reset:120000" },
          ] },
        }],
      } }));
      const result = await collectRawQuotaHistory("antigravity", 0, 1_000);
      expect(result.sourceState).toBe("connected");
      const argonOnly = { "Gemini 4 Argon Weekly Limit": { model: "gemini-4-argon", family: "gemini" } };
      expect(result.observations.map((row) => [row.observedAt, row.modelWindowIdentity])).toEqual([[150, argonOnly], [300, argonOnly]]);
      const kept = windowsForModels(result.observations, currentModelWindowIdentity("antigravity"), ["gemini-4-neon"])
        .flatMap((row) => row.quota.kind === "windows" ? row.quota.windows.map((window) => `${row.observedAt} ${window.id}`) : []);
      // The Argon window limits only Argon, so a Neon session keeps neither reading of it.
      expect(kept).toEqual(["150 fiveHour"]);
    });
  });

  test("with /usage failing, local observations keep the window identity their snapshot recorded", async () => {
    // A process that never saw a /usage report for the provider has no live identity.
    stubFetch((url) => url.endsWith("/usage") ? { body: { generatedAt: 1, providers: [] } } : { body: {} });
    await collectQuota();
    await withLocalHistory(async () => {
      stubFetch(() => ({ status: 503, body: {} }));
      expect((await collectQuota()).sourceState).not.toBe("connected");
      expect(currentModelWindowIdentity("antigravity")).toBeNull();
      const result = await collectRawQuotaHistory("antigravity", 0, 1_000);
      expect(result.observations[0]?.modelWindowIdentity).toEqual({ "Gemini 4 Argon Weekly Limit": { model: "gemini-4-argon", family: "gemini" } });
      const kept = windowsForModels(result.observations, currentModelWindowIdentity("antigravity"), ["gemini-4-neon"])
        .flatMap((row) => row.quota.kind === "windows" ? row.quota.windows.map((window) => window.id) : []);
      // The Argon window limits only Argon, so a Neon session keeps only the primary windows.
      expect(kept).toEqual(["fiveHour", "weekly", "fiveHour", "weekly"]);
    });
  });

  test("a service that returns model windows itself needs no second read of the local database", async () => {
    await withLocalHistory(async () => {
      const identity = { "Gemini 4 Argon Weekly Limit": { model: "gemini-4-argon", family: "gemini" } };
      stubFetch((url) => {
        expect(new URL(url).searchParams.get("include")).toBe("modelWindows");
        return { body: {
          provider: "antigravity", earliestObservationAt: 150, historyVersion: 2, retentionDays: null, retentionMode: "forever", nextCursor: null,
          included: ["modelWindows"],
          observations: [{
            schemaVersion: 1, provider: "antigravity", capturedAt: 150, observedAt: 150, timeSource: "provider", status: "ok", source: "antigravity_local",
            plan: { id: "pro", label: "Google AI Pro", source: "provider", effectiveFrom: null }, modelWindowIdentity: identity,
            quota: { kind: "windows", windows: [{ id: "model:Gemini 4 Argon Weekly Limit", usedPercent: 0, resetsAt: 90_000, cycleId: "reset:120000" }] },
          }],
        } };
      });
      const result = await collectRawQuotaHistory("antigravity", 0, 1_000);
      expect(result.sourceState).toBe("connected");
      // The local database also holds a reading at 300, which a second read would add.
      expect(result.observations.map((row) => [row.observedAt, row.modelWindowIdentity])).toEqual([[150, identity]]);
    });
  });

  test("history and the local fallback keep Antigravity's last reported plan", async () => {
    const { extra: _extra, ...withoutPlan } = antigravityReading(100).snapshot;
    const summary = summarizeQuotaHistory([
      { provider: "antigravity", capturedAt: 1_000, snapshotJson: JSON.stringify(antigravityReading(20).snapshot) },
      { provider: "antigravity", capturedAt: 2_000, snapshotJson: JSON.stringify(withoutPlan) },
    ], []);
    const reach = summary.windows.find((window) => window.provider === "antigravity" && window.window === "fiveHour")?.reaches?.[0];
    expect(reach).toMatchObject({ reachedAt: 2_000, plan: { id: "pro", label: "Google AI Pro", source: "provider", lastReportedAt: 1_000 } });

    await withLocalHistory(async () => {
      const database = new Database(process.env.QUOTA_DB_PATH!);
      database.run("INSERT INTO snapshots (provider, status, source, data_as_of, captured_at, snapshot_json) VALUES ('antigravity', 'ok', 'antigravity_cli', 500, 500, ?)", [JSON.stringify(withoutPlan)]);
      database.close();
      stubFetch(() => ({ status: 503, body: {} }));
      // The range starts after the last reading that named the plan.
      const result = await collectRawQuotaHistory("antigravity", 400, 1_000);
      expect(result.observations.map((row) => row.plan)).toEqual([
        { id: "pro", label: "Google AI Pro", source: "provider", effectiveFrom: null, lastReportedAt: 300 },
      ]);
    });
  });

  test("an older service that rejects the provider falls back to the local database", async () => {
    await withLocalHistory(async () => {
      stubFetch(() => ({ status: 400, body: { error: "unknown provider" } }));
      const result = await collectRawQuotaHistory("antigravity", 0, 1_000);
      expect(result).toMatchObject({ available: true, sourceState: "history_only", error: "/history returned 400" });
      expect(result.observations).toHaveLength(2);
    });
  });
});

describe("forced quota refresh and serialized collection", () => {
  test("collectQuota({ force: true }) uses POST /refresh on local loopback and falls back to polite GETs on 404", async () => {
    process.env.QUOTA_SERVICE_ENABLED = "1";
    const calls: string[] = [];
    stubFetch((url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/refresh") && init?.method === "POST") {
        const headers = new Headers(init.headers);
        expect(headers.get("x-quota-refresh")).toBe("1");
        expect(init.redirect).toBe("error");
        return {
          body: {
            ok: true,
            usage: { generatedAt: 10, providers: [] },
            resets: {},
            status: { ok: true, pid: 100 },
          },
        };
      }
      return validQuotaStub(url);
    });
    const forced = await collectQuota({ force: true });
    expect(forced.sourceState).toBe("connected");
    expect(calls).toEqual(["POST http://127.0.0.1:8787/refresh"]);

    // Older quota-service builds without POST /refresh fall back cleanly to GETs.
    resetQuotaServiceStateForTests();
    const fallbackCalls: string[] = [];
    stubFetch((url, init) => {
      fallbackCalls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/refresh")) return { status: 404, body: { error: "not found" } };
      return validQuotaStub(url);
    });
    const fallback = await collectQuota({ force: true });
    expect(fallback.sourceState).toBe("connected");
    expect(fallbackCalls.some((c) => c === "GET http://127.0.0.1:8787/usage")).toBe(true);

    // Malformed JSON explicitly advertised as application/json must not spend a second round of GET requests.
    resetQuotaServiceStateForTests();
    const badJsonCalls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      badJsonCalls.push(`${init?.method ?? "GET"} ${String(input)}`);
      return new Response("not-json", { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const badJson = await collectQuota({ force: true });
    expect(badJson.sourceState).toBe("degraded");
    expect(badJsonCalls).toEqual(["POST http://127.0.0.1:8787/refresh"]);
    expect(badJson.error?.match(/\/refresh: invalid JSON response/g)).toHaveLength(1);

    // A body-read timeout on POST /refresh reports timeout guidance (not reachable/degraded)
    // and deduplicates the error message.
    resetQuotaServiceStateForTests();
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => { throw new DOMException("The operation timed out.", "TimeoutError"); },
    })) as unknown as typeof fetch;
    const bodyTimeout = await collectQuota({ force: true });
    expect(bodyTimeout.sourceState).toBe("unreachable");
    expect(bodyTimeout.error).toContain("timed out");
    expect(bodyTimeout.error?.match(/\/refresh: timed out/g)).toHaveLength(1);

    // Custom local adapters returning a non-JSON HTML 200 (with or without Content-Type)
    // or 403/501 on POST /refresh fall back cleanly to polite GETs (without redirect: "error"),
    // while malformed responses explicitly advertising application/json stay on the error path.
    for (const stubReply of [
      () => new Response("<html>not supported</html>", { status: 200, headers: { "content-type": "text/html" } }),
      () => new Response(new TextEncoder().encode("<html>headerless fallback</html>"), { status: 200 }),
      () => new Response("forbidden", { status: 403 }),
      () => new Response("not implemented", { status: 501 }),
    ]) {
      resetQuotaServiceStateForTests();
      const seenCalls: Array<{ method: string; url: string; redirect: RequestRedirect | undefined }> = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        seenCalls.push({ method: init?.method ?? "GET", url, redirect: init?.redirect });
        if (url.endsWith("/refresh") && init?.method === "POST") return stubReply();
        return new Response(JSON.stringify(validQuotaStub(url).body), { status: 200, headers: { "content-type": "application/json" } });
      }) as typeof fetch;
      const fallback = await collectQuota({ force: true });
      expect(fallback.sourceState).toBe("connected");
      const usageGet = seenCalls.find((c) => c.method === "GET" && c.url === "http://127.0.0.1:8787/usage");
      expect(usageGet).toBeDefined();
      expect(usageGet?.redirect).toBeUndefined();
    }

    resetQuotaServiceStateForTests();
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/refresh") && init?.method === "POST") {
        return new Response("{bad-json", { status: 200, headers: { "content-type": "application/json" } });
      }
      throw new Error("should not fall back when application/json is malformed");
    }) as typeof fetch;
    const malformedJson = await collectQuota({ force: true });
    expect(malformedJson.sourceState).toBe("degraded");
    expect(malformedJson.error).toContain("/refresh: invalid JSON response");
  });

  test("collectQuota reads local SQLite history after POST /refresh commits new observations", async () => {
    const dbPath = join(tmpdir(), `quota-post-refresh-${crypto.randomUUID()}.sqlite`);
    const database = new Database(dbPath);
    database.run(`CREATE TABLE snapshots (id INTEGER PRIMARY KEY, provider TEXT, status TEXT, source TEXT,
      data_as_of INTEGER, captured_at INTEGER, snapshot_json TEXT)`);
    database.run(`CREATE TABLE reset_credits (id INTEGER PRIMARY KEY, status TEXT, captured_at INTEGER, credits_json TEXT)`);
    database.close();
    const previous = process.env.QUOTA_DB_PATH;
    process.env.QUOTA_DB_PATH = dbPath;
    process.env.QUOTA_SERVICE_ENABLED = "1";
    try {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/refresh") && init?.method === "POST") {
          // Simulate quota-service persisting a brand-new 100%-used reading during POST /refresh.
          const writer = new Database(dbPath);
          writer.run(
            "INSERT INTO snapshots (provider, status, source, data_as_of, captured_at, snapshot_json) VALUES ('codex', 'ok', 'codex_api', 5000, 5000, ?)",
            [JSON.stringify({ kind: "window", fiveHour: { usedPercent: 100, resetsAt: 90_000 }, weekly: null })],
          );
          writer.close();
          return new Response(JSON.stringify({
            ok: true,
            usage: { generatedAt: 5000, providers: [] },
            resets: {},
            status: { ok: true },
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response("{}", { status: 200 });
      }) as typeof fetch;

      const result = await collectQuota({ force: true });
      expect(result.sourceState).toBe("connected");
      expect(result.history.available).toBe(true);
      expect(result.history.windows.find((w) => w.provider === "codex" && w.window === "fiveHour")?.reachedCount).toBe(1);
    } finally {
      if (previous === undefined) delete process.env.QUOTA_DB_PATH;
      else process.env.QUOTA_DB_PATH = previous;
      rmSync(dbPath, { force: true });
    }
  });

  test("a forced refresh chains behind an active polite collection so lastUsageProviders never rolls back", async () => {
    process.env.QUOTA_SERVICE_ENABLED = "1";
    let releasePolite!: () => void;
    const politeGate = new Promise<void>((resolve) => { releasePolite = resolve; });
    const order: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/usage")) {
        order.push("polite-start");
        await politeGate;
        order.push("polite-end");
        return new Response(JSON.stringify({
          generatedAt: 1,
          providers: [{
            provider: "anthropic",
            status: "ok",
            source: "anthropic_api",
            snapshot: { kind: "window", fiveHour: { usedPercent: 10, resetsAt: null }, weekly: null },
          }],
        }), { status: 200 });
      }
      if (url.endsWith("/refresh") && init?.method === "POST") {
        order.push("forced-run");
        return new Response(JSON.stringify({
          ok: true,
          usage: {
            generatedAt: 2,
            providers: [{
              provider: "anthropic",
              status: "ok",
              source: "anthropic_api",
              snapshot: { kind: "window", fiveHour: { usedPercent: 80, resetsAt: null }, weekly: null },
            }],
          },
          resets: {},
          status: { ok: true },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch;

    const polite = collectQuota({ force: false });
    const forced = collectQuota({ force: true });
    await Promise.resolve();
    // Forced collection must wait for the in-flight polite run rather than racing it.
    expect(order).toEqual(["polite-start"]);
    releasePolite();
    const [politeRes, forcedRes] = await Promise.all([polite, forced]);
    expect(order).toEqual(["polite-start", "polite-end", "forced-run"]);
    const fiveHourUsed = (res: Awaited<ReturnType<typeof collectQuota>>) => {
      const usage = res.usage as { providers?: Array<{ snapshot?: { fiveHour?: { usedPercent?: number } } }> } | undefined;
      return usage?.providers?.[0]?.snapshot?.fiveHour?.usedPercent;
    };
    expect(fiveHourUsed(politeRes)).toBe(10);
    expect(fiveHourUsed(forcedRes)).toBe(80);

    // Subsequent outage must retain the forced 80% reading, never the older 10% polite reading.
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch;
    const retained = await collectQuota({ force: false });
    expect(fiveHourUsed(retained)).toBe(80);
  });

  test("collectQuota({ force: true }) never sends POST /refresh to a non-loopback quota-service", async () => {
    process.env.QUOTA_SERVICE_URL = "https://quota.example.ts.net";
    let mutationCalls = 0;
    stubFetch((url, init) => {
      if (init?.method === "POST") {
        mutationCalls += 1;
        return { status: 200, body: { ok: true } };
      }
      return validQuotaStub(url);
    });
    const result = await collectQuota({ force: true });
    expect(mutationCalls).toBe(0);
    expect(result.sourceState).toBe("connected");
  });

  test("collectQuota({ force: false, fresh: true }) chains behind an in-flight polite read to observe post-mutation state", async () => {
    process.env.QUOTA_SERVICE_ENABLED = "1";
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let balance = 1;
    let usageCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/usage")) {
        usageCalls += 1;
        const captured = balance;
        if (usageCalls === 1) await firstGate;
        return new Response(JSON.stringify({
          generatedAt: usageCalls * 1000,
          providers: [{ provider: "anthropic", status: "ok", anthropicWebCredits: { balance: captured } }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    const firstPolite = collectQuota({ force: false });
    const joinedPolite = collectQuota({ force: false });
    balance = 2; // mutation occurred while firstPolite was in flight
    const freshAfterMutation = collectQuota({ force: false, fresh: true });
    releaseFirst();
    const [firstRes, joinedRes, freshRes] = await Promise.all([firstPolite, joinedPolite, freshAfterMutation]);
    const readBalance = (res: Awaited<ReturnType<typeof collectQuota>>) =>
      (res.usage as { providers?: Array<{ anthropicWebCredits?: { balance?: number } }> } | undefined)?.providers?.[0]?.anthropicWebCredits?.balance;
    expect(usageCalls).toBe(2);
    expect(readBalance(firstRes)).toBe(1);
    expect(readBalance(joinedRes)).toBe(1);
    expect(readBalance(freshRes)).toBe(2);
  });

  test("extractAcknowledgedAnthropicWebCredits normalizes direct anthropicWebCredits, legacy snapshot fallback, and rejects unrecognized shapes", () => {
    const direct = extractAcknowledgedAnthropicWebCredits({
      ok: true,
      anthropicWebCredits: {
        source: "claude_web_manual",
        capturedAt: 1796959000000,
        updatedAt: 1796959001000,
        currentBalance: 12.5,
        balanceCredits: null,
        currency: "usd",
        autoReloadEnabled: true,
        nextExpiresAt: Date.UTC(2026, 8, 19),
        nextExpiresOn: "2026-09-19",
        promotionalTranches: [{ remainingAmount: 5, grantedAmount: 10, expiresAt: Date.UTC(2026, 8, 19), expiresOn: "2026-09-19" }],
        campaign: { id: "promo", granted: true, amount: 10, expiresAt: Date.UTC(2026, 8, 19), expiresOn: "2026-09-19" },
        purchases: { purchasedThisMonthAmount: 20, monthlyCapAmount: 100, resetsAt: null, maxDiscountPercent: 10 },
      },
    });
    expect(direct).toMatchObject({
      source: "claude_web_manual",
      capturedAt: 1796959000000,
      updatedAt: 1796959001000,
      currentBalance: 12.5,
      currency: "USD",
      nextExpiresOn: "2026-09-19",
    });

    const legacy = extractAcknowledgedAnthropicWebCredits({
      ok: true,
      snapshot: {
        capturedAt: 1796959000000,
        currentBalance: 7.25,
        currency: "eur",
        nextExpiresAt: Date.UTC(2026, 8, 19),
        promotionalTranches: [{ remainingAmount: 3, expiresAt: Date.UTC(2026, 8, 19) }],
      },
    }, 1796959005000);
    expect(legacy).toMatchObject({
      source: "claude_web_manual",
      capturedAt: 1796959000000,
      updatedAt: 1796959000000,
      currentBalance: 7.25,
      currency: "EUR",
      nextExpiresOn: "2026-09-19",
      promotionalTranches: [{ remainingAmount: 3, grantedAmount: null, expiresAt: Date.UTC(2026, 8, 19), expiresOn: "2026-09-19" }],
    });

    // Out-of-range expiry from an older producer degrades cleanly to null; extended-year dates keep full day.
    const outOfRange = extractAcknowledgedAnthropicWebCredits({
      ok: true,
      snapshot: { capturedAt: 1796959000000, currentBalance: 5, nextExpiresAt: 1e16 },
    });
    expect(outOfRange).toMatchObject({ currentBalance: 5, nextExpiresAt: null, nextExpiresOn: null });
    const extendedYear = extractAcknowledgedAnthropicWebCredits({
      ok: true,
      snapshot: { capturedAt: 1796959000000, currentBalance: 5, nextExpiresAt: 253402300800000 },
    });
    expect(extendedYear).toMatchObject({ nextExpiresAt: 253402300800000, nextExpiresOn: "+010000-01-01" });

    expect(extractAcknowledgedAnthropicWebCredits({ ok: true, snapshot: { balance: 2 } })).toBeNull();
  });

  test("rememberAnthropicWebCredits survives an overlapping pre-import poll and repeated timeouts with no Claude Code usage snapshot", async () => {
    process.env.QUOTA_SERVICE_ENABLED = "1";
    const mkCredits = (balance: number, updatedAt: number) => ({
      source: "claude_web_manual" as const,
      capturedAt: updatedAt,
      updatedAt,
      currentBalance: balance,
      balanceCredits: null,
      currency: "USD",
      autoReloadEnabled: false,
      nextExpiresAt: null,
      nextExpiresOn: null,
      promotionalTranches: [],
      campaign: null,
      purchases: null,
    });

    // Case 1: in-flight polite poll already got /usage (balance 1) while /resets is held;
    // import acknowledges balance 2; polite poll settles; subsequent /usage times out -> stays 2.
    let releaseResets!: () => void;
    const resetsGate = new Promise<void>((resolve) => { releaseResets = resolve; });
    let holdResets = false;
    let failAll = false;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (failAll) {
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
            anthropicWebCredits: mkCredits(1, 1000),
          }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/resets") && holdResets) {
        await resetsGate;
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    await collectQuota(); // seed lastUsageProviders with balance 1
    holdResets = true;
    const overlappingPolite = collectQuota();
    await new Promise((resolve) => setTimeout(resolve, 10));
    rememberAnthropicWebCredits(mkCredits(2, 2000));
    releaseResets();
    await overlappingPolite;

    failAll = true;
    const afterOutage = await collectQuota({ fresh: true });
    const afterOutageAnthropic = (afterOutage.usage as { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> } | undefined)
      ?.providers?.find((p) => p.provider === "anthropic");
    expect(afterOutageAnthropic?.anthropicWebCredits?.currentBalance).toBe(2);

    // Case 2: Anthropic has NO usage snapshot in lastUsageProviders, import acknowledges balance 2,
    // and TWO consecutive /usage reads time out -> balance 2 persists on both!
    resetQuotaServiceStateForTests();
    failAll = true;
    rememberAnthropicWebCredits(mkCredits(2, 2000));
    const timeout1 = await collectQuota({ fresh: true });
    const timeout2 = await collectQuota({ fresh: true });
    const bal1 = (timeout1.usage as { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> } | undefined)
      ?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance;
    const bal2 = (timeout2.usage as { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> } | undefined)
      ?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance;
    expect(bal1).toBe(2);
    expect(bal2).toBe(2);
    expect(timeout2.available).toBe(true);

    // Case 3: When live /usage stops reporting anthropic, a later outage must NOT resurrect it.
    resetQuotaServiceStateForTests();
    failAll = false;
    let omitAnthropic = false;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (failAll) {
        const err = new Error("timed out");
        err.name = "TimeoutError";
        throw err;
      }
      if (url.endsWith("/usage")) {
        return new Response(JSON.stringify({
          generatedAt: 3000,
          providers: omitAnthropic
            ? [{ provider: "codex", status: "ok", snapshot: { kind: "window", fiveHour: { usedPercent: 5, resetsAt: null }, weekly: null } }]
            : [
                { provider: "codex", status: "ok", snapshot: { kind: "window", fiveHour: { usedPercent: 5, resetsAt: null }, weekly: null } },
                { provider: "anthropic", status: "ok", snapshot: null, anthropicWebCredits: mkCredits(3, 3000) },
              ],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;

    // Seed authoritative live balance 3 with snapshot: null (no prior ack!).
    await collectQuota();
    // Delayed older ack (balance 2, updatedAt 2000) arrives during an outage; two timeouts stay at 3.
    failAll = true;
    rememberAnthropicWebCredits(mkCredits(2, 2000));
    const afterDelayed1 = await collectQuota();
    const afterDelayed2 = await collectQuota();
    const readAnthropicBal = (res: Awaited<ReturnType<typeof collectQuota>>) =>
      (res.usage as { providers?: Array<{ provider: string; anthropicWebCredits?: { currentBalance: number | null } }> } | undefined)
        ?.providers?.find((p) => p.provider === "anthropic")?.anthropicWebCredits?.currentBalance;
    expect(readAnthropicBal(afterDelayed1)).toBe(3);
    expect(readAnthropicBal(afterDelayed2)).toBe(3);

    // Producer stops reporting anthropic; subsequent outage must NOT synthesize anthropic back.
    failAll = false;
    omitAnthropic = true;
    const withoutAnthropic = await collectQuota();
    expect((withoutAnthropic.usage as { providers?: Array<{ provider: string }> })?.providers?.map((p) => p.provider)).toEqual(["codex"]);
    failAll = true;
    const outageAfterRemoval = await collectQuota();
    expect((outageAfterRemoval.usage as { providers?: Array<{ provider: string }> })?.providers?.map((p) => p.provider)).toEqual(["codex"]);

    // Case 4: Delayed legacy snapshot-only acknowledgment (captured at T=1000, received at T+100)
    // must NOT override a live /usage response with authoritative updatedAt T+50 (balance 20).
    resetQuotaServiceStateForTests();
    const legacyAck = extractAcknowledgedAnthropicWebCredits(
      { ok: true, snapshot: { capturedAt: 1000, currentBalance: 10 } },
      1100,
    )!;
    rememberAnthropicWebCredits(legacyAck);
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/usage")) {
        return new Response(JSON.stringify({
          generatedAt: 1050,
          providers: [{
            provider: "anthropic",
            status: "ok",
            snapshot: { kind: "window", fiveHour: { usedPercent: 10, resetsAt: null }, weekly: null },
            anthropicWebCredits: mkCredits(20, 1050),
          }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const liveAfterLegacy = await collectQuota();
    expect(readAnthropicBal(liveAfterLegacy)).toBe(20);

    // Case 5: Healthy producer explicitly returning anthropicWebCredits: null clears cached credits
    // while retaining the provider's quota windows.
    resetQuotaServiceStateForTests();
    let returnNullCredits = false;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/usage")) {
        return new Response(JSON.stringify({
          generatedAt: 2000,
          providers: [{
            provider: "anthropic",
            status: "ok",
            snapshot: { kind: "window", fiveHour: { usedPercent: 12, resetsAt: null }, weekly: null },
            anthropicWebCredits: returnNullCredits ? null : mkCredits(12, 1200),
          }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    expect(readAnthropicBal(await collectQuota())).toBe(12);
    returnNullCredits = true;
    const cleared = await collectQuota();
    const clearedProvider = (cleared.usage as { providers?: Array<{ provider: string; snapshot: unknown; anthropicWebCredits?: unknown }> })
      ?.providers?.find((p) => p.provider === "anthropic");
    expect(clearedProvider?.anthropicWebCredits).toBeNull();
    expect(clearedProvider?.snapshot).toBeTruthy();

    // Case 6: Cached anthropic snapshot + provisional legacy ack (capturedAt 2000, bal 20), then
    // live /usage with snapshot: null + authoritative bal 15 @ 1500 -> returns 15 (not 20).
    resetQuotaServiceStateForTests();
    let nullSnapshotPhase = false;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/usage")) {
        return new Response(JSON.stringify({
          generatedAt: 1500,
          providers: [{
            provider: "anthropic",
            status: "ok",
            snapshot: nullSnapshotPhase ? null : { kind: "window", fiveHour: { usedPercent: 10, resetsAt: null }, weekly: null },
            anthropicWebCredits: nullSnapshotPhase ? mkCredits(15, 1500) : mkCredits(10, 1000),
          }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    await collectQuota(); // seed lastUsageProviders with snapshot + bal 10 @ 1000
    rememberAnthropicWebCredits(extractAcknowledgedAnthropicWebCredits({ ok: true, snapshot: { capturedAt: 2000, currentBalance: 20 } }, 2000)!);
    nullSnapshotPhase = true;
    expect(readAnthropicBal(await collectQuota())).toBe(15);

    // Case 7: Same-ms legacy import (capturedAt 1000, bal 20) after pre-import live (updatedAt 1000, bal 10)
    // survives a follow-up /usage timeout; and an overlapping pre-import poll does not transiently revert
    // a newer provisional ack.
    resetQuotaServiceStateForTests();
    let timeoutPhase = false;
    let releaseSlowResets!: () => void;
    const slowResetsGate = new Promise<void>((resolve) => { releaseSlowResets = resolve; });
    let holdSlowResets = false;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (timeoutPhase) {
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
            anthropicWebCredits: mkCredits(10, 1000),
          }],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/resets") && holdSlowResets) await slowResetsGate;
      return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    await collectQuota(); // bal 10 @ 1000
    rememberAnthropicWebCredits(extractAcknowledgedAnthropicWebCredits({ ok: true, snapshot: { capturedAt: 1000, currentBalance: 20 } }, 1000)!);
    timeoutPhase = true;
    expect(readAnthropicBal(await collectQuota({ fresh: true }))).toBe(20);

    // Overlapping pre-import poll returning bal 10 @ 1000 while provisional bal 25 @ 2000 arrives mid-flight.
    resetQuotaServiceStateForTests();
    timeoutPhase = false;
    holdSlowResets = true;
    const inFlight = collectQuota();
    await new Promise((resolve) => setTimeout(resolve, 10));
    rememberAnthropicWebCredits(extractAcknowledgedAnthropicWebCredits({ ok: true, snapshot: { capturedAt: 2000, currentBalance: 25 } }, 2000)!);
    releaseSlowResets();
    expect(readAnthropicBal(await inFlight)).toBe(25);
  });
});
