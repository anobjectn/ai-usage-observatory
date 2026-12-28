import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { getSnapshot, refresh, refreshQuotas, syncLatestAntigravityEffort } from "./collector";
import { comparisonPricingKey } from "../src/token-types";
import { buildInsights, resolveScope } from "./insights";
import { buildExploration, explorationEvidence, resolveExplorationScope } from "./exploration";
import { currentAnthropicCreditsSeq, dailyHeadroomQuotaSeries, extractAcknowledgedAnthropicWebCredits, importAnthropicWebCredits } from "./quota";
import { getSessionDetail } from "./session-detail";
import { getSessionQuotaContext } from "./session-quota-context";
import { collectAllowanceComparisonReport } from "./quota-comparisons";
import { ExternalOpenError, openSessionExternalTarget } from "./external-open";
import { buildEffortAggregate, buildEffortComboBoard, buildEffortComboDays, buildEffortSessionDigest, buildEffortStatus, buildSessionEffortCombos, buildSessionEffortSummary, clearEffortMemo, effortEtag, memoizedBody, resolveEffortGroup, resolveEffortScope, scopeKey } from "./effort-api";
import { scheduleEffortIndexing } from "./effort-index";
import { deleteEffortDerived, setEffortEnabled } from "./effort-store";
import { requestHostAllowed, requestOriginAllowed } from "./request-host";
import { createRule, dbPath, deleteRule, getAnnotationVersion, getSettings, listAdvice, listRules, migrationState, resolveSessionId, setAnnotationText, setSettings, setVerdict, updateAdviceState, updateRule } from "./store";
import { serverPort } from "./server-port";
import { secureHandler } from "./security-headers";
import { benchmarkStatus } from "./benchmark-status";
import { createServiceRoutes } from "./service-routes";
import { createUpdateRoutes } from "./update/routes";

import { annotationBody, effortSettingsBody, externalOpenBody, objectBody, pageNumber, quotaContextsBody, readBody, RequestInputError, ruleBody, settingsBody, snoozeBody, verdictBody } from "./request-body";

type Services = { getSnapshot: typeof getSnapshot; refresh: typeof refresh; refreshQuotas: typeof refreshQuotas };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
const slimQuotas = <T extends { history?: { series?: Parameters<typeof dailyHeadroomQuotaSeries>[0] } }>(quotas: T, timeZone: string): T => {
  if (!quotas.history?.series) return quotas;
  const { series, ...history } = quotas.history;
  return { ...quotas, history: { ...history, series: dailyHeadroomQuotaSeries(series, timeZone) } };
};
const snapshotQuotaRevision = (value: unknown) =>
  value && typeof value === "object" && "quotaRevision" in value && typeof (value as { quotaRevision?: unknown }).quotaRevision === "number"
    ? (value as { quotaRevision: number }).quotaRevision
    : 0;
// A corrected rate or a newly unpriced model can invalidate a split independently of collection time.
// Dashboard consumers also display the source and fetch timestamp.
const dashboardPricingKey = (snapshot: Awaited<ReturnType<typeof getSnapshot>>) =>
  JSON.stringify([snapshot.rateCard, snapshot.unpricedModels]);
const dashboardEtagFor = (value: Awaited<ReturnType<typeof getSnapshot>>) =>
  // Annotation edits, quota-only refreshes (including same-ms commits), and refresh failures can
  // change the body without changing snapshot.collectedAt. Derive the revision from the snapshot
  // itself so an overlapping commit cannot attach the next revision's ETag to an older body.
  effortEtag(["dashboard", value.collectedAt, dashboardPricingKey(value), value.quotas?.collectedAt ?? "", snapshotQuotaRevision(value), getAnnotationVersion(), JSON.stringify(value.refresh)]);
const dashboard = (request: Request, value: Awaited<ReturnType<typeof getSnapshot>>) => {
  const etag = dashboardEtagFor(value);
  const headers = { "Cache-Control": "private, no-cache", ETag: etag };
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  // The full quota series stays server-side for insights; the browser gets a day-grained
  // weekly and five-hour down-sample for the headroom overlay — the raw series is by far
  // the largest part of the payload.
  return Response.json({ ...value, quotas: slimQuotas(value.quotas, value.timeZone) }, { headers });
};

const effortHeaders = (etag: string) => ({ "Cache-Control": "private, no-cache", ETag: etag });

/** Effort responses are conditional on both the snapshot and the private index version, so a
 * background backfill invalidates them without `/api/dashboard` gaining an effort field. */
function conditional(request: Request, etag: string, build: () => unknown) {
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: effortHeaders(etag) });
  return Response.json(build(), { headers: effortHeaders(etag) });
}

