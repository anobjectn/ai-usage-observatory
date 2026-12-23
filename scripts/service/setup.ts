/** What `bun run service` and the app's own settings dialog both need. Imports no app code. */
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ServiceOptions } from "./definition";
import { launchdManager, ServiceError, systemdManager, type CommandRunner, type ServiceManager } from "./manager";

export const root = join(import.meta.dir, "..", "..");
export const stateDir = join(root, ".usage-observatory");
export const optionsPath = join(stateDir, "service.json");
export const logPath = join(stateDir, "service.log");

export const run: CommandRunner = (command) => {
  const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe", env: { ...process.env, LC_ALL: "C" } });
  return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
};

/** Null when this computer has neither launchd nor systemd. */
export function selectManager(): ServiceManager | null {
  // These let the end-to-end test run beside a real service.
  const testLabel = process.env.USAGE_OBSERVATORY_TEST_SERVICE_LABEL;
  if (testLabel !== undefined && !/^[\w.-]+$/.test(testLabel)) throw new ServiceError("USAGE_OBSERVATORY_TEST_SERVICE_LABEL is not a plain name.");
  const home = (testLabel && process.env.USAGE_OBSERVATORY_TEST_SERVICE_HOME) || homedir();
  const context = { root, home, uid: process.getuid?.() ?? 0, run };
  if (process.platform === "darwin") return launchdManager({ ...context, label: testLabel ?? "local.ai-usage-observatory" });
  if (process.platform === "linux" && Bun.which("systemctl")) return systemdManager({ ...context, label: testLabel ?? "ai-usage-observatory" });
  return null;
}

/** Prefers the stable `bun` on PATH: the resolved binary can be a versioned path that an upgrade deletes. */
export function stableBun(path: string) {
  const found = Bun.which("bun", { PATH: path });
  return found && realpathSync(found) === realpathSync(process.execPath) ? found : process.execPath;
}

/** Only a literal `true` turns an option on, so a damaged file cannot. */
export function savedOptions(): ServiceOptions {
  let saved: Partial<ServiceOptions> | null = null;
  try { saved = JSON.parse(readFileSync(optionsPath, "utf8")) as Partial<ServiceOptions> | null; } catch { /* None yet, or damaged. */ }
  return { atLogin: saved?.atLogin === true, restartOnCrash: saved?.restartOnCrash === true };
}

export function saveOptions(options: ServiceOptions) {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(optionsPath, JSON.stringify(options));
}
