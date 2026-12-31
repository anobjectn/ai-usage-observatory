# Changelog

All notable changes to AI Usage Observatory are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- See more of each path in **Sessions**. Dates and times now take two lines, and the working directory gets most of the space this frees.

### Fixed

- Read **Latest sessions** on Overview without overlapping columns. Agent labels no longer run into the model name, and model and effort labels line up on the right. In narrow windows, they move under the model name instead of being cut off.

## [1.47.0] - 2026-12-28

### Added

- Find where to look first in your history. **Data** now shows your biggest day, 7 days, and 30 days, broken up by project, model, session, or effort. It also shows what changed since the previous period, how few days, sessions, and projects made up half of your use, sessions that ran over several days, cost per 1M tokens over time, your working hours, when each model came into use, and which projects are new or have gone quiet. Select a date, project, model, or session to open it with those filters. Projects, sessions, effort, and working hours need effort indexing. Without it, Warp and Antigravity still supply some of them.
- See your daily token use at a glance on Overview. Brighter tiles mean more tokens, in your accent color. Select a day to inspect it, or select **Full year** for a calendar of the last 12 months. The strip follows your Agent and Path filters.
- Keep quotas in view while you scroll. Select **Edge strip** in Quick Quota Overview to shrink it to a slim strip on the edge of the page, as gauges or as a grid to match the overview. Drag the strip along any edge: it lies flat at the top or bottom and stands upright at the sides. It stays there on every page and after a reload.

### Changed

- Find related figures together in **Data**. It is now six topics: Time, Projects & sessions, Models & cost, Session review, Allowance, and Sources. Each group of figures starts with the dates it covers, so you can see what follows the date filter and what always covers all history. Effort by agent moved from the allowance cards to Models & cost, and the indexing controls moved to Sources.
- See a repository as one project. **Projects** now counts Claude Code and T3 Code worktrees toward the repository they belong to, including in its effort chart. Effort comparisons and Efficiency Signals group them the same way.

### Fixed

- Show agent and model names in the **Agent** filter again. They were missing in windows between 901 and 1640 pixels wide.

## [1.46.1] - 2026-12-24

### Changed

- Read quota history faster with quota-service versions that return per-model windows themselves. Older versions work as before.

### Fixed

- Keep showing your Antigravity plan when its newest reading does not include one. The tooltip gives the date of the last report.
- Show "Updated to" in the update panel only while that version is running.

## [1.46.0] - 2026-12-22

### Added

- Keep the app running after you close the terminal or coding agent that started it. `bun run service start` runs it in the background on macOS, or on Linux with systemd. `bun run start` works as before. See [Keep the app running in the background](docs/RUNNING.md).
- Start the app at login, or restart it after a crash. Both are off until you turn them on under **Background service** in the sidebar or with the command. Crash restarts stop after 5 in 10 minutes.
- See which subscription tier was active when you reached a limit, on activity charts, in Quick Quota Overview, in Provider capacity, and in the session list. Reaches without a recorded tier are not guessed.
- Select a day or hour in an activity chart to scroll its quota event cards into view and outline them.

### Changed

- Upgrade `ccusage` to 20.1.4. It includes offline prices for newer models, such as Gemini 4 Neon, GPT-6.2 Astra, GPT-6.2 Sol, and GPT-6.3 Astra. The app turns off the daily telemetry that this `ccusage` version enables by default.

### Fixed

- Separate usage that a forked Codex session copied from its parent more accurately. Totals for forked sessions can change.

## [1.45.0] - 2026-12-13

### Added

- Open **Agent prompt** on an Efficiency Signal comparison or individual finding. Preview and copy a question for your agent. Select **Include session links and metrics** to add local links and measurements. The app sends nothing automatically.
- Open a guide for the observation and provider. Claude Code, Codex, and Antigravity each have guidance for the task. Cost links use the model vendor’s pricing when available.
- For cost-only comparisons, open a session from this folder and one from another project that used the same provider and model family.

### Changed

- Show how high-input sessions compare with the whole group and explain when activity records support a checkpoint. Distinguish estimated API costs from account quota changes.
- Show how many other local sessions overlapped and how many ran at the same time. Keep token counts and a retry option available when a local transcript cannot be read.
- Clarify how to pin Quick Quota Overview and use Dense layouts in the README.

### Fixed

- Keep the selected dates and cache setting when moving from Overview to Data. Keep open comparisons and keyboard focus during routine refreshes.
- Clear transcript-derived evidence when indexing is disabled or deleted. Keep investigation measurements together when a newer dashboard snapshot arrives.
- Withhold cost comparisons when prices are missing or token counts disagree. Mark unpriced outliers and identify unusually low as well as unusually high counts.
- Keep mixed agent and model selections from excluding a session in a copied link. Show the reporting date when the last activity time is unavailable.

## [1.44.0] - 2026-12-13

### Added

- Keep Quick Quota Overview visible while you work with Pin on top in browsers that support Document Picture-in-Picture, or open it in a separate window. Keep the dashboard tab open for live updates. Use Dock to return the panel, after closing any other dashboard dialog. Closing the popout or pressing Escape dismisses the overview.
- Use Dense in Gauges or Grid to fit provider gauges, balances, reset countdowns, and model-limit details into less space. The dashboard remembers this choice. Fit resizes an oversized detached window when the browser allows it.

### Changed

- Make Quick Quota Overview more compact by default, with layouts that adapt when docked or detached. Balance dropdown labels and arrows more evenly.
- Refresh the setup and data-flow diagrams with the provider-orbit hypercube. Clarify how local data is stored and how optional private Tailscale access works.

[![Dense Quick Quota Overview pinned above a moderately darkened desktop, with other apps and browser video visible](docs/screenshots/16.quick-quota-pinned.png)](docs/screenshots/16.quick-quota-pinned.png)

## [1.43.0] - 2026-12-13

### Added

- Compare the same days in **Separate**, **Overlay**, or **By agent**. Pin a day or hour to see total tokens, provider totals across projects, and each project's input, output, cache reads, and cache writes. Expand the model and API cost details for the same selection.
- Choose a rolling period, a historical day, a Monday–Sunday week, a month, or a custom date range. A single day shows sessions by their last active hour.
- Follow **Efficiency Signal** from Overview to a matching comparison in Data. Compare high-input and typical sessions side by side, open either example, and rate the outcome. A checkpoint suggestion requires repeated high input and supporting activity records. Cost comparisons require matching price data.

### Changed

- The **UI overhaul** brings split five-hour and weekly gauges, reported subscription tiers, and redesigned quota details to Overview. Quick Quota Overview uses the same arcs and a responsive grid. The 3D orrery stays on the dashboard.
- **Google Antigravity** shows its reported plan beside the gauges and separates model limits from the main windows in Quick Quota Overview. Daily activity keeps Antigravity quota history in scope even on days without tokens. Gemini activity from other agents stays separate.
- Activity bars share a baseline. Numbered quota markers reveal the matching event card. Explorer and Projects place details below the charts. Effort bars group levels by model, and project session lists scroll independently.
- Data now shows the evidence behind three session review rules. Cache hit rates include recorded writes in the denominator. Chart layout, measure, and headroom selection persist locally. Both headroom windows start enabled for all agents, and summary averages start collapsed.

### Fixed

