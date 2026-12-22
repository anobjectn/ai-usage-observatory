import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** launchd has no restart limit of its own, so the service counts its restarts on both platforms.
 * This file imports nothing from the app: it must still work when the app's code does not. */
export const maxRestarts = 5;
export const restartWindowMs = 10 * 60_000;

type RestartRecord = { restarts: number[]; gaveUpAt: number | null };
const recordPath = (stateDir: string) => join(stateDir, "service-restarts.json");

/** Null when there is no record, which is how the start a person asked for looks. */
function read(stateDir: string): RestartRecord | null {
  let text: string;
  try { text = readFileSync(recordPath(stateDir), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  let record: Partial<RestartRecord> | null = null;
  try { record = JSON.parse(text) as Partial<RestartRecord> | null; } catch { /* Damaged: count from zero. */ }
  return {
    restarts: Array.isArray(record?.restarts) ? record.restarts.filter((at) => Number.isFinite(at)) : [],
    gaveUpAt: typeof record?.gaveUpAt === "number" ? record.gaveUpAt : null,
  };
}

/** Records one start. False when `maxRestarts` restarts already happened inside the window, and
 * the service must stay down until someone starts it. Throws when the record cannot be kept. */
export function allowStart(stateDir: string, now = Date.now()) {
  const record = read(stateDir);
  const recent = (record?.restarts ?? []).filter((at) => at <= now && now - at < restartWindowMs);
  const allowed = recent.length < maxRestarts;
  const next: RestartRecord = { restarts: record && allowed ? [...recent, now] : recent, gaveUpAt: allowed ? null : now };
  mkdirSync(stateDir, { recursive: true });
  const temporary = `${recordPath(stateDir)}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(next));
  renameSync(temporary, recordPath(stateDir));
  return allowed;
}

export const gaveUpAt = (stateDir: string) => read(stateDir)?.gaveUpAt ?? null;
/** The next start gets a full allowance. */
export const clearStarts = (stateDir: string) => rmSync(recordPath(stateDir), { force: true, recursive: true });
