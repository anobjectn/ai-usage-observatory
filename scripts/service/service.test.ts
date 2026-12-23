import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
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

test("directories with a line break never reach the definition", () => {
  expect(servicePath("/usr/bin:/a\nRestart=always:/bin", () => true)).toBe("/usr/bin:/bin");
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

test("start at login changes without touching the running service", () => {
  const { commands, run } = fakeRunner();
  const launchd = launchdManager(context(run));
  launchd.start(definition(), false);
  const plist = readFileSync(localPath(), "utf8");
  commands.length = 0;
  launchd.setAtLogin(true);
  expect([existsSync(localPath()), readFileSync(loginPath(), "utf8")]).toEqual([false, plist]);
  launchd.setAtLogin(false);
  expect([readFileSync(localPath(), "utf8"), existsSync(loginPath())]).toEqual([plist, false]);
  expect(commands).toEqual([]);
  rmSync(localPath());
  expect(() => launchd.setAtLogin(true)).toThrow("bun run service restart");
  expect(existsSync(loginPath())).toBe(false);

  const systemd = systemdManager(context(run));
  systemd.setAtLogin(true);
  systemd.setAtLogin(false);
  expect(commands).toEqual(["systemctl --user enable test.observatory.service", "systemctl --user disable test.observatory.service"]);
});

test("only systemd changes the restart rule of a running service", () => {
  const { commands, run } = fakeRunner();
  expect(launchdManager(context(run)).setRestartOnCrash).toBeUndefined();
  systemdManager(context(run)).setRestartOnCrash!(definition({ restartOnCrash: true }));
  expect(readFileSync(unitPath(), "utf8")).toContain("\nRestart=on-failure\n");
  expect(commands).toEqual(["systemctl --user daemon-reload"]);
});

test("launchd state reports the process, a throttled restart, and an unloaded service", () => {
  const print = (body: string) => launchdManager(context(fakeRunner({ print: { stdout: `gui/501/x = {\n\tworking directory = ${root}\n${body}}\n` } }).run)).state();
  expect(print("\tstate = running\n\tpid = 42\n")).toEqual({ loaded: true, pid: 42, waiting: false, atLogin: false, otherRoot: null });
  expect(print("\tstate = spawn scheduled\n")).toMatchObject({ loaded: true, pid: null, waiting: true });
  expect(launchdManager(context(fakeRunner({ print: { code: 113 } }).run)).state()).toEqual({ loaded: false, pid: null, waiting: false, atLogin: false, otherRoot: null });
});

test("launchd recognizes a service that belongs to another checkout", () => {
  const loaded = fakeRunner({ print: { stdout: "x = {\n\tworking directory = /other\n\tpid = 42\n}\n" } });
  expect(launchdManager(context(loaded.run)).state().otherRoot).toBe("/other");
  mkdirSync(dirname(loginPath()), { recursive: true });
  writeFileSync(loginPath(), launchdPlist("test.observatory", definition({ root: `${root} & 100% 2` })));
  expect(launchdManager(context(fakeRunner({ print: { code: 113 } }).run)).state()).toMatchObject({ otherRoot: `${root} & 100% 2`, atLogin: true });
});

test("systemd enables the unit only with atLogin", () => {
  const { commands, run } = fakeRunner();
  const manager = systemdManager(context(run));
  manager.start(definition(), false);
  expect(commands).toEqual(["systemctl --user daemon-reload", "systemctl --user disable test.observatory.service", "systemctl --user reset-failed test.observatory.service", "systemctl --user start test.observatory.service"]);
  commands.length = 0;
  manager.start(definition(), true);
  expect(commands[1]).toBe("systemctl --user enable test.observatory.service");
  manager.remove();
  expect(existsSync(unitPath())).toBe(false);
});

test("systemd state covers running, waiting to restart, stopped, and another checkout", () => {
  const state = (stdout: string) => systemdManager(context(fakeRunner({ show: { stdout }, "is-enabled": { stdout: "enabled\n" } }).run)).state();
  expect(state("MainPID=42\nActiveState=active\n")).toEqual({ loaded: true, pid: 42, waiting: false, atLogin: true, otherRoot: null });
  expect(state("MainPID=0\nActiveState=activating\n")).toMatchObject({ loaded: true, pid: null, waiting: true });
  expect(state("MainPID=0\nActiveState=failed\n")).toMatchObject({ loaded: false, pid: null });
  mkdirSync(dirname(unitPath()), { recursive: true });
  writeFileSync(unitPath(), systemdUnit(definition({ root: `${root} & 100% 2` })));
  expect(state("MainPID=42\nActiveState=active\n").otherRoot).toBe(`${root} & 100% 2`);
});

test("a failed service command surfaces its error", () => {
  const { run } = fakeRunner({ bootstrap: { code: 5, stderr: "Bootstrap failed: 5: Input/output error\n" } });
  expect(() => launchdManager(context(run)).start(definition(), false)).toThrow(ServiceError);
  expect(() => launchdManager(context(run)).start(definition(), false)).toThrow("Bootstrap failed: 5");
});

test("a definition that this command did not write is refused, never replaced", () => {
  const { run } = fakeRunner({ print: { code: 113 } });
  for (const [path, manager] of [[loginPath(), launchdManager(context(run))], [localPath(), launchdManager(context(run))], [unitPath(), systemdManager(context(run))]] as const) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "WorkingDirectory=/mine\n<key>WorkingDirectory</key><string>/mine</string>");
    expect(() => manager.state()).toThrow("was not written by `bun run service`");
    rmSync(path);
  }
});

