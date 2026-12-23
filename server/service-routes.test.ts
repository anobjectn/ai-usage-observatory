import { afterEach, expect, test } from "bun:test";
import type { ServiceOptions } from "../scripts/service/definition";
import { ServiceError, type ServiceManager, type ServiceState } from "../scripts/service/manager";
import type { BackgroundServiceStatus } from "../src/types";
import { createRequestHandler } from "./app";
import { createServiceRoutes, type ServiceRouteOptions } from "./service-routes";

const originalHosts = process.env.USAGE_OBSERVATORY_ALLOWED_HOSTS;
const originalRemote = process.env.USAGE_OBSERVATORY_REMOTE_UPDATES;
afterEach(() => {
  for (const [name, value] of [["USAGE_OBSERVATORY_ALLOWED_HOSTS", originalHosts], ["USAGE_OBSERVATORY_REMOTE_UPDATES", originalRemote]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const noSnapshot = async () => { throw new Error("No snapshot for service routes"); };

/** An app that runs as the service with pid 42, unless `state` says otherwise. */
function fixture({ live = false, state = {}, manager = {}, ...route }: { live?: boolean; state?: Partial<ServiceState>; manager?: Partial<ServiceManager> } & Omit<Partial<ServiceRouteOptions>, "manager"> = {}) {
  const calls: string[] = [];
  let saved: ServiceOptions = { atLogin: false, restartOnCrash: false };
  const current: ServiceState = { loaded: true, pid: 42, waiting: false, atLogin: false, otherRoot: null, ...state };
  const forbidden = () => { throw new Error("The route must not start, stop or remove the service"); };
  const fake: ServiceManager = {
    state: () => current, start: forbidden, stop: forbidden, remove: forbidden,
    setAtLogin: (on) => { calls.push(`login ${on}`); current.atLogin = on; },
    ...(live && { setRestartOnCrash: (definition) => void calls.push(`crash ${definition.restartOnCrash}`) }),
    ...manager,
  };
  const routes = createServiceRoutes({
    port: 4318, launcherPid: 42, manager: () => fake, updating: async () => false,
    options: { read: () => saved, save: (options) => { saved = options; } },
    restart: async (options) => { calls.push(`restart ${JSON.stringify(options)}`); return null; },
    countRestarts: (on) => void calls.push(`count ${on}`),
    ...route,
  });
  const handle = createRequestHandler({ getSnapshot: noSnapshot, refresh: noSnapshot } as never, undefined, routes);
  const get = async (host = "127.0.0.1:4318") => await (await handle(new Request(`http://${host}/api/service`, { headers: { host } }))).json() as BackgroundServiceStatus;
  const post = (body: unknown, headers: Record<string, string> = {}) => handle(new Request("http://127.0.0.1:4318/api/service", {
    method: "POST",
    headers: { host: "127.0.0.1:4318", origin: "http://127.0.0.1:4318", "content-type": "application/json", "x-observatory-action": "service", ...headers },
    body: JSON.stringify(body),
  }));
  return { calls, get, post, saved: () => saved };
}

test("start at login changes in place and is remembered", async () => {
  const { calls, get, post, saved } = fixture();
  expect(await get()).toMatchObject({ state: "active", pid: 42, atLogin: false, restartOnCrash: false, canChange: true, crashOptionRestarts: true });
  const reply = await post({ atLogin: true });
  expect(reply.status).toBe(200);
  expect(await reply.json()).toMatchObject({ atLogin: true, restartOnCrash: false, restarting: false });
  expect(saved()).toEqual({ atLogin: true, restartOnCrash: false });
  // The same choice again does nothing.
  expect((await post({ atLogin: true })).status).toBe(200);
  expect(calls).toEqual(["login true"]);
});

test("the crash option applies in place where the service manager allows it", async () => {
  const { calls, get, post } = fixture({ live: true });
  expect((await get()).crashOptionRestarts).toBe(false);
  expect(await (await post({ restartOnCrash: true })).json()).toMatchObject({ restartOnCrash: true, restarting: false });
  expect(calls).toEqual(["count true", "crash true"]);
});

test("the crash option restarts the app elsewhere, once, and reports a failed restart", async () => {
  let finish!: (error: string | null) => void;
  const requested: ServiceOptions[] = [];
  const { get, post, saved } = fixture({
    state: { atLogin: true },
    restart: (options) => { requested.push(options); return new Promise((resolve) => { finish = resolve; }); },
  });
  const reply = await post({ restartOnCrash: true });
  expect(reply.status).toBe(202);
  expect(await reply.json()).toMatchObject({ pid: 42, restarting: true });
  // The login choice on disk goes along, so that the restart cannot revert it.
  expect(requested).toEqual([{ atLogin: true, restartOnCrash: true }]);
  expect((await post({ atLogin: false })).status).toBe(409);
  finish("Port 4318 is already in use");
  await Bun.sleep(0);
  expect(await get()).toMatchObject({ restarting: false, restartError: "Port 4318 is already in use", restartOnCrash: false });
  // The command saves the choice when it starts the service, not this server.
  expect(saved().restartOnCrash).toBe(false);
  expect((await post({ atLogin: false })).status).toBe(200);
  expect((await get()).restartError).toBeNull();
});

test("a change that fails keeps the previous choice", async () => {
  const { post, get, saved } = fixture({ manager: { setAtLogin: () => { throw new ServiceError("disk full"); } } });
  const reply = await post({ atLogin: true });
  expect(reply.status).toBe(500);
  expect(await reply.json()).toMatchObject({ message: "disk full" });
  expect(saved()).toEqual({ atLogin: false, restartOnCrash: false });
  expect((await get()).atLogin).toBe(false);
});

test("an app that is not the service can read the state but change nothing", async () => {
  for (const [options, expected] of [
    [{ launcherPid: null }, { state: "inactive", message: expect.stringContaining("Another copy") }],
    [{ launcherPid: null, state: { loaded: false, pid: null } }, { state: "inactive", message: null }],
    [{ state: { otherRoot: "/other" } }, { state: "inactive", message: expect.stringContaining("/other") }],
    [{ manager: { state: () => { throw new ServiceError("launchctl failed"); } } }, { state: "failed", message: "launchctl failed" }],
  ] as const) {
    const { calls, get, post } = fixture(options);
    expect(await get()).toMatchObject({ ...expected, atLogin: false, restartOnCrash: false });
    expect((await post({ atLogin: true })).status).toBe(409);
    expect(calls).toEqual([]);
  }
  const routes = createServiceRoutes({ port: 4318, manager: () => null });
  expect(await (await routes(new Request("http://127.0.0.1:4318/api/service"))).json()).toMatchObject({ state: "unsupported" });
});

test("no change while an update runs", async () => {
  const { calls, post } = fixture({ updating: async () => true });
  expect((await post({ restartOnCrash: true })).status).toBe(409);
  expect(calls).toEqual([]);
});

test("rejects other origins, missing headers, malformed bodies, and other computers", async () => {
  process.env.USAGE_OBSERVATORY_ALLOWED_HOSTS = "mac.tailnet.ts.net";
  // Remote updates are a separate permission.
  process.env.USAGE_OBSERVATORY_REMOTE_UPDATES = "1";
  const { calls, get, post } = fixture();
  expect((await post({ atLogin: true }, { origin: "http://localhost:3000" })).status).toBe(403);
  expect((await post({ atLogin: true }, { "x-observatory-action": "update" })).status).toBe(403);
  expect((await post({ atLogin: true }, { "content-type": "text/plain" })).status).toBe(415);
  expect((await post({ atLogin: true }, { origin: "https://mac.tailnet.ts.net" })).status).toBe(403);
  for (const body of [{}, { atLogin: "yes" }, { atLogin: true, restartOnCrash: true }, { other: true }, []]) expect((await post(body)).status).toBe(400);
  expect((await get("mac.tailnet.ts.net")).canChange).toBe(false);
  expect(calls).toEqual([]);
});
