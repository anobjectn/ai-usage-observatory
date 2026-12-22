/** `bun run service`: runs the launcher under launchd or systemd, outside the terminal or coding
 * agent that asked for it. Opt-in; `bun run start` does not use any of this.
 * App code loads only where it is needed, so that `logs`, `stop` and `remove` work when it is broken. */
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { clearStarts, gaveUpAt, maxRestarts } from "./service/crash-limit";
import { servicePath, unsafePath, type ServiceOptions } from "./service/definition";
import { launchdManager, ServiceError, systemdManager, type CommandRunner, type ServiceManager, type ServiceState } from "./service/manager";

const usage = `Usage: bun run service <command> [options]

  start      Run the app in the background, outside this terminal
  stop       Stop it
  restart    Stop it, then start it again
  status     Show whether it is running, and its settings
  logs       Show the last log lines (--follow to keep watching)
  remove     Stop it and delete everything this command set up

Options for start and restart. Both are off until you turn them on, and are then remembered:
  --at-login           Also start when you log in (undo with --no-at-login)
  --restart-on-crash   Start again after a crash, at most ${maxRestarts} times in 10 minutes
                       (undo with --no-restart-on-crash)`;

/** Settings people export in a shell. A service reads only .env files, so those would be lost. */
const settingNames = [
  "PORT", "QUOTA_SERVICE_URL", "QUOTA_SERVICE_ENABLED", "QUOTA_DB_PATH", "WARP_DB_PATH", "ANTIGRAVITY_DATA_DIRS",
  "USAGE_OBSERVATORY_ALLOWED_HOSTS", "USAGE_OBSERVATORY_REMOTE_UPDATES", "USAGE_OBSERVATORY_DB",
  "USAGE_OBSERVATORY_OFFLINE_PRICING", "CLAUDE_CONFIG_DIR", "CODEX_HOME",
  // Where ccusage looks for the other agents' logs.
  "AMP_DATA_DIR", "ANTIGRAVITY_DATA_DIR", "CLINE_DATA_DIR", "CODEBUFF_DATA_DIR", "COPILOT_HOME", "DROID_SESSIONS_DIR",
  "GEMINI_DATA_DIR", "GOOSE_PATH_ROOT", "GROK_HOME", "HERMES_HOME", "KILO_DATA_DIR", "KIMI_DATA_DIR", "OPENCLAW_DIR",
  "OPENCODE_DATA_DIR", "PI_AGENT_DIR", "QWEN_DATA_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "ZCODE_HOME",
  "COPILOT_OTEL_FILE_EXPORTER_PATH", "DSH_HOME", "ORCA_USER_DATA_PATH", "T3CODE_HOME",
];
const root = join(import.meta.dir, "..");
const stateDir = join(root, ".usage-observatory");
const optionsPath = join(stateDir, "service.json");
const logPath = join(stateDir, "service.log");
const startLimitMs = 60_000;
const stopLimitMs = 30_000;
const logLimitBytes = 5 * 1024 * 1024;

const run: CommandRunner = (command) => {
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe", env: { ...process.env, LC_ALL: "C" } });
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
};

function selectManager(): ServiceManager {
  // The label override lets the end-to-end test run beside a real service.
  const testLabel = process.env.USAGE_OBSERVATORY_TEST_SERVICE_LABEL;
  if (testLabel !== undefined && !/^[\w.-]+$/.test(testLabel)) throw new ServiceError("USAGE_OBSERVATORY_TEST_SERVICE_LABEL is not a plain name.");
  const context = { root, home: homedir(), uid: process.getuid?.() ?? 0, run };
  if (process.platform === "darwin") return launchdManager({ ...context, label: testLabel ?? "local.ai-usage-observatory" });
  if (process.platform === "linux" && Bun.which("systemctl")) return systemdManager({ ...context, label: testLabel ?? "ai-usage-observatory" });
  throw new ServiceError("`bun run service` needs macOS, or Linux with systemd. Use `bun run start` instead.");
}

