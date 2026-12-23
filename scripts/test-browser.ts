import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createSocketServer } from "node:net";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { securityHeaders } from "../server/security-headers";
import { antigravitySessionFixture, dashboardFixture, fixtureDays, quickQuotaFixture } from "../tests/fixtures/dashboard";

// Set every local source before the server modules resolve their database paths.
const directory = mkdtempSync(join(tmpdir(), "aiuo-browser-tests-"));
process.env.USAGE_OBSERVATORY_DB = join(directory, "data.db");
process.env.QUOTA_DB_PATH = join(directory, "missing-quota.db");
process.env.WARP_DB_PATH = join(directory, "missing-warp.db");
process.env.ANTIGRAVITY_DATA_DIRS = join(directory, "missing-antigravity");
process.env.QUOTA_SERVICE_URL = "http://127.0.0.1:1";
process.env.QUOTA_SERVICE_ENABLED = "0";
process.env.USAGE_OBSERVATORY_OFFLINE_PRICING = "1";
const { createRequestHandler } = await import("../server/app");
const { db, getAnnotation, getSettings, listRules } = await import("../server/store");
const { requestOriginAllowed } = await import("../server/request-host");
const snapshot = dashboardFixture();
const { setEffortEnabled } = await import("../server/effort-store");
const { calculateSessionQuotaContext } = await import("../server/session-quota-context");

// Use the real insights and annotation routes against the isolated index.
let comparisonSeeded = false;
function seedTranscript(sessionId: string, cwd: string) {
  const file = join(directory, sessionId + ".jsonl");
  writeFileSync(file, [
    { type: "user", message: { role: "user", content: `Check the date filter for ${sessionId}.` } },
    { type: "assistant", message: { role: "assistant", content: `The range check passed for ${sessionId}.` } },
  ].map(row => JSON.stringify(row)).join("\n"));
  db.query("INSERT INTO session_paths (session_id, agent, native_session_key, source_file, cwd, source_mtime, source_size) VALUES (?, 'claude', ?, ?, ?, 1, 1)")
    .run(sessionId, sessionId, file, cwd);
}

function seedComparison() {
  setEffortEnabled(true);
  if (comparisonSeeded) return;
  comparisonSeeded = true;
  snapshot.quotas = quickQuotaFixture();
  const model = "claude-example";
  const days = fixtureDays(6).slice(0, 3);
  const cwd = "/fixture/comparison";
  snapshot.collectedAt = new Date().toISOString();
  for (let i = 0; i < 10; i++) {
    const sessionId = `comparison-${i}`;
    const day = days[i % 3];
    const inputTokens = i < 4 ? 75_000 : 25_000;
    const buckets = { inputTokens, outputTokens: 1000, cacheReadTokens: 200_000, cacheCreationTokens: 0 };
    const totalTokens = inputTokens + 201_000;
    snapshot.sessions.push({
      ...snapshot.sessions[0], ...buckets, agent: "claude", cwd, sessionId, period: sessionId,
      metadata: { lastActivity: `${day}T12:00:00Z` }, totalTokens, totalCost: 0,
      modelsUsed: [model], modelBreakdowns: [{ modelName: model, ...buckets, cost: 0 }],
    });
    seedTranscript(sessionId, cwd);
    db.query("INSERT INTO session_effort_state (session_id, parser_version, source_size, source_mtime, last_offset, resume_hash, coverage_state, last_indexed_at) VALUES (?, 1, 1, 1, 1, 'x', 'partial', 'now')")
      .run(sessionId);
    db.query(`INSERT INTO session_effort_usage (session_id, occurred_on, model, effort, observations, total_tokens, input_tokens, cache_read_tokens, output_tokens)
      VALUES (?, ?, ?, 'high', ?, ?, ?, 200000, 1000)`).run(sessionId, day, model, i < 4 ? 12 : 2, totalTokens, inputTokens);
  }
  // Two pages of individual findings outside the comparison group.
  for (let i = 0; i < 13; i++) {
    const sessionId = `review-${i}`;
    seedTranscript(sessionId, "/fixture/review");
    const buckets = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, cacheCreationTokens: 60_000 };
    snapshot.sessions.push({
      ...snapshot.sessions[0], ...buckets, sessionId, period: sessionId, agent: "claude", cwd: "/fixture/review",
      totalTokens: 60_000, totalCost: 0, modelsUsed: [model], modelBreakdowns: [{ ...buckets, modelName: model, cost: 0 }],
    });
  }
}

function quotaFixture(sessionId: string) {
  const session = snapshot.sessions.find(row => row.sessionId === sessionId);
  if (!session || session.inputTokens !== 75_000) return null;
  const endAt = Date.parse(session.metadata!.lastActivity!);
  const startAt = endAt - 600_000;
  return calculateSessionQuotaContext({
    sessionId, provider: "anthropic", basis: "bracketed_account_delta",
    episodes: [{ startAt, endAt }], earliestObservationAt: startAt, sourceState: "connected",
    otherSessions: [
      { sessionId: "comparison-6", provider: "anthropic", episodes: [{ startAt, endAt: startAt + 60_000 }] },
      { sessionId: "comparison-9", provider: "anthropic", episodes: [{ startAt: endAt - 60_000, endAt }] },
    ],
    points: [startAt, endAt].map((observedAt, i) => ({
      id: "fiveHour", kind: "window", cycleId: "reset:fixture", unit: "percentage_points",
      observedAt, usedPercent: 10 + 2 * i, usedUnits: null, limitUnits: null,
    })),
  });
}

