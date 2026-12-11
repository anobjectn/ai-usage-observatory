import { startTransition, useCallback, useEffect, useRef, useState } from "react";
import type { DashboardData } from "../types";
import { shareStructure } from "../app/analytics";

const REFRESH_TIMEOUT_MS = 65_000;
/** Covers waiting behind an in-flight 4 s polite poll plus one 14 s forced POST /refresh. */
const QUOTA_REFRESH_TIMEOUT_MS = 25_000;

export type RefreshPhase = "idle" | "quotas" | "analytics" | "loading";
export type LoadOptions = { queueIfBusy?: boolean; forceQuotas?: boolean; allowCached?: boolean };

function fetchSignal(timeoutMs: number): AbortSignal | undefined {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
}

function formatRefreshError(reason: unknown, fallback = "Request failed"): string {
  if (reason instanceof Error) {
    if (reason.name === "TimeoutError" || reason.name === "AbortError") {
      return "Refresh timed out waiting for the local server";
    }
    return reason.message || fallback;
  }
  return String(reason || fallback);
}

export function useDashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshPhase, setRefreshPhase] = useState<RefreshPhase>("loading");
  // Wall-clock time of the last response the server answered, `304` included.
  const [lastSuccessAt, setLastSuccessAt] = useState<number | null>(null);
  const dashboardEtag = useRef<string | null>(null);
  const latest = useRef<DashboardData | null>(null);
  // Dashboard reads are numbered as they are sent, after any refresh POST, so a refresh that spent
  // its time collecting still counts as newer than a poll sent meanwhile. Only the newest read that
  // has finished is applied: an older read finishing later changes neither the data, the ETag nor
  // the connection banner.
  const readsStarted = useRef(0);
  const newestFinished = useRef(0);
  const finish = (read: number) => {
    if (read < newestFinished.current) return false;
    newestFinished.current = read;
    return true;
  };
  const manualRefreshInFlight = useRef(false);
  const queuedMutationRefresh = useRef<LoadOptions | null>(null);
  const manualRefreshToken = useRef(0);
  // Tracks whether the most recent full POST /api/refresh failed so a late quick-phase quota
  // GET can update quotas without silently clearing the analytics failure banner.
  const pendingFullRefreshFailure = useRef(false);
  // Foreground loads can overlap; the spinner stays up until the last one ends.
  const foregroundLoads = useRef(0);

  const readDashboard = useCallback(async (
    read: number,
    options: { allowCached?: boolean; preserveFullRefreshFailure?: boolean } = {},
  ) => {
    const url = options.allowCached ? "/api/dashboard?cached=1" : "/api/dashboard";
    const response = await fetch(url, {
      headers: dashboardEtag.current ? { "If-None-Match": dashboardEtag.current } : undefined,
      signal: fetchSignal(REFRESH_TIMEOUT_MS),
    });
    if (response.status === 304) {
      setLastSuccessAt(Date.now());
      if (finish(read) && !(options.preserveFullRefreshFailure && pendingFullRefreshFailure.current)) {
        pendingFullRefreshFailure.current = false;
        setError(null);
      }
      return;
    }
    if (!response.ok) throw new Error(`Server returned ${response.status}`);
    const body = (await response.json()) as DashboardData;
    if (!finish(read)) return;
    const analyticsAdvanced = latest.current !== null && body.collectedAt !== latest.current.collectedAt;
    const shouldClearError =
      !options.preserveFullRefreshFailure || !pendingFullRefreshFailure.current || analyticsAdvanced;
    if (shouldClearError) pendingFullRefreshFailure.current = false;
    dashboardEtag.current = response.headers.get("ETag");
    const next = shareStructure(latest.current, body);
    latest.current = next;
    // Committing in a transition lets React time-slice the tree-wide re-render instead of
    // blocking the main thread for the whole update.
    startTransition(() => {
      setData(next);
      if (shouldClearError) setError(null);
      setLastSuccessAt(Date.now());
    });
  }, []);

  const load = useCallback(async (refresh = false, background = false, options: LoadOptions = {}) => {
    const forceQuotas = options.forceQuotas !== false;
    if (refresh && manualRefreshInFlight.current) {
      // Mutation saves (e.g. path rules) arriving mid-refresh must still trigger one
      // follow-up collection once the active refresh ends; repeated Refresh clicks coalesce.
      if (options.queueIfBusy) {
        queuedMutationRefresh.current = {
          forceQuotas: Boolean(queuedMutationRefresh.current?.forceQuotas || forceQuotas),
        };
      }
      return;
    }
    // Background polls stay silent: no spinner, and none of the app-wide
    // re-renders that toggling `loading` would force on every tick.
    // A standing error is cleared only by a response, so the connection banner stays up
    // through a retry instead of flickering away and back.
    let runToken = 0;
    if (refresh) {
      manualRefreshInFlight.current = true;
      runToken = ++manualRefreshToken.current;
    }
    if (!background) {
      foregroundLoads.current += 1;
      setLoading(true);
      setRefreshPhase(refresh ? (latest.current && forceQuotas ? "quotas" : "loading") : "loading");
    }
    let read = 0;
    try {
      if (refresh) {
        const warmTwoPhase = Boolean(latest.current && forceQuotas);
        // When a snapshot is already on screen and quotas should be forced, run the fast
        // quota-only refresh independently from analytics (`skipQuotas=1`) so neither phase
        // blocks the other: quota dials update as soon as quotas commit, and the Refresh
        // button re-enables as soon as local analytics finish.
        if (warmTwoPhase) {
          void fetch("/api/quotas/refresh", {
            method: "POST",
            signal: fetchSignal(QUOTA_REFRESH_TIMEOUT_MS),
          })
            .then(async (res) => {
              if (manualRefreshToken.current === runToken) {
                setRefreshPhase((phase) => (phase === "quotas" ? "analytics" : phase));
              }
              if (res.ok) {
                await readDashboard(++readsStarted.current, {
                  allowCached: true,
                  preserveFullRefreshFailure: true,
                }).catch(() => undefined);
              }
            })
            .catch(() => {
              if (manualRefreshToken.current === runToken) {
                setRefreshPhase((phase) => (phase === "quotas" ? "analytics" : phase));
              }
            });
        }
        const refreshUrl = warmTwoPhase
          ? "/api/refresh?skipQuotas=1"
          : !forceQuotas
            ? "/api/refresh?forceQuotas=0"
            : "/api/refresh";
        const refreshed = await fetch(refreshUrl, {
          method: "POST",
          signal: fetchSignal(REFRESH_TIMEOUT_MS),
        });
        if (!refreshed.ok) throw new Error(`Server returned ${refreshed.status}`);
        pendingFullRefreshFailure.current = false;
      }
      read = ++readsStarted.current;
      // After POST /api/refresh settles (204), read the cached snapshot directly (?cached=1)
      // so a failed stale analytics build shows its stale banner immediately instead of
      // starting a second full refresh behind held quotas.
      await readDashboard(read, refresh || options.allowCached ? { allowCached: true } : undefined);
    } catch (reason) {
      // A failed refresh POST never sent a read. It still takes the newest number, so the
      // failure shows even when a poll finished while collection was running.
      if (refresh && read === 0) pendingFullRefreshFailure.current = true;
      if (finish(read || ++readsStarted.current)) setError(formatRefreshError(reason));
    } finally {
      const queuedOptions = refresh ? queuedMutationRefresh.current : null;
      if (refresh) {
        manualRefreshInFlight.current = false;
        queuedMutationRefresh.current = null;
      }
      if (!background && --foregroundLoads.current === 0) {
        setLoading(false);
        setRefreshPhase("idle");
      }
      if (queuedOptions) {
        void load(true, false, queuedOptions);
      }
    }
  }, [readDashboard]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(false, true), 60_000);
    return () => clearInterval(timer);
  }, [load]);

  return { data, error, loading, refreshPhase, load, lastSuccessAt };
}