- Keep agent filters when changing dates and restore Data filters and pagination when returning from an example session.
- Preserve API costs when cache tokens are hidden. Keep hourly sessions and project token breakdowns when a daily total is missing. Handle malformed session dates and shorter activity histories safely.
- Keep last-known balances separate from refresh errors, distinguish fractional balances from empty or full windows, and prevent info popovers from flashing in the corner.

### Removed

- Removed speculative savings, estimated turns, inferred context sizes, and comparisons of session flag rates from experimental analytics. Retired the `missed-clear`, `output-starved`, and `model-tier-mismatch` rules and the cache amortization advice.

[View the v1.43.0 screenshots](docs/screenshots/releases/v1.43.0), including all three 14-day activity layouts, Antigravity details, and Data comparisons.

## [1.42.0] - 2026-12-11

### Added

- Add two-phase manual Refresh that runs `POST /api/quotas/refresh` alongside a
  warm `POST /api/refresh?skipQuotas=1`, updating quota dials and analytics
  independently without blocking the Refresh button on slow quota providers.
- Use local loopback `POST /refresh` (`x-quota-refresh: 1`) for forced quota
  refreshes with automatic fallback to polite `GET`s on older or custom local
  adapters.
- Surface actionable Antigravity sign-in and re-authentication notices open
  above the quota buckets when local discovery reports an explicit sign-out or
  auth failure, while keeping transient wait notices folded.

### Changed

- Return `204 No Content` from `POST /api/refresh` and `POST /api/quotas/refresh`
  so refreshes share one ordered `GET /api/dashboard` read path without
  serializing un-slimmed POST bodies.
- Publish Claude Web credit imports directly through `refreshQuotas({ force: false, fresh: true })`
  independently of full analytics builds, including on cold start and during
  analytics outages, and overlay producer-acknowledged credits if a follow-up
  `GET /usage` times out.
- Reconcile quota-dependent advice on late quota commits and expose a
  snapshot-bound `quotaRevision` on dashboard snapshots so `/api/dashboard`,
  `/api/insights`, and client insights refetches invalidate cleanly even across
  same-millisecond quota commits.

### Fixed

- Serialize `indexSessionPaths()` and settle all parallel `buildSnapshot()`
  branches with `Promise.allSettled` so a sibling failure never releases the
  single-flight build lock while path indexing is still writing or pruning
  `session_paths`.
- Preserve caller-allocated read sequence numbers across `readDashboard()`,
  queue path-rule mutation refreshes arriving mid-refresh, and prevent late
  quota commits from clearing standing full-refresh error banners.
- Keep remembered Claude Web credits consistent across overlapping pre-import
  polls, repeated outages without a Claude Code usage snapshot, explicit
  `null` credit clears, provider removal, legacy snapshot-only acknowledgments,
  and extended-year or out-of-range expiry timestamps.
- Raise `Bun.serve({ idleTimeout: 70 })` to stay above the 60 s `ccusage`
  collection ceiling.

## [1.41.0] - 2026-12-04

### Added

- Add a manual Refresh action and a persistent Show seconds control to the
  Quick Quota Overview.
- Make the headroom orrery draggable to rotate.

### Changed

- Hide countdown seconds by default and enlarge the desktop headroom orrery in
  the Quick Quota Overview.

## [1.40.2] - 2026-12-03

### Fixed

- Automatically recover stale `.usage-observatory/launcher.lock` files on macOS
  and Linux using a permanent kernel-managed `flock` guard (`launcher.guard`)
  that releases ownership on crashes (including SIGKILL) and survives PID reuse
  or reboots, while still failing closed for live legacy owners, active update
  worker process groups, malformed locks, and occupied ports.
- Prevent managed server processes from becoming permanent orphans if the
  launcher dies during async startup, and keep recovered failed updates from
  re-enabling non-retryable failures or trapping manual rollbacks in maintenance
  mode.
- Distinguish AI Usage Observatory connection failures from optional
  `quota-service` outages: show actionable recovery guidance only when
  `quota-service` is configured, has local history, or was connected during the
  current run; preserve retained readings and local history; avoid leaking URL
  credentials or query parameters; and differentiate unreachable services,
  timeouts, and HTTP endpoint errors.
- Validate `/usage` and `/resets` JSON shapes before caching or rendering so
  malformed `quota-service` responses degrade cleanly instead of breaking local
  analytics, and honor `QUOTA_SERVICE_ENABLED=0` across history, marker, and
  credit-import calls.

### Changed

- Document explicit operating system requirements and boundaries for macOS,
  Linux, and Windows (WSL2) in `README.md`, along with launcher lock recovery
  and `quota-service` outage guidance.

## [1.40.1] - 2026-11-27

### Fixed

- Restore the Agent menu's option labels between 901 and 1640 px wide, where they had collapsed to nothing.
- Correct the footer's description of local agent data access: prompt and reply samples load on request from Claude Code, Codex, Antigravity, and Warp.

### Changed

- Refresh the README screenshot gallery and setup diagram. The diagram shows Antigravity as a source and no longer lists Copilot.
- Update the README tagline and services introduction, including the optional quota-service.

## [1.40.0] - 2026-11-23

### Added

- Add Google Antigravity (Gemini) as a peer provider, including session
  collection, quota windows, headroom, and provider colors.
- Show Antigravity prompts, final replies, tool activity, and edited files in
  session detail, read on demand.
- Antigravity quota windows require optional quota-service v1.6.0 or newer with
  its `antigravity` provider enabled.

### Changed

- Order the Subscription windows card as Anthropic, OpenAI, Antigravity, and
  Warp.

## [1.39.0] - 2026-11-21

### Added

- Choose how many rows each Sessions page shows: 10, 15, 25, 50, or 100. The
  choice is remembered, and changing it keeps the current first row in view.
- Link to the FrontierCode benchmark from the top bar, the narrow-screen More
  menu, and the benchmark viewer. It opens in a new tab because the site
  refuses to be framed.
- Read Cline usage from ccusage. Cline sessions appear under the Other agent
  scope.

### Changed

- Upgrade ccusage to 20.0.51. The cost split now uses ccusage's reported
  1-hour cache writes, and the footnote states that share instead of an
  estimate.

### Fixed

- Show only the quota impact a session actually made. Model windows the
  session never used, and windows that did not move, are left out. Each window
  cycle gets one compact line, with exact ranges in the tooltip. Movement while
  the session was idle no longer counts toward it.
- Keep session quota readings honest. Ranges whose readings extend past the
  activity are marked as estimates. A Warp pool's movement shows even when its
  limit changed. Small amounts are no longer dropped in locales such as French.
- Match model windows by family name, so `Opus 4.x` finds `claude-opus-4-5`,
  and apply the same filtering in the Sessions table's quota cell.
- Sessions search matches the full note and the full session ID, ignoring case
  and extra spaces. Changing the search or effort filter returns to page one.
- Rating a session no longer hides a note or tags saved after it.
- Quota events between two Sessions pages show once, at the top of the later
  page, in either sort direction.
- A slow, outdated dashboard request can no longer overwrite newer data or
  raise a false "request to the local server failed" banner. The Collecting
  indicator stays up until the last refresh finishes.

## [1.38.0] - 2026-11-10

### Changed

- Lead Overview with quota. Subscription windows is now a compact summary of
  each window's percent left and time to reset, with details on hover, under a
  smaller page header. Upcoming banked-reset expirations are listed and become
  more prominent as they near. The full provider cards open from Details, and
  the app remembers whether it is open.
