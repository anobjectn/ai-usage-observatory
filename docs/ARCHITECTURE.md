# Architecture and data contracts

<a href="setup-diagram.png">
  <img src="setup-diagram.png" width="100%" alt="The local server combines ccusage reports with project and session metadata, including Google Antigravity conversations. Warp and optional quota-service readings follow separate paths. The browser reads the local API. Reports stay in memory and SQLite stores settings, annotations and indexes.">
</a>

[Full-size diagram](setup-diagram.png) · [Editable SVG](setup-diagram.svg) · [Network access and privacy](../README.md#privacy)

## Boundary

The React frontend only consumes normalized local API responses. It never reads agent records or raw `ccusage` JSON directly.

The diagram shows the default production addresses. Bun serves the UI and `/api` on
`127.0.0.1:4318`. In development, Vite serves the UI on port 5173 and proxies API requests
to Bun. The optional `quota-service` listens separately on `127.0.0.1:8787` by default.

`src/App.tsx` owns navigation, global filters, and the application shell. Each of the six views
loads through a dynamic import. Shared calculations live in `src/app/analytics.ts`; charts,
session detail, quota cards, and dialogs have separate component modules. The dashboard hook
lives in `src/hooks/use-dashboard.ts`.

`server/app.ts` exports the request handler separately from `server/index.ts`, which starts the
listener. API mutations reject unapproved browser origins and cross-site requests. Originless
clients can write only through a loopback host. Endpoints with JSON bodies require
`application/json` and validate their payloads before writing. Invalid input returns 400;
an unsupported content type returns 415.

## Activity charts and date selection

Overview and Explorer share the rolling and calendar date controls. A day, Monday–Sunday
week, month or custom interval uses inclusive dates in the reporting time zone. A single day
shows sessions by their last activity hour. Longer periods use daily totals.
Rolling periods end on the latest collected usage day. All time spans the selected agents’
usage, quota readings, limit reaches and applied resets. A provider with no matching quota
history contributes no quota dates. An empty Agent filter includes every provider.

The usage strip on Overview shows total tokens per day, with cache reads and writes while **Show
cache** is on. `src/usage-strip.ts` sets
each day's level from the square root of its tokens, up to the 98th percentile of active days in
the year shown. `src/accent-ramp.ts` keeps the accent's hue and gives the five levels fixed OKLCH
lightness, so a level looks equally bright in every accent.

Calendar ranges keep quiet days at both ends, even if there is no local usage. Empty future
days after today are trimmed, but recorded activity and quota observations remain visible.
Intervals over 3,660 days show only dates with recorded usage or matching quota evidence
to bound the number of chart columns.

Select a day or hour to pin its token breakdown below the plot. The two tables show project
totals split by provider and provider totals across all projects. Hiding cache changes visible
token counts while preserving estimated API costs. A numbered marker selects the corresponding
quota event card without changing the headroom filter. Selecting a card directly temporarily
focuses its provider. Select it again to clear the selection.

Chart layout, measure and the chosen headroom provider persist locally. The default shows
all agents. When the Agent filter excludes the saved provider, the chart temporarily
shows all selected agents. Clearing the filter restores the saved choice. Dates without
readings leave that choice intact. Providers with quota readings can appear even when
they have no local token activity.

For each provider and reporting day, the dashboard sends at most two headroom samples,
the last weekly reading and the lowest remaining five-hour balance. The hourly chart plots
these daily samples at their capture hours. Other hours have no headroom points.

## In-app update

`bun run start` runs `scripts/launcher.ts`. The launcher spawns `server/index.ts` in its own
process group with `USAGE_OBSERVATORY_MANAGED=1`, a per-start boot id, and a Bun IPC channel
(`server/update/ipc.ts`, protocol `v: 1`). It holds `.usage-observatory/launcher.lock`, signals
only its own child, and exits when that child exits outside an update. The server exits when its
launcher disappears. `bun run dev` and `bun run start:server` run no launcher.

`bun run service` (`scripts/service.ts`) is an opt-in wrapper that has launchd or a systemd user
unit run `scripts/service-entry.ts`, which imports the same launcher. launchd has no restart limit,
so with `--restart-on-crash` the entry counts its own starts (`scripts/service/crash-limit.ts`) and
exits successfully once the limit is reached; both managers restart only after a failure.
`GET /api/service` (`server/service-routes.ts`) reports the state and options, and `POST` changes
one option. It accepts a change only when the server's launcher is the process that the service
manager runs, no update job is active, and the origin is the app's own on this computer;
`USAGE_OBSERVATORY_REMOTE_UPDATES` does not extend to it. It cannot start, stop or remove the
service. Start at login only moves the launchd definition or enables the systemd unit. systemd also
takes the crash option live; launchd reads it at load, so a detached `service.ts restart` applies it.
`USAGE_OBSERVATORY_E2E=1 bun test scripts/service/service.e2e.test.ts` runs all of this against the real
service manager under a separate name.

`server/update/launcher-lock.ts` holds a nonblocking OS advisory lock on the permanent
`.usage-observatory/launcher.guard` inode for the launcher's lifetime (Bun FFI to macOS/Linux
`flock`, supporting both glibc and musl, with exclusive-create fallback on platforms without
`flock`). The kernel releases it on exit, including SIGKILL. Lock metadata is published
atomically via temp-file hard-link with `lockVersion: 2`, so a recovered flock proves a previous
v2 launcher is gone even across PID reuse or reboot; legacy markerless locks still require an
`ESRCH` PID probe. Startup also refuses to proceed while an active update worker process group
(`.usage-observatory/update-worker.json`) is still running or the port is occupied, and recovered
updates with incomplete install or build phases boot into maintenance mode for retry.

