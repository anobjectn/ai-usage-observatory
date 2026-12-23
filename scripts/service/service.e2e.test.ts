import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { BackgroundServiceOption, BackgroundServiceStatus } from "../../src/types";
import { maxRestarts } from "./crash-limit";

/** Real launchd or systemd, in a copy of this working tree with its own label, port, and home.
 * Opt in with USAGE_OBSERVATORY_E2E=1 after `bun run build`; it takes about a minute. */
const enabled = process.env.USAGE_OBSERVATORY_E2E === "1" && (process.platform === "darwin" || process.platform === "linux");
const sourceRoot = join(import.meta.dir, "..", "..");
const label = `local.observatory-e2e-${process.pid}`;
const darwin = process.platform === "darwin";

let directory = "";
let work = "";
let port = 0;
const homeDirectory = () => darwin ? join(directory, "home") : process.env.HOME!;

function service(...args: string[]) {
  // Only what a login shell has: the test runner's own variables would count as settings.
  const inherited = Object.fromEntries(["PATH", "TMPDIR", "USER", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"].map((name) => [name, process.env[name]]));
  const result = Bun.spawnSync([process.execPath, "scripts/service.ts", ...args], {
    cwd: work, stdout: "pipe", stderr: "pipe",
    env: { ...inherited, HOME: homeDirectory(), USAGE_OBSERVATORY_TEST_SERVICE_LABEL: label },
  });
  return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}
const runningPid = () => {
  const { code, output } = service("status");
  return code === 0 ? Number(output.match(/^Running \(pid (\d+)\)/)?.[1] ?? 0) || null : null;
};
/** Never signals pid 0, which would be this test's own process group. */
const pid = () => {
  const running = runningPid();
  if (running === null) throw new Error("The test service is not running.");
  return running;
};
const answers = () => fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2_000) }).then((response) => response.ok, () => false);
const origin = () => `http://127.0.0.1:${port}`;
const readSettings = () => fetch(`${origin()}/api/service`, { signal: AbortSignal.timeout(5_000) }).then((response) => response.json() as Promise<BackgroundServiceStatus>);
const changeSetting = (body: Partial<Record<BackgroundServiceOption, boolean>>) => fetch(`${origin()}/api/service`, {
  method: "POST", headers: { origin: origin(), "content-type": "application/json", "x-observatory-action": "service" }, body: JSON.stringify(body),
});
async function until(done: () => boolean | Promise<boolean>, limitMs = 40_000) {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (await done()) return true;
    await Bun.sleep(300);
  }
  return false;
}

beforeAll(async () => {
  if (!enabled) return;
  directory = realpathSync(mkdtempSync(join(darwin ? "/private/tmp" : tmpdir(), "observatory service & e2e-")));
  work = join(directory, "work");
  const files = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: sourceRoot }).stdout.toString().split("\0").filter(Boolean);
  for (const file of files) {
    if (!existsSync(join(sourceRoot, file))) continue;
    mkdirSync(dirname(join(work, file)), { recursive: true });
    cpSync(join(sourceRoot, file), join(work, file));
  }
  cpSync(join(sourceRoot, "dist"), join(work, "dist"), { recursive: true });
  symlinkSync(join(sourceRoot, "node_modules"), join(work, "node_modules"));
  mkdirSync(join(directory, "home"));
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as import("node:net").AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const empty = join(directory, "empty");
  mkdirSync(empty);
  writeFileSync(join(work, ".env.local"), [
    `PORT=${port}`, "QUOTA_SERVICE_ENABLED=0", "USAGE_OBSERVATORY_OFFLINE_PRICING=1",
    // The service itself starts without this test's variables, and its settings route needs them.
    `USAGE_OBSERVATORY_TEST_SERVICE_LABEL=${label}`, `USAGE_OBSERVATORY_TEST_SERVICE_HOME="${homeDirectory()}"`,
    `CLAUDE_CONFIG_DIR="${empty}"`, `CODEX_HOME="${empty}"`, `ANTIGRAVITY_DATA_DIRS="${empty}"`, `WARP_DB_PATH="${empty}/none"`,
  ].join("\n"));
});
afterAll(() => {
  if (!enabled) return;
  service("remove");
  rmSync(directory, { recursive: true, force: true });
});

