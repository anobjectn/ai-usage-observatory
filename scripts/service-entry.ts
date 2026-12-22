/** What launchd or systemd runs for `bun run service`: the ordinary launcher, plus a restart limit.
 * The limit runs before any app code loads, so that broken app code cannot get around it. */
import { join } from "node:path";
import { allowStart, maxRestarts, restartWindowMs } from "./service/crash-limit";

console.log(`[${new Date().toISOString()}] AI Usage Observatory service starting.`);
if (process.argv.includes("--restart-on-crash")) {
  let refusal = "";
  try {
    if (!allowStart(join(import.meta.dir, "..", ".usage-observatory"))) {
      refusal = `Stopped after ${maxRestarts} restarts within ${restartWindowMs / 60_000} minutes. Fix the problem above, then run \`bun run service start\`.`;
    }
  } catch (error) {
    refusal = `Stopped: restarts cannot be counted (${error instanceof Error ? error.message : error}).`;
  }
  if (refusal) {
    console.error(refusal);
    // A successful exit is what tells the service manager not to try again.
    process.exit(0);
  }
}
await import("./launcher");