- **Check** (`server/update/git.ts`) runs fixed Git argv without a shell and without prompts. It
  rejects unsupported checkouts (not `main`, detached, no `origin`, other upstream, shallow,
  linked worktree, sparse, submodules), in-progress Git operations, and then fetches only
  `origin/main`. A `behind`, clean, collision-free result whose target `package.json` declares the
  same `updaterProtocol` is eligible. A check expires after 10 minutes. The launcher keeps only
  the latest check in memory.
- **Apply** (`server/update/job.ts`) is bound to a `checkId`. It revalidates the checkout without a
  new fetch, persists the job to `.usage-observatory/update-job.json`, and answers `202`. Phases:
  `stopping` (the maintenance server in `server/update/maintenance.ts` takes the port),
  `backing-up` (`VACUUM INTO` plus `integrity_check`), `applying` (`git merge --ff-only
  --no-autostash --no-overwrite-ignore`, then HEAD and tree reconciliation into `gitState`),
  `installing`, `building`, `starting`, and `verifying`. Verification requires
  `/api/update/version` to report the target commit, the new boot id, and the child PID, and
  `dist/build-info.json` to name the target. Only then is the job `complete`.
- A failure before the merge restarts the previous server. A failure after the merge keeps the
  maintenance server up; Retry resumes at the first unfinished step when HEAD is still the target
  and the tree is clean. A launcher restart marks an unfinished job `failed/interrupted`.
- `/api/update/*` (`server/update/routes.ts`) never waits for the snapshot. Update POSTs require
  `Content-Type: application/json`, `X-Observatory-Action: update`, and an exact app or Vite
  Origin (`server/update/policy.ts`); a remote origin can apply only with
  `USAGE_OBSERVATORY_REMOTE_UPDATES=1`.
- `runMigrations` reports `schemaAhead` when the database is newer than the build. Startup
  continues, and the UI shows a warning.

The browser side is `src/hooks/use-update.ts` and `src/components/update-control.tsx`: one
button whose label names the next action, and an information panel on hover, focus, or click. The hook
mounts before the dashboard loading and error screens, polls during a job, treats network errors
as a restart for up to 15 minutes, and reloads once when the job completes.

## Collection flow

1. The server invokes the project-pinned `node_modules/.bin/ccusage` binary. It runs without
   `--offline`, so ccusage can fetch pricing from LiteLLM and models.dev and fall back to
   bundled rates when available.
   Each subprocess has a 60-second deadline. A timeout terminates only that child and follows
   the existing collection-failure path that retains the prior snapshot.
2. Zod validates two reports. The unified report supplies daily, weekly, monthly and session
   rows. The recent blocks report supplies Claude Code activity blocks.
3. The pricing rate card resolves from the SQLite cache or the bundled
   `server/rate-card-fallback.json`, and refreshes from LiteLLM in the background once a day
   (never awaited by a collection tick; `USAGE_OBSERVATORY_OFFLINE_PRICING=1` pins it offline).
   The card only ever splits a ccusage cost into token types: input, output, and cache-read cost
   are rate times tokens, cache-write cost is the residual, and a model-row is shown with cost
   only when that residual lands where the card says a cache write can cost. Codex rows must
   match exactly; Claude rows may land anywhere between the all-5-minute and all-1-hour
   cache-write bounds because ccusage prices 1-hour writes at the higher rate. Anything else is
   withheld, never repriced.
   The same pattern tracks the pin: `server/ccusage-upstream.ts` reads the ccusage release list
   from the npm registry once a day, caches it in SQLite, and honors the same offline switch.
   The ccusage source-health entry shows how many stable releases the pin trails, and reads as
   degraded once the pin has trailed for more than 30 days. The check never upgrades anything.
