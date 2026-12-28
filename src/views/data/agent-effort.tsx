import { SlidersHorizontal } from "lucide-react";
import { ComboPill, EffortStack, EffortState, sharePercent } from "../../components/effort";
import { foldEffort } from "../../effort-model";
import { familyOf } from "../../model-family";
import { providerFromAgent } from "../../provider";
import type { useEffortAggregate } from "../../hooks/use-effort";
import type { EffortGroupRow, EffortIndexStatus } from "../../types";
import { compactTokens, percent, type Provider, providerColor, providerLabel } from "./insights";
import { Panel } from "./layout";

const providers: Provider[] = ["anthropic", "codex", "antigravity"];

/** The parts of an `agentModel` key. */
const agentOf = (row: EffortGroupRow) => row.key.slice(0, row.key.indexOf(" "));
const modelOf = (row: EffortGroupRow) => row.key.slice(row.key.indexOf(" ") + 1);

function effortOf(rows: EffortGroupRow[]) {
  const levels = new Map<string, { effort: string; observations: number; tokens: number }>();
  const combos = new Map<string, { family: string; effort: string; tokens: number }>();
  for (const row of rows) {
    const family = familyOf(modelOf(row));
    for (const { effort, observations, tokens } of row.summary.levels) {
      const level = levels.get(effort) ?? { effort, observations: 0, tokens: 0 };
      levels.set(effort, { effort, observations: level.observations + observations, tokens: level.tokens + tokens });
      const key = `${family}\0${effort}`;
      combos.set(key, { family, effort, tokens: (combos.get(key)?.tokens ?? 0) + tokens });
    }
  }
  const recorded = [...levels.values()].reduce((sum, level) => sum + level.tokens, 0);
  return {
    recorded,
    // Shares are of the tokens with a recorded effort, as the index counted them, so there is no
    // unknown part to draw and nothing to reconcile with ccusage's totals.
    summary: foldEffort([...levels.values()], {
      eligibleTokens: recorded,
      unknownObservations: rows.reduce((sum, row) => sum + row.summary.unknownObservations, 0),
      quality: "ok",
    }),
    combos: [...combos.values()].filter((combo) => combo.tokens > 0)
      .sort((left, right) => right.tokens - left.tokens || left.family.localeCompare(right.family)).slice(0, 3),
  };
}

export const noWarpEffort = "Warp does not record effort.";

export function AgentEffort({ warpOnly = false, aggregate: { data, error, load, current }, status }: {
  warpOnly?: boolean;
  aggregate: Pick<ReturnType<typeof useEffortAggregate>, "data" | "error" | "load" | "current">; status: EffortIndexStatus | null;
}) {
  // The last answer stays loaded while another filter's is on its way. It is not this filter's.
  const aggregate = current ? data : null;
  const agents = providers.flatMap((provider) => {
    const effort = effortOf((aggregate?.rows ?? []).filter((row) => providerFromAgent(agentOf(row)) === provider));
    return effort.recorded > 0 ? [{ provider, ...effort }] : [];
  });
  return (
    <Panel name="agent-effort" icon={<SlidersHorizontal aria-hidden="true" />} overline="REASONING EFFORT" title="How much effort each agent was set to">
      {error && (
        <p className="data-empty" role="alert">
          {aggregate ? "These figures could not be updated" : "Effort by agent is unavailable"} ({error}).{" "}
          <button type="button" className="text-link" onClick={() => void load()}>Try again</button>
        </p>
      )}
      {warpOnly ? <p className="effort-empty">{noWarpEffort}</p> : !aggregate && status?.enabled ? !error && <p className="effort-empty" role="status">Reading recorded effort…</p> : <EffortState status={status} summary={agents.length ? aggregate!.total : null}>
        {agents.map(({ provider, recorded, summary, combos }) => (
          <section className="agent-effort" key={provider}>
            <h4>
              <i style={{ background: providerColor(provider) }} />{providerLabel(provider)}
              <span>{compactTokens.format(recorded)} tokens · recorded in {percent(summary.observationCoverage)} of {compactTokens.format(summary.observedObservations + summary.unknownObservations)} observations</span>
            </h4>
            <EffortStack summary={summary} />
            <div className="agent-effort__combos">
              {combos.map((combo) => <ComboPill key={`${combo.family}-${combo.effort}`} combo={combo} trailing={sharePercent(combo.tokens, recorded)} />)}
            </div>
          </section>
        ))}
      </EffortState>}
      <footer>Shares of the tokens with a recorded effort, as the index counted them. The labels are each agent’s three largest model × effort pairs.</footer>
    </Panel>
  );
}
