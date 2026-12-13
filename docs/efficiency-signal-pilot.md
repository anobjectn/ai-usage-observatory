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

Replacing the planted high inputs with ordinary inputs left all eleven groups eligible and removed every input pattern. The separate cost comparison remained. Changing only the directory grouping removed all patterns without changing the board's review rates, verdicts or median costs. Disabling the index removed all checkpoint suggestions while preserving the underlying comparisons and allowance profiles.

These tests exercise selection logic. They cannot establish prevalence, workflow quality, savings or user understanding. Before broader promotion, ask participants using synthetic examples to explain the two medians, describe the checkpoint and identify when they would keep the original workflow. A useful answer distinguishes recorded activity from user messages and considers result quality and follow-up work. No participant study was conducted.

## Later opt-in proposal

A future “Trying this” action could store an opaque group key, experiment version and start date locally with undo and delete. Compare the next five eligible sessions with the previous five, allow unrelated work to be excluded, and show input, activity coverage and voluntary ratings with missing values visible. Keep the comparison descriptive and separate from advice dismissal. This pilot adds no tracker, new persistence or telemetry.

## Reproduction

Bun 1.4.3 and Chrome 158.0.8127.108 on macOS. The browser fixture uses separate ports and an isolated database. The full Bun run used a temporary home to keep local history out of the suite.

```sh
bun install --frozen-lockfile
bun run typecheck
bun test server/insights.test.ts server/efficiency-patterns.test.ts server/efficiency-replay.test.ts server/effort-api.test.ts server/app.test.ts server/session-quota-context.test.ts server/quota-comparisons.test.ts src/token-types.test.ts src/effort-ui.test.ts src/App.test.ts
bun test server/efficiency-replay.test.ts
HOME="$(mktemp -d "$PWD/node_modules/test-home.XXXXXX")" bun test
bun run build
bun run check:embeds
bun run test:browser
```

In another terminal, set `url` to the printed fixture URL and use a fresh Chrome profile for each run. Close that test process after the runner reports. For the default-size run, omit `--window-size=1440,1000`.

```sh
profile="$(mktemp -d "$PWD/node_modules/test-profile.XXXXXX")"
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless --window-size=1440,1000 --no-first-run --disable-background-networking \
  --disable-sync --disable-extensions --user-data-dir="$profile" "$url"
```

At the initial pilot revision (`153cbb9`), installation, typecheck and production build passed. The focused suite passed 270 tests, including the replay with 38 assertions. The full suite passed 981 tests with no failures and one opt-in launcher end-to-end test skipped. Both Slopalytics and AI Charts allowed framing.

At 1440 × 1000, all 52 browser checks passed on the baseline and the pilot. The comparison flow covers keyboard focus, a 310-pixel card, back navigation, global filters, allowance policy, paging, ratings, quota overlap, stale links and index changes. At Chrome's default headless size, 48 passed and four failed on both versions. The same Quick Quota resize grip and three update popover checks failed on focus, log tail and overlay visibility. The Efficiency Signal check passed at both sizes.
