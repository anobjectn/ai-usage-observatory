/** What launchd or systemd runs for `bun run service`: the ordinary launcher, plus a restart limit. */
import { join } from "node:path";
import { repoRoot } from "../server/update/git";
import { allowStart, maxRestarts, restartWindowMs } from "./service/crash-limit";

console.log(`[${new Date().toISOString()}] AI Usage Observatory service starting.`);
if (process.argv.includes("--restart-on-crash") && !allowStart(join(repoRoot, ".usage-observatory"))) {
  console.error(`Stopped after ${maxRestarts} restarts within ${restartWindowMs / 60_000} minutes. Fix the problem above, then run \`bun run service start\`.`);
  // A successful exit is what tells the service manager not to try again.
  process.exit(0);
}
await import("./launcher");