- Show quota as percent left throughout Overview, including Use vs limits.
- Recolor effort levels so they no longer share colors with warnings, the
  accent, or providers, and list every level in order in effort legends.
- Show trend arrows and the Sessions quota column in neutral colors, so a rising
  cost or a healthy reading no longer looks like a status.
- Make small text larger and higher in contrast, and give toolbar and compact
  controls consistent heights.
- On phones and tablets, give Latest sessions titles room so model names are no
  longer cut off.
- Fold the quick quota screen's "reading needs attention" banner into a warning
  icon in the provider header. Hover or click it for the details.
- Label sessions in the Sessions list by their note, or a short ID, instead of a
  truncated date range.
- Add a short guide to reading the Models table's effort, cost, cache, and
  output columns.
- Refresh the Overview screenshot.
  See the [v1.38.0 Overview screenshot](docs/screenshots/releases/v1.38.0/1.dashboard.png).

### Fixed

- Fix the quick quota screen on phones and tablets, where the provider legend
  spilled over the cards.
- Show the current page number in pagers with three to nine pages.
- Show a keyboard focus ring on the quick quota layout buttons, and enlarge the
  window's resize handle.

### Added

- Page the Projects list, 12 projects at a time.
- On phones, label the quota shortcut and move benchmark links into a More menu.

## [1.37.0] - 2026-11-08

### Added

- Read Codex's compressed session logs (`.jsonl.zst`). Codex compresses older
  rollouts in place since its October 14 update; those sessions now count
  again, with project paths, effort, and session detail, and keep the IDs and
  annotations they had before compression.
- Flag in source health a Codex rollout stored both plain and compressed, and
  mark it degraded when the plain copy is older, which usually means it was
  restored from a backup over a log Codex had already compressed.
- Show share pies in place of colour dots wherever a row carries a share: the
  session model × effort mix, quick-overview quota rows, the model × effort and
  activity day tooltips, project tooltips, token-type tables, Explorer
  composition rows, and provider legends.
- Dim a benchmark icon whose page is answering with an error or not at all, with
  the reason in its tooltip. The site still opens.

### Changed

- Upgrade `ccusage` from 20.0.30 to 20.0.48. Historical Codex token totals and
  API-equivalent cost rise as compressed logs are counted.
- Rebuild the effort index once on first start (parser version 11), so forked
  Codex sessions re-read parents that were compressed.
- Colour model × effort pills by provider. The effort half deepens with the
  level and carries a five-step meter, so the level never rests on colour alone.
- Draw the session model × effort bar and its pies in the same
  provider-and-effort fill as the pills, and measure activity tooltip pies
  against the day's total so slices compare across the tooltip.
- Refresh the Home, Sessions, Projects, Data, and quick quota screenshots.
  See the [v1.37.0 Data screenshot](docs/screenshots/releases/v1.37.0/6.data-intelligence.png).

### Fixed

- Keep opened projects, scrolled-to sessions, and focused controls clear of the
  sticky top bar, including when the bar wraps on narrow screens.

## [1.36.0] - 2026-11-07

### Added

- Show compact session and model cards on narrow screens, with sorting controls.
- Show quota headroom and spend first on narrow Overview screens.
- Label project effort bars and show daily project activity as areas.
- Add an optional `.env.example` documenting local configuration.

### Changed

- Improve quota card layout, remaining-capacity labels, and session-list
  continuation cues.
- Use a wider default quick quota window and collapse provider notice details
  behind a visible summary.
- Refresh the screenshot gallery and document the capture and privacy protocol.
  See the [v1.36.0 Data screenshot](docs/screenshots/releases/v1.36.0/6.data-intelligence.png).
- Clarify first-time setup, everyday startup, and in-app and terminal updates
  in the README.
- Ignore local environment files while keeping `.env.example` tracked.

### Fixed

- Keep allowance target-policy button labels within their controls.
- Improve keyboard focus, control target sizes, contrast, and accessible labels.
- Keep project figures, page controls, quota details, and footer content usable
  across screen sizes.
- Preserve quota freshness and reset compact-sort pagination.
- Scope project effort evidence to the selected filters and keep its content
  under the correct heading.

## [1.35.0] - 2026-10-31

### Added

- Make the External Benchmarks, Appearance, and quick overview windows
  resizable. Drag the corner grip, use the arrow keys, or double-click the grip
  to restore the default size. Sizes are saved locally, shrink with the browser
  window, and are cleared by Reset all appearance settings.
- Add `bun run check:embeds`, which reports third-party pages that forbid
  framing. Release preparation pauses when a resource is blocked.

### Changed

- Replace the DeepSWE coding benchmark with AI Charts (aicharts.io/coding),
  with its own icon.
- Keep the darkened area visible about a second longer when the Appearance
  window closes.

### Removed

- Remove the Artificial Analysis benchmark tab, which blocks embedding in the
  viewer.

## [1.34.1] - 2026-10-23

### Security

- Restrict browser resource destinations and prevent other sites from framing
  the Observatory.
- Serve benchmark icons locally instead of requesting third-party assets.
- Update Vite, Zod, PostCSS, nanoid, and source-map-js to resolve known
  security advisories.

## [1.34.0] - 2026-10-19

### Added

- Add selectable weekly and five-hour headroom lines to activity charts. Label
  the five-hour series “Claude 5-hour low” and “Codex 5-hour low”; each shows
  the lowest remaining percentage observed that day. Save selections locally;
  weekly lines are on by default.
- Show provider-reported subscription tiers on Anthropic and OpenAI quota cards.
- Label the recent sessions list in the model detail panel.

### Changed

- Use semantic design tokens for dashboard colors, chart styling, spacing,
  type sizes, and corner radii.

### Fixed

- Keep top-bar controls and quota readings within their containers on narrow
  screens.
- Keep long project titles and finding details inside their panels.

## [1.33.1] - 2026-10-16

### Fixed

- Show one quota impact range for an unstarted window, instead of one
  "100→100%" row per snapshot in the session details.
- Hide an expired update check, so the app stops reporting a stale
  ahead/behind count against origin/main.
- Place token totals beside model names in the explorer slope chart.
- Change the update prompt to say the app server updated and offer a
  "Reload page" button.

## [1.33.0] - 2026-10-13

### Added

- Check for and apply updates from the app when running `bun run start`. The
  updater backs up the database, fast-forwards a supported clean `main`
  checkout from `origin/main`, installs dependencies, builds, and restarts the
  app. The app can retry a failed update.

### Changed

- Run the production server through a supervising launcher with
  `bun run start`. Add `bun run start:server` for direct server startup.

### Fixed

- Keep the last valid provider quota reading during collection failures, retry
  changed-session quota reads, refresh active usage blocks after they expire,
  and apply current annotations when a refresh fails.
- Prevent background effort indexing from restoring deleted derived data.
  Correct advice expiry, malformed session requests, and fallback folder reveal
  behavior.
- Report an occupied port before the production server starts.

## [1.32.1] - 2026-10-13

### Changed

- Update ccusage from 20.0.26 to 20.0.30. Codex history is restated because
  ccusage now counts remote compaction requests that Codex records outside
  its cumulative totals. On the audited logs this adds 4,921,431 Codex tokens
  and $10.58 of API-equivalent cost, mostly in September 2026.

### Fixed