function conditionalBody(request: Request, etag: string, build: () => string) {
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: effortHeaders(etag) });
  return new Response(build(), { headers: { ...effortHeaders(etag), "Content-Type": "application/json" } });
}

/** A session id from the URL path. Malformed percent-encoding is a client error, not a 500. */
function sessionIdParam(encoded: string) {
  try {
    return decodeURIComponent(encoded);
  } catch {
    throw new RequestInputError("Malformed session id");
  }
}

function errorResponse(error: unknown, status = 500) {
  return json({ error: error instanceof Error ? error.message : String(error) }, status);
}

function isWithin(directory: string, target: string) {
  const path = relative(directory, target);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

async function api(request: Request, url: URL, services: Services) {
  const path = url.pathname;
  // Answered before any snapshot work: it touches only the benchmark pages, never usage data.
  if (request.method === "GET" && path === "/api/benchmarks/status") return json(await benchmarkStatus());
  if (request.method === "GET" && path === "/api/dashboard") {
    const allowCached = url.searchParams.get("cached") === "1";
    const snapshot = await services.getSnapshot(allowCached ? { allowCached: true } : undefined);
    return dashboard(request, snapshot);
  }
  if (request.method === "GET" && path === "/api/insights") {
    const snapshot = await services.getSnapshot({ allowCachedDuringRefresh: true });
    const scope = resolveScope(url.searchParams);
    const status = buildEffortStatus();
    const key = effortEtag(["/api/insights", snapshot.collectedAt, comparisonPricingKey(snapshot.rateCard, snapshot.unpricedModels), snapshot.quotas?.collectedAt ?? "", snapshotQuotaRevision(snapshot), status.indexVersion, status.phase, status.quality, JSON.stringify(scope)]);
    if (request.headers.get("if-none-match") === key) return new Response(null, { status: 304, headers: { "Cache-Control": "private, no-cache", ETag: key } });
    return Response.json(buildInsights(snapshot as unknown as import("../src/types").DashboardData, scope), { headers: { "Cache-Control": "private, no-cache", ETag: key } });
  }
  if (request.method === "GET" && path === "/api/exploration") {
    const snapshot = await services.getSnapshot({ allowCachedDuringRefresh: true });
    const scope = resolveExplorationScope(url.searchParams);
    const status = buildEffortStatus();
    const etag = effortEtag([path, snapshot.collectedAt, comparisonPricingKey(snapshot.rateCard, snapshot.unpricedModels), status.indexVersion, status.phase, JSON.stringify(scope)]);
    return conditionalBody(request, etag, () => memoizedBody(etag, () =>
      buildExploration(snapshot as unknown as import("../src/types").DashboardData, scope, explorationEvidence(status.phase, snapshot.timeZone || undefined))));
  }
  if (request.method === "GET" && path === "/api/effort/status") {
    const status = buildEffortStatus();
    return conditional(request, effortEtag(["status", status.indexVersion, status.phase, status.quality, status.progress?.pendingBytes ?? -1, status.progress?.indexedBytes ?? -1]), () => status);
  }
  if (request.method === "PUT" && path === "/api/effort/settings") {
    const input = await readBody(request, effortSettingsBody);
    setEffortEnabled(input.enabled);
    clearEffortMemo();
    // The backlog is a join of the path catalog against parser state, and the catalog is only
    // populated by a successful collection. Without this, enabling before the first refresh finds
    // nothing to do and reports "ready" with zero indexed sessions. This awaits the snapshot,
    // never the transcript parsing it schedules.
    if (input.enabled) {
      await services.getSnapshot();
      // Antigravity's rows come from the collection itself, not from the transcript backlog.
      try { syncLatestAntigravityEffort(); } catch { /* the next collection retries */ }
      scheduleEffortIndexing();
    }
    return json(buildEffortStatus());
  }
  if (request.method === "DELETE" && path === "/api/effort/derived") {
    deleteEffortDerived();
    clearEffortMemo();
    return json(buildEffortStatus());
  }
  if (request.method === "GET" && (path === "/api/effort" || path === "/api/effort/sessions" || path === "/api/effort/combo-days" || path === "/api/effort/combos")) {
    const snapshot = await services.getSnapshot();
    const scope = resolveEffortScope(url.searchParams);
    const group = resolveEffortGroup(url.searchParams.get("group"));
    const status = buildEffortStatus();
    const kind = path === "/api/effort/sessions"
      ? "digest"
      : path === "/api/effort/combo-days"
        ? "combo-days"
        : path === "/api/effort/combos"
          ? "combos"
          : group;
    // The scoreboard reports verdicts, which change neither `collectedAt` nor the index version.
    // Without the annotation revision a new rating would sit behind a 304 and a memoized body.
    const etag = effortEtag([path, snapshot.collectedAt, status.indexVersion, kind, scopeKey(scope), kind === "combos" ? getAnnotationVersion() : 0]);
    const data = snapshot as unknown as import("../src/types").DashboardData;
    return conditionalBody(request, etag, () => memoizedBody(etag, () =>
      kind === "digest"
        ? buildEffortSessionDigest(data, scope)
        : kind === "combo-days"
          ? buildEffortComboDays(data, scope)
          : kind === "combos"
            ? buildEffortComboBoard(data, scope)
            : buildEffortAggregate(data, scope, group)));
  }
  if (request.method === "GET" && path === "/api/advice") return json(listAdvice(url.searchParams.get("state") ?? "active"));
  if (request.method === "GET" && path === "/api/advice/log") return json(listAdvice());
  const adviceMatch = path.match(/^\/api\/advice\/(\d+)\/(dismiss|snooze|feedback)$/);
  if (adviceMatch && request.method === "POST") {
    const action = adviceMatch[2];
    const input = await readBody(request, action === "snooze" ? snoozeBody : objectBody);
    const until = action === "snooze" && input.snoozedUntil ? String(input.snoozedUntil) : null;
    if (action === "snooze" && !until) return errorResponse("snoozedUntil is required", 400);
    const advice = updateAdviceState(Number(adviceMatch[1]), action === "snooze" ? "snoozed" : "dismissed", until);
    return advice ? json(advice) : errorResponse("Advice not found", 404);
  }
  if (request.method === "POST" && path === "/api/refresh") {
    const forceQuotas = url.searchParams.get("forceQuotas") !== "0";
    const reuseCachedQuotas = url.searchParams.get("skipQuotas") === "1";
    await services.refresh({ forceQuotas, reuseCachedQuotas });
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }
  if (request.method === "POST" && path === "/api/quotas/refresh") {
    await services.refreshQuotas();
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }
  if (request.method === "POST" && path === "/api/quotas/anthropic-web-import") {
    const payload = await readBody(request, objectBody);
    const acknowledgedAtSeq = currentAnthropicCreditsSeq();
    let result: Awaited<ReturnType<typeof importAnthropicWebCredits>>;
    try { result = await importAnthropicWebCredits(payload); }
    catch (error) { return errorResponse(error, 502); }
    // Forward the producer's rejection verbatim; a failed import must leave the
    // prior imported observation (and the whole dashboard) untouched.
    if (result.status < 200 || result.status >= 300) return json(result.data ?? { error: "Import rejected" }, result.status);
    // Commit a fresh polite quota read directly without coupling to a full analytics build,
    // so imported balances publish even on cold start or during an analytics outage. Pass the
    // producer-acknowledged credit snapshot so even a follow-up GET /usage timeout publishes
    // the accepted balance immediately.
    const acknowledgedAnthropicWebCredits = extractAcknowledgedAnthropicWebCredits(result.data);
    const quotas = await services.refreshQuotas({
      force: false,
      fresh: true,
      ...(acknowledgedAnthropicWebCredits ? { acknowledgedAnthropicWebCredits, acknowledgedAtSeq } : {}),
    });
    return json({ ok: true, import: result.data, quotas });
  }
  if (request.method === "GET" && path === "/api/rules") return json(listRules());
  if (request.method === "POST" && path === "/api/rules") {
    return json(createRule(await readBody(request, ruleBody)), 201);
  }
  const ruleMatch = path.match(/^\/api\/rules\/(\d+)$/);
  if (ruleMatch && request.method === "PUT") {
    const rule = updateRule(Number(ruleMatch[1]), await readBody(request, ruleBody));
    return rule ? json(rule) : errorResponse("Rule not found", 404);
  }
  if (ruleMatch && request.method === "DELETE") { deleteRule(Number(ruleMatch[1])); return new Response(null, { status: 204 }); }
  const annotationMatch = path.match(/^\/api\/sessions\/([^/]+)\/annotations$/);
  if (annotationMatch && request.method === "PUT") {
    const input = await readBody(request, annotationBody);
    const annotation = setAnnotationText(sessionIdParam(annotationMatch[1]), input);
    return json({ ok: true, annotation });
  }
  const verdictMatch = path.match(/^\/api\/sessions\/([^/]+)\/verdict$/);
  if (verdictMatch && request.method === "PUT") {
    const input = await readBody(request, verdictBody);
    return json({ ok: true, annotation: setVerdict(sessionIdParam(verdictMatch[1]), input.verdict) });
  }
  const externalOpenMatch = path.match(/^\/api\/sessions\/([^/]+)\/external-open$/);
  if (externalOpenMatch && request.method === "POST") {
    const input = await readBody(request, externalOpenBody);
    const sessionId = sessionIdParam(externalOpenMatch[1]);
    try {
      if (input.target === "transcript")
        return json(await openSessionExternalTarget(sessionId, input.action, { kind: "transcript" }));
      return json(await openSessionExternalTarget(sessionId, input.action, { kind: "file", path: input.path }));
    } catch (error) {
      return error instanceof ExternalOpenError
        ? errorResponse(error, error.status)
        : errorResponse(error);
    }
  }
  const detailMatch = path.match(/^\/api\/sessions\/([^/]+)\/detail$/);
  if (detailMatch && request.method === "GET") {
    const sessionId = resolveSessionId(sessionIdParam(detailMatch[1]));
    const [detail, snapshot] = await Promise.all([getSessionDetail(sessionId), services.getSnapshot()]);
    const quotaContext = await getSessionQuotaContext(sessionId);
    return json({
      ...detail,
      effort: buildSessionEffortSummary(snapshot as unknown as import("../src/types").DashboardData, sessionId),
      effortCombos: buildSessionEffortCombos(sessionId),
      quotaContext,
    });
  }
  if (path === "/api/session-quota-contexts" && request.method === "POST") {
    const input = await readBody(request, quotaContextsBody);
    const sessionIds = [...new Set(input.sessionIds)];
    const entries = await Promise.all(
      sessionIds.map(async (sessionId) => [sessionId, await getSessionQuotaContext(resolveSessionId(sessionId))] as const),
    );
    return json({ items: Object.fromEntries(entries) });
  }
  if (path === "/api/settings" && request.method === "GET") return json(getSettings());
  if (path === "/api/settings" && request.method === "PUT") { setSettings(await readBody(request, settingsBody)); return json(getSettings()); }

  const snapshot = await services.getSnapshot();
  if (request.method === "GET" && path === "/api/overview") return json({ totals: snapshot.totals, blocks: snapshot.blocks, quotas: snapshot.quotas, sources: snapshot.sources, collectedAt: snapshot.collectedAt, timeZone: snapshot.timeZone });
  if (request.method === "GET" && path === "/api/usage") return json({ daily: snapshot.daily, weekly: snapshot.weekly, monthly: snapshot.monthly });
  if (request.method === "GET" && path === "/api/sessions") {
    const page = pageNumber(url.searchParams.get("page"), 1);
    const limit = pageNumber(url.searchParams.get("limit"), 25, 100);
    return json({ items: snapshot.sessions.slice((page - 1) * limit, page * limit), total: snapshot.sessions.length, page, limit });
  }
  if (request.method === "GET" && path === "/api/quota-comparisons") {
    return json(await collectAllowanceComparisonReport(snapshot.sessions as import("../src/types").Session[], snapshot.unpricedModels ?? []));
  }
  if (request.method === "GET" && path === "/api/projects") return json(snapshot.projects);
  if (request.method === "GET" && path === "/api/models") return json(snapshot.models);
  if (request.method === "GET" && path === "/api/blocks") return json(snapshot.blocks);
  if (request.method === "GET" && path === "/api/quotas") return json(snapshot.quotas);
  if (request.method === "GET" && path === "/api/sources") return json(snapshot.sources);
  if (request.method === "GET" && path === "/api/themes") return json([{ id: "observatory", name: "Observatory", active: true }]);
  return errorResponse("Not found", 404);
}

type UpdateRoutes = ReturnType<typeof createUpdateRoutes>;
const defaultUpdateRoutes = () => createUpdateRoutes({ port: serverPort, dbPath, schemaAhead: () => migrationState.schemaAhead });

export function createRequestHandler(services: Services = { getSnapshot, refresh, refreshQuotas }, updateRoutes: UpdateRoutes = defaultUpdateRoutes(), serviceRoutes = createServiceRoutes({ port: serverPort })) {
  return secureHandler(async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    try {
      if (!requestHostAllowed(request.headers.get("host"))) return errorResponse("Forbidden host", 403);
      // Update routes apply their own, stricter origin rule and never wait for a snapshot.
      if (url.pathname.startsWith("/api/update/")) return await updateRoutes(request, url);
      if (url.pathname === "/api/service") return await serviceRoutes(request);
      if (url.pathname.startsWith("/api/")) {
        if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && !requestOriginAllowed(request.headers)) {
          return errorResponse("Write requests must come from an allowed app origin", 403);
        }
        return await api(request, url, services);
      }
      const dist = resolve(process.cwd(), "dist");
      if (existsSync(dist)) {
        const requested = resolve(dist, `.${url.pathname === "/" ? "/index.html" : url.pathname}`);
        const file = Bun.file(isWithin(dist, requested) && existsSync(requested) ? requested : resolve(dist, "index.html"));
        return new Response(file);
      }
      return new Response("AI Usage Observatory API is running. Start Vite with `bun run dev:client`.", { status: 200 });
    } catch (error) { return errorResponse(error, error instanceof RequestInputError ? error.status : 500); }
  });
}