4. The metadata-only path indexer incrementally reads session file heads when mtimes change. It
   indexes Claude and Codex transcripts, and the `events.jsonl` of each Copilot session for its
   working directory only (untested against real Copilot data). Copilot files never enter the effort catalog, but they are part of
   the fingerprint that decides whether ccusage runs again. So is every Antigravity conversation
   database and its `-wal` (stat only, never opened by the indexer), so a new call, even one that
   lands only in the log, triggers a re-collection. An agent that `providerFromAgent`
   does not recognize has no quota, effort index, or chart series; the Agent filter still lists
   it, and both analysis endpoints scope it through the `other` provider value.
5. Native report sessions are joined to indexed paths without copying transcript content.
   The Warp reader (`server/warp.ts`) reads Warp's SQLite ledger directly. The collector adds
   Warp tokens to usage totals and tracks credits separately from API cost estimates.
   Google Antigravity is a `ccusage` agent with a metadata reader beside it:
   - **ccusage.** ccusage reads Antigravity's per-conversation SQLite databases itself, but finds
     only its default directories (`~/.gemini/antigravity`, `-cli`, `-ide`, `-backup`, `-acp`,
     `~/.config/antigravity`), never T3 Code's driver directory
     (`~/.t3/userdata/providers/antigravity/*/antigravity-acp/`). `server/ccusage.ts` passes
     every existing root, comma-separated, in `ANTIGRAVITY_DATA_DIR`, which replaces ccusage's
     search; `ANTIGRAVITY_DATA_DIRS` replaces the list for both readers. A root whose path holds a
     comma cannot be put in ccusage's list, so it is left out and named in source health. ccusage
     supplies the sessions (`period` is the conversation ID), daily, weekly, and monthly rows,
     totals, and the API-equivalent cost, priced from models.dev and LiteLLM, with thinking
     billed as output.
     ccusage opens these databases with normal SQLite reads and can leave `-wal`/`-shm` files.
   - **Thinking tokens.** ccusage counts Antigravity's thinking in `totalTokens` but not in
     `outputTokens`, so its buckets fall short of the total by exactly the thinking. Every other
     agent's buckets add up. `foldAntigravityThinking` folds the gap into output on every
     Antigravity row, agent sub-row, session, model breakdown, and the totals. That matches
     Codex, whose output already holds its reasoning, and matches the price, so totals,
     token-type shares, and per-model sums agree. Model breakdowns carry no total of their own,
     so a row with several models splits its gap by each model's output tokens; that per-model
     split is an estimate, the row totals are exact. The thinking count itself comes from the
     metadata reader (`reasoningOutputTokens`), a subset of output, as Codex's is.
   - **Metadata reader.** `server/antigravity.ts` reads the same roots for what ccusage lacks:
     the working directory (`workspace_uris`), effort labels, the thinking split, step times and
     activity evidence, the effort-store rows, and source health. It emits no session, row,
     total, or cost. The collector joins it onto ccusage's sessions by conversation ID; the
     session ID is `antigravity-<conversation_id>` either way. Source health compares ccusage's
     Antigravity session count and token total with the reader's.
   - **Ledger.** Each usage-bearing step's `steps.metadata` field 9 is one model call: uncached
     input, output (thinking included), cache write, cache read, and the thinking share of
     output, de-duplicated by message ID. Compaction calls count; they carry their own message
     IDs. Field 1 is the call's UTC time. The metadata reader never selects `step_payload`. A finished model turn
     (`steps.status` 3) without a usage record is noted in source health; a turn still running
     has not written its record yet and is not.
   - **Model and effort.** `gen_metadata` maps each message ID to its model ID and display label,
     so a mid-conversation effort switch is attributed per call. Rows are scanned incrementally
     by `idx`; only three fields are decoded, and rows over 16 MiB are skipped in SQL. The reader
     relies on the observed contract that rows are appended and only the newest can still be
     completed in place: each pass reads again from the last `idx` it read, and a change to an
     older row is seen only when the file is replaced.
   - **Open rule.**
     - A database with no `-wal`, or an empty one, is always read with `immutable=1`, whether or
       not a `-shm` exists. The read is kept only if the file (identity, size, mtime) is unchanged
       and no non-empty `-wal` appeared while it ran; otherwise it fails closed for that pass.
     - A non-empty `-wal` without a `-shm` is never opened, because a read-only connection would
       create the `-shm`.
     - Only a non-empty `-wal` beside a `-shm` (a live writer) is opened plainly, read-only, with
       a short busy timeout.
     - An unsafe read keeps the last good parse, if there is one, and is noted in source health.
   - **Sidecar exception.** The reader creates no sidecar unless a process other than SQLite
     deletes a `-shm` beside a non-empty `-wal` between the probe and the first query. SQLite
     removes both files only when the last connection closes, under an exclusive lock that the
     reader waits for. The worst case is a `-shm` left beside the database, holding SQLite's
     index of the log and no conversation data.
   - **Directory and file errors.**
     - A data directory or `conversations` directory that is missing (ENOENT) has no
       conversations, and a missing T3 installs directory (`~/.t3/userdata/providers/antigravity`)
       means no T3 install.
     - One that cannot be checked or listed (permissions, I/O, a path through a regular file),
       or a listed database or `-wal` whose stat fails, is noted in source health. A T3 installs
       directory that cannot be listed counts as one data directory that could not be checked.
     - Their sessions are left out of the collection: ccusage cannot read them either, so no
       cached parse is served for them.
     - When no data directory could be read but something was noted, source health reports the
       source degraded with those notes, not missing.
   - **Stored rows and cached summaries.** A listed database already counted as unreadable is not
     counted again among the stored conversations not read. Cached summary metadata is kept
     through a stat error on `conversation_summaries.db`, because it only labels sessions that
     ccusage already reports.
   - **Change detection.** A database's signature includes its file identity (device and inode)
     with its size and mtime, so a replacement that keeps the size and mtime still rebuilds its
     parse, effort rows, and activity evidence.
   - **Evidence.** Step times become activity evidence through `saveLocalEvidence`; a summary's
     modified time orders a session but never stands in for activity.
   - **Session detail.** `server/antigravity-detail.ts` is the one place Antigravity conversation
     content is decoded, as `session-detail.ts` is for Claude and Codex transcripts. It loads
     through a dynamic import from the `antigravity-` branch of `getSessionDetail` (the
     collection never imports it) and runs only when a session's detail is requested.
     - **Source.** The database the newest collection chose for the session (after `prefer()`),
       then its `session_paths` row. It is opened only when it is `<conversation id>.db` directly
       inside the `conversations` directory of a currently configured root; anything else is
       unavailable.
     - **Read.** The same open rule, through `readProviderDatabase`, retried once if the file
       changed during an immutable read. Only `steps` rows of type 14 (user input) and 15 (model
       turn) are selected, each payload capped at 8 MB and each metadata blob at 1 MB in SQL; more
       than 20,000 such steps, or 64 MiB of payload and metadata in all, makes the detail
       unavailable rather than partial.
     - **Decode.** Prompts from 19.3 items, read by their top-level structure, never by searching
       inside them: an item made only of tag blocks that include `<user_request>` gives those
       blocks' text, and its other blocks are dropped as injected context; an item made only of
       other tag blocks is dropped when they are all known harness blocks (`runtime_info`,
       `environment_context`, `user_instructions`) or the turn has more than one item; any other
       item is the user's text, kept verbatim after harness blocks at its start
       and end are removed. The concatenated 19.2 is never read. Replies from 20.1, only while
       its mirror 20.8 is present and agrees; thinking (20.3, 20.14) is never decoded. Tool names
       from 20.7.2. `edit_file` and `write_file` arguments (20.7.3) give paths and line counts:
       an edit counts the lines its target and replacement do not share; a new write counts its
       lines; an overwrite of a file the session created replaces its count, and any other
       overwrite is modified with unknown counts, which then stay unknown for that file.
       Files are keyed by their exact normalized path. Tool results (step type 132) are never
       selected, so an edit is counted as attempted.
     - **Lifetime.** Concurrent requests share one in-flight read keyed by the file's identity,
       size, mtime, and `-wal`; nothing is cached after it settles or written to the store. The
       listed files open in an editor through the same resolver; the database itself is never
       offered as a transcript.
   - **Cost.** Antigravity cost is ccusage's, like Claude's and Codex's. Offline, ccusage has no
     Gemini 4 price and names the model in `unpricedModels`; sessions that ran an unpriced model
     stay out of cost medians and rates. LiteLLM has no Gemini 4 rate, so the token-type cost
     split is withheld for it with the `no-rate` reason.
   - **Vendor grouping.** "Antigravity" means the Gemini subscription. A Gemini model run by
     another agent (Warp) stays that agent's session, scope, and quota. `providerFromModel` does
     not map Gemini to any provider; `modelGroup(model, agent)` places it under Antigravity only
     when Antigravity ran it, and under the Google vendor label otherwise. The Agent filter lists
     a Gemini family under each group whose agent ran it, with a separate entry in each:
     `antigravity:<family>` under Antigravity and `model:<family>` under Google. Each matches only
     its own agents' sessions, so neither checks, clears, or collapses the other; the same tokens
     reach `/api/effort` and `/api/insights` as `modelFamilies`.