// Two cold-cache findings in the same model family. Only the second has
// writes from another vendor. Keep Gemini dominant in both sessions.
function cacheGuideSessions() {
  return Array.from({ length: 5 }, (_, i) => {
    const row = antigravitySessionFixture(snapshot.collectedAt);
    const sessionId = `cache-guide-${i}`;
    const writes = i < 2 ? 60_000 : 0;
    const gemini = { ...row.modelBreakdowns[0], inputTokens: 80_000, cacheCreationTokens: i === 1 ? 0 : writes };
    const modelBreakdowns = [gemini];
    if (i === 1) {
      modelBreakdowns.push({ modelName: "other", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: writes, cost: 0 });
    }
    return {
      ...row, sessionId, period: sessionId, inputTokens: gemini.inputTokens, cacheCreationTokens: writes,
      totalTokens: gemini.inputTokens + row.outputTokens + row.cacheReadTokens + writes,
      modelBreakdowns, modelsUsed: modelBreakdowns.map(model => model.modelName),
    };
  });
}

let sessions = snapshot.sessions;
let offline = false;
const read = async () => ({
  ...snapshot, rules: listRules(), settings: getSettings(),
  sessions: sessions.map((session) => ({ ...session, annotation: getAnnotation(session.sessionId) })),
}) as unknown as Awaited<ReturnType<typeof import("../server/collector").getSnapshot>>;
const { createUpdateRoutes } = await import("../server/update/routes");
// Update routes never touch this checkout: no fetch, and check timestamps stay in the temp directory.
const updateRoutes = createUpdateRoutes({
  port: 0, stateDir: directory, managed: false, mode: "unmanaged",
  inspect: async () => { throw new Error("Browser fixtures do not run Git checks"); },
});
const readQuotas = async () => snapshot.quotas as unknown as Awaited<ReturnType<typeof import("../server/quota").collectQuota>>;
const { createServiceRoutes } = await import("../server/service-routes");
// Never asks the real service manager of this computer.
const serviceRoutes = createServiceRoutes({ port: 0, launcherPid: null, manager: () => null });
const handler = createRequestHandler({ getSnapshot: read, refresh: read, refreshQuotas: readQuotas }, updateRoutes, serviceRoutes);
type Result = { passed: string[]; failed: string[] };
let finish!: (value: Result) => void;
const completed = new Promise<Result>((resolve) => { finish = resolve; });
const api = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/__browser-test/")) {
      if (path === "/__browser-test/ready" && request.method === "GET") return Response.json({ isolatedFixture: true });
      if (request.method !== "POST" || !requestOriginAllowed(request.headers)) return new Response(null, { status: 403 });
      if (path === "/__browser-test/state") {
        const { state } = await request.json() as { state: string };
        if (state === "efficiency") seedComparison();
        const nextSessions = state === "cache-guides" ? cacheGuideSessions() : snapshot.sessions;
        if (sessions !== nextSessions) snapshot.collectedAt = new Date().toISOString();
        sessions = nextSessions;
        offline = state === "offline";
        snapshot.refresh = { inProgress: false, stale: state === "stale", lastError: state === "stale" ? "Fixture collection failed" : null };
        return Response.json({ ok: true });
      }
      if (path === "/__browser-test/result") {
        const result = await request.json() as Result;
        // Let the result response reach the browser before stopping the fixture listener.
        setTimeout(() => finish(result), 100);
        return Response.json({ ok: true });
      }
      return new Response(null, { status: 404 });
    }
    if (offline && (path === "/api/dashboard" || path === "/api/refresh" || path === "/api/quotas/refresh")) {
      return Response.json({ error: "Fixture server unavailable" }, { status: 503 });
    }
    if (path === "/api/session-quota-contexts" && request.method === "POST" && comparisonSeeded) {
      const { sessionIds } = await request.json() as { sessionIds: string[] };
      return Response.json({ items: Object.fromEntries(sessionIds.map(id => [id, quotaFixture(id)])) });
    }
    return handler(request);
  },
});
const reservation = createSocketServer();
await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
const testPort = (reservation.address() as import("node:net").AddressInfo).port;
await new Promise<void>((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));
const vite = await createServer({
  configFile: false, cacheDir: join(directory, "vite-cache"), plugins: [react()],
  // A test run uses a fixed checkout. Temporary file cleanup must not reload its page.
  server: { watch: null, hmr: false, host: "127.0.0.1", port: testPort, strictPort: true, headers: securityHeaders({ development: true }), proxy: {
    "/api": { target: `http://127.0.0.1:${api.port}`, changeOrigin: true },
    "/__browser-test": { target: `http://127.0.0.1:${api.port}`, changeOrigin: true },
  } },
});
const cleanup = async () => {
  api.stop(true);
  // Bun can retain Vite shutdown work after all browser checks have finished.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([vite.close(), new Promise<void>((resolve) => { timer = setTimeout(resolve, 1500); })]);
  } finally { clearTimeout(timer); }
  db.close();
  rmSync(directory, { recursive: true, force: true });
};
process.once("SIGINT", () => finish({ passed: [], failed: ["Interrupted"] }));
process.once("SIGTERM", () => finish({ passed: [], failed: ["Interrupted"] }));
try {
  await vite.listen();
  console.log(`Open ${vite.resolvedUrls!.local[0]}browser-tests.html to run browser regressions against temporary data.`);
  const result = await completed;
  for (const name of result.passed) console.log(`PASS ${name}`);
  for (const error of result.failed) console.error(`FAIL ${error}`);
  console.log(`${result.passed.length} browser checks passed; ${result.failed.length} failed.`);
  process.exitCode = result.failed.length ? 1 : 0;
} finally { await cleanup(); }
// Terminate only this fixture process after its listeners and temporary data are cleaned up.
process.exit(process.exitCode ?? 0);
