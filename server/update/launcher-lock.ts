import { dlopen, read } from "bun:ffi";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./files";

const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_VERSION = 2;
const UPDATE_WORKER_FILE = "update-worker.json";

/** Only ESRCH proves a process (or process group) is gone. Permission errors and live PIDs fail closed. */
export function pidIsGone(pid: number, probe = (target: number) => process.kill(target, 0)) {
  try { probe(pid); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

/** Checks the detached process group (`-pid`). Update steps run with `detached: true`, so
 * probing `-pid` detects any live descendant while avoiding false positives from an unrelated
 * non-leader process reusing the PID after a reboot. */
export function processGroupIsGone(
  pid: number,
  probe = (target: number) => process.kill(target, 0),
) {
  return pidIsGone(-pid, probe);
}

type NativeFlock = {
  flock: (fd: number, operation: number) => number;
  errno: () => number | null;
  wouldBlockErrno: number;
  close: () => void;
};

function openNativeFlock(): NativeFlock | null {
  if (process.platform === "darwin") {
    try {
      const lib = dlopen("libSystem.B.dylib", {
        flock: { args: ["i32", "i32"], returns: "i32" },
        __error: { args: [], returns: "ptr" },
      });
      return {
        flock: (fd, op) => lib.symbols.flock(fd, op),
        errno: () => {
          const ptr = lib.symbols.__error();
          return ptr ? read.i32(ptr, 0) : null;
        },
        wouldBlockErrno: 35, // EAGAIN / EWOULDBLOCK on Darwin
        close: () => lib.close(),
      };
    } catch {
      return null;
    }
  }
  if (process.platform === "linux") {
    const candidates = [
      "libc.so.6",
      `libc.musl-${process.arch === "arm64" ? "aarch64" : "x86_64"}.so.1`,
      "libc.so",
    ];
    for (const candidate of candidates) {
      try {
        const lib = dlopen(candidate, {
          flock: { args: ["i32", "i32"], returns: "i32" },
          __errno_location: { args: [], returns: "ptr" },
        });
        return {
          flock: (fd, op) => lib.symbols.flock(fd, op),
          errno: () => {
            const ptr = lib.symbols.__errno_location();
            return ptr ? read.i32(ptr, 0) : null;
          },
          wouldBlockErrno: 11, // EAGAIN / EWOULDBLOCK on Linux
          close: () => lib.close(),
        };
      } catch { /* Try next libc candidate. */ }
    }
  }
  return null;
}

function canonicalPath(path: string): string {
  try { return realpathSync(path); }
  catch { return path; }
}

/** Matches symlinked or macOS firmlinked aliases (e.g. `/System/Volumes/Data/...`) to the same
 * checkout directory while failing closed on foreign or missing paths. */
function sameDirectory(left: string, right: string): boolean {
  if (left === right) return true;
  if (canonicalPath(left) === canonicalPath(right)) return true;
  try {
    const leftStat = statSync(left);
    const rightStat = statSync(right);
    return leftStat.dev === rightStat.dev && leftStat.ino === rightStat.ino;
  } catch {
    return false;
  }
}

function describeProcess(pid: number): string | null {
  try {
    const command = Bun.spawnSync(["ps", "-o", "command=", "-p", String(pid)], {
      stdout: "pipe",
      stderr: "ignore",
    }).stdout.toString().trim();
    return command || null;
  } catch {
    return null;
  }
}

/** Publishes lock JSON atomically without overwriting an existing lock file, preventing a crash
 * mid-write from leaving empty/partial JSON while preserving legacy exclusive-create semantics. */
function publishLockFileExclusive(stateDir: string, lockPath: string, nonce: string, payload: string) {
  const tempPath = join(stateDir, `launcher.lock.${nonce}.tmp`);
  writeFileSync(tempPath, payload, { mode: 0o600 });
  try {
    try {
      linkSync(tempPath, lockPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EPERM" || code === "EOPNOTSUPP" || code === "ENOTSUP") {
        writeFileSync(lockPath, payload, { flag: "wx", mode: 0o600 });
      } else {
        throw error;
      }
    }
  } finally {
    rmSync(tempPath, { force: true });
  }
}

type UpdateWorkerEntry = { pid: number; step: string; startedAt: string };

function parseUpdateWorkerEntries(raw: string): UpdateWorkerEntry[] | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as { workers?: unknown; pid?: unknown; step?: unknown; startedAt?: unknown };
  const rawList = Array.isArray(record.workers) ? record.workers : [record];
  if (rawList.length === 0) return [];
  const entries: UpdateWorkerEntry[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const entry = item as { pid?: unknown; step?: unknown; startedAt?: unknown };
    if (typeof entry.pid !== "number" || !Number.isSafeInteger(entry.pid) || entry.pid <= 0) return null;
    entries.push({
      pid: entry.pid,
      step: typeof entry.step === "string" && entry.step ? entry.step : "update",
      startedAt: typeof entry.startedAt === "string" ? entry.startedAt : "",
    });
  }
  return entries;
}

export function recordUpdateWorker(stateDir: string, pid: number, step: string) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  mkdirSync(stateDir, { recursive: true });
  const workerPath = join(stateDir, UPDATE_WORKER_FILE);
  let existing: UpdateWorkerEntry[] = [];
  if (existsSync(workerPath)) {
    try {
      const parsed = parseUpdateWorkerEntries(readFileSync(workerPath, "utf8"));
      if (parsed) existing = parsed.filter((entry) => entry.pid !== pid && !processGroupIsGone(entry.pid));
    } catch { /* Proceed to record the new worker. */ }
  }
  existing.push({ pid, step, startedAt: new Date().toISOString() });
  writeFileAtomic(workerPath, JSON.stringify({ workers: existing }));
}