6. Project activity groups joined session totals by provider, working directory, and local last-activity day. A session spanning multiple days is attributed to its latest activity day.
7. Path rules are evaluated on demand, so edits apply retroactively.
8. A successful in-memory snapshot replaces the prior one. A failure preserves the last success and marks it stale.
   [Quota readings](#quota-integration) can refresh independently of the usage report.
9. When the private effort index is enabled, the complete reconciled path catalog schedules an
   incremental byte scan after the snapshot succeeds. Requests never await transcript parsing.

## Stable session identity

```text
session_id = sha256(agent + NUL + source_file_relative_path + NUL + native_session_key)[0:24]
```

Agent and source path namespace native identifiers. Sessions from provider databases rather
than transcript files are keyed by their provider's own conversation ID: `warp-<id>` and
`antigravity-<conversation_id>`. Neither includes a machine path, so a reinstall keeps
annotations. The source path and key are taken from the agent record, not from mutable `ccusage` display ordering. If a future pinned ccusage version changes native session keys, an explicit compatibility map must be added before upgrade; unmapped rows must be surfaced in source health rather than silently orphaning annotations.

A Codex transcript moved between the active and archive roots retains its existing ID when
the native key and filename match and the prior file no longer exists. Existing archived IDs
remain unchanged. For standard dated `rollout-YYYY-MM-DDT...` filenames, indexing can reconstruct
the former active-path ID and recover orphaned annotations. Migration 11 records that ID as an
alias. Recovery unions tags and retains both notes. The current verdict wins a conflict; the
former verdict is retained in the note. Unrecognized filenames are not guessed.

## Local storage

SQLite stores path rules, session working-directory metadata, manual annotations, settings, and
optional derived effort aggregates. Reports remain in memory and are recomputed on refresh. Raw
prompts and responses are never duplicated.

## Reasoning-effort index

The effort index is disabled by default. Enabling it builds a recent-first backlog from the full
current source catalog and then continues through older history. Each session stores a byte offset,
resume-boundary hash, parser version, active Codex attribution state, aggregate quality counters,
and grouped categorical/numeric usage. A span transaction advances the offset and aggregates
together, so interrupted work can resume without double-counting.

Claude assistant usage events and Codex turn contexts are observation boundaries. Codex token
events use `last_token_usage`; cached input remains a subset of input and reasoning output remains
a subset of output. Codex usage follows the rules of the pinned ccusage so both count the same
records: a `last_token_usage` snapshot counts only when the cumulative `total_token_usage`
advanced, and a record that states only the cumulative total adds the growth since the previous
one. A fork or subagent rollout subtracts the usage its parent recorded up to the fork instant
(`server/codex-replay.ts` reads the parent log through the path index); when no parent record
lines up, it skips the burst of records Codex rewrote to the fork instant, for as long as
successive records stay within one second of each other. The cumulative total and the replay
position persist with the parser state, so a resumed span continues where the last one stopped.
Malformed relevant records clear active attribution and surface quality counters.

Antigravity effort rows do not pass through the byte-offset index. The collector already holds
each call's model, label, and tokens, so `server/antigravity-effort.ts` writes them after each
successful collection: a `session_paths` row (agent `antigravity`) for every session, and, only
while the index is enabled, one replacement of that session's effort state and rows whenever its
database signature changes, in one transaction. A pass that began before derived data was deleted
writes nothing. Every stored session a collection did not produce is checked against its own
database file: only ENOENT on that file prunes its row, and the foreign-key cascade removes its
effort rows. Any other outcome (a permission or I/O error, a file that exists but was not read or
understood this time, or a file under a root that is no longer configured) keeps the row and its
effort rows, and source health says how many stored conversations were not read. These sources
never enter the transcript catalog or `PARSER_VERSION`; their databases enter the `ccusage`
fingerprint only.

The database never stores prompt or response content, reasoning text, commands, tool payloads,
file contents, or transcript fragments. Disabling retains derived rows but excludes them from
analysis. Deleting derived observations disables indexing and removes only the two effort-derived
tables' contents.

Effort freshness is independent of `/api/dashboard`. Status polling watches the private index
version; aggregate, combo, and session-digest ETags include both snapshot and index versions.
Data's effort facet also includes the index version in `/api/insights` because it selects whole
sessions before existing metrics are computed.

## Topics in Data

Data shows one topic at a time, named by `topic` in the address (`dataTopics` in
`src/app/preferences.ts`). Its panels sit in bands (`src/views/data/layout.tsx`), and a band's heading
is the only place that states its dates:

- **Selected dates** follows the date filter. The note says how usage is dated: on the day it
  happened (`/api/exploration`), or whole sessions on their last active day (`/api/insights` and the
  effort board).
- **All history** covers everything collected, whatever the filter.
- Allowance and Sources state the range of their own records. The date, Agent and Path filters do not
  apply to them.

The requests live in `src/views/sources.tsx`, above the topics, so what a topic loaded stays while
another is open. Each request waits until an open topic reads it.

## Starting points in Data

`GET /api/exploration` builds Time, Projects & sessions and part of Models & cost in
`server/exploration.ts`. ccusage's daily rows are the totals. The effort index has a row for each
session, day, model and effort, and only says how to split a total. For each agent, day and model:

- Index rows that add up to less than ccusage counted leave a remainder, shown as not matched to a
  session.
- Index rows that add up to more are scaled down to ccusage's figure.
- Rows of a session that ccusage no longer reports are left out, because its totals no longer count
  that session. The index can outlive a transcript, or a folder that is no longer configured.
- Cost is ccusage's cost. Where the rate card explains it (`decomposeModelRow` in
  `src/token-types.ts`), each token type carries its own share. Elsewhere the split is an estimate from
  what ccusage charged each session for that model over all its days. The explained days use up their
  part of that charge first. Each other day then takes a share of what is left by tokens, and more when
  the day cost more than its sessions' shares. Days with the fewest sessions go first. This split
  gives no session more than its charge, and cost beyond the charges is not matched, even where the
  tokens are. In simulated histories with every token indexed and no rates, that was under 1% of the
  cost.
