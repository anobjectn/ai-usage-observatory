import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { allowStart, clearStarts } from "../scripts/service/crash-limit";
import { servicePath, type ServiceOptions } from "../scripts/service/definition";
import type { ServiceManager } from "../scripts/service/manager";
import { logPath, root, savedOptions, saveOptions, selectManager, stableBun, stateDir } from "../scripts/service/setup";
import type { BackgroundServiceStatus, UpdateStatus } from "../src/types";
import { requestHostIsLoopback, requestOriginIsRemote } from "./request-host";
import { launcherRequest, managedByLauncher } from "./update/ipc";
import { readControlPost, updateJson } from "./update/policy";

export type ServiceRouteOptions = {
  port: number;
  /** The process that the service manager would know. Null when no launcher runs this server. */
  launcherPid?: number | null;
  manager?: () => ServiceManager | null;
  options?: { read: () => ServiceOptions; save: (options: ServiceOptions) => void };
  updating?: () => Promise<boolean>;
  /** Resolves with an error when the restart fails while this server still runs. */
  restart?: (options: ServiceOptions) => Promise<string | null>;
  /** Starts a new count of restarts, or drops it. */
  countRestarts?: (on: boolean) => void;
};

async function updateRuns() {
  const reply = await launcherRequest("status");
  if (reply.status !== 200) throw new Error("The launcher did not say whether an update is running. Try again.");
  return (reply.body as UpdateStatus).blockingReason === "job-active";
}

/** The restart ends this server, so a separate process does it. Its own process group keeps it out
 * of the launcher's stop signal and of launchd's cleanup, and its output goes to a file because a
 * pipe to this server would break halfway. */
async function restartService(options: ServiceOptions) {
  const flag = (name: string, on: boolean) => `--${on ? "" : "no-"}${name}`;
  mkdirSync(stateDir, { recursive: true });
  const outputPath = join(stateDir, "service-restart.log");
  const output = openSync(outputPath, "w");
  try {
    const child = Bun.spawn(
      [process.execPath, join(root, "scripts", "service.ts"), "restart", flag("at-login", options.atLogin), flag("restart-on-crash", options.restartOnCrash)],
      { cwd: root, stdin: "ignore", stdout: output, stderr: output, detached: true },
    );
    if (await child.exited === 0) return null;
  } finally { closeSync(output); }
  return readFileSync(outputPath, "utf8").trim() || "The service could not be restarted.";
}

function countRestarts(on: boolean) {
  clearStarts(stateDir);
  if (on) allowStart(stateDir);
}

const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

/** `/api/service`: the startup options of `bun run service`, for the app it runs. It cannot start,
 * stop or set up the service; that takes a terminal. */
export function createServiceRoutes(route: ServiceRouteOptions) {
  const launcherPid = route.launcherPid !== undefined ? route.launcherPid : managedByLauncher() ? process.ppid : null;
  const selected = route.manager ?? selectManager;
  const options = route.options ?? { read: savedOptions, save: saveOptions };
  let busy = false;
  let restarting = false;
  let restartError: string | null = null;

  function read(canChange: boolean): BackgroundServiceStatus {
    const base = { message: null, pid: null, atLogin: false, restartOnCrash: false, canChange, crashOptionRestarts: false, restarting, restartError };
    try {
      const manager = selected();
      if (!manager) return { ...base, state: "unsupported" };
      const state = manager.state();
      if (state.otherRoot !== null) return { ...base, state: "inactive", message: `The background service on this computer belongs to another checkout: ${state.otherRoot}` };
      if (state.pid === null || state.pid !== launcherPid) {
        return { ...base, state: "inactive", message: state.pid === null ? null : "Another copy of the app runs as the background service. Open that one to change its settings." };
      }
      return {
        ...base, state: "active", pid: state.pid, atLogin: state.atLogin, restartOnCrash: options.read().restartOnCrash,
        crashOptionRestarts: !manager.setRestartOnCrash,
      };
    } catch (error) { return { ...base, state: "failed", message: reason(error) }; }
  }

  /** The choice is saved first: a later restart must not bring back an option that was turned off. */
  function change(next: ServiceOptions, apply: () => void) {
    const previous = options.read();
    options.save(next);
    try { apply(); }
    catch (error) {
      options.save(previous);
      throw error;
    }
  }

  async function post(request: Request): Promise<Response> {
    const input = await readControlPost(request, "service", route.port);
    if (!input.ok) return input.response;
    if (requestOriginIsRemote(request.headers)) return updateJson({ error: "remote-change-disabled", message: "These settings can be changed only from the computer that runs the app." }, 403);
    const [[name, on] = [], ...extra] = Object.entries(input.body);
    if (extra.length || (name !== "atLogin" && name !== "restartOnCrash") || typeof on !== "boolean") {
      return updateJson({ error: "invalid-body", message: "Expected { atLogin: <boolean> } or { restartOnCrash: <boolean> }" }, 400);
    }
    if (busy || restarting) return updateJson({ error: "busy", message: "Another change is still being applied." }, 409);
    busy = true;
    try {
      const current = read(true);
      if (current.state !== "active") return updateJson({ error: "not-active", message: current.message ?? "This app does not run as the background service." }, 409);
      if (await (route.updating ?? updateRuns)()) return updateJson({ error: "job-active", message: "An update is running. Try again when it is done." }, 409);
      restartError = null;
      if (current[name] === on) return updateJson(read(true));
      const manager = selected()!;
      const next = { atLogin: current.atLogin, restartOnCrash: current.restartOnCrash, [name]: on };
      if (name === "atLogin") change(next, () => manager.setAtLogin(on));
      else if (manager.setRestartOnCrash) {
        const path = servicePath(process.env.PATH ?? "");
        change(next, () => {
          (route.countRestarts ?? countRestarts)(on);
          manager.setRestartOnCrash!({ root, bun: stableBun(path), path, logPath, restartOnCrash: on });
        });
      } else {
        restarting = true;
        void (route.restart ?? restartService)(next).catch(reason).then((error) => {
          restartError = error;
          restarting = false;
        });
        return updateJson(read(true), 202);
      }
      return updateJson(read(true));
    } catch (error) {
      return updateJson({ error: "service-error", message: reason(error) }, 500);
    } finally { busy = false; }
  }

  return async (request: Request): Promise<Response> => {
    if (request.method === "GET") return updateJson(read(requestHostIsLoopback(request.headers.get("host"))));
    if (request.method === "POST") return post(request);
    return updateJson({ error: "Not found" }, 404);
  };
}