/** The settings as the service will see them: .env files, without this shell's variables. */
function serviceSettings(): Record<string, string | undefined> {
  // NODE_ENV decides which .env files Bun reads, and the service starts without it.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "NODE_ENV" && !settingNames.includes(name)));
  const script = `console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(settingNames)}.map((name) => [name, process.env[name]]))))`;
  const result = Bun.spawnSync([process.execPath, "-e", script], { cwd: root, env, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new ServiceError(`Could not read the .env files: ${result.stderr.toString().trim()}`);
  return JSON.parse(result.stdout.toString());
}

function servicePort(settings: Record<string, string | undefined>) {
  const port = Number(settings.PORT ?? 4318);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new ServiceError(`PORT=${settings.PORT} in the .env files is not a fixed port number.`);
  return port;
}

/** Prefers the stable `bun` on PATH: the resolved binary can be a versioned path that an upgrade deletes. */
function stableBun(path: string) {
  const found = Bun.which("bun", { PATH: path });
  return found && realpathSync(found) === realpathSync(process.execPath) ? found : process.execPath;
}

async function until(done: () => boolean | Promise<boolean>, limitMs: number) {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (await done()) return true;
    await Bun.sleep(500);
  }
  return false;
}

/** True when the app answers under its launcher, also during an update. A dev server or another
 * program on the port does not count. */
async function answers(port: number) {
  // Otherwise fetch asks the shell's proxy, whose error page would look like an answer.
  process.env.NO_PROXY = process.env.no_proxy = "127.0.0.1";
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/update/status`, { signal: AbortSignal.timeout(2_000) });
    const body = await response.json() as Record<string, unknown> | null;
    return response.ok && body?.managed === true && body.mode === "prod";
  } catch { return false; }
}
/** Names the process on a port when it can. Only a hint, so broken app code must not matter. */
const ownerOf = (port: number) => import("../server/update/job").then(({ portOwner }) => portOwner(port), () => null);
/** The process that holds a port, unless that is the running service itself or cannot be told. */
async function otherOwner(port: number, servicePid: number) {
  const { portIsFree } = await import("../server/update/job");
  if (await portIsFree(port)) return null;
  const owner = await ownerOf(port);
  const pid = owner?.match(/^PID (\d+)/)?.[1];
  if (!pid) return null;
  // The launcher starts the server that holds the port.
  const parent = Number(run(["ps", "-o", "ppid=", "-p", pid]).stdout);
  return Number(pid) === servicePid || parent === servicePid ? null : owner;
}
function resetRestarts() {
  try { clearStarts(stateDir); }
  catch (error) { throw new ServiceError(`The restart record cannot be cleared: ${error instanceof Error ? error.message : error}`); }
}
function gaveUp() {
  try { return gaveUpAt(stateDir); }
  catch (error) { console.warn(`The restart record cannot be read: ${error instanceof Error ? error.message : error}`); return null; }
}
const logTail = (lines: number) => existsSync(logPath) ? readFileSync(logPath, "utf8").trimEnd().split("\n").slice(-lines).join("\n") : "";
/** Only a literal `true` turns an option on, so a damaged file cannot. */
function savedOptions(): ServiceOptions {
  let saved: Partial<ServiceOptions> | null = null;
  try { saved = JSON.parse(readFileSync(optionsPath, "utf8")) as Partial<ServiceOptions> | null; } catch { /* None yet, or damaged. */ }
  return { atLogin: saved?.atLogin === true, restartOnCrash: saved?.restartOnCrash === true };
}
const noAnswer = (port: number) => `the app is not answering at http://127.0.0.1:${port}. If you changed PORT, run \`bun run service restart\`.`;
const describeOptions = (options: ServiceOptions) => `Start at login: ${options.atLogin ? "on" : "off"}. Restart after a crash: ${options.restartOnCrash ? "on" : "off"}.`;

const { values: flags, positionals } = (() => {
  try {
    return parseArgs({
      args: process.argv.slice(2), allowPositionals: true, allowNegative: true,
      options: {
        "at-login": { type: "boolean" }, "restart-on-crash": { type: "boolean" },
        follow: { type: "boolean", short: "f" }, help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : error}\n\n${usage}`);
    process.exit(2);
  }
})();

function requestedOptions(): ServiceOptions {
  const saved = savedOptions();
  return { atLogin: flags["at-login"] ?? saved.atLogin, restartOnCrash: flags["restart-on-crash"] ?? saved.restartOnCrash };
}

/** A checkout that was moved or deleted cannot remove its own service, so this one may replace it. */
const abandoned = (state: ServiceState) => state.otherRoot !== null && !existsSync(join(state.otherRoot, "package.json"));

function ownState(manager: ServiceManager) {
  const state = manager.state();
  if (state.otherRoot !== null && !abandoned(state)) {
    throw new ServiceError(`The background service on this computer belongs to another checkout: ${state.otherRoot}\nRun \`bun run service remove\` there first. If it has no such command, switch it to a version that does.`);
  }
  return state;
}

/** Everything that can be wrong before the running service is touched. */
function prepare() {
  if (!existsSync(join(root, "dist", "index.html"))) throw new ServiceError("The app is not built yet. Run `bun run build` first.");
  if (unsafePath(root) || unsafePath(process.execPath)) throw new ServiceError("The path of this checkout or of bun contains a line break or another control character.");
  const settings = serviceSettings();
  const lost = settingNames.filter((name) => process.env[name] !== undefined && process.env[name] !== settings[name]);
  if (lost.length) console.warn(`Set in this shell but not used by the service: ${lost.join(", ")}. Add them to .env.local if the app needs them.`);
  const path = servicePath(process.env.PATH ?? "");
  return { port: servicePort(settings), path, bun: stableBun(path) };
}

async function start(manager: ServiceManager, { port, path, bun }: ReturnType<typeof prepare>) {
  const options = requestedOptions();
  const state = ownState(manager);
  if (state.pid !== null && !abandoned(state)) {
    const saved = savedOptions();
    if (options.atLogin !== saved.atLogin || options.restartOnCrash !== saved.restartOnCrash) {
      throw new ServiceError("The service is already running. Use `bun run service restart` with the same options to change them.");
    }
    console.log(`${await answers(port) ? `Already running at http://127.0.0.1:${port}.` : `Already running, but ${noAnswer(port)}`} ${describeOptions(options)}`);
    return;
  }
  if (state.loaded) await stop(manager);
  const { portIsFree } = await import("../server/update/job");
  if (!await portIsFree(port)) {
    const owner = await ownerOf(port);
    throw new ServiceError(`Port ${port} is already in use${owner ? ` by ${owner}` : ""}. Stop that process first.`);
  }
  resetRestarts();
  if (existsSync(logPath) && statSync(logPath).size > logLimitBytes) renameSync(logPath, `${logPath}.old`);
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(optionsPath, JSON.stringify(options));
  manager.start({ root, bun, path, logPath, restartOnCrash: options.restartOnCrash }, options.atLogin);

  let missing = 0;
  let ready = false;
  await until(async () => {
    ready = await answers(port);
    missing = manager.state().pid === null ? missing + 1 : 0;
    return ready || missing >= 4;
  }, startLimitMs);
  if (missing) {
    // Read the log first: stopping adds its own lines. Without the stop, it could keep crashing.
    const lines = logTail(15);
    if (manager.state().loaded) await stop(manager);
    throw new ServiceError(`The app did not stay up, so the service was stopped. Last lines of ${logPath}:\n${lines}`);
  }
  console.log(ready ? `Running at http://127.0.0.1:${port}. ${describeOptions(options)}` : `Started, but http://127.0.0.1:${port} does not answer yet. See \`bun run service logs\`.`);
  if (process.platform === "linux") console.log("systemd stops it when you log out, unless `loginctl enable-linger` is on for your account.");
}

async function stop(manager: ServiceManager) {
  manager.stop();
  if (!await until(() => !manager.state().loaded, stopLimitMs)) throw new ServiceError("The service did not stop in time. Try again, or check `bun run service status`.");
}

async function main() {
  const [command, ...extra] = positionals;
  if (flags.help || !command) return console.log(usage);
  const changesOptions = flags["at-login"] !== undefined || flags["restart-on-crash"] !== undefined;
  if (extra.length || (changesOptions && command !== "start" && command !== "restart") || (flags.follow !== undefined && command !== "logs")) {
    throw new ServiceError(`That command does not take those arguments.\n\n${usage}`);
  }
  if (command === "logs") {
    if (!existsSync(logPath)) return console.log("No log yet. The service has not run from this checkout.");
    if (!flags.follow) return console.log(logTail(40));
    await Bun.spawn(["tail", "-n", "40", "-F", logPath], { stdout: "inherit", stderr: "inherit" }).exited;
    return;
  }
  const manager = selectManager();
  if (command === "start") return start(manager, prepare());
  if (command === "restart") {
    const prepared = prepare();
    const state = ownState(manager);
    // Checked while the app still runs: a changed PORT must not cost the user a working app.
    const owner = state.pid === null ? null : await otherOwner(prepared.port, state.pid);
    if (owner) throw new ServiceError(`Port ${prepared.port} is already in use by ${owner}. The service was not touched.`);
    if (state.loaded) await stop(manager);
    return start(manager, prepared);
  }
  if (command === "stop") {
    const state = ownState(manager);
    if (state.loaded) await stop(manager);
    console.log(`${state.loaded ? "Stopped." : "Not running."}${state.atLogin ? " It starts again at your next login; use `bun run service remove` to prevent that." : ""}`);
    return;
  }
  if (command === "remove") {
    if (ownState(manager).loaded) await stop(manager);
    manager.remove();
    resetRestarts();
    rmSync(optionsPath, { force: true });
    console.log("Removed. The app's data and log are still in .usage-observatory/.");
    return;
  }
  if (command === "status") {
    const state = ownState(manager);
    let port: number | null = null;
    // A bad setting must not hide the rest.
    try { port = servicePort(serviceSettings()); } catch (error) { console.warn(error instanceof Error ? error.message : error); }
    const stoppedAt = state.pid === null ? gaveUp() : null;
    if (state.pid !== null) console.log(port === null ? `Running (pid ${state.pid}).` : `Running (pid ${state.pid}), ${await answers(port) ? `answering at http://127.0.0.1:${port}.` : noAnswer(port)}`);
    else if (stoppedAt !== null) console.log(`Stopped at ${new Date(stoppedAt).toLocaleString()} after ${maxRestarts} restarts in 10 minutes. See \`bun run service logs\`.`);
    else if (state.waiting) console.log("Stopped after a crash. It starts again in a few seconds.");
    else {
      const owner = port === null ? null : await ownerOf(port);
      console.log(`Not running.${owner ? ` Port ${port} is in use outside the service by ${owner}.` : ""}`);
    }
    if (abandoned(state)) console.log(`It was set up by a checkout that no longer exists: ${state.otherRoot}\nRun \`bun run service start\` to replace it, or \`remove\` to delete it.`);
    console.log(describeOptions({ ...savedOptions(), atLogin: state.atLogin }));
    console.log(`Log: ${logPath}`);
    return;
  }
  throw new ServiceError(`Unknown command: ${command}\n\n${usage}`);
}

await main().catch((error) => {
  console.error(error instanceof ServiceError ? error.message : error);
  process.exit(1);
});