test.if(enabled)("start, options, crash restart, crash limit, and remove against the real service manager", async () => {
  const started = service("start");
  expect(started).toMatchObject({ code: 0 });
  expect(started.output).toContain("Start at login: off. Restart after a crash: off.");
  expect(await answers()).toBe(true);
  // The service manager, not this process, is the parent.
  const parent = Bun.spawnSync(["ps", "-o", "ppid=", "-p", String(pid())]).stdout.toString().trim();
  if (darwin) expect(parent).toBe("1");
  expect(service("start").output).toContain("Already running");
  expect(service("start", "--restart-on-crash")).toMatchObject({ code: 1 });

  // Off by default: a killed launcher stays down, and the next start recovers its lock.
  process.kill(pid(), "SIGKILL");
  await Bun.sleep(13_000);
  expect(service("status").output).toContain("Not running.");

  expect(service("start", "--at-login", "--restart-on-crash").output).toContain("Start at login: on. Restart after a crash: on.");
  if (darwin) expect(existsSync(join(homeDirectory(), "Library", "LaunchAgents", `${label}.plist`))).toBe(true);
  const first = pid();
  process.kill(first, "SIGKILL");
  expect(await until(async () => { const next = runningPid(); return next !== null && next !== first && await answers(); })).toBe(true);

  // A used-up allowance keeps the next crash down instead of looping.
  const record = join(work, ".usage-observatory", "service-restarts.json");
  writeFileSync(record, JSON.stringify({ restarts: Array.from({ length: maxRestarts }, () => Date.now()), gaveUpAt: null }));
  process.kill(pid(), "SIGKILL");
  expect(await until(() => service("status").output.includes(`after ${maxRestarts} restarts`))).toBe(true);
  expect(readFileSync(join(work, ".usage-observatory", "service.log"), "utf8")).toContain("Fix the problem above");

  // Options are remembered, can be turned off, and a clean stop is not treated as a crash.
  expect(service("start").output).toContain("Start at login: on. Restart after a crash: on.");
  expect(service("stop").output).toContain("starts again at your next login");
  await Bun.sleep(12_000);
  expect(await answers()).toBe(false);
  expect(service("restart", "--no-at-login", "--no-restart-on-crash").output).toContain("Start at login: off. Restart after a crash: off.");

  // The app changes its own options. Only launchd needs a restart for the crash option.
  const before = pid();
  expect(await readSettings()).toMatchObject({ state: "active", pid: before, atLogin: false, restartOnCrash: false, crashOptionRestarts: darwin });
  expect((await changeSetting({ atLogin: true })).status).toBe(200);
  expect(pid()).toBe(before);
  expect(service("status").output).toContain("Start at login: on. Restart after a crash: off.");
  expect((await changeSetting({ restartOnCrash: true })).status).toBe(darwin ? 202 : 200);
  expect(await until(async () => {
    const now = await readSettings().catch(() => null);
    return now !== null && !now.restarting && now.restartOnCrash && (now.pid !== before) === darwin;
  })).toBe(true);
  expect(service("status").output).toContain("Start at login: on. Restart after a crash: on.");
  const changed = pid();
  process.kill(changed, "SIGKILL");
  expect(await until(async () => { const next = runningPid(); return next !== null && next !== changed && await answers(); })).toBe(true);
  expect(JSON.parse(readFileSync(record, "utf8")).restarts).toHaveLength(1);
  expect((await changeSetting({ atLogin: false })).status).toBe(200);
  if (darwin) expect(existsSync(join(homeDirectory(), "Library", "LaunchAgents", `${label}.plist`))).toBe(false);
  expect(service("status").output).toContain("Start at login: off. Restart after a crash: on.");

  // A start that fails does not leave the service retrying in the background.
  const launcher = join(work, "scripts", "launcher.ts");
  const source = readFileSync(launcher, "utf8");
  writeFileSync(launcher, "process.exit(1);");
  const failed = service("restart", "--restart-on-crash");
  expect(failed).toMatchObject({ code: 1 });
  expect(failed.output).toContain("so the service was stopped");
  await Bun.sleep(12_000);
  expect(service("status").output).toContain("Not running.");
  writeFileSync(launcher, source);

  expect(service("remove")).toMatchObject({ code: 0 });
  expect(await answers()).toBe(false);
  if (darwin) expect(existsSync(join(homeDirectory(), "Library", "LaunchAgents", `${label}.plist`))).toBe(false);
}, 240_000);
