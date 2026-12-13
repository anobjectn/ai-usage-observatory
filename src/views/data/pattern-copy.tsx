import { dateRangeLabel, type DateRange } from "../../time-range";
import type { EfficiencyPattern } from "../../types";
import { familyLabel } from "../../combo";
import { compactTokens, providerLabel } from "./insights";

export function patternTitle({ input, sessions }: EfficiencyPattern) {
  return input
    ? `${input.matches} of ${sessions} sessions used at least ${input.cutoff.toLocaleString("en-US")} input tokens`
    : "Input accounted for a larger share of estimated cost here";
}

export function patternScope(pattern: EfficiencyPattern) {
  return [pattern.project, pattern.automation ? "Scheduled run" : null, providerLabel(pattern.provider), familyLabel(pattern.family)]
    .filter(Boolean).join(" · ");
}

export function PatternScope({ pattern, range }: { pattern: EfficiencyPattern; range: DateRange | null }) {
  return <>{patternScope(pattern)} · {range ? dateRangeLabel(range) : "All history"}</>;
}

export function PatternExplanation({ pattern }: { pattern: EfficiencyPattern }) {
  const { input, provider } = pattern;
  if (!input) return null;
  const workflow = input.workflow;
  const unit = provider === "anthropic" ? "assistant usage events" : "model calls";
  return (
    <>
      <p>
        Median input was <b>{compactTokens.format(input.median)}</b> tokens in these sessions
        and <b>{compactTokens.format(input.baseline)}</b> across all {pattern.sessions}.
        {!pattern.hasWrites && <> {providerLabel(provider)} recorded no cache writes in this group.</>}
        {workflow && <> These sessions had a median of {workflow.high.events} {unit} each,
          compared with {workflow.rest.events} in the remaining sessions.
          Median input per {provider === "anthropic" ? "event" : "call"} was {compactTokens.format(workflow.high.perEvent)} versus {compactTokens.format(workflow.rest.perEvent)} tokens.</>}
      </p>
      {input.checkpoint ? (
        <p><strong>Try a checkpoint.</strong> Ask the agent to pause after the first working result and list
          what remains. Continue with the steps you still need. Keep the original workflow if the pause
          adds follow-up work or makes the result worse.</p>
      ) : (
        <p>Compare the two examples. Did the tasks need different amounts of work or different context?</p>
      )}
    </>
  );
}
