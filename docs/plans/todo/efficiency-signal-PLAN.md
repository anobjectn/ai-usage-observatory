# Efficiency Signal · Give users one experiment to try

Revised after Claude Fable 5.2 review · Planning only

**Recommendation.** Remove the savings estimate first. Pilot a card that helps users distinguish a longer workflow from a larger amount of input at each step. Show a specific experiment only when the evidence supports it. Give users two sessions to compare and a way to judge the result.

## What the card could say

Illustrative copy with rounded numbers. In the app, include the project label, provider, model family and selected dates. Explain “usual” as the median for that group and “usage event” as a recorded assistant response with usage data, which can include agent activity between user messages.

> **10 of 58 sessions used at least twice the usual input**
>
> Claude recorded about 122 usage events per session, compared with 14 in the other sessions. Input per event was lower.
>
> **Try a checkpoint.** Ask the agent to pause after the first working result and list what remains. Continue with the steps you still need.
>
> **Compare sessions** · **How we calculated this**

“Compare sessions” opens Data with a high-input example beside an ordinary one from the same directory, provider and model family. Show actual dates, input, output, optional activity counts, “Open session” and the existing voluntary verdict control. Pick the session closest to the median input of each set, breaking ties by newest activity then ID. Users decide whether the tasks are comparable.

**Why this suggestion?** In the pilot example the 10 sessions had median input of about 362K tokens, against 95K across all 58. They had a median of about 122 recorded assistant usage events compared with 14 in the other 48. Median input per event was about 4.5K versus 6.5K. They also generated more output. The counts cannot tell us whether those steps were necessary.

If activity evidence is missing, use a question in Data. “What differed between these sessions? Check how much work the task needed and what context the agent used.” If input per event is higher while event counts are similar or lower, try “Check which files or tool results the agent needed. For a similar task, ask it to start with those and expand the search if needed.” Keep the second suggestion in testing until there are good examples.

## Why change the current findings?

The main read-only replay used 30 completed reporting days ending December 11, 2026, all supported providers, cache included and default facets. These are approximate observations from one installation. No raw session identifiers, paths, transcripts or personal annotations belong in fixtures.

- Of 760 sessions, 126 triggered 172 findings. The app called 53% of processed tokens plausibly avoidable. Eleven of the first 12 groups led with “Missed a fresh start”. Overview calls the ranking “spend” even though it orders groups by estimated token reduction.
- The leading example treated roughly 341M of 361M tokens as avoidable. The rule infers turns from cumulative cache reads and writes, then assumes 100K reads per estimated turn. Cumulative writes cannot establish peak context size, a specific window limit, or what a reset would have saved.
- All 27 low-output-share flags overlapped the high cached-reads rule. The 32 model mismatch flags compared blended prices across different token mixes. Small volume doesn't prove a task was easy. No sessions in the sample had a user verdict, so quality comparisons would be speculation.

## What survived review and replay

The first draft prioritized the biggest estimated dollar amount for uncached input and cache writes. Fable challenged that ranking, the assumption that users supplied the input, and the lack of a way to check the experiment. I tested those objections against the existing usage records. The revised plan removes the dollar floor, adds comparisons with the user's own usage, and separates activity, price and quota evidence.

| Completed reporting days | Eligible groups | Groups with complete cost splits | Draft cost rule | Cost rule with peer comparison | Repeated high input | High input after removing largest session |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 7 | 14 | 11 | 6 | 0 | 0 | 0 |
| 30 | 29 | 23 | 14 | 1 | 6 | 3 |
| 120 | 38 | 31 | 13 | 1 | 9 | 6 |

These windows overlap. The last column removes each group's largest input session and repeats the test with a new median. Half the 30-day candidates disappeared. All three remaining groups had more recorded activity and lower input per event. Review thresholds on other data before release. A rare result alone does not make useful advice.

**A cost breakdown can explain a pattern.** In one group of 24 sessions that triggered no existing flags, uncached input was 9% of tokens and 52% of API-equivalent cost. Yet its median session cost share was 53%, close to 54% in other projects using the same provider and family. The draft rule mostly rediscovered how the models were priced. Keep routine composition in Data. An example that passed the stricter comparison could read as follows.