- Count Codex compaction usage in the effort index by the ccusage 20.0.30
  rules: pair each usage record with its compacted item by response ID, do
  not count a request that a cumulative snapshot already includes, and skip
  compactions that a fork copied from its parent. Read the response ID from
  compacted lines larger than 4 MiB. Parser version 10 rebuilds the effort
  index one time.

## [1.32.0] - 2026-10-07

### Added

- Add Slopalytics as the first option in the benchmark launcher and tabs.
- Add a setup diagram to the README and architecture guide.

### Changed

- Open Slopalytics by default from the Overview benchmark button.
- Condense the README and place extended setup, privacy, and measurement
  details in collapsible sections.

## [1.31.1] - 2026-10-02

### Changed

- Load dashboard views and dialogs on demand.

### Fixed

- Validate API write origins and JSON bodies before processing requests.
- Include refresh failures in dashboard cache validation and stop ccusage
  subprocesses after 60 seconds.
- Preserve Codex session IDs, annotations, and derived data across archive
  moves and reparses. Recover annotations from sessions archived before this
  fix.
- Use readable text sizes in the annotation modal.

## [1.31.0] - 2026-09-27

### Added

- Show a colored headroom dot before each window in the quick quota
  overview: green when more than 50% remains, amber ("Use with care") above
  20%, and red ("Very low remaining") at 20% or less. The dot has an
  accessible label and a tooltip.

### Changed

- Move the reset text of each quick-overview row to its own line below the
  window label, so long reset text wraps instead of widening the modal.
- Update the pinned ccusage version from 20.0.23 to 20.0.26. The new version
  prefers an exact pricing tier over a fuzzy base-model match, and it removes
  duplicate Claude records that have no request ID by timestamp. On local
  data, the totals, sessions, and JSON contract do not change, and all current
  models, including claude-fable-5-1, claude-opus-5-5, and gpt-6-astra, have
  prices.

## [1.30.0] - 2026-09-23

### Changed

- Keep the last quota reading on screen when quota-service reports that its
  newest collection failed (`servingLastGood`). The provider label shows the
  age of the reading, for example "stale · 18m". For a rate limit, server
  error, or network failure, the notice starts with "Showing the last
  reading, from 18m ago." and then gives the cause. The quota evidence panel
  also shows the time of the last collection attempt.

## [1.29.0] - 2026-09-20

### Added

- Read the unpriced-model fields that ccusage 20.0.21 and later report
  (`totals.unpricedModels` and `missingPricing`). The cost-incomplete warning
  now also covers a model that is only partly priced. The earlier inference
  from tokens without cost stays for older ccusage versions.
- Index Copilot sessions for their working directory. Copilot rows in Sessions
  now show the path and receive Path tags.
- List an agent with no recognized provider, such as Copilot, in the Agent
  filter.

### Fixed

- Scope effort and insights correctly when the Agent filter selects only an
  agent with no recognized provider. Before, the request carried no provider
  and returned every session. Insights now shows no sessions for a selection
  of only Warp or such an agent, because neither enters that analysis.
- Stop counting sessions of an unrecognized agent as Anthropic sessions in
  effort outlier detection.

### Changed

- Measure data impact and parser parity in the `audit-ccusage-upstream` skill.
  Two new scripts compare the pinned ccusage with a candidate release by agent,
  model, and month, and compare the effort parser with ccusage month by month.
  The report renders both results.
- Extend the audit checklist to the files that re-implement ccusage rules, and
  add steps to carry the previous audit forward and to apply an upgrade.
- Add a `.claude/skills` pointer so Claude Code lists the audit skill.

## [1.28.0] - 2026-09-20

### Added

- Show how far the pinned ccusage trails upstream on the ccusage source-health
  entry. The server reads the npm release list once a day and caches it in
  SQLite. The entry reads as degraded after the pin trails for more than 30
  days. `USAGE_OBSERVATORY_OFFLINE_PRICING=1` disables the request.
- Show the local ports in the sidebar status block: the UI port and the API
  port in development, or the single port of the built app.

### Changed

- Update ccusage from 20.0.17 to 20.0.23. Codex history is restated because
  ccusage no longer counts usage that forked rollouts replay. A `copilot`
  agent can appear when Copilot session data exists.

### Fixed

- Restore Claude Fable 5.1 usage. ccusage 20.0.17 dropped every Fable 5.1
  entry that Claude Code 2.1.266 or later wrote.
- Count Codex usage in the effort index by the ccusage 20.0.23 rules: ignore a
  snapshot whose cumulative total did not advance, and subtract the history a
  fork copied from its parent. Effort days no longer exceed the ccusage
  denominator. Parser version 8 rebuilds the effort index one time.

## [1.27.0] - 2026-09-19

### Added

- Preserve the date range, Agent, Path, and cache selections in the URL. A
  bookmark or shared link now reproduces the same analysis. View, session, and
  model links carry the selections. A Path tag that no longer exists falls back
  to all paths.
- Show connection status on the dashboard when a refresh fails.

### Fixed

- Keep the session annotation draft, show an inline error, and label the button
  "Retry save" when the save request fails. Before, the editor closed and lost
  the note.
- Ignore effort responses that are not from the newest request. Before, a slow
  response for an earlier scope could make the range control and the data
  disagree.
- Calculate $/Mtok on the models view from priced traffic only.
- Add a mobile filter tray and correct topbar accessibility.
- Seed the default path rules once through a migration.
- Center the hero orrery and its legend on screens 900px wide and narrower.
  Show each legend entry on two rows, so the Warp "stale" label no longer
  makes the columns uneven.

## [1.26.1] - 2026-09-17

### Fixed

- Shorten quota reach log timestamps to `Mon DD, h:mma` so they no longer
  overlap account-tier badges. Preserve the configured time zone.

## [1.26.0] - 2026-09-13

### Added

- Attribute recorded quota reaches to the account tier active when each quota
  cycle first reaches its limit. Use provider-reported tiers when available and
  effective-dated local plan assignments to fill gaps in older observations.
- Group recorded reaches by account tier in the expanded quota history and show
  whether each tier came from provider data or a configured assignment.

### Fixed

- Prefer a provider-specific tier over a configured assignment or a generic
  subscription value, so stale local configuration cannot override current
  provider data.

## [1.25.0] - 2026-09-10

### Added

- Translate provider quota-service errors into plain-language next steps in
  Overview quota cards, Quick Quota Status, and the quota evidence panel. The
  guidance covers stale or missing Claude Code and Codex credentials, macOS
  Keychain access, rate limits, network failures, and stale Warp data.

### Fixed

- Distinguish session-detail load failures from missing indexed records. When
  the local API cannot provide details, show the error and a Retry action instead
  of reporting the record as unavailable.

