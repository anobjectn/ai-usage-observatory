# Keep the app running in the background

`bun run start` lasts only as long as whatever started it. Close that terminal and the app stops.
The same applies when a coding agent started it: some agent tools stop everything a session
launched when the session closes, including processes detached with `nohup`, `disown` or `setsid`.

`bun run service` runs the same app under your system's service manager instead: `launchd` on
macOS, `systemd` on Linux. It is optional, and `bun run start` works as before.

## Commands

Run these from your checkout. [Install and build the app](../README.md#first-time-setup) first.

| Command | What it does |
| --- | --- |
| `bun run service start` | Starts the app in the background and waits until it answers |
| `bun run service stop` | Stops it |
| `bun run service restart` | Stops it, then starts it again |
| `bun run service status` | Shows whether it runs, its address, its options and its log |
| `bun run service logs` | Shows the last log lines. Add `--follow` to keep watching |
| `bun run service remove` | Stops it and deletes what the command set up. Your data stays |

Then open <http://127.0.0.1:4318>.

## Options

Both are off unless you turn them on with `start` or `restart`. The app remembers your choice.

- `--at-login` also starts the app when you log in. Turn it off with `--no-at-login`.
- `--restart-on-crash` starts the app again after a crash, at most 5 times in 10 minutes, so a
  broken build cannot loop forever. Turn it off with `--no-restart-on-crash`. macOS cannot apply
  that limit if the checkout itself is gone; it keeps trying until you run `remove`.

```bash
bun run service restart --at-login --restart-on-crash
```

Without these options, the app stays down after a crash, logout or reboot until you start it.
`stop` applies until your next login when `--at-login` is on. Use `remove` to end it for good.

## Good to know

- **Settings:** The service reads `.env.local`, not variables exported in your shell. `start`
  warns about exported app settings and agent data folders that it will not use.
- **PATH:** `start` and `restart` save the `PATH` of the terminal you use, so that updates can find
  `git`. Run `restart` after you move or reinstall those tools.
- **Updates:** In-app updates work as they do with `bun run start`. When the app asks you to
  restart `bun run start`, use `bun run service restart`.
- **One checkout:** Only one checkout per user account can use the service at a time. Run `remove`
  before you move or delete it. If you forgot, run `start` or `remove` in any other checkout.
- **Linux:** systemd stops your services when you log out. To keep them, run
  `loginctl enable-linger`.

## If something goes wrong

| Message | What to do |
| --- | --- |
| `Port 4318 is already in use` | Another copy is running. The message names its process; stop that one first. |
| `The app did not stay up` | Fix the error in the log lines below the message, then run `start` again. |
| `Stopped … after 5 restarts` | Fix the error in `bun run service logs`, then run `start`. |
| `belongs to another checkout` | Run `bun run service remove` in the checkout the message names. |
| `restarts cannot be counted` in the log | Check that the disk is not full and that you can write to `.usage-observatory/`. |
| `Operation not permitted` in the log (macOS) | macOS may block background apps from Desktop, Documents and Downloads. Move the checkout elsewhere. |
| `Recovered stale launcher lock` in the log | Nothing. The last run was cut off, and the launcher cleaned up after it. |

Files: `.usage-observatory/service.log` and `service.json` hold the log and your options. A log over
5 MB moves to `service.log.old` at the next `start`. The
service definition is `.usage-observatory/launchd.plist` on macOS, or
`~/Library/LaunchAgents/local.ai-usage-observatory.plist` with `--at-login`. On Linux it is
`~/.config/systemd/user/ai-usage-observatory.service`.