- Warp has no index. Its daily rows are its conversations, so those split them.

A daily row's own totals hold in the same way over its model rows. What those leave has no model.
Where the two disagree, only the total is certain, and its split is an estimate. A row that lists
agents counts as their sum, as ccusage reports it; this does not check that they agree.
Amounts are whole billionths of a dollar, so no part is lost to rounding. A difference of a billionth
for each session in a day is rounding, not unmatched cost. Under a path filter the rate covers matched
cost only, and usage without any has no rate.
Usage also counts as activity when it has no price, or is only cache while cache is hidden, so panels
that list activity show it and the others say why they are empty.

`projectActivity` is not used, because it dates a whole session by its last activity. That is why a
project's figure for a few days can differ from Projects. Worktrees under `<repo>/.claude/worktrees`
and `.t3/worktrees/<repo>` count toward their repository here and in Projects (`repositoryGroup` in
`src/project-grouping.ts`). An effort request that names one checkout covers the whole group.

The report has two ranges. `dates` is the selection, for what changed, concentration, long-running
sessions and working rhythm. `history` is all collected days, for the biggest periods, cost per
million, project lifecycle and model adoption. When all time is selected, **What changed** compares
the latest 30 days with the 30 before. With indexing off, only model and agent splits remain, and a
Path filter returns nothing because path tags belong to sessions. A selection of Warp alone keeps its
projects, sessions and working rhythm whatever the index is doing, because those never come from it.
It has no effort, so the effort panels say that instead of asking for the index. Antigravity needs the
index for all but working rhythm.

