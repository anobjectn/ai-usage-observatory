import { dlopen } from "bun:ffi";
import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Only ESRCH proves the owner is gone. Permission errors and reused PIDs fail closed. */
export function pidIsGone(pid: number, probe = (pid: number) => process.kill(pid, 0)) {
  try { probe(pid); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

/** The guard inode is permanent: unlinking it would allow two independent advisory locks.
 * The kernel releases ownership even after SIGKILL. The JSON file remains compatible with
 * older launchers, whose live PID must still be respected. */
export async function acquireLauncherLock(options: {
  root: string;
  assertPortFree: () => Promise<void>;
  onRecovered?: (pid: number) => void;
}) {
  const { root } = options;
  const stateDir = join(root, ".usage-observatory");
  const lockPath = join(stateDir, "launcher.lock");
  mkdirSync(stateDir, { recursive: true });
  const library = process.platform === "darwin" ? "libSystem.B.dylib"
    : process.platform === "linux" ? "libc.so.6" : null;
  if (!library) throw new Error("Safe launcher locking requires macOS or Linux.");
  const native = dlopen(library, { flock: { args: ["i32", "i32"], returns: "i32" } });
  let guard: number;
  try { guard = openSync(join(stateDir, "launcher.guard"), "a+", 0o600); }
  catch (error) { native.close(); throw error; }
  // LOCK_EX | LOCK_NB. Never wait behind another launcher or delete its guard.
  if (native.symbols.flock(guard, 2 | 4) !== 0) {
    closeSync(guard);
    native.close();
    throw new Error("Another launcher owns this checkout, or launcher ownership could not be verified. Stop it first.");
  }
  const nonce = randomUUID();
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      if (JSON.parse(readFileSync(lockPath, "utf8")).nonce === nonce) rmSync(lockPath);
    } catch { /* Missing, unreadable, or no longer ours: never remove another owner's file. */ }
    // Closing the descriptor releases flock; do not unlink launcher.guard.
    closeSync(guard);
    native.close();
  };
  try {
    let previous: string | undefined;
    try { previous = readFileSync(lockPath, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    let stalePid: number | undefined;
    if (previous !== undefined) {
      let owner: { pid?: unknown; root?: unknown; nonce?: unknown } | null = null;
      try { owner = JSON.parse(previous); } catch { /* Fail closed below. */ }
      if (!owner || typeof owner.pid !== "number" || !Number.isSafeInteger(owner.pid) || owner.pid <= 0
        || owner.root !== root || typeof owner.nonce !== "string" || !owner.nonce) {
        throw new Error(`Launcher lock ownership is unclear. Confirm nothing runs this checkout, then remove ${lockPath}.`);
      }
      if (!pidIsGone(owner.pid)) {
        throw new Error(`Another launcher (pid ${owner.pid}) may still run this checkout. Stop it first.`);
      }
      stalePid = owner.pid;
    }
    // An orphan or unrelated server must never be stopped, and its lock stays untouched.
    await options.assertPortFree();
    if (previous !== undefined) {
      if (readFileSync(lockPath, "utf8") !== previous) throw new Error("Launcher lock changed during recovery. Try starting again.");
      rmSync(lockPath);
    }
    writeFileSync(lockPath, JSON.stringify({ pid: process.pid, nonce, root }), { flag: "wx", mode: 0o600 });
    if (stalePid !== undefined) options.onRecovered?.(stalePid);
    return { release };
  } catch (error) {
    release();
    throw error;
  }
}
