/** What launchd or systemd runs for `bun run service`: the ordinary launcher, plus a restart limit.
 * The limit runs before any app code loads, so that broken app code cannot get around it. */
import { join } from "node:path";

console.log(`[${new Date().toISOString()}] AI Usage Observatory service starting.`);
if (process.argv.includes("--restart-on-crash")) {
  let refusal = "";
  try {
    // Loaded here so that a missing or broken counter is refused like any other failure to count.
    const { allowStart, clearStarts, maxRestarts, restartWindowMs } = await import("./service/crash-limit");
    const stateDir = join(import.meta.dir, "..", ".usage-observatory");
    if (allowStart(stateDir)) {
      // After a clean exit, such as a logout, the next start is not a restart after a crash.
      process.on("exit", (code) => {
        // An error here would turn the clean exit into a failed one, and start the app again.
        try { if (code === 0) clearStarts(stateDir); } catch { /* The next start counts as a restart. */ }
      });
    } else {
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
