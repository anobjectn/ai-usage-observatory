import { rmSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeFileAtomic } from "../../server/update/files";

/** launchd has no restart limit of its own, so the service counts its starts on both platforms. */
export const maxRestarts = 5;
export const restartWindowMs = 10 * 60_000;

type StartRecord = { starts: number[]; gaveUpAt: number | null };
const recordPath = (stateDir: string) => join(stateDir, "service-starts.json");

function read(stateDir: string): StartRecord {
  const record = readJson<Partial<StartRecord>>(recordPath(stateDir));
  return {
    starts: Array.isArray(record?.starts) ? record.starts.filter((at) => Number.isFinite(at)) : [],
    gaveUpAt: typeof record?.gaveUpAt === "number" ? record.gaveUpAt : null,
  };
}

/** Records one start. False when the first start and `maxRestarts` restarts already happened
 * inside the window, and the service must stay down until someone starts it. */
export function allowStart(stateDir: string, now = Date.now()) {
  const starts = read(stateDir).starts.filter((at) => at <= now && now - at < restartWindowMs);
  const allowed = starts.length <= maxRestarts;
  writeFileAtomic(recordPath(stateDir), JSON.stringify({ starts: allowed ? [...starts, now] : starts, gaveUpAt: allowed ? null : now }));
  return allowed;
}

export const gaveUpAt = (stateDir: string) => read(stateDir).gaveUpAt;
/** A start that a person asked for gets a full allowance. */
export const clearStarts = (stateDir: string) => rmSync(recordPath(stateDir), { force: true });
