import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { allowStart, clearStarts, gaveUpAt, maxRestarts, restartWindowMs } from "./crash-limit";
import { launchdPlist, servicePath, systemdUnit, type ServiceDefinition } from "./definition";
import { launchdManager, ServiceError, systemdManager } from "./manager";

let directory = "";
let root = "";
let home = "";
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "observatory-service-"));
  root = join(directory, "checkout");
  home = join(directory, "home");
  mkdirSync(root);
  mkdirSync(home);
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

const definition = (overrides: Partial<ServiceDefinition> = {}): ServiceDefinition => ({
  root, bun: "/opt/bun", path: "/usr/bin:/bin", logPath: join(root, "service.log"), restartOnCrash: false, ...overrides,
});

/** Records commands and answers the state queries from `replies`. */
function fakeRunner(replies: Record<string, { code?: number; stdout?: string; stderr?: string }> = {}) {
  const commands: string[] = [];
  const run = (command: string[]) => {
    const text = command.join(" ");
    commands.push(text);
    const reply = Object.entries(replies).find(([part]) => text.includes(part))?.[1];
    return { code: reply?.code ?? 0, stdout: reply?.stdout ?? "", stderr: reply?.stderr ?? "" };
  };
  return { commands, run };
}
const context = (run: ReturnType<typeof fakeRunner>["run"]) => ({ label: "test.observatory", root, home, uid: 501, run });
const loginPath = () => join(home, "Library", "LaunchAgents", "test.observatory.plist");
const localPath = () => join(root, ".usage-observatory", "launchd.plist");
const unitPath = () => join(home, ".config", "systemd", "user", "test.observatory.service");

test("the saved PATH drops directories that bun run or a session adds", () => {
  const path = "/usr/bin:/work/node_modules/.bin:relative:/private/tmp/bun-node-1:/var/t/x:/gone:/opt/bin:/usr/bin:";
  expect(servicePath(path, (entry) => entry !== "/gone", "/var/t/")).toBe("/usr/bin:/opt/bin");
});

test("a default definition neither restarts nor passes the crash flag", () => {
  const plist = launchdPlist("a", definition());
  expect(plist).toContain("<key>KeepAlive</key><false/>");
  expect(plist).not.toContain("--restart-on-crash");
  const unit = systemdUnit(definition());
  expect(unit).toContain("\nRestart=no\n");
  expect(unit).not.toContain("--restart-on-crash");
});

test("restart on crash leaves a clean stop alone", () => {
  const plist = launchdPlist("a", definition({ restartOnCrash: true }));
  expect(plist).toContain("<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>");
  expect(plist).toContain("<string>--restart-on-crash</string>");
  expect(systemdUnit(definition({ restartOnCrash: true }))).toContain("\nRestart=on-failure\n");
});

test("special characters in paths are escaped", () => {
  const odd = definition({ root: "/a & <b>/100% $HOME \"q\"" });
  expect(launchdPlist("a", odd)).toContain("<key>WorkingDirectory</key><string>/a &amp; &lt;b&gt;/100% $HOME \"q\"</string>");
  const unit = systemdUnit(odd);
  expect(unit).toContain("\nWorkingDirectory=/a & <b>/100%% $HOME \"q\"\n");
  expect(unit).toContain('"/a & <b>/100%% $$HOME \\"q\\"/scripts/service-entry.ts"');
});

test.if(process.platform === "darwin")("plutil accepts the plist", () => {
  const path = join(directory, "a.plist");
  writeFileSync(path, launchdPlist("a", definition({ root: "/a & <b>", restartOnCrash: true })));
  expect(Bun.spawnSync(["plutil", "-lint", path]).exitCode).toBe(0);
  expect(Bun.spawnSync(["plutil", "-extract", "WorkingDirectory", "raw", path]).stdout.toString().trim()).toBe("/a & <b>");
});

test("launchd writes to the login directory only with atLogin, and switching removes the other file", () => {
  const { commands, run } = fakeRunner();
  const manager = launchdManager(context(run));
  manager.start(definition(), false);
  expect([existsSync(localPath()), existsSync(loginPath())]).toEqual([true, false]);
  manager.start(definition(), true);
  expect([existsSync(localPath()), existsSync(loginPath())]).toEqual([false, true]);
  expect(commands).toEqual([`launchctl bootstrap gui/501 ${localPath()}`, `launchctl bootstrap gui/501 ${loginPath()}`]);
  manager.remove();
  expect(existsSync(loginPath())).toBe(false);
});