test("writing a definition replaces a symlink, not the file it points to", () => {
  const target = join(directory, "target");
  for (const [path, manager] of [[localPath(), launchdManager(context(fakeRunner().run))], [unitPath(), systemdManager(context(fakeRunner().run))]] as const) {
    writeFileSync(target, "precious");
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(target, path);
    manager.start(definition(), false);
    expect(readFileSync(target, "utf8")).toBe("precious");
    expect(lstatSync(path).isSymbolicLink()).toBe(false);
  }
});

test("an unreachable service manager is an error, not a stopped service", () => {
  const { run } = fakeRunner({ print: { code: 125, stderr: "Domain does not support specified action" }, show: { code: 1, stderr: "Failed to connect to bus" } });
  expect(() => launchdManager(context(run)).state()).toThrow("Domain does not support");
  expect(() => systemdManager(context(run)).state()).toThrow("Failed to connect to bus");
});

test("the crash limit allows the first start and maxRestarts more, then stays down", () => {
  const start = 1_000_000;
  for (let index = 0; index <= maxRestarts; index += 1) expect(allowStart(root, start + index)).toBe(true);
  expect(gaveUpAt(root)).toBeNull();
  expect(allowStart(root, start + 100)).toBe(false);
  expect(gaveUpAt(root)).toBe(start + 100);
  expect(allowStart(root, start + 1 + restartWindowMs)).toBe(true);
  expect(gaveUpAt(root)).toBeNull();
});

test("a long healthy run does not add a restart to the allowance", () => {
  allowStart(root, 1_000);
  const crash = 1_000 + 2 * restartWindowMs;
  for (let index = 0; index < maxRestarts; index += 1) expect(allowStart(root, crash + index)).toBe(true);
  expect(allowStart(root, crash + 100)).toBe(false);
});

test("clearing or a damaged record restores the full allowance", () => {
  for (let index = 0; index <= maxRestarts + 1; index += 1) allowStart(root, 1_000 + index);
  clearStarts(root);
  expect(gaveUpAt(root)).toBeNull();
  expect(allowStart(root, 2_000)).toBe(true);
  writeFileSync(join(root, "service-restarts.json"), "{broken");
  expect(allowStart(root, 3_000)).toBe(true);
  expect(JSON.parse(readFileSync(join(root, "service-restarts.json"), "utf8")).restarts).toEqual([3_000]);
});

/** The real scripts in a throwaway checkout. The stub answers as if no service were loaded, or one
 * is running when `running` exists, so nothing reaches launchd or systemd. */