> **Input accounted for a larger share of estimated cost here.**
>
> Across 12 sessions, the median share for uncached input and cache writes was 69%. It was 58% across 257 sessions in your other projects using this model. Check what the agent loaded before changing your defaults.

Define API-equivalent as estimated pay-as-you-go cost. Show the actual component amount and the input/write split alongside the percentage. A higher share can also reflect less output or fewer cached reads. Never translate it into subscription charges, quota used, or a guaranteed saving.

**Account pressure deserves separate context.** Fable proposed a project allowance breakdown. I checked the two representative sessions. One overlapped eight other local sessions using the same provider. The other had no measurable weekly movement. The shared counter and possible external activity prevent reliable allocation to projects. Reuse the existing quota panel on demand for the two examples. Say “The account's weekly usage rose during this session. Eight other sessions were active.” Show only measurable, covered resources at sufficient confidence, with actual overlap counts. Never add session deltas. A future pilot can show which work was active near repeated five-hour limits, with cycles de-duplicated and no causal claim. Keep that computation off the Overview request.

## Rules for the pilot

1. **Scope.** Use unpaginated whole sessions after time, Agent, path, effort and outlier selection. Keep the selected range, including short or custom ranges. Offer “View 30 days” explicitly when useful. Use resolved date bounds in both views, the reporting time zone and the existing last-activity date fallback. Count each canonical session once. Require at least 8 sessions over at least 2 reporting dates per normalized working directory, provider and single known interactive model family. Distinguish dates assigned to sessions from days worked. Use `familyOf` and `comboKind`. Keep Warp credits and unknown providers separate.
2. **Project identity and coverage.** Use `projectGroup` for display and recognizing dated runs. Use the full normalized directory internally for comparisons until shared identity is established. Separate same-name directories and distinguish scheduled runs. Explain when Projects merges more directories. Do not put raw paths in URLs, labels, analytics or keys sent to the client. Use an opaque pattern ID. Report exclusions by reason, sessions, token share and available cost coverage. The 30-day pilot kept 579 sessions covering about 65% of tokens. It excluded 26 multi-family sessions and 155 in small or single-date groups. Fully reconciled groups covered about 79% of the included sessions' recorded API-equivalent dollars. Missing prices stay unknown.
3. **Repeated high input.** Count uncached input plus recorded cache writes, excluding cache reads. Label provider-specific availability. This includes rewritten context and may include tools or system material. Require a positive group median. At least 3 sessions on 2 dates must reach both 50K tokens and twice that median. Show the actual cutoff in Data. This describes session size, with no implied trend. For Overview, drop the largest input session, recompute and require all gates again. Display the original evidence.
4. **Workflow evidence.** Use only the enabled, healthy local effort index, folded across subagents, with positive observations and reconciled whole-session token buckets for every member. Compare matches with the remaining sessions, at least 3 on each side. Compute median event count and median of each session's input divided by its event count. Suggest a checkpoint when the former is at least double and the latter is no higher. Keep other cases descriptive. Claude records assistant usage events. Antigravity records usage-bearing calls including non-turn work. Validate each separately. Codex records turn contexts, so withhold the event interpretation there initially. These counts cannot identify user messages, elapsed time or retries. Never read retained derived rows while indexing is disabled.
5. **Peer cost comparison, Data only.** Use `summarizeTokenTypes` with the snapshot's rate card. Require complete model coverage and reconciliation for every contributing row on both sides. The pilot required uncached input plus writes to represent at most 25% of tokens and at least 50% of cost, with at least half the sessions individually reaching 50% of cost over at least two dates. Also require the median session share to exceed that of other projects with the same provider and family by at least 10 percentage points. Exclude the same project key from peers. Require 8 peers over 2 dates and recheck after removing the largest input-cost session. Compare medians with medians. Show missing coverage explicitly.
6. **Selection.** Require a robust pattern and a supported experiment for Overview. Rank by matching dates, then matching sessions, recency and stable key. Show one choice. Combine related evidence once per group in Data. Keep neutral comparisons available there even when Overview is quiet. Separate “No recurring pattern in this range”, “Too few comparable sessions” and “Cost breakdown unavailable”. Do not silently widen filters. The seven-day pilot yielded no qualifying Overview card.

