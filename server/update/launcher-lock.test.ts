import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Subprocess } from "bun";
import { acquireLauncherLock, pidIsGone } from "./launcher-lock";

const directories: string[] = [];
const releases: Array<() => void> = [];
const children: Subprocess[] = [];
const deadPid = Bun.spawnSync([process.execPath, "-e", ""]).pid;

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "aiuo-lock-"));
  directories.push(root);
  const stateDir = join(root, ".usage-observatory");
  mkdirSync(stateDir);
  const lockPath = join(stateDir, "launcher.lock");
  const seed = (pid = deadPid) => {
    const text = JSON.stringify({ pid, nonce: "previous-owner", root });
    writeFileSync(lockPath, text);
    return text;
  };
  return { root, stateDir, lockPath, seed };
}

async function acquire(root: string, options: Partial<Parameters<typeof acquireLauncherLock>[0]> = {}) {
  const lock = await acquireLauncherLock({ root, assertPortFree: async () => {}, ...options });
  releases.push(lock.release);
  return lock;
}

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null) child.kill("SIGKILL");
    await child.exited;
  }
  for (const release of releases.splice(0)) release();
  for (const root of directories.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("fresh acquisition writes private ownership and release is idempotent", async () => {
  const { root, stateDir, lockPath } = fixture();
  const lock = await acquire(root);
  expect(JSON.parse(readFileSync(lockPath, "utf8"))).toMatchObject({ root, pid: process.pid });
  lock.release();
  lock.release();
  expect(existsSync(lockPath)).toBe(false);
  expect(existsSync(join(stateDir, "launcher.guard"))).toBe(true);
  await acquire(root);
});

test("a dead legacy owner is recovered and reported after the port check", async () => {
  const { root, lockPath, seed } = fixture();
  const original = seed();
  const recovered: number[] = [];
  await acquire(root, {
    assertPortFree: async () => { expect(readFileSync(lockPath, "utf8")).toBe(original); },
    onRecovered: (pid) => recovered.push(pid),
  });
  expect(recovered).toEqual([deadPid]);
  expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(process.pid);
});

test("a live legacy owner is never reclaimed", async () => {
  const { root, lockPath, seed } = fixture();
  const original = seed(process.pid);
  await expect(acquire(root)).rejects.toThrow("may still run");
  expect(readFileSync(lockPath, "utf8")).toBe(original);
});

test("an occupied port preserves the stale lock and releases the guard", async () => {
  const { root, lockPath, seed } = fixture();
  const original = seed();
  await expect(acquire(root, { assertPortFree: async () => { throw new Error("Port is occupied"); } }))
    .rejects.toThrow("Port is occupied");
  expect(readFileSync(lockPath, "utf8")).toBe(original);
  await acquire(root);
});

test("malformed, incomplete, foreign-root and invalid PID locks fail closed", async () => {
  const { root, lockPath } = fixture();
  for (const content of [
    "", "{", "null", "{}", JSON.stringify({ pid: 0, root, nonce: "x" }),
    JSON.stringify({ pid: -1, root, nonce: "x" }), JSON.stringify({ pid: 1.5, root, nonce: "x" }),
    JSON.stringify({ pid: deadPid, root: "/another/checkout", nonce: "x" }),
  ]) {
    writeFileSync(lockPath, content);
    await expect(acquire(root)).rejects.toThrow("ownership is unclear");
    expect(readFileSync(lockPath, "utf8")).toBe(content);
  }
});

test("only ESRCH proves a PID is gone; permissions and other errors do not", () => {
  expect(pidIsGone(deadPid)).toBe(true);
  expect(pidIsGone(process.pid)).toBe(false);
  for (const code of ["EPERM", "EACCES", "EINVAL"]) {
    expect(pidIsGone(deadPid, () => { throw Object.assign(new Error(code), { code }); })).toBe(false);
  }
});

test("changed ownership is preserved during recovery and release", async () => {
  const { root, lockPath, seed } = fixture();
  seed();
  const replacement = JSON.stringify({ pid: process.pid, root, nonce: "replacement" });
  await expect(acquire(root, { assertPortFree: async () => { writeFileSync(lockPath, replacement); } }))
    .rejects.toThrow("changed during recovery");
  expect(readFileSync(lockPath, "utf8")).toBe(replacement);
  rmSync(lockPath);
  const lock = await acquire(root);
  writeFileSync(lockPath, replacement);
  lock.release();
  expect(readFileSync(lockPath, "utf8")).toBe(replacement);
});

test("simultaneous recovery has one winner and SIGKILL releases kernel ownership", async () => {
  const { root, lockPath, seed } = fixture();
  seed();
  const runner = join(root, "contender.ts");
  writeFileSync(runner, `
    import { writeFileSync } from "node:fs";
    import { acquireLauncherLock } from ${JSON.stringify(join(import.meta.dir, "launcher-lock.ts"))};
    try {
      const lock = await acquireLauncherLock({ root: ${JSON.stringify(root)}, assertPortFree: async () => { await Bun.sleep(30); } });
      writeFileSync(${JSON.stringify(root)} + "/" + process.pid + ".ready", "");
      setInterval(() => {}, 1000);
      process.on("SIGTERM", () => { lock.release(); process.exit(0); });
    } catch { process.exit(1); }
  `);
  const contenders = Array.from({ length: 8 }, () => {
    const child = Bun.spawn([process.execPath, runner], { stdout: "ignore", stderr: "pipe" });
    children.push(child);
    return child;
  });
  const ready = (child: Subprocess) => existsSync(join(root, `${child.pid}.ready`));
  const deadline = Date.now() + 10_000;
  while (!contenders.every((child) => child.exitCode !== null || ready(child))) {
    if (Date.now() > deadline) throw new Error("Lock contenders did not settle");
    await Bun.sleep(20);
  }
  const winners = contenders.filter(ready);
  expect(winners).toHaveLength(1);
  expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(winners[0].pid);
  winners[0].kill("SIGKILL");
  await winners[0].exited;
  const recovered: number[] = [];
  await acquire(root, { onRecovered: (pid) => recovered.push(pid) });
  expect(recovered).toEqual([winners[0].pid]);
}, 15_000);