function checkout(name = "work") {
  const work = join(realpathSync(directory), name);
  const source = join(import.meta.dir, "..", "..");
  for (const part of ["scripts", "server", "src", "package.json", "tsconfig.json"]) cpSync(join(source, part), join(work, part), { recursive: true });
  symlinkSync(join(source, "node_modules"), join(work, "node_modules"));
  const bin = join(directory, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "launchctl"), "#!/bin/sh\n[ \"$1\" = print ] && [ -e \"$HOME/running\" ] && printf '\\tpid = 42\\n' && exit 0\n[ \"$1\" = print ] && exit 113\necho \"unexpected: $*\" >&2; exit 1\n");
  writeFileSync(join(bin, "systemctl"), "#!/bin/sh\n[ \"$2\" = show ] && [ -e \"$HOME/running\" ] && printf 'ActiveState=active\\nMainPID=42\\n' && exit 0\n[ \"$2\" = show ] && printf 'ActiveState=inactive\\nMainPID=0\\n' && exit 0\n[ \"$2\" = is-enabled ] && exit 1\n[ \"$2\" = disable ] || [ \"$2\" = daemon-reload ] && exit 0\necho \"unexpected: $*\" >&2; exit 1\n");
  for (const command of ["launchctl", "systemctl"]) chmodSync(join(bin, command), 0o755);
  const options = (env: Record<string, string>) => ({
    cwd: work, stdout: "pipe" as const, stderr: "pipe" as const,
    env: { HOME: home, PATH: `${bin}:${process.env.PATH}`, USAGE_OBSERVATORY_TEST_SERVICE_LABEL: "test.observatory", ...env },
  });
  const run = (script: string, args: string[], env: Record<string, string> = {}) => {
    const result = Bun.spawnSync([process.execPath, join("scripts", script), ...args], options(env));
    return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
  };
  /** For tests whose own server must answer while the command runs. */
  const runAsync = async (script: string, args: string[], env: Record<string, string> = {}) => {
    const child = Bun.spawn([process.execPath, join("scripts", script), ...args], options(env));
    return await new Response(child.stdout).text() + await new Response(child.stderr).text();
  };
  return { work, run, runAsync };
}
const definitionPath = () => process.platform === "darwin" ? loginPath() : unitPath();
const install = (installedRoot: string) => {
  mkdirSync(dirname(definitionPath()), { recursive: true });
  writeFileSync(definitionPath(), process.platform === "darwin" ? launchdPlist("test.observatory", definition({ root: installedRoot })) : systemdUnit(definition({ root: installedRoot })));
};

test("the service entry stops retrying when the app or its restart record is broken", () => {
  const { work, run } = checkout();
  const stateDir = join(work, ".usage-observatory");
  const codes = () => Array.from({ length: maxRestarts + 3 }, () => run("service-entry.ts", ["--restart-on-crash"]).code);
  // `server/update/git.ts` is one of the app files that the launcher imports.
  writeFileSync(join(work, "server", "update", "git.ts"), "this is not TypeScript");
  expect(codes()).toEqual([1, 1, 1, 1, 1, 1, 0, 0]);
  clearStarts(stateDir);
  mkdirSync(join(stateDir, "service-restarts.json"));
  const refused = run("service-entry.ts", ["--restart-on-crash"]);
  expect(refused).toMatchObject({ code: 0 });
  expect(refused.output).toContain("restarts cannot be counted");
  expect(run("service.ts", ["status"])).toMatchObject({ code: 0, output: expect.stringContaining("restart record cannot be read") });
  writeFileSync(join(stateDir, "service-restarts.json", "notes"), "");
  expect(() => clearStarts(stateDir)).toThrow();
  expect(existsSync(join(stateDir, "service-restarts.json", "notes"))).toBe(true);
  rmSync(join(work, "scripts", "service", "crash-limit.ts"));
  expect(run("service-entry.ts", ["--restart-on-crash"])).toMatchObject({ code: 0, output: expect.stringContaining("restarts cannot be counted") });
}, 30_000);

test("a clean exit does not use up a restart, a crash does", () => {
  const { work, run } = checkout();
  const record = join(work, ".usage-observatory", "service-restarts.json");
  const exits = (code: number) => { writeFileSync(join(work, "scripts", "launcher.ts"), `process.exit(${code});`); run("service-entry.ts", ["--restart-on-crash"]); };
  exits(1);
  exits(1);
  expect(JSON.parse(readFileSync(record, "utf8")).restarts).toHaveLength(1);
  exits(0);
  expect(existsSync(record)).toBe(false);
}, 30_000);

test("logs, status and remove work while the app's own code is broken", () => {
  const { work, run } = checkout();
  for (const file of ["files.ts", "git.ts", "job.ts"]) writeFileSync(join(work, "server", "update", file), "this is not TypeScript");
  mkdirSync(join(work, ".usage-observatory"));
  writeFileSync(join(work, ".usage-observatory", "service.log"), "the reason\n");
  install(work);
  expect(run("service.ts", ["logs"])).toMatchObject({ code: 0, output: "the reason\n" });
  expect(run("service.ts", ["status"])).toMatchObject({ code: 0, output: expect.stringContaining("Not running.") });
  expect(run("service.ts", ["remove"])).toMatchObject({ code: 0 });
  expect(existsSync(definitionPath())).toBe(false);
}, 30_000);

