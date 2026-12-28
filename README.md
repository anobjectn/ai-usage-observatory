# AI Usage Observatory

![Version](https://img.shields.io/badge/version-1.47.0-0f766e)
![Runtime](https://img.shields.io/badge/runtime-Bun%201.3%2B-fbf0df?logo=bun&logoColor=black)
![Language](https://img.shields.io/badge/language-TypeScript-3178C6?logo=typescript&logoColor=white)
![Privacy](https://img.shields.io/badge/privacy-local--first%20%26%20no%20telemetry-0f766e)

<table>
<tr>
<td width="540" valign="top">

### About

Track usage and quotas for Claude Code, Codex, and Google Antigravity, with optional Warp support. Provider dashboards show how much capacity remains. The Observatory also shows which work used it.

It reads data already on your machine and never changes it. No cloud account or telemetry.

- **Trends:** usage by day, week, month, session, or five-hour block.
- **Sources:** the projects, sessions, and models behind your usage.
- **Model and effort:** token mix, API-equivalent cost, and recorded effort.
- **Capacity:** allowances, resets, credits, and quota history.\*
- **Review:** outlier sessions, transcripts, tool activity, and patch summaries.
- **Next model:** remaining quota,\* published benchmarks, and your past results.

\* Needs the optional [`quota-service`](https://github.com/anobjectn/quota-service), a separate local service that asks each provider how much of your allowance is left. Everything else works without it.

Higher or lower usage is not scored as better or worse. Set a baseline, change how you work, and measure the result.

</td>
<td width="298" valign="top">

### Recent changes

**[1.47.0](https://github.com/anobjectn/ai-usage-observatory/releases/tag/v1.47.0)**

- Find where to look first with the new starting points in **Data**
- See daily token use at a glance on Overview
- Keep quotas in view with the **Edge strip**

**[1.46.1](https://github.com/anobjectn/ai-usage-observatory/releases/tag/v1.46.1)**

- Faster quota history with [quota-service 1.9.0](https://github.com/anobjectn/quota-service/releases/tag/v1.9.0)
- Your Antigravity plan stays visible when a reading leaves it out

**[1.46.0](https://github.com/anobjectn/ai-usage-observatory/releases/tag/v1.46.0)**

- [Run the app in the background](docs/RUNNING.md), with optional start at login
- See which subscription tier was active when you reached a limit
- Select a day in a chart to reveal its quota events

**[Full changelog →](CHANGELOG.md)**

</td>
</tr>
</table>

## Install and run locally

Requires Git and Bun 1.3 or newer.

- **macOS 13 or newer:** fully supported.
- **Linux:** the core app, launcher, and in-app updates work. Files open in VS Code; Finder and default-editor actions are macOS-only. Set `WARP_DB_PATH` for Warp data and `QUOTA_SERVICE_URL` for a `quota-service`.
- **Windows:** use WSL2. Natively, only `bun run start:server` works, without the launcher or in-app updates.

### First-time setup

```bash
git clone https://github.com/anobjectn/ai-usage-observatory.git
cd ai-usage-observatory
bun install
bun run build
```

### Start the app

```bash
bun run start
```

Open [http://127.0.0.1:4318](http://127.0.0.1:4318). Press Ctrl+C in the terminal to stop. You do
not need to reinstall or rebuild for each start.

To keep the app running after the terminal or coding agent closes, use `bun run service start`
(macOS, or Linux with systemd). You can then turn on start at login and restart after a crash under
**Background service** in the sidebar. See [Keep the app running in the background](docs/RUNNING.md).

Other ways to run it:

- `bun run start:server` runs the server without the launcher, so in-app updates are unavailable.
- `bun run dev` runs the Vite development server at `http://127.0.0.1:5173`.

All settings are optional. To change one, copy `.env.example` to `.env.local` (ignored by Git) and
uncomment the lines you need.

### Check for and install updates

**In the app:** select **Check for updates** at the bottom of the sidebar, then **Update and
restart** if a new version is available. The app also checks once a day.

**In a terminal:** see whether `main` is behind `origin/main`:

```bash
git fetch origin
git status -sb
```

If it is behind and you have no local changes, stop the app, then run:

```bash
git pull --ff-only origin main
bun install --frozen-lockfile
bun run build
bun run start
```

The pull never merges divergent history. Resolve local changes or branch differences first. If the
app runs in the background, use `bun run service stop` and `bun run service start` instead.

<details>
<summary>Update from the app<br><br><img src="docs/screenshots/17.app-update.png" width="320" alt="The Update and restart button in the sidebar, with the new version and its commits listed above it"></summary>

The update button sits at the bottom of the sidebar, above the status card. Its label names the
next action. Point at it or focus it to see the running version, the position of `main` against
`origin/main`, and the result of the last check; the rest of the app dims while this information
is open. **Check for updates** fetches `origin/main` and compares it with local `main`. It never
changes your files. When `main` is behind and clean, the label changes to **Update and restart**. One click then stops the server, backs up the
database, fast-forwards `main`, runs `bun install --frozen-lockfile` and `vite build`, starts the
new server, and reloads the page. A status page answers on the same port while the server is
down. The update takes about as long as an install and a build. The page also checks
automatically once a day.

Requirements and limits:

- Requires macOS or Linux. Native Windows is not supported for the launcher or in-app updates (use WSL2).
- Run `bun run start` or `bun run service start`. The dev server (`bun run dev`) and `bun run start:server` can check, but
  they show the manual commands instead of updating.
- The checkout must be on `main`, with `origin/main` (or no upstream) as its upstream. Other
  branches, detached HEAD, shallow clones, linked worktrees, sparse checkouts, and submodules are
  not supported. Switch branches yourself; the app never does.
- Uncommitted changes to tracked files block the update. Untracked files are kept. An incoming
  file that would overwrite an untracked or ignored file blocks the update and is listed.
- Git never prompts. If SSH needs a passphrase that no agent holds, the check fails as an
  authentication error.
- The update is a fast-forward only. There is no rebase, stash, or merge, and no automatic
  rollback.
- The launcher does not replace itself. When an update changes the launcher, the app asks you to
  restart `bun run start` once (`bun run service restart` if it runs in the background).
- Updates apply only from this computer. A remote browser through Tailscale Serve can check but
  not apply. To allow remote apply inside a trusted tailnet, set
  `USAGE_OBSERVATORY_REMOTE_UPDATES=1`. This is a browser origin policy, not authentication; do
  not use Tailscale Funnel.
- Git commands from another terminal or editor during an update are detected, not prevented.

Backups are in `.usage-observatory/backups/pre-update-<commit>-<time>.db`. The newest three are
kept. Logs are in `.usage-observatory/update-logs/`.

#### Recover from a failed update

The app shows the failed step, whether your checkout changed, the last log lines, and the backup
path. When your checkout is at the new version and clean, **Retry** runs the unfinished steps.
If the app says the checkout is in an unexpected state, recover manually:

1. Stop `bun run start` (Ctrl+C), or run `bun run service stop`.
2. `git switch main`
3. `git reset --keep <previous commit>` (the commit the update started from, shown in the app and
   in the log).
4. `bun install --frozen-lockfile`
5. `bun run build`
6. To restore the data as well, while nothing runs: replace `.usage-observatory/data.db` with the
   backup, then delete `data.db-wal` and `data.db-shm`. Writes after the backup are lost.
7. `bun run start`, or `bun run service start`

On macOS and Linux, `bun run start` automatically recovers `.usage-observatory/launcher.lock`
when its owner is definitely gone, no update step is still running, and the app's port is free.
It reports the recovery in the terminal. A kernel-managed advisory lock prevents simultaneous
starts from reclaiming each other's files and releases automatically after a crash, including
after PID reuse or a reboot. Do not delete `launcher.guard`, whose file remains between runs.
A live legacy owner, active update worker, malformed lock, or occupied port still stops startup
rather than risking a second instance. On systems where OS advisory locking is unavailable,
`bun run start` falls back to exclusive lock creation without automatic recovery; native Windows is
not supported for the managed launcher or in-app updates. If ownership cannot be verified, confirm
that nothing runs this checkout before manually removing `launcher.lock`.

If a newer version migrated the database and you go back to an older version, the older version
keeps running and shows a warning with the backup path.

</details>

<details>
<summary>Development checks</summary>

Run `bun test` and `bun run typecheck`. To check the production build, run `bun run build`.

The launcher end-to-end test (`USAGE_OBSERVATORY_E2E=1 bun test server/update/launcher.e2e.test.ts`)
clones this working tree into a temporary directory and runs a real update, install, and build on a
free port.

For browser regressions, run `bun run test:browser` and open the URL it prints. The page
automatically checks all six views, collection failure and recovery, connection retry,
annotation persistence, and the in-app update states with mocked responses. The command uses a temporary database, a separate Vite cache, and
separate ports. It exits with the result and removes its temporary data. Open only the printed
test URL; the normal app remains available on its existing port.

</details>

<details>
<summary>Private remote access with Tailscale</summary>

Remote access is disabled by default. The app stays bound to localhost even when [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) forwards requests from your tailnet. To allow those requests, add the Mac's exact Tailscale DNS name to an ignored `.env.local` file (see `.env.example`) without a scheme or port.

```dotenv
USAGE_OBSERVATORY_ALLOWED_HOSTS=your-mac.your-tailnet.ts.net
```

For the development server, run AIUO normally and proxy its frontend:

```bash
bun run dev
tailscale serve --bg http://127.0.0.1:5173
```

For a production build, proxy the combined server instead:

```bash
bun run build
bun run start
tailscale serve --bg http://127.0.0.1:4318
```

Open the HTTPS URL printed by Tailscale on another device in the same tailnet.
Multiple exact hostnames may be separated with commas. Wildcards are rejected.
Do not use Tailscale Funnel. Observatory responses can include private session
details. Browser actions that open local files accept an approved remote browser
origin, but originless requests for those actions remain restricted to localhost.
In-app updates from a remote browser can check only, unless
`USAGE_OBSERVATORY_REMOTE_UPDATES=1` is set (see "Update from the app"). The
background service settings can never be changed remotely.

</details>

## Inside the Observatory

The dashboard shows a split gauge for each provider with five-hour and weekly limits. For Claude, Codex, and Antigravity, you can see both remaining balances alongside your reported plan. Open **Details** for reset times, credits, and quota history.

[![Overview with split quota gauges, plan tiers, a daily token strip, and a 30-day usage summary](docs/screenshots/1.dashboard.png)](docs/screenshots/1.dashboard.png)

The strip under the gauges shows your tokens per day, brighter for more. Select a day to inspect it, or select **Full year** for the last 12 months.

[![Full-year calendar of daily token use with the selected 30 days outlined](docs/screenshots/21.full-year.png)](docs/screenshots/21.full-year.png)

### One spike, three views

These screenshots show **November 30–December 13, 2026**, with **December 12 pinned**. The 518.69M tokens that day include 378.52M from Codex. Expand the project and provider tables to see how much came from input, output, cache reads, and cache writes. Model and estimated API cost details follow the same selection.

| [Separate](docs/screenshots/9.daily-separate.png) | [Overlay](docs/screenshots/10.daily-overlay.png) | [By agent](docs/screenshots/11.daily-by-agent.png) |
| --- | --- | --- |
| Compare usage and headroom on aligned plots. | See where a quota change coincides with a usage spike. | Compare each agent on the same token scale. |
| [![Separate plots with December 12 pinned and details expanded](docs/screenshots/9.daily-separate.png)](docs/screenshots/9.daily-separate.png) | [![Headroom over usage bars with the same day pinned](docs/screenshots/10.daily-overlay.png)](docs/screenshots/10.daily-overlay.png) | [![Claude, Antigravity and Codex panels with matching detail tables](docs/screenshots/11.daily-by-agent.png)](docs/screenshots/11.daily-by-agent.png) |

Choose the last few days or a historical day, week, month, or custom period. A single day groups sessions by their last active hour. Select a numbered quota event to reveal its card. The chart remembers your layout, measure, and headroom provider.

### Quick Quota Overview

Select **Quota** in the top bar to compare remaining balances and reset countdowns across all connected providers. Choose [**Gauges**](docs/screenshots/8.quick-quota-status.png) or [**Grid**](docs/screenshots/13.quick-grid.png) and turn on **Dense** to save space.

Choose **Pin on top** to keep the panel floating above other apps. This works in Google Chrome on desktop and other browsers that support the [Document Picture-in-Picture API](https://developer.mozilla.org/en-US/docs/Web/API/Window/documentPictureInPicture#browser_compatibility). If pinning is unavailable, **Pop out** opens a regular window.

Keep the dashboard tab open for live updates. Choose **Dock** to bring the panel back.

[![Quick Quota Overview in Dense mode pinned above other desktop windows](docs/screenshots/16.quick-quota-pinned.png)](docs/screenshots/16.quick-quota-pinned.png)

Choose **Edge strip** to shrink the overview to a slim strip that stays put while the dashboard scrolls. Drag it along any edge of the page, or focus its grip and use the arrow keys. It starts under the top bar, lies flat at the top and bottom, and stands upright at the sides. It shows gauges or the grid, whichever the overview uses. Hover over a balance for its exact reset time.

| [Top edge](docs/screenshots/19.edge-strip-top.png) | [Side edge](docs/screenshots/20.edge-strip-side.png) |
| --- | --- |
| [![Gauge strip fixed under the top bar while Overview scrolls](docs/screenshots/19.edge-strip-top.png)](docs/screenshots/19.edge-strip-top.png) | [![Upright gauge strip on the right edge, with the page beside it](docs/screenshots/20.edge-strip-side.png)](docs/screenshots/20.edge-strip-side.png) |

### Where to look first

**Data** opens on your biggest periods, what changed since the previous period, and the hours you work. Select a date, project, or model to open it with those filters.

[![Data page with project and model changes, a working-hours heatmap, and the biggest day, 7 days and 30 days](docs/screenshots/18.data-time.png)](docs/screenshots/18.data-time.png)

### From a recommendation to the evidence

**Efficiency Signal** on Overview can suggest a checkpoint when high-input sessions repeatedly involve more recorded activity without higher median input per event. Try asking the agent to pause after the first working result and list what remains. Choose **Compare sessions** to open the matching group in Data, under Session review.

[![An Overview checkpoint suggestion with a link to compare sessions](docs/screenshots/15.signal.png)](docs/screenshots/15.signal.png)

Data pairs a high-input session with a typical session from the same working directory, provider, and model family. Input includes recorded cache writes and excludes cache reads. These comparisons work without indexing. A checkpoint needs complete indexed activity. Keep the original workflow if pausing adds follow-up work or hurts the result.

Cost-only comparisons pair a session from this folder with one from another project using the same provider and model family. Both groups need reconciled pricing. The percentages describe estimated pay-as-you-go cost. Quota readings describe the shared account, and other sessions may overlap.

**Individual sessions** explains three observations you can investigate. Look for high cached reads per output token, multiple model families, or cache writes at least as high as reads. Open an example and rate the result. A longer session may be worthwhile, and these counts alone cannot establish quality or savings.

| [Recurring patterns](docs/screenshots/6.data-intelligence.png) | [Individual sessions](docs/screenshots/12.data-review.png) |
| --- | --- |
| [![Paired high-input and typical sessions for Claude and Antigravity](docs/screenshots/6.data-intelligence.png)](docs/screenshots/6.data-intelligence.png) | [![A selected review rule with its criteria, matching Antigravity sessions, and model and effort evidence](docs/screenshots/12.data-review.png)](docs/screenshots/12.data-review.png) |

### Explore the rest of the app

| [Explorer](docs/screenshots/2.explorer.png) | [Sessions](docs/screenshots/3.sessions.png) |
| --- | --- |
| [![Daily activity and model by effort details](docs/screenshots/2.explorer.png)](docs/screenshots/2.explorer.png) | [![Expanded session with tool use, quota change, models, and recorded effort](docs/screenshots/3.sessions.png)](docs/screenshots/3.sessions.png) |
| **[Projects](docs/screenshots/4.projects.png)** | **[Models](docs/screenshots/5.models.png)** |
| [![AI Usage Observatory project with daily totals, model mix and sessions](docs/screenshots/4.projects.png)](docs/screenshots/4.projects.png) | [![Opus 5.5 token composition, effort distribution and recent sessions](docs/screenshots/5.models.png)](docs/screenshots/5.models.png) |

[Appearance settings](docs/screenshots/7.appearance.png) control provider colors, text size, and scene effects. Open any screenshot at full size. Private project names, paths, and session identifiers have been masked in the gallery.

<img src="docs/screenshots/AIUO-visual-status.png" width="100%" alt="Still frame of the visual status animation showing usage headroom by provider">

<sub>Visual status — a still from the provider-headroom animation</sub>

[Download the 18-second visual-status recording (MP4)](docs/screenshots/AIUO-visual-status.mp4).
GitHub serves this repository-tracked MP4 as a download rather than an inline
player, so the README uses an explicitly labeled still preview.

<details>
<summary>Maintaining the screenshot gallery</summary>

To refresh the Data screenshot without a personal Chrome profile or existing
browser tabs, run `bun run screenshot:data`. The command captures the Data view
at a fixed 1558 × 2144 CSS-pixel viewport.

For desktop captures, use a window at least 1490 CSS pixels wide and capture
about two screens of page height. Select a 7-day or 14-day date range. Open the
most recent AI Usage Observatory session in Sessions, the
`ai-usage-observatory` project in Projects, and Opus 5.5 in Models. Blur or
smear any visible references to myessentials or Troy Web, including paths and
project keys, and inspect every image before publishing.
Wait for charts and details to finish rendering, capture at native resolution,
and limit redaction to the sensitive text. For the quick quota modal, use a
single-height capture and its wide default size so the providers fit in one row.

Before a release, preserve the reviewed image with
`bun run screenshot:archive -- vX.Y.Z`. The changelog must reference that
archived copy rather than the rolling README image.

The update screenshot (`17.app-update.png`) uses a sample update from 1.45.0 to
1.46.0. To retake it, mock `/api/update/status` in the browser so no real update
can start.

For Projects captures, open `ai-usage-observatory` and scroll it into view so
`myessentials-ui` and `PEF-Main-WP` remain outside the screenshot frame.

</details>

## Features

**On its own** (no provider quota connection):

- Six connected views — Overview, Explorer, Sessions, Projects, Models, and Data — share one dataset. Date, agent, path, and cache controls carry context between them.
- Usage by day, week, month, session, project instance, and reconstructed five-hour block, using pinned `ccusage@20.1.4`.
- A daily usage strip on Overview, in your accent color. Brighter tiles mean more tokens. Select a day to inspect it, or open the full year.
- Data in six topics: Time, Projects & sessions, Models & cost, Session review, Allowance, and Sources. Each group of figures starts with the dates it covers.
- Starting points for research in Data: your biggest day, 7 days, and 30 days by project, model, session, or effort, what changed since the previous period, long-running sessions, cost per 1M tokens over time, working hours, and the history of each model and project. Each one opens the matching view.
- One row per repository in Projects. Other checkouts, and worktrees made by Claude Code or T3 Code, count toward it.
- Input, output, cache-read, and cache-creation tokens, with an option to exclude cache traffic.
- Session details for Claude Code, Codex, and Google Antigravity. Open a session to see prompts, final replies, tool use, and edited files on demand.
- Cost, model mix, and effort as model family x effort, the unit an effort label is comparable in. Missing effort labels are never shown as known data.
- Path rules (glob or regular expression) applied retroactively to indexed history, plus durable session tags, notes, and verdicts.
- **Efficiency Signal** offers a checkpoint experiment on Overview when repeated high-input sessions have more recorded model activity and no higher median input per event. It needs a healthy, enabled effort index and matching session totals. Session review in Data also shows recurring input patterns without indexing, side-by-side examples, cost comparisons when prices reconcile, and individual sessions to review. A longer session may be worthwhile. The app cannot estimate savings or infer success from these counts.
- Experimental analysis of allowance capture and outlier sessions, in Data.
- Refresh on startup, every 60 seconds, or on demand. If collection fails, the last good result stays visible and is marked stale.
- Will not rm -rf your data.
- Not your momma's or daddy's AI meter.

**With the optional [`quota-service`](https://github.com/anobjectn/quota-service)** ([setup](#provider-allowance-data)):

- Live headroom, resets, and credits for Claude, Codex, Antigravity, and Warp. Compare remaining quotas side by side in [Quick Quota Overview](#quick-quota-overview).
- Locally observed quota history by account tier. For Claude, Codex, and Antigravity, the activity chart tracks five-hour and weekly headroom and marks when you reach a limit. Data shows how much of each allowance you used.
- Model-specific limits appear separately on the provider’s quota card and in sessions that use the affected models. Only the main five-hour and weekly windows count toward headroom trends, limit markers, and allowance capture.
- Per-session quota movement and closing balances, resolved to the quota cycle.

History and per-session views need quota-service v1.3.0 or newer; tier assignments need v1.4.0 or newer; Antigravity quota needs v1.6.0 or newer with its `antigravity` provider enabled. Older services and other collectors can supply the same data through the SQLite path in [BYOQS](#byoqs).

## How the data is assembled

<a href="docs/setup-diagram.png">
  <img src="docs/setup-diagram.png" width="100%" alt="The local server combines ccusage reports with project and session metadata, including Google Antigravity conversations. Warp and optional quota-service readings follow separate paths. The browser reads the local API. Reports stay in memory and SQLite stores settings, annotations and indexes.">
</a>

[Full-size diagram](docs/setup-diagram.png) · [Editable SVG](docs/setup-diagram.svg) · [Collection and storage details](docs/ARCHITECTURE.md#collection-flow)

| Signal | Source |
| --- | --- |
| Usage and estimated API cost | The pinned [`ccusage`](https://github.com/ccusage/ccusage) reads local agent records, including Claude Code, Codex and Google Antigravity. |
| Project attribution | The path index reads session IDs and working directories from Claude Code and Codex logs. It also checks GitHub Copilot session events for working directories. |
| Google Antigravity | `ccusage` counts usage from the IDE, CLI and T3 Code databases. A separate reader adds the workspace, effort, reasoning-token split and step times by conversation ID. The join counts each conversation once. |
| Warp | The Observatory reads Warp’s SQLite ledger directly. Tokens contribute to usage totals. Credits stay separate from API cost estimates. |
| Model × effort | An optional index stores counts and categories from Claude Code and Codex logs. Antigravity supplies effort labels in its own metadata. |
| Session verdict | A rating you record. It is never inferred. |
| Provider capacity | The optional [`quota-service`](#provider-allowance-data) supplies limits, resets, credits and history independently of token counts. |

> [!IMPORTANT]
> The data model assumes one Claude Code account and one Codex account per machine. Activity from several accounts on one provider is combined. See [Measurement boundaries](#measurement-boundaries).

## Privacy

The server binds to localhost. It stores indexes, annotations and settings on your machine and sends no telemetry. Your browser reads reports through the local API. If you enable Tailscale Serve, devices you authorize can also view the dashboard.

**Network access.** The Observatory and `ccusage` can fetch public pricing data. The Observatory checks npm for `ccusage` releases, checks benchmark availability and contacts the Git remote for [app updates](#check-for-and-install-updates). These checks send no prompts, replies or usage records. The optional `quota-service` uses your provider accounts to read allowances.

- **Path index:** default, metadata-only. Reads only the opening bytes of each session file to recover the session ID and working directory. Codex rollouts compressed to `.jsonl.zst` are read the same way and keep their session ID. A rollout found both plain and compressed is counted once, from the plain copy as `ccusage` does; source health flags a plain copy older than its compressed copy, which usually means it was restored from a backup.
- **Effort indexing:** opt-in, off by default. Stores categories and counts only, never prompts, responses, reasoning, commands, tool data, or file contents.
- **Session detail:** when you open a supported session, the server reads prompts and sampled replies on demand and sends them to the requesting browser. The Observatory does not save a copy.
- **Antigravity:** collection is content-free. `ccusage` reads each conversation database for its usage records, and opens it the normal SQLite way, which can leave `-wal` and `-shm` files beside it. The Observatory's own metadata reader decodes only usage, model, and timing fields. It never decodes, stores, or returns prompts, replies, titles, reasoning, or tool payloads, though the size-capped metadata records it reads can contain prompt bytes that it skips. It does not create such files, except in one narrow race described under full privacy details. Session detail is the one place Antigravity prompts and replies appear, as for the other providers: when you open a session, its own database is read on demand for your prompts, the final reply text, tool names, and the files edit and write tools changed. Reasoning and tool output are never read, and nothing is stored.

State lives in `.usage-observatory/data.db` (ignored by Git). Set `USAGE_OBSERVATORY_DB` to move it and `QUOTA_SERVICE_URL` to use another quota-service address.

Browser resource requests are restricted by a Content Security Policy. App scripts,
API connections, fonts, and icons stay on the app origin; generated favicon data URLs
are allowed. Only the two benchmark sites may load in the comparison viewer,
where they control their own content and network requests. To dim a benchmark
icon whose page is failing, the local server requests each benchmark page at most
once every ten minutes while the app is open; the request carries no usage data. Other sites cannot frame
the Observatory. The development server additionally permits inline React refresh
scripts and local hot-reload WebSockets; production scripts must come from the app
origin. The update maintenance page permits its exact polling script by hash.

<details>
<summary>Full privacy details</summary>

The default path index is metadata-only. It reads only the opening bytes of each
session file — enough to recover the native session ID and working directory.

Antigravity keeps each conversation in its own SQLite database under
`~/.t3/userdata/providers/antigravity/*/antigravity-acp/` (T3 Code's driver),
`~/.gemini/antigravity/` (the IDE), or the other directories `ccusage` searches
(`~/.gemini/antigravity-cli`, `-ide`, `-backup`, `-acp`, and
`~/.config/antigravity`). Those databases also hold the conversation's prompts,
replies, reasoning, and tool payloads. Two readers open them for collection,
and a third for session detail:

- `ccusage` reads the usage records for tokens and cost. `ccusage` does not find
  T3 Code's directory by itself, so the Observatory passes every existing
  directory in `ANTIGRAVITY_DATA_DIR`. `ccusage` opens each database with
  normal SQLite reads, which can leave a `-wal` and a `-shm` file beside it.
  They are SQLite's own working files; `ccusage` writes no conversation data.
- The Observatory's metadata reader opens them read-only, selects only the step
  index, step type, and step metadata columns and the conversation list's ID,
  workspace, status, parent, nesting, step-count, and modified-time columns, and
  decodes only the usage, model, effort-label, and timestamp fields inside them.
  It never selects a title, preview, summary, step payload, or full-text table,
  and never writes, checkpoints, or copies a provider database. It creates no
  `-wal` or `-shm` file beside one, with one exception: if a program other
  than SQLite deletes the `-shm` of a database whose write-ahead log holds data,
  in the moment between the reader's check and its first query, the read
  recreates that `-shm`. SQLite itself removes the two files together, under a
  lock the reader waits for, so the exception needs another program. The
  `-shm` then holds only SQLite's index of the log, and the database and its
  log are unchanged. A database whose write-ahead log cannot be read without
  creating its index keeps its last good read, if it has one, and is noted in
  source health.
- Session detail (`server/antigravity-detail.ts`) runs only when you open an
  Antigravity session's detail, and opens only that conversation's database,
  with the same read-only rule. It selects the step payload of user-input and
  model-turn steps only, each capped at 8 MB inside SQLite, and decodes only
  the user's request (without the context the harness injects around it), the
  final reply (never the reasoning), tool names, and the arguments of edit and
  write tool calls, for their paths and line counts. Tool results and command
  output are never selected. The server sends the result to the requesting
  browser without saving it. If the database cannot be read safely, the
  session's metadata remains visible and detail is unavailable.

Set `ANTIGRAVITY_DATA_DIRS` to read other directories instead; all three
readers then use exactly that list, and session detail opens only a database
inside it. Effort rows already stored for a conversation outside the new list
are kept until its database file is deleted, and source health counts them as
not read. ccusage takes the list comma-separated, so a directory whose path
contains a comma is read only by the metadata and detail readers: ccusage
reports no usage from it, and source health names it.

Reasoning-effort indexing is separate, opt-in, and disabled by default. When
enabled in Data, under Sources, it scans transcripts incrementally and stores only
session/date/provider/model/effort categories, token buckets, observation
counts, parser offsets and hashes, and quality counters. Session verdicts are
stored alongside your existing tags and notes and stay on this machine too. It never stores
prompts, responses, reasoning text, commands, tool arguments or results, file
contents, or transcript fragments. Disabling the index stops new processing and
excludes retained rows from analysis; Data can delete all derived effort
observations without touching transcripts, annotations, or `ccusage` snapshots.

Session detail is the one place where your own prompts and sampled assistant
output appear. When you open a session, the server reads its file on demand and
returns recent user prompts plus bounded assistant-visible text samples so you
can identify the work. Reasoning, tool arguments, and tool results are excluded.
The server sends the response to the requesting browser, including a browser
connected through Tailscale Serve if you enabled private remote access. It
does not retain the transcript read after serving it.

Session-detail action menus can reveal a transcript or listed changed file in
Finder, open it in Visual Studio Code, or send it to the macOS default text
editor. Each action requires an explicit click. The server resolves the target
from its indexed session record and never executes a browser-supplied shell
command.

</details>

## Measurement boundaries

- **Two evidence sources.** Local activity and provider-reported allowance percentages are shown together for context. They are not expected to reconcile one-for-one.
- **One account per provider.** Multi-account activity on one provider is displayed as one combined stream.
- **Cost is an estimate.** It comes only from `ccusage` and is API-equivalent, not a subscription bill. Models without a current rate card are flagged and excluded from totals, not counted as free.
- **Effort is observed, not scored.** Labels are shown as recorded, never inferred, and are comparable only within a model family. They are not a quality score or recommendation.
- **Five-hour blocks** are reconstructed locally by `ccusage` and cover Claude Code only.
- **Antigravity is priced by `ccusage`.** Its price comes from `ccusage`'s pricing data (models.dev and LiteLLM), with thinking billed as output. Offline, `ccusage` has no Gemini 4 price: the model is flagged as unpriced like any other, and its zero stays out of rates and medians. LiteLLM has no Gemini 4 rate, so the cost-by-token-type split is withheld for it.

<details>
<summary>All measurement boundaries</summary>

- Local activity and provider-reported allowance percentages are separate
  evidence sources. They are presented together for context, not treated as
  values that should reconcile one-for-one.
- Every figure assumes one account per provider. Session indexing reads one
  local Claude Code session tree and one local Codex session tree;
  [`quota-service`](https://github.com/anobjectn/quota-service) reads one signed-in
  credential per provider — the macOS Keychain item written by Claude Code and
  `~/.codex/auth.json`. Activity from multiple accounts on the same provider is
  displayed as one combined stream.
- Historical cost comes exclusively from `ccusage`. It is an API-equivalent
  estimate, not a subscription bill. Models without a current rate card are
  identified in the interface and excluded from cost totals rather than counted
  as free.
- Per-token-type costs (cache reads, cache writes, generated output, uncached
  input) are a validated decomposition of that same `ccusage` figure using
  LiteLLM's published rates, never a second price. When the parts do not
  reconcile with `ccusage` for any contributing model, the cost columns are
  withheld and the model is named; the token columns always remain.
- Allowance figures come from the optional
  [`quota-service`](https://github.com/anobjectn/quota-service) and are labeled as
  provider-reported in the interface. User-configured account tiers are labeled
  as configured plan assignments instead.
- Five-hour blocks are reconstructed locally by `ccusage` and currently cover
  Claude Code only.
- Antigravity sessions, tokens, cost, and calendar rows come from `ccusage`,
  like Claude's and Codex's. The price is `ccusage`'s, from models.dev and
  LiteLLM, and needs the network: offline, `ccusage` has no Gemini 4 price, the
  model is named as unpriced, and its zero cost stays out of rates, medians,
  and allowance cost comparisons. Online, its sessions enter the observed
  `$/100pp` allowance cohorts like Claude's and Codex's. `ccusage` counts thinking tokens in a row's
  total but not in its output; the Observatory folds them into output, as Codex
  reports reasoning, so every bucket sum matches its total. Effort comes from
  the label each generation recorded ("Gemini 4 Neon (High)"), never from the
  model ID. A subagent conversation is its own session. Source health compares
  `ccusage`'s Antigravity total with the metadata reader's.
- Gemini run by an agent other than Antigravity (Warp records
  `gemini-3-flash`, for one) is not Antigravity usage. It stays that agent's
  session, quota, and scope, and groups as Google wherever models group by
  vendor. Antigravity defaults to Google Blue and the Google label to Google
  Green; both are adjustable in Appearance, like the other provider colours.
- Effort labels are shown as recorded after trimming and lowercasing. They are
  not inferred from model names or reasoning-token counts, and they are not a
  quality score or recommendation. One observation represents one Claude
  assistant usage event, one Codex turn context, or one Antigravity model call.
- Effort is only comparable beside the model that recorded it, so the unit of
  comparison is model family x effort. `High` on two different families is two
  different cohorts, not one.
- Tokens and observations are attributable to a family x effort combination.
  Session cost, efficiency findings, and verdicts are not: they describe whole
  sessions, and are reported only over sessions a single combination uniquely
  led by attributed tokens. Sessions with no unique leader contribute volume and
  no outcome. These are observed cohort differences — they do not control for
  task difficulty and are not a recommendation to change model or effort.
- Reasoning share is reported only where the provider reports reasoning tokens.
  A provider-reported zero is shown as zero; a provider that reports nothing is
  shown as not reported, never as zero.
- Session verdicts are yours. Nothing in the app infers one, and a rate is shown
  only once a cohort has at least five ratings.

</details>

## Provider allowance data

The Observatory works with or without live quota data.

**Without a quota service**, tokens, cost, sessions, projects, models, effort analysis, and Claude Code activity blocks all work. Live headroom, resets, and credits are unavailable, and the Observatory never invents an allowance estimate. Quota-event markers and history-based analysis need a previously collected, compatible quota-history database.

**With [`quota-service`](https://github.com/anobjectn/quota-service)**, a separate local-first macOS service, you get provider-reported allowance windows, resets, credits (Anthropic usage credits, Codex banked resets, optional Warp request pool), source freshness, and quota history. It reads existing local provider credentials and enables Codex and Anthropic by default. You can also enable Warp and, with quota-service v1.6.0 or newer, Google Antigravity.

```bash
git clone https://github.com/anobjectn/quota-service.git
cd quota-service
bun install
cp .env.example .env
bun run serve
```

At its default `http://127.0.0.1:8787` address the Observatory connects automatically. Set `QUOTA_SERVICE_URL` only for another address. Provider collection is read-only: it never spends credits, buys anything, or changes provider accounts.

AIUO distinguishes its own connection failures from optional quota-service failures. When `quota-service` is configured, has local history, or was connected earlier in the current server run, a failed live connection shows a separate warning with recovery guidance. For the default local setup, run `bun run serve` in the `quota-service` folder, then refresh AIUO. Local usage analytics and retained quota history remain available. An absent, unconfigured integration does not show an outage warning; `QUOTA_SERVICE_ENABLED=0` explicitly disables live collection while preserving read-only local history.

Manual Refresh runs a fast quota refresh (`POST /api/quotas/refresh`, using local `quota-service`'s authorized `POST /refresh` with fallback to polite `GET`s on unsupported statuses `400`/`401`/`403`/`404`/`405`/`501` or non-JSON `200` custom adapters) alongside local usage collection (`POST /api/refresh?skipQuotas=1` on a warm cache), so quota dials and local analytics update independently without blocking each other. A bare `POST /api/refresh` forces a quota refresh (still subject to `quota-service`'s per-provider forced floors), while `POST /api/refresh?forceQuotas=0` rebuilds analytics with a polite quota read (used by mutation saves). Both `POST /api/refresh` and `POST /api/quotas/refresh` return `204 No Content` once the refresh attempt settles (`POST /api/refresh` no longer returns a JSON snapshot body; callers needing the settled payload or stale-collection status without triggering another collection should follow up with `GET /api/dashboard?cached=1`). If `quota-service` itself is stuck, use its own **Restart service** button on its local dashboard (`http://127.0.0.1:8787/`) or restart the service from its folder.

<details>
<summary>Service behavior, history, and Claude Web credits</summary>

The provided service supplies provider-reported allowance windows and reset
times, from which the Observatory derives current headroom. It also supplies
Anthropic usage-credit spend; Codex account and banked-reset credits; optional
Warp request-pool status; source freshness; and locally observed quota history.
Claude Web prepaid and promotional credits can be added as an explicitly
user-entered snapshot because Claude Code credentials cannot read those
browser-session endpoints.

Provider collection is read-only: it does not consume credits, purchase
anything, or modify provider accounts. The service does write observations to
its local SQLite database. The Claude Web import writes only the values entered
by the user to that local database; it receives no browser cookies or account
credentials and does not contact Claude Web on the user's behalf.

The Observatory reads `~/.quota-service/quota.db` directly and read-only for
historical quota percentages, observed reaches, inferred reset-credit use, and
session quota context when the history API is unavailable. The documented
quota-service setup uses `QUOTA_RETENTION_DAYS=forever`. A positive value opts
into destructive pruning on the next service poll, which shortens the history
available to this app.

</details>

<details>
<summary>Record Anthropic account tiers</summary>

Recent quota-service builds record the specific Anthropic OAuth profile tier in
`snapshot.extra.planType`, including `max_5x` and `max_20x`. The Observatory
prefers that provider value. Older snapshots can contain only the generic
credential value `max` or no tier. Record a local plan assignment to backfill
those observations. This writes only to quota-service's local database. It does
not modify the Anthropic account or this repository.

Use one of these IDs and labels: `pro` with `Claude Pro`, `max_5x` with
`Claude Max 5x`, or `max_20x` with `Claude Max 20x`.

To record the tier from the current time:

```bash
curl --request POST http://127.0.0.1:8787/manual \
  --header 'Content-Type: application/json' \
  --data '{"provider":"anthropic","field":"plan_tier","value":"max_20x","note":"Claude Max 20x"}'
```

To backdate a change, convert the account-local change time to epoch
milliseconds and add `effectiveFrom`. Include the UTC offset so daylight-saving
time cannot shift the date:

```bash
bun -e 'console.log(new Date("2026-08-31T00:00:00-04:00").getTime())'
# 1788148800000

curl --request POST http://127.0.0.1:8787/manual \
  --header 'Content-Type: application/json' \
  --data '{"provider":"anthropic","field":"plan_tier","value":"max_20x","note":"Claude Max 20x","effectiveFrom":1788148800000}'
```

Plan assignments are append-only. Each assignment applies from its effective
time until a later assignment or a snapshot supplies a specific provider plan.
Use receipts or account records to backfill historical changes. Compatible
quota-service builds detect current tier changes automatically. If only the
calendar date is known, use midnight in the account's reporting timezone.

</details>

<details>
<summary>Per-session quota movement and the "Quota left" column</summary>

Session detail can show account allowance movement observed during one active
session, rendered as remaining-quota ranges per resolved quota cycle (a session
that spanned a reset reads `25→0%, 100→75%`; nothing is summed across resets).
It never labels account movement as consumption by that thread. The view
reports coverage, confidence, resolved quota cycles, same-provider local
overlap, and the fact that external activity is unknown. Codex uses embedded
account observations from the incremental transcript index. Claude uses
bracketed quota history, including model-specific windows. Antigravity uses bracketed history too, keeping only the
windows that limit the session's models: an Argon or partner-model window is
left out of a Neon session, and a window with no recorded identity limits every
Gemini model. Warp uses its monthly pool history and local query and
task-update timestamps. Values from overlapping sessions are not additive.

When the session table is ordered by activity, a "Quota left" column shows the
account quota remaining at the closing reading after each session — a balance
observation in the bank-statement sense, not that session's consumption — with
divider rows marking window resets between adjacent sessions. The column hides
itself under any other sort order, where end-time balances would read as noise.

</details>

<details id="byoqs">
<summary><strong>BYOQS — Bring Your Own Quota Service</strong> (advanced compatibility contract)</summary>

If you are building or adapting a different collector, set `QUOTA_SERVICE_URL`
to its base URL. Custom quota data remains optional and never replaces locally
derived usage totals.

**Connection requirements**

The Observatory requests `/usage`, `/resets`, and `/status` concurrently with a
four-second timeout per request. Each endpoint fails independently. A failure
does not discard valid data from the other endpoints or the last valid provider
observation. `/status` may return any JSON value.

**`GET /usage`**

Return a numeric `generatedAt` and a `providers` array. A provider entry requires:

- `provider`: `anthropic`, `codex`, `warp`, or `antigravity`.
- `status`: `ok`, `stale`, `unavailable`, or `unknown`.
- `source`: a string or `null` identifying the collection method.
- `snapshot`: a window snapshot, pool snapshot, or `null`.
- `error`: an optional status explanation.

`dataAgeMs` is an optional age duration in milliseconds; `capturedAt` is an
optional Unix-millisecond timestamp for the collection. `manualEntries` and
`anthropicWebCredits` are also optional. A service that does not provide an
optional field can omit it.

A window snapshot supports Anthropic and Codex. Percentages use a 0–100 scale,
not a 0–1 fraction; all timestamps are Unix milliseconds:

```json
{
  "kind": "window",
  "fiveHour": { "usedPercent": 36, "resetsAt": 1763912400000 },
  "weekly": { "usedPercent": 12, "resetsAt": 1764499200000 },
  "modelWindows": {
    "example-model": { "usedPercent": 18, "resetsAt": null }
  },
  "usageCredits": {
    "enabled": true,
    "spentAmount": 8.5,
    "limitAmount": 40,
    "currency": "USD",
    "resetsAt": 1767225600000
  },
  "codexCredits": {
    "hasCredits": true,
    "unlimited": false,
    "balance": 1000
  }
}
```

`fiveHour` and `weekly` are required but may be `null`. `modelWindows`,
`usageCredits`, and `codexCredits` are optional and may be omitted; the two
credit objects are normally relevant only to their corresponding provider.
For `usageCredits`, `spentAmount` is numeric, `limitAmount` and `resetsAt` may be
`null`, and monetary values use major currency units. For `codexCredits`,
`hasCredits` and `unlimited` are booleans and `balance` may be `null`; balances
are provider-defined credits, not money. A snapshot may also expose an array at
`extra.rawLimits` for the Data provenance view.

An Antigravity window snapshot names each `modelWindows` entry verbatim and
describes it in `extra.modelWindowIdentity`, keyed by window name: `{ "model":
"gemini-4-argon", "family": "gemini" }` limits that model only, `{ "model": null,
"family": null }` is the partner-model pool, `{ "model": null, "family": "image" }`
is an image pool, and a missing or unrecognized record limits every Gemini text
model. `extra.rawPlanName` ("Google AI Pro") is shown as the plan, falling back
to `extra.planType`.

A pool snapshot supports a Warp-style request allotment:

```json
{
  "kind": "pool",
  "pool": {
    "used": 42,
    "limit": 100,
    "usedPercent": 42,
    "refreshesAt": 1767225600000,
    "cadence": "Monthly"
  }
}
```

`used`, `limit`, and `usedPercent` are numeric. `refreshesAt` may be `null`, and
`cadence` is optional.

The complete optional Claude Web credit structure is defined by
[`AnthropicWebCredits`](src/types.ts). Supplying it is not required for live
allowance integration.

**`GET /resets`**

Return `{}` or `{ "codexBankedResetCredits": null }` when no banked-reset report
is available. Otherwise, use this shape:

```json
{
  "codexBankedResetCredits": {
    "availableCount": 1,
    "totalEarnedCount": 3,
    "status": "ok",
    "credits": [
      {
        "id": "credit-123",
        "title": "Extra reset",
        "status": "available",
        "expiresAt": "2026-12-31T00:00:00.000Z"
      }
    ]
  }
}
```

The counts may be numeric or `null`. Credit `expiresAt` may be `null`. Only
credits whose individual `status` is exactly `available` appear in the current
banked-reset list; `id`, `title`, and `expiresAt` supply the displayed details.
The provided service also returns top-level `generatedAt`, `windows`, and
`pools` fields; the current Observatory does not read them. Additional
top-level and per-credit reset fields are ignored safely.

**Optional Claude Web import**

To support the Observatory's manual Claude Web credit workflow, implement
`POST /anthropic-web-import`. The request contains `capturedAt`, `currency`,
`currentBalance`, `promoRemaining`, `promoGranted`, `promoExpiresAt`,
`campaignId`, `campaignGranted`, `autoReloadEnabled`,
`purchasedThisMonthAmount`, `monthlyCapAmount`, `purchasesResetAt`, and
`maxDiscountPercent`. Numeric form values may arrive as numeric strings, and
blank optional fields may arrive as empty strings.

Return JSON with a 2xx status after storing a valid snapshot; return a non-2xx
JSON error without changing the previous snapshot when validation fails. On the
next `/usage` response, expose the normalized snapshot as the Anthropic
provider's `anthropicWebCredits` value. The Observatory forwards the import
result and refreshes quota data after success. This endpoint is not required for
the three-GET live quota connection; without it, only the manual Claude Web
credit workflow is unavailable.

**Normalized history**

Implement `GET /history?provider=<id>&from=<ms>&to=<ms>`. A request names one
provider, spans at most 31 days, and uses stable cursor pagination. The response
contains chronological version-1 normalized observations, the earliest
available observation, retention mode, a row-ID-based `historyVersion`, and an
optional `nextCursor`. History reads must not trigger collection.
The Observatory sends `include=modelWindows` to ask for model-specific windows
(`model:<name>` window IDs) and an optional `modelWindowIdentity` on each
observation. A service that supports it returns `"included": ["modelWindows"]`.
Without that field, the Observatory adds those windows from the local database
only where `/history` lacks that exact observation and window, so a window is
never counted twice.

For compatibility with older local services, the Observatory can open a
recognized SQLite database at `QUOTA_DB_PATH`. When the quota URL hostname is
`127.0.0.1` or `localhost` and that variable is unset, it uses
`~/.quota-service/quota.db`. For any other hostname, the fallback stays disabled
unless `QUOTA_DB_PATH` is set explicitly. The fallback is read-only and never
migrates the quota database.

Fallback compatibility requires the `snapshots` table fields `id`, `provider`,
`status`, `source`, `data_as_of`, `captured_at`, and `snapshot_json`, plus the `reset_credits` fields `status`,
`captured_at`, and `credits_json`. `snapshot_json` must contain the window shape
described above, and `credits_json` must contain an array of reset-credit
objects. Only `ok` and `stale` rows are analyzed. A quota reach is counted once
per reset cycle at the first observation of `usedPercent >= 100`. Reset-credit
use is inferred when a credit is reported as `used`, `consumed`, or `redeemed`,
or when an available credit disappears without evidence that it expired.

For tier attribution, `snapshot_json.extra.planType` is specific provider
evidence and takes precedence over `plan_assignments`. An effective-dated
assignment can replace a generic `snapshot_json.extra.subscriptionType` value.

</details>

## Sources and scope

- [`ccusage`](https://github.com/ccusage/ccusage) v20.1.4 by ryoppippi (MIT) supplies local usage analytics and API-equivalent price estimates.
- Local Claude Code and Codex session files supply session metadata, on-demand prompt and output samples, and opt-in effort categories.
- Local Google Antigravity conversation databases supply Gemini session usage and cost through `ccusage`, model, effort labels, workspace, and activity times through the Observatory's read-only metadata reader, without content, and on-demand prompt, output, tool, and file samples for session detail.
- [`quota-service`](https://github.com/anobjectn/quota-service) optionally supplies provider allowance data. It is a separate localhost service, not a bundled dependency.

<details>
<summary>Current scope and potential enhancements</summary>

The current product deliberately excludes additional theme packs, wallpaper
engines, and a desktop wrapper.

Under consideration, with no committed timeline: git-aware worktree
canonicalization, touched-file indexing, task classification, filesystem
watching, native provider collectors, and multi-account attribution within a
provider.

</details>

## Suggestions welcome

If something is missing, awkward, or wrong for the way you work, [open an issue](https://github.com/anobjectn/ai-usage-observatory/issues). Questions, corrections, and ideas beyond the current scope are welcome.