export function clearUpdateWorker(stateDir: string, pid?: number) {
  const workerPath = join(stateDir, UPDATE_WORKER_FILE);
  if (!existsSync(workerPath)) return;
  try {
    if (pid === undefined) {
      rmSync(workerPath, { force: true });
      return;
    }
    const entries = parseUpdateWorkerEntries(readFileSync(workerPath, "utf8"));
    if (!entries) return;
    // Keep any entry whose detached process group still has live descendants.
    const remaining = entries.filter((entry) => !processGroupIsGone(entry.pid));
    if (remaining.length === 0) rmSync(workerPath, { force: true });
    else writeFileAtomic(workerPath, JSON.stringify({ workers: remaining }));
  } catch { /* Missing or replaced: leave untouched. */ }
}

function assertNoActiveUpdateWorker(stateDir: string) {
  const workerPath = join(stateDir, UPDATE_WORKER_FILE);
  if (!existsSync(workerPath)) return;
  const entries = parseUpdateWorkerEntries(readFileSync(workerPath, "utf8"));
  if (!entries) {
    throw new Error(`An interrupted update worker state is unclear. Confirm no update step is running, then remove ${workerPath}.`);
  }
  const active = entries.find((entry) => !processGroupIsGone(entry.pid));
  if (active) {
    throw new Error(`An update step (${active.step}, pgid ${active.pid}) may still be running for this checkout. Wait for it to finish, or if no update is running, remove ${workerPath}.`);
  }
  rmSync(workerPath, { force: true });
}

/** The guard inode is permanent: unlinking it would allow two independent advisory locks.
 * The kernel releases ownership even after SIGKILL. The JSON file remains compatible with
 * older launchers, whose live PID must still be respected. */
