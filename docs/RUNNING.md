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
| `bun run service start` | Starts the app in the background and waits up to a minute until it answers |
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

You can also switch both in the app: select **Background service** in the sidebar. This works only
in a browser on the same computer, and only once the app runs as the service. **Start at login**
changes at once. On macOS, a change to **Restart after a crash** restarts the app.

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
  before you move or delete it. If you forgot, run `start` or `remove` in any other checkout, or
  use the commands under [Remove it by hand](#remove-it-by-hand).
- **Linux:** systemd stops your services when you log out. To keep them, run
  `loginctl enable-linger`.

## If something goes wrong

| Message | What to do |
| --- | --- |
| `Port 4318 is already in use` | Another copy is running. Stop that one first; the message names its process when it can. |
| `The app did not stay up` | Fix the error in the log lines below the message, then run `start` again. Your options are kept, including start at login. |
| `Stopped … after 5 restarts` | Fix the error in `bun run service logs`, then run `start`. |
| `belongs to another checkout` | Run `bun run service remove` in the checkout the message names. |
| `was not written by` | A service file with the same name exists that this command did not create. Move it away if you do not need it. |
| `restarts cannot be counted` in the log | Check that the disk is not full and that you can write to `.usage-observatory/`. |
| `Operation not permitted` in the log (macOS) | macOS may block background apps from Desktop, Documents and Downloads. Move the checkout elsewhere. |
| `The app did not come back` in the app | A restart from the app's settings failed. Run `bun run service status`, and see `.usage-observatory/service-restart.log`. |
| `Recovered stale launcher lock` in the log | Nothing. The last run was cut off, and the launcher cleaned up after it. |

Files: `.usage-observatory/service.log` and `service.json` hold the log and your options. A log over
5 MB moves to `service.log.old` at the next `start`. The
service definition is `.usage-observatory/launchd.plist` on macOS, or
`~/Library/LaunchAgents/local.ai-usage-observatory.plist` with `--at-login`. On Linux it is
`~/.config/systemd/user/ai-usage-observatory.service`.

## Remove it by hand

Only needed when no checkout is left to run `bun run service remove`.

```bash
# macOS
launchctl bootout "gui/$(id -u)/local.ai-usage-observatory"
rm -f ~/Library/LaunchAgents/local.ai-usage-observatory.plist

# Linux
systemctl --user disable --now ai-usage-observatory.service
rm -f ~/.config/systemd/user/ai-usage-observatory.service
systemctl --user daemon-reload
```