test("only this app counts as answering, with or without a proxy", async () => {
  const { work, runAsync } = checkout();
  writeFileSync(join(home, "running"), "");
  let reply = () => Response.json({ managed: true, mode: "prod", running: null });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => reply() });
  const proxy = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ managed: true, mode: "prod" }) });
  try {
    writeFileSync(join(work, ".env.local"), `PORT=${server.port}`);
    expect(await runAsync("service.ts", ["status"])).toContain(`answering at http://127.0.0.1:${server.port}.\n`);
    for (const other of [() => new Response("Not found", { status: 404 }), () => Response.json(null), () => Response.json({ managed: false, mode: "dev", running: {} })]) {
      reply = other;
      expect(await runAsync("service.ts", ["status"])).toContain("the app is not answering");
    }
    mkdirSync(join(work, "dist"));
    writeFileSync(join(work, "dist", "index.html"), "");
    // The stub fails on anything but a query, so this also shows that nothing was stopped.
    if (Bun.which("lsof")) expect(await runAsync("service.ts", ["restart"])).toContain("The service was not touched.");
    writeFileSync(join(work, ".env.local"), "PORT=none");
    expect(await runAsync("service.ts", ["status"])).toContain("Running (pid 42).\n");
    writeFileSync(join(work, ".env.local"), `PORT=${server.port}`);
    server.stop(true);
    const url = `http://127.0.0.1:${proxy.port}`;
    expect(await runAsync("service.ts", ["status"], { HTTP_PROXY: url, http_proxy: url })).toContain("the app is not answering");
  } finally {
    server.stop(true);
    proxy.stop(true);
  }
}, 30_000);

test("start checks everything before it touches the service", async () => {
  const { work, run } = checkout();
  expect(run("service.ts", ["start"])).toMatchObject({ code: 1, output: expect.stringContaining("not built yet") });
  mkdirSync(join(work, "dist"));
  writeFileSync(join(work, "dist", "index.html"), "");
  writeFileSync(join(work, ".env.local"), "PORT=none");
  expect(run("service.ts", ["start"]).output).toContain("PORT=none in the .env files is not a fixed port number");

  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  writeFileSync(join(work, ".env.local"), `PORT=${port}`);
  const busy = run("service.ts", ["start"], { OPENCODE_DATA_DIR: "/data/opencode" });
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(busy.code).toBe(1);
  expect(busy.output).toContain("not used by the service: OPENCODE_DATA_DIR.");
  expect(busy.output).toContain(`Port ${port} is already in use`);
  expect(existsSync(join(work, ".usage-observatory", "service.json"))).toBe(false);
}, 30_000);

test("start moves an oversized log aside, and refuses a checkout path with a line break", () => {
  const { work, run } = checkout();
  const log = join(work, ".usage-observatory", "service.log");
  for (const part of ["dist", ".usage-observatory"]) mkdirSync(join(work, part));
  writeFileSync(join(work, "dist", "index.html"), "");
  writeFileSync(join(work, ".env.local"), "PORT=47392");
  writeFileSync(log, "");
  truncateSync(log, 6 * 1024 * 1024);
  // The stub refuses to start anything.
  expect(run("service.ts", ["start"])).toMatchObject({ code: 1, output: expect.stringContaining("unexpected") });
  expect([existsSync(log), existsSync(`${log}.old`)]).toEqual([false, true]);

  const odd = checkout("line\nbreak");
  mkdirSync(join(odd.work, "dist"));
  writeFileSync(join(odd.work, "dist", "index.html"), "");
  expect(odd.run("service.ts", ["start"]).output).toContain("contains a line break");
}, 30_000);

test("saved options turn on only for a literal true", () => {
  const { work, run } = checkout();
  mkdirSync(join(work, ".usage-observatory"));
  writeFileSync(join(work, ".usage-observatory", "service.json"), '{"atLogin":"false","restartOnCrash":1}');
  expect(run("service.ts", ["status"]).output).toContain("Start at login: off. Restart after a crash: off.");
}, 30_000);

test("a service is protected while its checkout exists and can be removed once it is gone", () => {
  const { work, run } = checkout();
  const other = join(directory, "other");
  mkdirSync(other);
  // Any version of the app, also one from before this command existed.
  writeFileSync(join(other, "package.json"), "{}");
  install(other);
  expect(run("service.ts", ["remove"])).toMatchObject({ code: 1, output: expect.stringContaining(`another checkout: ${other}`) });
  expect(existsSync(definitionPath())).toBe(true);
  rmSync(other, { recursive: true });
  expect(run("service.ts", ["status"]).output).toContain(`no longer exists: ${other}`);
  expect(run("service.ts", ["remove"])).toMatchObject({ code: 0 });
  expect(existsSync(definitionPath())).toBe(false);
  expect(existsSync(work)).toBe(true);
}, 30_000);
