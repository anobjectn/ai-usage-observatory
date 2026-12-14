import { dateRangeLabel, metricRangeLabel, type DateRange, type MetricRange } from "../../time-range";
import type { EfficiencyPattern } from "../../types";
import { familyLabel } from "../../combo";
import { compactTokens, percent, providerLabel } from "./insights";

export function patternTitle({ input, sessions, cost }: EfficiencyPattern) {
  return input
    ? `${input.matches} of ${sessions} sessions used at least ${input.cutoff.toLocaleString("en-US")} input tokens`
    : cost ? `Input share of estimated cost was ${((cost.median - cost.baseline) * 100).toFixed(1)} percentage points higher than in other projects`
    : "Input share of estimated cost";
}

export function patternScope(pattern: EfficiencyPattern) {
  return [pattern.project, pattern.automation ? "Scheduled run" : null, providerLabel(pattern.provider), familyLabel(pattern.family)]
    .filter(Boolean).join(" · ");
}

export function PatternScope({ pattern, range, preset }: { pattern: EfficiencyPattern; range: DateRange | null; preset: MetricRange }) {
  return <>{patternScope(pattern)} · {range ? dateRangeLabel(range) : metricRangeLabel(preset, null)}</>;
}

export function PatternExplanation({ pattern }: { pattern: EfficiencyPattern }) {
  const { input, provider } = pattern;
  if (!input) return null;
  const workflow = input.workflow;
  const high = workflow && compactTokens.format(workflow.high.perEvent);
  const rest = workflow && compactTokens.format(workflow.rest.perEvent);
  const unit = provider === "anthropic" ? "event" : "call";
  return (
    <>
      <p>
        Median input was <b>{compactTokens.format(input.median)}</b> tokens in the high-input sessions.
        The median for all {pattern.sessions} sessions was <b>{compactTokens.format(input.baseline)}</b> tokens.
        {!pattern.hasWrites && <> {providerLabel(provider)} recorded no cache writes.</>}
      </p>
      {workflow && <p>
        High-input sessions had a median of {workflow.high.events} {provider === "anthropic" ? "assistant usage event" : "model call"}{workflow.high.events === 1 ? "" : "s"} each,
        versus {workflow.rest.events} in the other {pattern.sessions - input.matches} sessions.
        {" "}Median input per {unit} was {high === rest
          ? <>{workflow.high.perEvent === workflow.rest.perEvent ? "the same" : "about the same"} in both sets ({high} tokens).</>
          : <>{workflow.high.perEvent < workflow.rest.perEvent ? "lower" : "higher"} in high-input sessions
            {" "}(<b>{high}</b> versus <b>{rest}</b> tokens).</>}
      </p>}
      {input.checkpoint ? (
        <p><strong>Try a checkpoint.</strong> Ask the agent to pause after the first working result.
          Check what remains. Keep the pause only if the result passes the same checks without extra work.</p>
      ) : (
        <p><strong>Compare the tasks.</strong> Did they need the same work? Which files or tool results did each task need?</p>
      )}
    </>
  );
}

export function CostExplanation({ pattern }: { pattern: EfficiencyPattern }) {
  const { cost } = pattern;
  if (!cost) return null;
  return (
    <>
      <p>
        {cost.hasWrites ? "Uncached input and recorded cache writes" : "Uncached input"} accounted for
        a median <b>{percent(cost.median, 1)}</b> of estimated cost across {pattern.sessions} sessions.
        The median was <b>{percent(cost.baseline, 1)}</b> across {cost.peers} sessions in other projects.
      </p>
      <p>Estimated cost in this folder · Uncached input ${cost.direct.toFixed(2)}
        {cost.hasWrites ? <> · Recorded cache writes ${cost.writes.toFixed(2)}</> : " · No recorded cache writes"}.
        {" "}These estimates use pay-as-you-go API rates. Your bill and quota can differ.</p>
      <p><strong>Check the token mix.</strong> Less output or fewer cache reads can raise the input share
        even if the input stays the same.</p>
    </>
  );
}