[1.47.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.46.1...v1.47.0
[1.46.1]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.46.0...v1.46.1
[1.46.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.45.0...v1.46.0
[1.45.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.44.0...v1.45.0
[1.44.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.43.0...v1.44.0
[1.43.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.42.0...v1.43.0
[1.42.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.41.0...v1.42.0
[1.41.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.40.2...v1.41.0
[1.40.2]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.40.1...v1.40.2
[1.40.1]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.40.0...v1.40.1
[1.40.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.39.0...v1.40.0
[1.39.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.38.0...v1.39.0
[1.38.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.37.0...v1.38.0
[1.37.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.36.0...v1.37.0
[1.36.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.35.0...v1.36.0
[1.35.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.34.1...v1.35.0
[1.34.1]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.34.0...v1.34.1
[1.34.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.33.1...v1.34.0
[1.33.1]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.33.0...v1.33.1
[1.33.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.32.1...v1.33.0
[1.32.1]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.32.0...v1.32.1
[1.32.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.31.1...v1.32.0
[1.31.1]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.31.0...v1.31.1
[1.31.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.30.0...v1.31.0
[1.30.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.29.0...v1.30.0
[1.29.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.28.0...v1.29.0
[1.28.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.27.0...v1.28.0
[1.27.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.26.1...v1.27.0
[1.26.1]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.26.0...v1.26.1
[1.26.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.25.0...v1.26.0
[1.25.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.24.0...v1.25.0

## [1.24.0] - 2026-09-07

### Added

- Add a "Use vs limits" panel to Overview that sets each provider's token
  share against its latest account levels, with per-window used percentages,
  recorded limit reaches, and applied resets.
- Show observed account quota movement on Sessions rows and in session detail:
  remaining ranges per quota cycle, oldest first, with a reset drawn as a jump
  rather than summed across cycles, plus the concurrent local sessions that
  could have observed the same movement.
- Draw Warp as its own series in the effort stack, taken out of Unknown, and
  order chart series and tooltip rows by volume instead of by provider.
- Keep benchmark panel selections and loaded state between openings, and add a
  hard refresh with a loaded-at readout.

### Changed

- Refresh the README Overview, Explorer, Sessions, and Appearance screenshots,
  and preserve the reviewed release copies under
  [docs/screenshots/releases/v1.24.0](docs/screenshots/releases/v1.24.0).

### Fixed

- Attribute Claude subagent transcripts to their parent session. Files sharing
  an agent and native key now resolve to the parent, and effort queries widen
  to every sibling file, so parent activity no longer reads as Unknown.
- Inspect the head of an over-limit Codex transcript line instead of treating
  it as a parser gap. A compaction replay or attachment is skipped by size
  alone, so model and effort attribution survives to the next turn.
- Distinguish headroom lines from quota markers in charts. Headroom lines use
  a dash-dot stroke, and a reach and a reset at the same instant label to
  opposite sides.

[1.24.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.23.0...v1.24.0

## [1.23.0] - 2026-09-05

### Added

- Draw dividers in the Sessions table wherever a 5-hour or weekly quota was
  exhausted, or a banked Codex reset was applied, between two adjacent
  sessions. Limit hits are tinted; a limit reached after the newest session
  appears at the top of the list.

### Fixed

- Abbreviate the month in chart tooltip dates, widen provider and model-signal
  tooltips to fit, and keep tooltips stacked above every chart rather than
  only the usage trajectory panel.

[1.23.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.22.0...v1.23.0

## [1.22.0] - 2026-09-05

### Added

- Replace the Models card grid with a sortable one-row-per-model table covering
  sessions, tokens, cache behavior, API-equivalent cost, blended $/Mtok, and
  output share.
- Expand model rows to show token types, effort distributions, model × effort
  combinations, and paginated sessions.
- Make Explorer model-signal columns sortable, with the selected measure
  controlling the top eight models and tie breaks.
- Add a separate Interface text size control from 90% to 130%. Keep Data text
  size separate, with its control and saved values aligned to a 90% to 180%
  range.

### Changed

- Move interface styling into shared design tokens and per-view modules. Labels
  now keep an 11px minimum, semantic colors stay stable when the accent
  changes, and spacing, radii, shadows, and motion use shared roles.
- Refresh the README Models screenshot and preserve the reviewed release copy at
  [Models](docs/screenshots/releases/v1.22.0/5.models.png).

[1.22.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.21.0...v1.22.0

## [1.21.0] - 2026-09-03

### Added

- Add a "Cost by token type" table to Models cards, Session detail, and Project
  detail: cache reads, cache writes, generated output, and uncached input with
  exact token counts, token share, cost, and cost share. Project tables sum
  validated per-model parts and include a collapsed per-model breakdown.
- Add a pricing rate card (LiteLLM, cached in SQLite for a day, bundled
  fallback, `USAGE_OBSERVATORY_OFFLINE_PRICING=1` to pin offline) that splits
  each ccusage model cost into token types. A model whose parts do not reconcile
  with its ccusage cost is named and its cost columns are withheld; Codex rows
  must match exactly and Claude rows may land anywhere between the 5-minute and
  1-hour cache-write bounds ccusage prices with.
- Expose provider-reported reasoning tokens on effort summaries so the table's
  footnote can state the Codex reasoning share inside generated output.
- Add a "Pricing rate card" source-health entry.

[1.21.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.20.1...v1.21.0

## [1.20.1] - 2026-08-31

### Changed

- Refresh the README Overview screenshot and preserve the reviewed release copy at
  [Overview](docs/screenshots/releases/v1.20.1/1.dashboard.png).

### Fixed

- Show Overview quota-card details in remaining terms so they match the dial. A
  row with 17% used now appears as 83% left.

[1.20.1]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.20.0...v1.20.1

## [1.20.0] - 2026-08-31

### Added

- Add weekly headroom overlays to Explorer and quota reach patterns to Overview,
  including weekly cadence, wall-clock timing, and expandable reach history.
- Add a model standing view across token volume, API-equivalent cost, and output,
  plus selectable allowance targets for maximizing capture or preserving headroom.
- Add grouped, paginated efficiency findings in Data with per-session avoidable
  token totals and explicit policy context.
- Group related project checkouts and automation runs, and expose more session
  context through carry signals, Warp conversation detail, quota balances, and
  verdict badges.

### Changed

- Refresh the README screenshot gallery for Overview, Explorer, Sessions, Models,
  and Data. Preserve the reviewed release copies:
  [Overview](docs/screenshots/releases/v1.20.0/1.dashboard.png),
  [Explorer](docs/screenshots/releases/v1.20.0/2.explorer.png),
  [Sessions](docs/screenshots/releases/v1.20.0/3.sessions.png),
  [Models](docs/screenshots/releases/v1.20.0/5.models.png), and
  [Data](docs/screenshots/releases/v1.20.0/6.data-intelligence.png).
- Center the Sessions Verdict values and keep the tier-change caveat behind an
  info tooltip.

[1.20.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.19.0...v1.20.0

## [1.19.0] - 2026-08-30

### Added

- Show change and comparison baselines on the Overview summary cards.
- Break cache share into read and write values, with provider coverage stated.
- Show each latest session's agent, closing quota, and last activity within the relevant quota windows.

### Changed

- Reuse unchanged collection, transcript, quota-history, and session-context work between collection ticks, reducing dashboard payload size and speeding up warm quota comparisons.
- Keep background dashboard polls responsive by reusing unchanged data and scheduling updates as transitions.
- Repaint scene canvases only when needed, size star fields to the selected density, and allow animation to pause.

### Fixed

- Keep Explorer model-signal tooltips useful for every model, including models without a dominant effort value.

## [1.18.0] - 2026-08-30

### Added

- Add a remaining-quota ledger to Sessions, including per-window ranges, reset
  boundaries, and closing balances.
- Show provider totals broken down by model × effort, with confidence based on
  the quota evidence available for each resource.
- Expand Overview's five-hour session coverage to include the previous windows.

### Changed

- Compact and anchor the Quick Quota Status panel, including support for the
  visible mobile viewport.
- Color Sessions closing quota values by provider, with stale readings shown in
  the dim color.
- Merge Overview total and output token reporting into one table, shorten the
  date-range controls, and localize date and reset labels.
- Merge Warp usage into matching weekly and monthly totals and refine Models
  sorting controls.
- Refresh the README screenshot gallery and add a Quick Quota Status capture.
  Preserve the reviewed Data capture at
  [docs/screenshots/releases/v1.18.0/6.data-intelligence.png](docs/screenshots/releases/v1.18.0/6.data-intelligence.png).

### Fixed

- Deduplicate quota movement within one reset cycle and resolve session cycles
  across reset jitter and unstarted windows.
- Fix date-range control spacing and hover behavior.
- Prevent page-level horizontal overflow.

[1.19.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.18.0...v1.19.0
[1.18.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.17.0...v1.18.0

## [1.17.0] - 2026-08-28

### Added

- Make multi-line prompts and outputs in Sessions collapsible from their
  timestamp headers, with a glyph showing whether each entry is open or closed.
- Add session quota context and a Quota impact column to Sessions. Show
  observed account allowance movement with coverage, confidence, resolved quota
  cycles, concurrent local sessions, and unknown external activity without
  attributing account movement to the thread.
- Add a quick quota overview to the top bar with gauge and grid layouts, live
  reset countdowns, a persistent layout choice, and a non-interactive
  headroom orrery.
- Allow opt-in private remote access through exact hostnames in
  `USAGE_OBSERVATORY_ALLOWED_HOSTS`, including Tailscale Serve setups.

### Changed

- Preserve valid quota data when individual provider endpoints fail and use a
  read-only local history fallback for older quota-service setups.

### Fixed

- Left-truncate long working-directory paths only when the Sessions column is
  too narrow, keeping the path tail visible. The full path remains available
  on hover.

## [1.16.2] - 2026-08-19

### Changed

- Keep a chart's hover card clear of its x-axis. The card now lands no lower
  than 30px above the axis baseline, so the day labels and a sliver of the
  plotted activity stay readable underneath it, and it is capped at 470px tall
  with any overflow scrolling inside the card. When the space above the axis is
  smaller than that, the card gives up height rather than the gap and scrolls
  what is left, instead of running off the top of the window. A card that grows
  because a "+N more" row was opened is repositioned to hold the same gap.

## [1.16.1] - 2026-08-18

### Fixed

- Index Codex sessions that Codex itself has archived. Codex moves an aged-out
  session's transcript from `.codex/sessions/<date>/` into a flat
  `.codex/archived_sessions/` rather than deleting it, but the path indexer only
  watched the former, so an archived session dropped out of the local index and
  its detail panel opened to "The indexed record is no longer available
  locally."
- Read a session's working directory past an oversized early line. The header
  scan that reads a transcript's `cwd` stopped at a fixed 96KB, so a session
  whose first real message carried a large inline attachment (a pasted
  screenshot, say) could have that line cut off before `cwd` was ever reached —
  leaving the Sessions table's Working directory column blank for that session
  permanently, not just until the next scan. A row already left blank by the
  old behavior is also given one more chance to resolve on the next index pass.

## [1.16.0] - 2026-08-18

### Added

- Add prev/next chevrons to the activity chart tooltip's date header, on both
  the dashboard's Activity chart and Explorer's Activity by provider chart, so
  the card's day can be stepped independently of the pointer. Providers,
  models, quota notes, and projects all follow the stepped day, and a pinned
  card keeps stepping after it detaches from the chart — useful when a card
  gets pinned on the wrong date.
- Turn each tooltip's "+N more" row into a disclosure that opens in place to
  reveal the rows it summarizes, for truncated model lists and project lists
  alike, instead of only reporting a hidden subtotal.

### Fixed

- Make the "+N more" row and the chart pin reachable by pointer. Both sat
  behind a card that stayed transparent to the pointer while the chart was
  live, so a click aimed at either fell through to the chart and scrubbed to
  a different day before arriving. A pointer climbing toward the card — as
  opposed to scrubbing sideways across it — now freezes the card and hands it
  the pointer.

## [1.15.1] - 2026-08-17

### Fixed

- Show one model card per model, whichever source named it. Warp records a
  model under a display name carrying the effort it ran at ("GPT-5.6 Luna
  (extra high reasoning)") and, in older rows, a slug for the same thing;
  ccusage records the provider id. Nothing reconciled the three spellings, so
  one model became up to three cards and only the ccusage card could carry a
  rate card — the others read "Pricing unavailable" even for Opus 5 and Sonnet
  5. Warp's model ids are now canonicalized on the way in, so cards, sessions,
  filters, and effort rows name a model the same way. Recorded effort is
  dropped from the name and never republished: effort still comes from the
  effort pipeline and is never inferred from a model name. The Models view
  goes from 80 cards to 32.

## [1.15.0] - 2026-08-17

### Added

- Read the prompts typed in each Warp session from Warp's local database, so
  expanding a Warp session shows the same prompt detail as Claude and Codex
  instead of credit and tool metadata alone. Only user-authored turns count;
  the same caps as the JSONL reader apply.
- Read Warp's agent replies from its local run records, so Warp sessions now
  show output as well as input. Reasoning summaries are counted and excluded,
  and reply timestamps are reinterpreted in the local zone so each reply lands
  beside the prompt it answers.
- Restate quota reaches and applied resets inside the chart tooltip card, with
  the instants behind them, so a marker's "×2" label is readable rather than
  implied. A point whose only story is a quota reach now opens a card instead
  of staying silent for want of token activity.

### Changed

- Render Warp sessions with the shared session detail layout — Prompt, Output,
  Files & Patches, Tools, Model Mix, and Effort — instead of a Warp-only panel,
  with Warp-specific credits and context-window cells alongside. Columns state
  what Warp does not record rather than showing empty lists.
- Correct the README and in-app copy that said Warp imports no prompts, to say
  what is and is not available locally.
- Refresh the README Overview screenshot for this release.

### Fixed

- Include weekly quota reaches in chart markers. Markers previously filtered
  quota history to the five-hour window, so a weekly limit reach never appeared
  on the daily or hourly charts even though the collector recorded it.

## [1.14.1] - 2026-08-16

### Changed

- List every model × effort combination in the sessions ledger. The cell shows
  the dominant combo first, then the remainder in canonical family/effort
  order, instead of folding them into a "+N" badge, and wraps rather than
  clipping.

### Fixed

- Repair the paginator's page-jump control: the caret button no longer paints
  an opaque box over the current page number, opening the page list no longer
  scrolls the page away from the paginator, and the menu height is now an exact
  multiple of its row height so the first and last entries are not sliced.
- Hold the loading indicator's shape steady, cycling only color and brightness
  instead of animating the ring's outline.
- Match the page-jump field to the prev/next button height and give those
  buttons the accent hover and focus treatment, skipped while disabled.

## [1.14.0] - 2026-08-16

### Added

- Read Warp's local session data so Warp usage is attributed to projects,
  sessions, paths, and models alongside the other providers, rather than
  appearing only as provider-reported totals.
- Enrich the Warp subscription quota card with the plan's request allowance,
  usage, headroom, and refresh timing.
- Add per-slice averages to the dashboard metric breakdowns, so each slice
  reports its typical value beside its total.
- Add a shared page-jump control to paged lists. Three or more pages get a
  numeric field and a listbox of every page; two or fewer stay static.

### Changed

- Extract the orrery's hypercube into a single canonical tesseract and use it
  for the boot loader and the paginator's pending state, honoring the
  "Tesseract core" appearance setting. With the setting off they fall back to
  the telescope orbit and the refresh spinner, and reduced motion holds the
  glyph on one frame.
- Refresh the README screenshot gallery for the Overview, Sessions, Projects,
  and Models views.

### Fixed

- Suppress the activity tooltip on days with no recorded usage, which
  previously rendered a card holding nothing but a date.
- Correct tesseract styling when an inherited accent color arrives as `rgb()`
  instead of hex, and draw the canvas on mount instead of leaving it blank
  until the first animation frame.

## [1.13.0] - 2026-08-16

### Added

- Add model x effort combo analysis, pairing each model family with the effort
  it recorded into a single comparable unit, with a combo board and day-stacked
  view reporting token and observation volume per combo.
- Report whole-session outcome metrics — API-equivalent cost, efficiency flags,
  and verdicts — only over sessions that a single combo uniquely led.
- Add session verdicts you record yourself, stored locally alongside existing
  tags and notes and surfaced once a cohort has enough ratings.
- Add per-model model x effort combo pills to Models, each showing its share of
  attributed tokens.

### Changed

- Present model x effort combos as the primary effort reading, keeping the
  aggregate effort stack and coverage as secondary context.
- Describe the new unit of comparison and the verdict data flow in the README
  and architecture documentation, and archive the completed plan documents.

### Fixed

- Prevent horizontal overscroll in Explorer. Cache-control tooltip text now
  wraps instead of widening the page, collapsed-sidebar tooltip styling is
  scoped to the sidebar, and global control labels, breadcrumbs, and button
  text condense at intermediate widths.

## [1.12.0] - 2026-08-14

### Added

- Add a per-model session control to the Projects view model mix. Each model in
  "Usage by model" opens a labeled card listing the sessions for that project and
  model, with the date range they span, the model's share of each session's tokens
  and API-equivalent cost, and a link to open the session.
- Page the project-and-model session list six sessions at a time, and dismiss the
  card with Escape, its close control, or a click outside it.

## [1.11.2] - 2026-08-14

### Added

- Add concise context labels and descriptions to pinnable chart tooltips across
  activity, project, model, and reasoning views.
- Add viewport-clamped tooltip descriptions with an explicit close control.

### Changed

- Persist the collapsed sidebar state and support hover-to-open navigation.
- Standardize daily tooltip date typography and keep project Tokens/API columns
  aligned with their existing headers.

### Fixed

- Prevent stale transient tooltips from surviving newer chart points or pinned
  cards.
- Keep contextual descriptions outside clipping containers and make pointer
  dismissal reliable alongside keyboard focus.

## [1.11.1] - 2026-08-13

### Fixed

- Stop a second tooltip from opening on the chart's first data point when a card
  is pinned. Focus moving to the pin handle no longer reaches the chart, whose
  accessibility layer read it as the start of keyboard navigation.

## [1.11.0] - 2026-08-13

### Added

- Add pinnable chart tooltips: a drag handle detaches a tooltip into a floating
  card that can be moved, stacked, and kept on screen while the chart keeps
  responding, with keyboard pinning, arrow-key movement, `Escape` to dismiss,
  viewport clamping, and automatic clearing on navigation or reload.

### Changed

- Keep chart tooltips reachable when the pointer leaves the plot area for the
  card, without delaying normal chart scrubbing.
- Standardize daily chart tooltip headers to abbreviated weekday, full month,
  and day, such as `Sun July 26`.

## [1.10.1] - 2026-08-10

### Changed

- Keep the ccusage audit renderer on the repository's Bun/TypeScript toolchain,
  removing the Python runtime requirement from project tooling.
- Refresh the Explorer screenshot and caption to include quota/reset context.

### Fixed

- Scope composition-bar layout styling to split-grid views so unrelated bars
  are not affected.

## [1.10.0] - 2026-08-09

### Added

- Add a custom inclusive date-to-date selector alongside the preset time ranges.

### Changed

- Apply the selected date range to Models, Projects, Overview sessions, and
  Data analysis, and expose the Cache filter in Overview.
- Clarify the README's usage analysis, visual-status playback, recommended
  `quota-service` setup, and compatible bring-your-own service contract.

### Fixed

- Keep usage, project, insight, effort, and quota-marker dates aligned to the
  system IANA timezone, and show the localized collection time.

## [1.9.0] - 2026-08-08

### Added

- Add model and agent text filtering, most- and least-used token ordering,
  full-width expanded model cards, dedicated collapse controls, and centered
  session pagination to Models.
- Add history-aware model session deep links and focused Models, Sessions, and
  Projects cards that yield to active user scrolling.
- Enrich expandable session details with bounded assistant-output samples,
  collapsible detail columns, mixed-model state, and per-file patch counts.
- Add compact local action menus for indexed session transcripts and changed
  files, with Finder, Visual Studio Code, and default text-editor targets.

### Changed

- Refresh the Overview, Sessions, and Projects README captures for v1.9.0, with
  the latest `gpt-5.6-sol` `ai-usage-observatory` session expanded and the
  `ai-usage-observatory` project focused.
- Require the recorded Codex and Claude release skills to update the README
  badges and changelog for every release.

### Fixed

- Keep automatic model, session, and project focus from overriding active user
  scrolling.

## [1.8.0] - 2026-08-05

### Added

- Add a direct-link copy action to session rows with copied feedback.

### Changed

- Match Artificial Analysis benchmark controls to their favicon backgrounds.
- Clarify README and release-capture guidance for framing Projects screenshots.

### Fixed

- Render provider activity series independently from a shared zero baseline so a
  zero-valued provider cannot trace another provider's activity.

## [1.7.0] - 2026-08-03

### Added

- Add Codex account credits to usage headroom surfaces.
- Add external benchmark comparison to Models.
- Add filter-aware empty states and contextual provider, model, and effort
  details across the workspace.

### Changed

- Normalize usage, project, and effort date grouping to UTC.
- Refine Agent filter summaries, headroom visualization, chart rendering,
  project details, and appearance change feedback.
- Refresh the README screenshot gallery, including an expanded
  `ai-usage-observatory` Projects capture.
- Document the single-account-per-provider assumption.

### Fixed

- Stabilize the Agent selector popover.
- Prevent filtered views from presenting misleading empty totals or charts.

### Screenshots

<a href="docs/screenshots/releases/v1.7.0/6.data-intelligence.png">
  <img src="docs/screenshots/releases/v1.7.0/6.data-intelligence.png" width="100%" alt="Data view with provider-specific allowance intelligence">
</a>

## [1.6.0] - 2026-07-29

### Added

- Add an All Time range to the dashboard filters and collect the full available
  local ccusage history when refreshing data.
- Add timestamps to recent user prompts in session detail and allow switching
  between oldest-first and newest-first ordering.
- Add opt-in provider-recorded reasoning-effort information to Dashboard,
  Explorer, Sessions, Projects, Models, and Data, including Unknown/Mixed
  states, scoped coverage, raw breakdowns, and local privacy controls.
- Add an incremental, resumable transcript-derived effort index with bounded
  parsing, source reconciliation, parser quality counters, and derived-data
  deletion.
- Add a cascading Agent filter for selecting complete providers or individual
  model families consistently across the workspace.
- Add per-provider effort distributions and top model-by-effort combinations to
  the Data allowance profiles.

### Changed

- Refresh the public README badges, visual-status preview, and current Explorer
  and Data screenshots.
- Use one provider mapper across collection, insights, and effort analysis,
  including `openai`-flavoured Codex agent labels.
- Refine the Data findings interface with model-and-effort badges, bounded
  model/project breakdowns, and removal of the redundant supporting-sessions
  card.
- Keep the usage-intelligence interface explicitly experimental and likely to
  change. Comments and suggestions are welcome: open an Issue or just comment
  on the release.

### Fixed

- Correct overcounting discovered in transcript-derived reasoning-effort totals
  by excluding replayed fork history and repeated Codex token events, so
  derived totals reconcile with pinned ccusage session totals.
- Correct the Data facet-row alignment and preserve usable scrolling for long
  effort breakdowns.

### Screenshots

<a href="docs/screenshots/releases/v1.6.0/2.explorer.png">
  <img src="docs/screenshots/releases/v1.6.0/2.explorer.png" width="49%" alt="Explorer view with provider activity and reasoning effort">
</a>
<a href="docs/screenshots/releases/v1.6.0/6.data-intelligence.png">
  <img src="docs/screenshots/releases/v1.6.0/6.data-intelligence.png" width="49%" alt="Data view with allowance intelligence and effort distributions">
</a>

## [1.5.0] - 2026-07-26

### Added

- Rebuild the Sources view around provider-specific allowance intelligence,
  including graded capture profiles, quota signals, efficiency measures, usage
  outliers, and session facets.
- Add a deterministic, tab-free Data screenshot capture and release archiving
  command.

### Changed

- Refresh the README Data screenshot and preserve its reviewed v1.5.0 copy in
  the changelog.

### Fixed

- Balance the subscription-allowance explanation text without changing other
  section descriptions.

### Screenshots

<a href="docs/screenshots/releases/v1.5.0/6.data-intelligence.png">
  <img src="docs/screenshots/releases/v1.5.0/6.data-intelligence.png" width="100%" alt="Data view with provider-specific allowance intelligence">
</a>

## [1.4.0] - 2026-07-25

### Added

- Surface Anthropic usage credits, prepaid balance, and credit provenance from
  quota-service across the Overview and Sources views (usage-credit spend,
  prepaid balance, and a grouped Fable transition credit; money formatted per
  each object's currency).
- Add a Claude Web credit import workflow: a localhost-proxied modal, launchable
  from the Overview card and Sources, that updates the imported credit snapshot
  and refreshes the dashboard on success. It never handles browser credentials,
  and a rejected import leaves prior data intact.
- Expand the Sources quota card into three evidence groups — live provider API,
  imported Claude Web credits (with the 403 boundary and support links), and
  local quota history — each with bounded, scrollable raw evidence.
- Track imported-credit freshness (aging at 24h, stale at 7d) independently of
  live provider freshness.

### Removed

- Remove the unused Personal Budget card and its month/target computations from
  the Sources view. The stored monthlyBudget setting is retained so the panel
  can be reinstated later without data loss.

## [1.3.0] - 2026-07-25

### Added

- Add a Tesseract core scene effect (Appearance, on by default, toggleable)
  that replaces the telescope icon with a 4D hypercube at the sphere's center,
  contorting through its 4D rotations as the scene is dragged or auto-rotates.
- Restyle the sidebar collapse toggle as a border tab and add a version label.

### Fixed

- Stop the navigation icon from flex-shrinking, which collapsed the active
  item's icon to zero width in the collapsed sidebar (its dot indicator
  consumed the remaining row space) and undersized the others.
- Center the local-status dot and keep the Path rules icon full size and
  centered in the collapsed sidebar instead of shrinking and left-biasing them.
- Keep the active navigation item's icon and label legible with dark accent
  colors by lifting the active color toward the foreground instead of using
  the raw accent, which turned dark on the dark sidebar.
- Use live ccusage pricing instead of the bundled offline table, and surface
  unpriced models with a global banner, per-model indicators, and a degraded
  source-health status so cost gaps are visible rather than silently zero. This
  fixes the missing Opus 5 API-equivalent cost, which the offline table lacked
  and previously counted as zero.
- Separate latest-session row actions on the Overview.
- Stop sidebar icons shifting on collapse by fading labels instead of snapping.

## [1.2.0] - 2026-07-21

### Added

- Add a Show cache control to include or exclude cache reads and writes from
  applicable usage totals, charts, and model breakdowns.

### Changed

- Group Explorer token composition into direct-token and cache-traffic sections.
- Improve the README, including a linked screenshot gallery marked as v1.0.0
  screens.
- Rename the project-detail “Records” label to “Runs.”

## [1.1.0] - 2026-07-21

### Added

- Show recorded quota-reset usage details and provider quota events on activity
  timelines.
- Add a reviewed repository release workflow for Codex and Claude Code with
  explicit approval gates.

### Changed

- Rename the Limits & sources view to Sources while preserving legacy links.
- Add provider token totals beneath activity dates, clarify project chart
  labels and layout, and segment project token bars by provider.

### Fixed

- Keep quota-event labels legible when multiple markers share a timestamp.

## [1.0.0] - 2026-07-20

### Added

- Add Overview, Explorer, Sessions, Projects, Models, and data-provenance views
  for local AI coding usage.
- Ingest daily, weekly, monthly, session, project-instance, and five-hour-block
  analytics from pinned `ccusage@20.0.17` data.
- Show token composition, API-equivalent cost, model mix, provider activity,
  project attribution, and session drilldowns.
- Add linked date, provider, and derived-path filters with retroactive glob and
  regular-expression path rules.
- Index Claude Code and Codex session metadata for project paths without storing
  prompt or response content.
- Support manual session tags and notes.
- Integrate optional, read-only provider allowance data from `quota-service`,
  including allowance windows, reset credits, and source health.
- Add configurable appearance controls, reduced-motion support, and an
  interactive Observatory scene.

### Changed

- Optimize dashboard refreshes and session-detail loading while retaining the
  last successful data snapshot when a refresh fails.

### Fixed

- Correct path- and date-filtered totals, session extraction, navigation and
  modal behavior, project controls, and accessibility focus states.

[1.46.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.45.0...v1.46.0
[1.45.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.44.0...v1.45.0
[1.44.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.43.0...v1.44.0
[1.43.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.42.0...v1.43.0
[1.42.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.41.0...v1.42.0
[1.17.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.16.2...v1.17.0
[1.16.2]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.16.1...v1.16.2
[1.16.1]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.16.0...v1.16.1
[1.16.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.15.1...v1.16.0
[1.15.1]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.15.0...v1.15.1
[1.15.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.14.1...v1.15.0
[1.14.1]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.14.0...v1.14.1
[1.14.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.13.0...v1.14.0
[1.13.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.12.0...v1.13.0
[1.12.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.11.2...v1.12.0
[1.11.2]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.11.1...v1.11.2
[1.11.1]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.11.0...v1.11.1
[1.11.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.10.1...v1.11.0
[1.10.1]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.10.0...v1.10.1
[1.10.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.9.0...v1.10.0
[1.9.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/anobjectn/ai-usage-observatory/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/anobjectn/ai-usage-observatory/releases/tag/v1.0.0
