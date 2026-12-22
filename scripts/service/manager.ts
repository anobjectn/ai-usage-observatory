import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { launchdPlist, plistRootLine, systemdUnit, unitRootLine, type ServiceDefinition } from "./definition";

export type CommandRunner = (command: string[]) => { code: number; stdout: string; stderr: string };
export type ServiceState = { loaded: boolean; pid: number | null; atLogin: boolean; otherCheckout: boolean };

/** The part that differs between launchd and systemd. */
export type ServiceManager = {
  state(): ServiceState;
  /** Writes the definition and starts it. The service must not be loaded. */
  start(definition: ServiceDefinition, atLogin: boolean): void;
  stop(): void;
  /** Deletes the definition of a stopped service. */
  remove(): void;
};

export type ManagerContext = { label: string; root: string; home: string; uid: number; run: CommandRunner };

export class ServiceError extends Error {}

function must(run: CommandRunner, command: string[]) {
  const result = run(command);
  if (result.code !== 0) {
    throw new ServiceError(`\`${command.join(" ")}\` failed (${result.code}): ${(result.stderr || result.stdout).trim() || "no output"}`);
  }
  return result.stdout;
}

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const pidFrom = (text: string | undefined) => Number(text) > 0 ? Number(text) : null;

export function launchdManager({ label, root, home, uid, run }: ManagerContext): ServiceManager {
  const domain = `gui/${uid}`;
  /** launchd loads this directory at login, so only `--at-login` writes there. */
  const loginPath = join(home, "Library", "LaunchAgents", `${label}.plist`);
  const localPath = join(root, ".usage-observatory", "launchd.plist");
  const loginFile = () => existsSync(loginPath) ? readFileSync(loginPath, "utf8") : null;
  return {
    state() {
      const { code, stdout } = run(["launchctl", "print", `${domain}/${label}`]);
      const loaded = code === 0;
      const loadedPath = stdout.match(/^\tpath = (.+)$/m)?.[1];
      const installed = loginFile();
      const foreignFile = installed !== null && !installed.includes(plistRootLine(root));
      return {
        loaded,
        pid: loaded ? pidFrom(stdout.match(/^\tpid = (\d+)$/m)?.[1]) : null,
        atLogin: installed !== null && !foreignFile,
        otherCheckout: foreignFile || (loaded && loadedPath !== localPath && loadedPath !== loginPath),
      };
    },
    start(definition, atLogin) {
      const path = atLogin ? loginPath : localPath;
      rmSync(atLogin ? localPath : loginPath, { force: true });
      write(path, launchdPlist(label, definition));
      must(run, ["launchctl", "bootstrap", domain, path]);
    },
    stop() { must(run, ["launchctl", "bootout", `${domain}/${label}`]); },
    remove() {
      rmSync(loginPath, { force: true });
      rmSync(localPath, { force: true });
    },
  };
}

export function systemdManager({ label, root, home, run }: ManagerContext): ServiceManager {
  const unit = `${label}.service`;
  const unitPath = join(home, ".config", "systemd", "user", unit);
  const systemctl = (...args: string[]) => ["systemctl", "--user", ...args];
  return {
    state() {
      const properties = new Map(run(systemctl("show", unit, "--property=ActiveState,MainPID")).stdout
        .split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)] as const));
      return {
        loaded: !["", "inactive", "failed"].includes(properties.get("ActiveState") ?? ""),
        pid: pidFrom(properties.get("MainPID")),
        atLogin: run(systemctl("is-enabled", unit)).stdout.trim() === "enabled",
        otherCheckout: existsSync(unitPath) && !readFileSync(unitPath, "utf8").split("\n").includes(unitRootLine(root)),
      };
    },
    start(definition, atLogin) {
      write(unitPath, systemdUnit(definition));
      must(run, systemctl("daemon-reload"));
      must(run, systemctl(atLogin ? "enable" : "disable", unit));
      must(run, systemctl("start", unit));
    },
    stop() { must(run, systemctl("stop", unit)); },
    remove() {
      if (!existsSync(unitPath)) return;
      must(run, systemctl("disable", unit));
      rmSync(unitPath, { force: true });
      must(run, systemctl("daemon-reload"));
    },
  };
}