test("launchd state reports the process, a throttled restart, and an unloaded service", () => {
  const print = (body: string) => launchdManager(context(fakeRunner({ print: { stdout: `gui/501/x = {\n\tpath = ${localPath()}\n${body}}\n` } }).run)).state();
  expect(print("\tstate = running\n\tpid = 42\n")).toEqual({ loaded: true, pid: 42, atLogin: false, otherCheckout: false });
  expect(print("\tstate = spawn scheduled\n")).toMatchObject({ loaded: true, pid: null });
  expect(launchdManager(context(fakeRunner({ print: { code: 113 } }).run)).state()).toEqual({ loaded: false, pid: null, atLogin: false, otherCheckout: false });
});

test("launchd recognizes a service that belongs to another checkout", () => {
  const loaded = fakeRunner({ print: { stdout: "x = {\n\tpath = /other/.usage-observatory/launchd.plist\n\tpid = 42\n}\n" } });
  expect(launchdManager(context(loaded.run)).state().otherCheckout).toBe(true);
  mkdirSync(dirname(loginPath()), { recursive: true });
  writeFileSync(loginPath(), launchdPlist("test.observatory", definition({ root: `${root}-2` })));
  expect(launchdManager(context(fakeRunner({ print: { code: 113 } }).run)).state()).toMatchObject({ otherCheckout: true, atLogin: false });
});

test("systemd enables the unit only with atLogin", () => {
  const { commands, run } = fakeRunner();
  const manager = systemdManager(context(run));
  manager.start(definition(), false);
  expect(commands).toEqual(["systemctl --user daemon-reload", "systemctl --user disable test.observatory.service", "systemctl --user start test.observatory.service"]);
  commands.length = 0;
  manager.start(definition(), true);
  expect(commands[1]).toBe("systemctl --user enable test.observatory.service");
  manager.remove();
  expect(existsSync(unitPath())).toBe(false);
});

test("systemd state covers running, waiting to restart, stopped, and another checkout", () => {
  const state = (stdout: string) => systemdManager(context(fakeRunner({ show: { stdout }, "is-enabled": { stdout: "enabled\n" } }).run)).state();
  expect(state("MainPID=42\nActiveState=active\n")).toEqual({ loaded: true, pid: 42, atLogin: true, otherCheckout: false });
  expect(state("MainPID=0\nActiveState=activating\n")).toMatchObject({ loaded: true, pid: null });
  expect(state("MainPID=0\nActiveState=failed\n")).toMatchObject({ loaded: false, pid: null });
  mkdirSync(dirname(unitPath()), { recursive: true });
  writeFileSync(unitPath(), systemdUnit(definition({ root: `${root}-2` })));
  expect(state("MainPID=42\nActiveState=active\n").otherCheckout).toBe(true);
});

test("a failed service command surfaces its error", () => {
  const { run } = fakeRunner({ bootstrap: { code: 5, stderr: "Bootstrap failed: 5: Input/output error\n" } });
  expect(() => launchdManager(context(run)).start(definition(), false)).toThrow(ServiceError);
  expect(() => launchdManager(context(run)).start(definition(), false)).toThrow("Bootstrap failed: 5");
});

test("the crash limit allows the first start and maxRestarts more, then stays down", () => {
  const start = 1_000_000;
  for (let index = 0; index <= maxRestarts; index += 1) expect(allowStart(root, start + index)).toBe(true);
  expect(gaveUpAt(root)).toBeNull();
  expect(allowStart(root, start + 100)).toBe(false);
  expect(gaveUpAt(root)).toBe(start + 100);
  expect(allowStart(root, start + restartWindowMs)).toBe(true);
  expect(gaveUpAt(root)).toBeNull();
});

test("clearing or a damaged record restores the full allowance", () => {
  for (let index = 0; index <= maxRestarts + 1; index += 1) allowStart(root, 1_000 + index);
  clearStarts(root);
  expect(gaveUpAt(root)).toBeNull();
  expect(allowStart(root, 2_000)).toBe(true);
  writeFileSync(join(root, "service-starts.json"), "{broken");
  expect(allowStart(root, 3_000)).toBe(true);
  expect(JSON.parse(readFileSync(join(root, "service-starts.json"), "utf8")).starts).toEqual([3_000]);
});