export async function acquireLauncherLock(options: {
  root: string;
  assertPortFree: () => Promise<void>;
  onRecovered?: (pid: number) => void;
  nativeFlock?: () => NativeFlock | null;
}) {
  const canonicalRoot = canonicalPath(options.root);
  const stateDir = join(canonicalRoot, ".usage-observatory");
  const lockPath = join(stateDir, "launcher.lock");
  mkdirSync(stateDir, { recursive: true });

  const nonce = randomUUID();
  const native = (options.nativeFlock ?? openNativeFlock)();
  let guard: number | null = null;

  if (native) {
    try { guard = openSync(join(stateDir, "launcher.guard"), "a+", 0o600); }
    catch (error) { native.close(); throw error; }
    // LOCK_EX | LOCK_NB. Never wait behind another launcher or delete its guard.
    if (native.flock(guard, LOCK_EX | LOCK_NB) !== 0) {
      const errNo = native.errno();
      closeSync(guard);
      native.close();
      if (errNo === null || errNo === native.wouldBlockErrno) {
        throw new Error("Another launcher owns this checkout. Stop it first.");
      }
      throw new Error(`Could not acquire advisory launcher lock (errno ${errNo}). Confirm nothing runs this checkout before starting.`);
    }
  }

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      if (JSON.parse(readFileSync(lockPath, "utf8")).nonce === nonce) rmSync(lockPath);
    } catch { /* Missing, unreadable, or no longer ours: never remove another owner's file. */ }
    // Closing the descriptor releases flock; do not unlink launcher.guard.
    if (guard !== null) {
      try { closeSync(guard); } catch { /* Best-effort close. */ }
    }
    if (native) {
      try { native.close(); } catch { /* Best-effort close. */ }
    }
  };

  try {
    assertNoActiveUpdateWorker(stateDir);
    let previous: string | undefined;
    try { previous = readFileSync(lockPath, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    if (!native) {
      // Fallback for platforms without OS advisory flock (e.g. Windows): fail closed on any
      // existing lock file without automatic recovery, matching legacy behavior.
      if (previous !== undefined) {
        throw new Error(`Another launcher may own this checkout (${lockPath}). Confirm nothing runs it, then remove that file.`);
      }
      await options.assertPortFree();
      const payload = JSON.stringify({ pid: process.pid, nonce, root: canonicalRoot });
      try {
        publishLockFileExclusive(stateDir, lockPath, nonce, payload);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          throw new Error(`Another launcher started concurrently (${lockPath}). Stop it first.`);
        }
        throw error;
      }
      return { release };
    }

    let stalePid: number | undefined;
    if (previous !== undefined) {
      let owner: { pid?: unknown; root?: unknown; nonce?: unknown; lockVersion?: unknown } | null = null;
      try { owner = JSON.parse(previous); } catch { /* Fail closed below. */ }
      if (!owner || typeof owner.pid !== "number" || !Number.isSafeInteger(owner.pid) || owner.pid <= 0
        || typeof owner.root !== "string" || !sameDirectory(owner.root, canonicalRoot)
        || typeof owner.nonce !== "string" || !owner.nonce) {
        throw new Error(`Launcher lock ownership is unclear. Confirm nothing runs this checkout, then remove ${lockPath}.`);
      }
      // Holding the kernel flock already proves no lockVersion=2 launcher is still running, so
      // PID reuse (e.g. after a reboot) cannot permanently wedge recovery. Only legacy locks
      // written without flock require a live-PID probe.
      const isFlockGuardedOwner = owner.lockVersion === LOCK_VERSION;
      if (!isFlockGuardedOwner && !pidIsGone(owner.pid)) {
        const command = describeProcess(owner.pid);
        const procDetail = command ? ` (${command})` : "";
        throw new Error(`Another launcher (pid ${owner.pid}${procDetail}) may still run this checkout. Stop it first, or if that process is unrelated, remove ${lockPath}.`);
      }
      stalePid = owner.pid;
    }
    // An orphan or unrelated server must never be stopped, and its lock stays untouched.
    await options.assertPortFree();
    if (previous !== undefined) {
      let current: string;
      try { current = readFileSync(lockPath, "utf8"); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new Error("Launcher lock changed during recovery. Try starting again.");
        }
        throw error;
      }
      if (current !== previous) throw new Error("Launcher lock changed during recovery. Try starting again.");
      rmSync(lockPath);
    }
    const payload = JSON.stringify({ pid: process.pid, nonce, root: canonicalRoot, lockVersion: LOCK_VERSION });
    try {
      publishLockFileExclusive(stateDir, lockPath, nonce, payload);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error("Launcher lock changed during recovery. Try starting again.");
      }
      throw error;
    }
    if (stalePid !== undefined) options.onRecovered?.(stalePid);
    return { release };
  } catch (error) {
    release();
    throw error;
  }
}