## Rewrite the six existing rules

| Current label | Decision and proposed language |
| --- | --- |
| Should have been split | Keep a Data observation. “This session read 295 cached tokens per output token. The median for this provider and model family was 107.” If the task changed, consider a short handoff. Keep related work together when it needs the history. |
| Read a lot, produced little | Merge output share into that observation. A concise answer may be exactly right. |
| Missed a fresh start | Retire. “Cache writes totaled 5.4M tokens over this session.” Remove inferred peak, fixed window and turn claims. |
| Cost-tier mismatch | Retire the recommendation and blended-rate hypothetical. Link to model and effort comparisons for user review. |
| Mid-thread model switch | “Two model families each accounted for at least 20% of this session.” Sum variants by family before applying the threshold. No switch order or cache invalidation claim. |
| Cache never amortised | “This session recorded more cache writes than reads.” Handle equality separately. Reuse outside the session is unknown. |

Change “Where your allowance goes, and where it leaks” to “How you used your models”. Use “Recurring patterns”, “Individual sessions” and “How we calculated this”. Remove “avoidable” totals, universal break-even ratios, the fixed rule count and claims that output measures delivered value. Distinguish measured token counts from inferred quantities in adjacent cache and outlier panels.

## Delivery sequence and acceptance checks

1. **Correct claims first.** Update `server/insights.ts`, the insights types, Overview and Data together. Remove recoverable fields, badges and sorting. Order remaining session observations by recency with stable IDs. Retire `cache-write-amortization@1` in `server/advice.ts` and let normal reconciliation resolve open entries while preserving history. Keep `flaggedSessionIds` unpaginated and limited to retained individual rules. Rename “Flag rate” to “Sessions matching a review rule”, mark it descriptive, and remove it from effort outcome contrasts. Update the board types, documentation and tests. Retired rule filters fall back to all and reset paging.
2. **Pilot in Data.** Add a pure analyzer alongside `buildInsights`. Return bounded numeric summaries, coverage, reasons and two example IDs per pattern beside existing session groups. Reuse the scoped effort query behind the digest, extending internal bucket totals only as needed for reconciliation. Avoid per-session queries, extra work on collection-only advice refreshes, transcript reads and new telemetry. Check snapshot, pricing and index invalidation, including client refresh after indexing is disabled or deleted.
3. **Connect Overview.** Share copy and selection with Data. In `src/App.tsx`, align Data-only facets on “Compare sessions”, reset paging, focus the matching pattern, and preserve global filters and allowance policy. Normal Data navigation retains its own facets. Use filter-preserving session links. Explicitly label cache-inclusive composition even when cache reads are hidden. Suppress stale results on filter changes. Provide a fallback if the pattern disappears on refresh.
4. **Check the experiment.** Offer existing verdict controls immediately. Pilot an opt-in “Trying this” marker later if users want follow-up. Save an opaque group key, experiment version and start date locally, with undo and delete. Compare the next five eligible sessions with the prior five, showing input, activity coverage and user ratings side by side. Let users exclude unrelated work, show missing ratings, and make no causal claim. Avoid reusing the current advice feedback action directly. It dismisses advice, and the default-scope reconciler can resolve filtered entries.
5. **Validate before promotion.** Use synthetic fixtures for boundaries, single-session dominance, same-day bursts, ties, mixed families, project collisions, rejected pricing, partial or disabled indexes, overlap, cache visibility, pagination and stale deep links. Verify quota and effort outcomes stay independent of pattern membership. Run `bun run typecheck`, relevant Bun tests and `bun run test:browser`, including keyboard, narrow layouts and back navigation. Replay 7, 30 and 120 days. Investigate rules surfacing in over a quarter of eligible groups. Check that users can explain the evidence, name the next experiment and say when they would keep the original workflow. Do not use fewer tokens or more flags as proof of success.
