import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

/** Both default to off: a plain `start` adds nothing to login and never restarts by itself. */
export type ServiceOptions = { atLogin: boolean; restartOnCrash: boolean };
export const defaultOptions: ServiceOptions = { atLogin: false, restartOnCrash: false };

export type ServiceDefinition = {
  root: string;
  bun: string;
  path: string;
  logPath: string;
  restartOnCrash: boolean;
};

/** The launcher gives the server 10 s to stop, so the service manager must wait longer. */
const stopTimeoutSeconds = 20;
const restartDelaySeconds = 10;

/** `bun run` prepends project and temporary directories that a long-lived service must not keep. */
export function servicePath(path: string, exists: (directory: string) => boolean = existsSync, temporary = tmpdir()) {
  const temporaryRoots = [temporary, "/tmp", "/private/tmp"].map((root) => root.replace(/\/+$/, ""));
  return [...new Set(path.split(":"))].filter((directory) =>
    isAbsolute(directory)
    && !unsafePath(directory)
    && !directory.replace(/\/+$/, "").endsWith("/node_modules/.bin")
    && !temporaryRoots.some((root) => directory === root || directory.startsWith(`${root}/`))
    && exists(directory)).join(":");
}

function entryArguments(definition: ServiceDefinition) {
  return [join(definition.root, "scripts", "service-entry.ts"), ...(definition.restartOnCrash ? ["--restart-on-crash"] : [])];
}

const xml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const string = (text: string) => `<string>${xml(text)}</string>`;

/** In both definitions. A file without it is not ours to replace or delete. */
const signature = "Written by `bun run service`.";
/** The checkout an installed definition runs from, or null when this command did not write it. */
export function plistRoot(plist: string) {
  if (!plist.includes(signature)) return null;
  const root = plist.match(/<key>WorkingDirectory<\/key><string>(.*)<\/string>/)?.[1];
  return root?.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&") ?? null;
}

export function launchdPlist(label: string, definition: ServiceDefinition) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${signature} Manual changes are lost on the next start. -->
<plist version="1.0">
<dict>
  <key>Label</key>${string(label)}
  <key>ProgramArguments</key>
  <array>
    ${[definition.bun, ...entryArguments(definition)].map(string).join("\n    ")}
  </array>
  <key>WorkingDirectory</key>${string(definition.root)}
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>${string(definition.path)}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>${definition.restartOnCrash ? "<dict><key>SuccessfulExit</key><false/></dict>" : "<false/>"}
  <key>ThrottleInterval</key><integer>${restartDelaySeconds}</integer>
  <key>ExitTimeOut</key><integer>${stopTimeoutSeconds}</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key>${string(definition.logPath)}
  <key>StandardErrorPath</key>${string(definition.logPath)}
</dict>
</plist>
`;
}

const specifier = (text: string) => text.replaceAll("%", "%%");
const quoted = (text: string) => `"${specifier(text).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
/** Only command lines expand `$`. */
const argument = (text: string) => quoted(text).replaceAll("$", "$$$$");

export const unitRoot = (unit: string) => !unit.includes(signature) ? null : unit.match(/^WorkingDirectory=(.+)$/m)?.[1].replaceAll("%%", "%") ?? null;

/** Line breaks would end a line of the unit file early. */
export const unsafePath = (path: string) => /[\x00-\x1f\x7f]/.test(path);

export function systemdUnit(definition: ServiceDefinition) {
  return `# ${signature} Manual changes are lost on the next start.
[Unit]
Description=AI Usage Observatory
# Backstop for a service that fails before it can count its own restarts.
StartLimitIntervalSec=600
StartLimitBurst=8

[Service]
Type=simple
WorkingDirectory=${specifier(definition.root)}
Environment=${quoted(`PATH=${definition.path}`)}
ExecStart=${[definition.bun, ...entryArguments(definition)].map(argument).join(" ")}
Restart=${definition.restartOnCrash ? "on-failure" : "no"}
RestartSec=${restartDelaySeconds}
TimeoutStopSec=${stopTimeoutSeconds}
KillMode=mixed
StandardOutput=append:${specifier(definition.logPath)}
StandardError=append:${specifier(definition.logPath)}

[Install]
WantedBy=default.target
`;
}