Working rhythm reads session activity in ten-minute slots, and needs no matching usage, only one
collected day. It keeps its own dates: every slot in the selection, or every slot when all time is
selected. The heading above it then covers both the usage and the activity. Subagents count as their
parent session, so they never look like parallel work. A slot does not name a model, so selecting one
keeps every slot of the days on which the index has a session using it. With indexing off, only Warp
and Antigravity record activity.

While another selection loads, Data keeps the last figures under their own dates. They cannot be used
until it arrives, because their links would carry the new filters.

When another tab turns indexing off, an open tab learns it from its next successful insights request or
status poll, and that indexing is back on from the status poll. Until then, effort by agent and
model × effort can still show what the index supplied, or stay empty.

## Efficiency Signal

`/api/insights` reports recurring patterns separately from paginated session rules.
`efficiency.recurring` contains coverage, a candidate count and up to six comparisons.
Group whole sessions by normalized working directory, provider and one interactive model
family after the global, session type and effort filters. Normalize drive and UNC paths using
Windows separators and preserve literal backslashes in POSIX names. A leading `//` or `\\`
followed by a name denotes UNC. A mixed prefix such as `/\` stays a POSIX name. Keep same-name
directories separate. Exclude every directory
with the same Projects key from cost peers. Links use an opaque group hash. Where two cards
would have the same heading, a short prefix of that hash distinguishes their folders.
Cost-only cards pair sessions nearest the target and peer median input cost shares.
A combined card keeps the two within-directory input examples. Session dates follow
the reporting time zone and last activity, falling back to the recorded period. Composition uses
all four token buckets regardless of the cache display toggle.

- At least eight sessions on two dates establish a median. The median must be above zero.
  At least three sessions across two dates must each reach both 50K input tokens and twice
  that median, counting uncached input and recorded cache writes.
  Select an actual session nearest the median on each side. Only suggest a checkpoint if the
  input test survives dropping the largest session (at least nine sessions to start),
  each side has at least three members,
  median events at least double and median input per event does not increase. Reuse the digest
  query and require positive observations, matching totals and all four token buckets for
  every session with the index ready. Rank supported experiments by matching dates, then
  matching sessions, latest matching activity and opaque ID. Prices cannot break a tie.
  Codex turn contexts cannot support this interpretation. When indexing is disabled, the
  effort selector is unavailable. An existing effort filter returns no matching sessions
  until cleared, while unfiltered input comparisons remain available.
- For a cost comparison, require at least nine sessions in the target group and reconciled
  prices throughout both groups. Total input must
  account for at most 25% of tokens and at least half the API-equivalent cost. At least half of
  sessions must reach that cost share across two dates. Compare median session shares against
  at least eight peers over two dates. Smaller directories can contribute to the pooled
  baseline even when they lack enough sessions for a separate comparison.
  Require a ten percentage point gap and repeat the test
  after removing the largest input cost. These thresholds select examples for inspection.
- Session findings now report high cached reads per output token, mixed model families and
  cache writes at least as high as reads. Retired IDs reset to all rules on page one. The
  experimental API drops recoverable token estimates, turn estimates and inferred context sizes.
  Cache composition reports actual write totals where available. Cache hit rate includes
  recorded writes in incoming traffic. Open cache amortization advice resolves on collection.
  Verdict writes use existing annotations. Quota readings load on demand and remain account-wide.
  Disabling the index also excludes retained transcript activity from overlap counts.
  Antigravity and Warp can still supply independent activity.
- Dashboard and insights validators include the rate card and unpriced models. The client
  checks the response index version and phase against the status poll and settings response.
  Scope, price or index changes hide old comparisons during revalidation. Routine snapshot
  refreshes, paging, changing the review rule or choosing a different allowance policy keep the
  comparison open until the next response arrives. The dashboard reports pricing source and
  fetch time, but only a change in rates or missing models invalidates a comparison on pricing
  grounds. An index revision in the insights response clears open quota evidence even if the
  status poll is late. A later revision retries a failed request. If daily totals are missing,
  comparison headings retain the selected preset.
- Individual findings carry the four whole-session token counts from the same snapshot as
  the rule. High-read findings include the observed reads per output token and group median.
  The server selects Gemini cache guidance only when Gemini contributions match both cache
  totals. Hiding cache in the dashboard does not change this evidence. An open investigation
  uses the finding response until its replacement arrives.

See the [pilot verification record](efficiency-signal-pilot.md) for fixture results and limits.

## Model family x effort

The unit of comparison is the **combo**: `{ family, effort }`, where family comes from `familyOf()`
and effort is the provider-recorded label, normalized but never inferred. An effort value on its
own is not a decision unit — `Opus 5 · High` and `Sol · High` are different cohorts. `src/combo.ts`
owns the vocabulary (keys, labels, colours, facet encoding, series selection) and is shared by the
server and the client so a model can never be grouped one way in a chart and another in a filter.

`/api/effort/combo-days` returns day rows of family x effort buckets. Raw model variants collapse
to families in TypeScript, not SQL, and reconciliation stays **per day** against the existing
authoritative day total: there is no `(day, model)` denominator, so a multi-day session allocated
to its last-activity day cannot suppress otherwise-valid model cells. Days present only in the
denominator are returned as all-unknown coverage rather than disappearing.

`/api/effort/combos` is the scoreboard. Tokens, observations, appearances, and reasoning share are
combo-attributable. Median tokens, median cost, share matching an individual review rule, and verdict are *whole-session*
statistics over the sessions a combo **uniquely led** — the single combo with strictly more
attributed tokens than every other. A tie is not broken alphabetically: those sessions contribute
volume to every combo present and outcomes to none. Comparative cells need five led sessions;
verdict rates need five ratings, counted separately. Automated, synthetic, and unrecorded-model
rows keep their volume and never receive comparative metrics. The descriptive review rate counts each led session once across the
unpaginated individual rules. Recurring patterns never contribute to it. Project contrasts
compare costs only.

Reasoning share is `reasoningOutputTokens / outputTokens`, and is `null` when the provider reported
no reasoning events at all. A provider-reported zero stays zero; the two are distinguished by the
event count, never by the sum.

A combo's `projects` and a contrast's `project` name repositories, not checkouts.

`/api/effort?group=agentModel` returns one row for each agent and model, keyed `<agent> <model>`. Only
this group narrows its rows to the Agent filter. The others select whole sessions, so a session that
also ran another model brings it along. `total` covers whole sessions for every group, so for
`agentModel` it can exceed its rows.

The session digest is version 2 and carries family and effort as separate indexes plus a per-session
combo bitmask, so the Sessions table can render, sort, search, and filter by dominant combo. "Mixed
effort" (two or more distinct efforts) and "multiple combos" are separate flags. The Data effort
facet is one field extended rather than duplicated: `all`, `mixed`, `unknown`, `value:<effort>`, and
`combo:<JSON tuple>`. A combo selection chooses **sessions**; those sessions keep every other combo
they recorded in each downstream metric.

## Session verdict

`verdict` is the user's own rating of a session (`good`, `mixed`, `bad`, or unrated). It is never
inferred from tokens, cost, effort, or any heuristic, and it is the only user-supplied signal in the
app. Annotation writes are field-preserving: `setAnnotationText()` cannot clear a verdict and
`setVerdict()` cannot clear tags or a note.

A verdict changes neither `collectedAt` nor the effort index version, so `annotation_meta.version`
is bumped in the same transaction as every write. The cached dashboard snapshot re-overlays
annotations when that revision changes — no ccusage recollection — and the revision is part of both
the dashboard ETag and the combo-scoreboard ETag.

The dashboard ETag also includes refresh status and its error, so a collection failure or
recovery reaches the browser even when the last successful collection time stays unchanged.

## Quota integration

[`quota-service`](https://github.com/anobjectn/quota-service) remains an optional, separate localhost dependency. The adapter reads `/usage`, `/resets`, `/status`, bounded `/history` pages, and optional Claude lifecycle markers. Endpoint failures are independent. A recognized local SQLite database provides a read-only history fallback for older service versions, and is also read on the connected path when quota-service is too old to return model-specific windows (`include=modelWindows`, echoed as `included`) itself. Session quota context joins that account-level evidence to locally indexed activity episodes and never allocates provider movement to a thread: movement is reported as remaining-quota ranges per quota cycle, plus a closing balance per resource that stays valid even when movement is blanked as inconsistent. The allowance-comparison report de-duplicates account movement once per quota cycle across overlapping cohort members. It does not supply analytical cost, so two cost methodologies cannot appear for the same activity.

Antigravity reports its five-hour and weekly windows plus named model windows (`model:<name>` in
history), each described by `extra.modelWindowIdentity` on `/usage` and `modelWindowIdentity` on
`/history` observations. Its CLI reports no plan, so a reading without one keeps the last plan an
earlier reading named, with `lastReportedAt` set to that reading's time. `src/antigravity-quota.ts`
reads that record with quota-service's fail-closed rule, copied rather than imported: an exact
model ID limits only that model, the partner pool limits no Gemini model, an image pool limits no
text model, and a window with no record limits every Gemini model. A session's quota context keeps
only the windows that limit its models, and its movement tolerance is one reporting unit (0.1
point) plus slop. With quota-service 1.8.0 and earlier, local model-window rows are merged into `/history` only for (`observedAt`,
window) pairs `/history` lacks, so no window is counted twice. Capacity rows, the orrery, the
headroom overlay series, quota-reach markers, recent-list window boundaries, and the allowance
capture profile read the primary five-hour and weekly windows only, exactly as for Claude and
Codex; model windows never enter them. A provider that a
successful `/usage` no longer reports is dropped from the last-good cache, so a disabled provider
does not return during a later outage.
