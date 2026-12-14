# Efficiency Signal pilot verification

The [delivery plan](plans/todo/efficiency-signal-PLAN.md) predates some changes already present in v1.44.0. The baseline for these checks is `9dc6e76`, the plan-preservation commit on top of the release.

## Delivery review

| Stage | Present in the release | Work in this pilot |
| --- | --- | --- |
| 1. Individual observations | Three descriptive rules, recency ordering, retired-filter fallback, advice reconciliation and a separate descriptive review rate | Corrected claims about cache payoff and two-sided outliers, withheld unknown outlier costs, linked model and effort comparisons and tested retired advice history |
| 2. Data | Bounded analyzer, opaque group IDs, thresholds, peer medians, scoped activity and coverage | Normalized directory aliases, checked totals and subagent reconciliation, exposed incomplete peer pricing and paired cost-only examples |
| 3. Overview | Shared explanation, explicit navigation, facet reset, focus, stale target fallback and filter-preserving links | Aligned dates and cache scope, kept pricing out of checkpoint ranking, invalidated stale evidence on price or index changes and tested failed status polls |
| 4. Follow-up | Voluntary ratings and on-demand account context | Reused the controls, distinguished distinct overlap from peak concurrency and excluded disabled transcript evidence |
| 5. Validation | Boundary fixtures and a browser comparison flow | Added multi-window replay, negative controls, navigation, deletion and coverage checks |

## Replay

[The test](../server/efficiency-replay.test.ts) creates synthetic whole sessions and derived activity in the throwaway test database. The overlapping windows end July 31, 2026 UTC. All groups have ten sessions and reconciled prices. The test also runs with reads hidden and a review-rule filter on page 99.

| Days | Eligible groups | Repeated high input | Checkpoint candidates | Cost comparisons |
| ---: | ---: | ---: | ---: | ---: |
| 7 | 5 | 0 | 0 | 0 |
| 30 | 8 | 2 | 1 | 1 |
| 120 | 11 | 5 | 2 | 1 |

The high-input rule exceeded a quarter of groups in the longest window. The fixture deliberately planted five different cases. Claude and Antigravity had complete, qualifying activity. A three-match group lost support after removing its largest session. Codex recorded turn contexts, and another group lacked one session's observations. Only the first two qualified for a checkpoint. Overview displays one.

Replacing the planted high inputs with ordinary inputs left all eleven groups eligible and removed every input pattern. The separate cost comparison remained. The replay checks that its examples come from different projects and match the respective median cost shares. A separate control changes one stored token total while leaving all four buckets intact and verifies that the workflow evidence disappears. Changing only the directory grouping removed all patterns without changing the board's review rates, verdicts or median costs. Disabling the index removed all checkpoint suggestions while preserving the underlying comparisons and allowance profiles.

These tests exercise selection logic. They cannot establish prevalence, workflow quality, savings or user understanding. Before broader promotion, ask participants using synthetic examples to explain the two medians, describe the checkpoint and identify when they would keep the original workflow. A useful answer distinguishes recorded activity from user messages and considers result quality and follow-up work. No participant study was conducted.

## Later opt-in proposal

A future “Trying this” action could store an opaque group key, experiment version and start date locally with undo and delete. Compare the next five eligible sessions with the previous five, allow unrelated work to be excluded, and show input, activity coverage and voluntary ratings with missing values visible. Keep the comparison descriptive and separate from advice dismissal. This pilot adds no tracker, new persistence or telemetry.

## Reviewing an example

Open **Data → Recurring patterns**. Compare the goals and the results of the two sessions. **Open session** shows the selected record. If the transcript is unavailable, the session summary still shows recorded token counts. **Retry** reads the local record again.

**Agent prompt** starts with a standalone question or instruction. Select **Include session links and metrics** to preview an investigation prompt. **Copy prompt** copies exactly the preview. Close the prompt to clear this choice. The app sends nothing to an agent.

The investigation includes the provider, model, dates and measurements for the observation. It links to one session for a finding or both examples for a comparison. Links contain session IDs. An agent with access to this app can open those records. The copied text excludes transcripts, notes, ratings, project names, path tags and unrelated URL parameters. Agents without access can use the measurements and report what they cannot verify.

Copied links keep the date and cache settings. They keep the agent filter only if it contains supported whole agents and includes the linked session’s agent. If you select a model, the link omits the entire agent filter. This keeps model filters private and prevents a partial selection from excluding the session.

If the last activity time is missing, the finding and prompt show the reporting date when available. They omit the time.

Each individual finding supplies its own token counts. A dashboard refresh cannot replace those counts while the earlier finding is visible. High-read prompts show the session’s cache reads per output token and the group median.

Each practice link opens the provider’s guide for that observation without a referrer. A card with both input and cost evidence includes both guides. Antigravity cost links use the model vendor’s rate guide where available. Mixed or uncertain cache traffic links to Antigravity token accounting. A cost share describes the mix of tokens at pay-as-you-go rates. It cannot establish savings.

## Reproduction

These checks use Bun 1.4.3 on macOS and a standalone Chromium headless shell. The browser fixture uses separate ports and an isolated database. Run the commands in a temporary shell with a disposable home to keep local history out of the suite.

```sh
bun install --frozen-lockfile
export HOME="$(mktemp -d "$PWD/node_modules/test-home.XXXXXX")"
bun run typecheck
bun test server/insights.test.ts server/efficiency-patterns.test.ts server/efficiency-replay.test.ts server/effort-api.test.ts server/app.test.ts server/session-quota-context.test.ts server/quota-comparisons.test.ts src/token-types.test.ts src/effort-ui.test.ts src/App.test.ts src/agent-follow-up.test.ts
bun test server/efficiency-replay.test.ts
bun test
USAGE_OBSERVATORY_E2E=1 bun test server/update/launcher.e2e.test.ts
bun run build
bun run check:embeds
bun run test:browser
```

In another terminal, set `url` to the printed fixture URL and `shell_path` to the standalone `chrome-headless-shell` executable. Use a fresh profile for each run. On macOS the mock keychain flag avoids using the login keychain. Close the test process after the runner reports. For the default-size run, omit `--window-size=1440,1000`.

```sh
profile="$(mktemp -d "$PWD/node_modules/test-profile.XXXXXX")"
"$shell_path" --headless --use-mock-keychain --password-store=basic \
  --window-size=1440,1000 --no-first-run --disable-background-networking \
  --disable-sync --disable-extensions --user-data-dir="$profile" "$url"
```

The browser flow covers keyboard focus, a 310-pixel card, back navigation, global filters, allowance policy, paging, ratings, quota overlap, stale links and index changes. Background polls revalidate without closing an open comparison. The fixture also checks a missing daily rollup, recovery after a failed insights request and disabling the index from another tab.

Compare browser failures with the same executable and window size on the baseline. At 1440 × 1000 the desktop checks passed. At the default size the standalone shell reproduced three existing update popover failures involving focus, log tail and overlay visibility. The original installed Chrome run also exposed a Quick Quota resize-grip failure at its default size. Later runs used the standalone shell after installed Chrome prompted for a keychain. Its default-size result does not establish whether that Chrome-specific failure persists.
