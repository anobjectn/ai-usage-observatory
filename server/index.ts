import { createRequestHandler } from "./app";
import { serverPort } from "./server-port";
import { managedByLauncher } from "./update/ipc";
import { initBootIdentity } from "./update/version";

const managed = managedByLauncher();
const configuredLauncherPid = Number(process.env.USAGE_OBSERVATORY_LAUNCHER_PID);
const expectedLauncherPid = Number.isSafeInteger(configuredLauncherPid) && configuredLauncherPid > 1
  ? configuredLauncherPid
  : process.ppid;

// If the launcher died before or during async boot (including an older launcher that omitted
// USAGE_OBSERVATORY_LAUNCHER_PID and already reparented this process to PID 1), exit before
// binding the port so we never become a permanent orphan.
if (managed && (expectedLauncherPid <= 1 || process.ppid !== expectedLauncherPid)) process.exit(0);
await initBootIdentity();
if (managed && (expectedLauncherPid <= 1 || process.ppid !== expectedLauncherPid)) process.exit(0);

// Exceed the 60 s ccusage subprocess ceiling and 14 s forced quota timeout so
// Bun's 10 s default idle timeout never closes a healthy slow refresh early.
const server = Bun.serve({ hostname: "127.0.0.1", port: serverPort, idleTimeout: 70, fetch: createRequestHandler() });
console.log(`AI Usage Observatory listening on http://${server.hostname}:${server.port}`);

// The launcher runs this server in its own process group. If the launcher dies without stopping
// it, the server exits instead of holding the port as an orphan.
if (managed) {
  setInterval(() => { if (process.ppid !== expectedLauncherPid) process.exit(0); }, 2000).unref();
}
