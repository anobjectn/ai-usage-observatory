import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { launchdPlist, plistRoot, systemdUnit, unitRoot, type ServiceDefinition } from "./definition";

export type CommandRunner = (command: string[]) => { code: number; stdout: string; stderr: string };
export type ServiceState = { loaded: boolean; pid: number | null; waiting: boolean; atLogin: boolean; otherRoot: string | null };

/** `launchctl print` exits with this when the service is not loaded. */
const launchdNotFound = 113;
/** `launchctl bootout` exits with this when the service is still shutting down. */
const launchdInProgress = 36;

/** The part that differs between launchd and systemd. */
export type ServiceManager = {
  state(): ServiceState;
  /** Writes the definition and starts it. The service must not be loaded. */
  start(definition: ServiceDefinition, atLogin: boolean): void;
  stop(): void;
  /** Applies to the next login. A running service keeps running. */
  setAtLogin(on: boolean): void;
  /** Replaces the restart rule of a running service. launchd reads it only when it loads the
   * service, so there it takes a stop and a start instead. */
  setRestartOnCrash?(definition: ServiceDefinition): void;
  /** Deletes the definition of a stopped service. */
  remove(): void;
};

export type ManagerContext = { label: string; root: string; home: string; uid: number; run: CommandRunner };

export class ServiceError extends Error {}

function must(run: CommandRunner, command: string[], accept?: number) {
  const result = run(command);
  if (result.code !== 0 && result.code !== accept) {
    throw new ServiceError(`\`${command.join(" ")}\` failed (${result.code}): ${(result.stderr || result.stdout).trim() || "no output"}`);
  }
  return result;
}

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  // The rename replaces a symlink itself. Writing in place would change the file it points to.
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
}

/** The checkout named in an installed definition, or `root` when none is installed. */
function installedRoot(path: string, root: string, parse: (text: string) => string | null) {
  if (!existsSync(path)) return root;
  const owner = parse(readFileSync(path, "utf8"));
  if (owner === null) throw new ServiceError(`${path} was not written by \`bun run service\`. Move it away first.`);
  return owner;
}

const pidFrom = (text: string | undefined) => Number(text) > 0 ? Number(text) : null;

export function launchdManager({ label, root, home, uid, run }: ManagerContext): ServiceManager {
  const domain = `gui/${uid}`;
  /** launchd loads this directory at login, so only `--at-login` writes there. */
  const loginPath = join(home, "Library", "LaunchAgents", `${label}.plist`);
  const localPath = join(root, ".usage-observatory", "launchd.plist");
  return {
    state() {
      const { code, stdout } = must(run, ["launchctl", "print", `${domain}/${label}`], launchdNotFound);
      const loaded = code === 0;
      const loadedRoot = loaded ? stdout.match(/^\tworking directory = (.+)$/m)?.[1] ?? root : root;
      const loginRoot = installedRoot(loginPath, root, plistRoot);
      // Only for its signature: a moved checkout carries this file along with its old path.
      installedRoot(localPath, root, plistRoot);
      return {
        loaded,
        pid: loaded ? pidFrom(stdout.match(/^\tpid = (\d+)$/m)?.[1]) : null,
        waiting: loaded && /^\tstate = spawn scheduled$/m.test(stdout),
        atLogin: existsSync(loginPath),
        otherRoot: [loadedRoot, loginRoot].find((owner) => owner !== root) ?? null,
      };
    },
    start(definition, atLogin) {
      const path = atLogin ? loginPath : localPath;
      rmSync(atLogin ? localPath : loginPath, { force: true });
      write(path, launchdPlist(label, definition));
      must(run, ["launchctl", "bootstrap", domain, path]);
    },
    stop() { must(run, ["launchctl", "bootout", `${domain}/${label}`], launchdInProgress); },
    setAtLogin(on) {
      const [from, to] = on ? [localPath, loginPath] : [loginPath, localPath];
      if (!existsSync(from)) throw new ServiceError(`${from} is missing. Run \`bun run service restart\` to write it again.`);
      write(to, readFileSync(from, "utf8"));
      rmSync(from);
    },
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
      const properties = new Map(must(run, systemctl("show", unit, "--property=ActiveState,MainPID")).stdout
        .split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)] as const));
      const owner = installedRoot(unitPath, root, unitRoot);
      return {
        loaded: !["", "inactive", "failed"].includes(properties.get("ActiveState") ?? ""),
        pid: pidFrom(properties.get("MainPID")),
        waiting: properties.get("ActiveState") === "activating",
        atLogin: run(systemctl("is-enabled", unit)).stdout.trim() === "enabled",
        otherRoot: owner === root ? null : owner,
      };
    },
    start(definition, atLogin) {
      write(unitPath, systemdUnit(definition));
      must(run, systemctl("daemon-reload"));
      must(run, systemctl(atLogin ? "enable" : "disable", unit));
      // Earlier starts must not count against one that a person asked for. Fails when there were none.
      run(systemctl("reset-failed", unit));
      must(run, systemctl("start", unit));
    },
    stop() { must(run, systemctl("stop", unit)); },
    setAtLogin(on) { must(run, systemctl(on ? "enable" : "disable", unit)); },
    setRestartOnCrash(definition) {
      write(unitPath, systemdUnit(definition));
      must(run, systemctl("daemon-reload"));
    },
    remove() {
      if (!existsSync(unitPath)) return;
      must(run, systemctl("disable", unit));
      rmSync(unitPath, { force: true });
      must(run, systemctl("daemon-reload"));
    },
  };
}
