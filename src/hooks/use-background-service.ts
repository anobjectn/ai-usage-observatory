import { useCallback, useEffect, useRef, useState } from "react";
import type { BackgroundServiceOption, BackgroundServiceStatus } from "../types";

export const serviceRestartPollMs = 1000;
export const serviceRestartLimitMs = 90_000;

async function readError(response: Response) {
  const body = await response.json().catch(() => null) as { message?: string; error?: string } | null;
  return body?.message ?? body?.error ?? `Server returned ${response.status}`;
}

const text = (reason: unknown) => reason instanceof TypeError ? "The app is not answering. Try again in a moment." : reason instanceof Error ? reason.message : String(reason);

/** Startup options of the background service. A change that restarts the app is done once another
 * process answers; until then network errors are expected. */
export function useBackgroundService() {
  const [status, setStatus] = useState<BackgroundServiceStatus | null>(null);
  const [pending, setPending] = useState<BackgroundServiceOption | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    const response = await fetch("/api/service", { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(await readError(response));
    return await response.json() as BackgroundServiceStatus;
  }, []);

  const waitForRestart = useCallback(async (before: number | null) => {
    setRestarting(true);
    const deadline = Date.now() + serviceRestartLimitMs;
    try {
      while (mounted.current && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, serviceRestartPollMs));
        const next = await load().catch(() => null);
        if (!next || next.restarting) continue;
        if (next.pid === before && !next.restartError) continue;
        setStatus(next);
        if (next.restartError) setError(next.restartError);
        return;
      }
      if (mounted.current) setError("The app did not come back. Run `bun run service status` in a terminal to see why.");
    } finally { setRestarting(false); }
  }, [load]);

  const refresh = useCallback(async () => {
    setError(null);
    try {
      const next = await load();
      setStatus(next);
      if (next.restarting) await waitForRestart(next.pid);
    } catch (reason) { setError(text(reason)); }
  }, [load, waitForRestart]);

  const change = useCallback(async (option: BackgroundServiceOption, on: boolean) => {
    setPending(option);
    setError(null);
    try {
      const response = await fetch("/api/service", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Observatory-Action": "service" },
        body: JSON.stringify({ [option]: on }),
      });
      if (!response.ok) throw new Error(await readError(response));
      const next = await response.json() as BackgroundServiceStatus;
      if (response.status === 202) await waitForRestart(next.pid);
      else setStatus(next);
    } catch (reason) {
      setError(text(reason));
    } finally { setPending(null); }
  }, [waitForRestart]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => { mounted.current = false; };
  }, [refresh]);

  return { status, pending, restarting, error, refresh, change };
}
