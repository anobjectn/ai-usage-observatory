import { ShieldCheck } from "lucide-react";
import { Cell, Pie, PieChart, ResponsiveContainer } from "recharts";
import { foldEffort } from "../../effort-model";
import { familyOf } from "../../model-family";
import { modelGroup } from "../../provider";
import type { EffortAggregate, EffortGroupRow, EffortIndexStatus, EffortSummary } from "../../types";
import {
  ComboPill,
  EFFORT_COMBO_AGENT,
  EffortCoverage,
  EffortState,
  effortColor,
  effortLabel,
  sharePercent,
} from "../../components/effort";
import { type AllowancePolicy, type ProfileCard, type Provider, providerColor, providerLabel } from "./insights";

/** Profile ids end in their provider: `allowance-capture-antigravity`. */
const providerOf = (id: string): Provider =>
  id.endsWith("antigravity") ? "antigravity" : id.endsWith("anthropic") ? "anthropic" : "codex";
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

function providerSummary(rows: EffortGroupRow[]): EffortSummary | null {
  if (rows.length === 0) return null;
  const levels = new Map<string, { effort: string; observations: number; tokens: number }>();
  for (const row of rows) {
    for (const level of row.summary.levels) {
      const bucket = levels.get(level.effort) ?? { effort: level.effort, observations: 0, tokens: 0 };
      bucket.observations += level.observations;
      bucket.tokens += level.tokens;
      levels.set(level.effort, bucket);
    }
  }
  const quality = rows.some((row) => row.summary.quality === "degraded")
    ? "degraded"
    : rows.some((row) => row.summary.quality === "stale")
      ? "stale"
      : "ok";
  return foldEffort([...levels.values()], {
    eligibleTokens: rows.reduce((sum, row) => sum + row.summary.eligibleTokens, 0),
    unknownObservations: rows.reduce((sum, row) => sum + row.summary.unknownObservations, 0),
    quality,
  });
}

function ProviderEffortPie({
  provider,
  aggregate,
  effortStatus,
}: {
  provider: Provider;
  aggregate: EffortAggregate | null;
  effortStatus?: EffortIndexStatus | null;
}) {
  const status = effortStatus ?? aggregate?.status ?? null;
  // Model rows carry no agent; only Antigravity writes Gemini effort rows, so its pie reads them.
  const rows = status?.enabled === false ? [] : (aggregate?.rows ?? []).filter((row) => modelGroup(row.key, EFFORT_COMBO_AGENT) === provider);
  const summary = providerSummary(rows);
  const pie = (summary?.levels ?? [])
    .filter((level) => level.tokens > 0)
    .map((level) => ({
      effort: level.effort,
      label: effortLabel(level.effort),
      value: level.tokens,
      color: effortColor(level.effort),
    }));
  const comboTotals = new Map<string, { family: string; effort: string; tokens: number }>();
  for (const row of rows) {
    const family = familyOf(row.key);
    for (const level of row.summary.levels) {
      if (level.tokens <= 0) continue;
      const key = `${family}\0${level.effort}`;
      const combo = comboTotals.get(key) ?? { family, effort: level.effort, tokens: 0 };
      combo.tokens += level.tokens;
      comboTotals.set(key, combo);
    }
  }
  const combos = [...comboTotals.values()]
    .sort((left, right) => right.tokens - left.tokens || left.family.localeCompare(right.family))
    .slice(0, 4);
  const providerTotal = summary?.attributedTokens ?? 0;
  const label = providerLabel(provider);

  return (
    <section className="provider-effort">
      <span className="overline">EFFORTS ACROSS ALL {label.toUpperCase()}</span>
      <p>Unfiltered corpus distribution; the session filters and rule chips below do not change it.</p>
      <EffortState status={status} summary={summary}>
        {summary && (
          <>
            <div
              className="provider-effort-pie"
              role="img"
              aria-label={`${label} recorded effort distribution: ${pie.map((slice) => `${slice.label} ${sharePercent(slice.value, providerTotal)}`).join(", ")}`}
            >
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={pie}
                    dataKey="value"
                    nameKey="label"
                    innerRadius={47}
                    outerRadius={68}
                    paddingAngle={2}
                    stroke="none"
                    isAnimationActive={false}
                  >
                    {pie.map((slice) => <Cell key={slice.effort} fill={slice.color} />)}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
              <div aria-hidden="true">
                <b>{compact.format(providerTotal)}</b>
                <small>recorded tokens</small>
              </div>
            </div>
            <ul className="provider-effort-legend">
              {pie.map((slice) => (
                <li key={slice.effort}>
                  <i style={{ background: slice.color }} aria-hidden="true" />
                  <span>{slice.label}</span>
                  <b>{sharePercent(slice.value, providerTotal)}</b>
                </li>
              ))}
            </ul>
            <EffortCoverage
              summary={summary}
              indexing={aggregate?.status.phase === "indexing"}
            />
            {combos.length > 0 && (
              <div className="provider-effort-combos">
                <span className="overline">TOP MODEL × EFFORT</span>
                <div>
                  {combos.map((combo) => (
                    <ComboPill
                      key={`${combo.family}-${combo.effort}`}
                      combo={combo}
                      trailing={sharePercent(combo.tokens, providerTotal)}
                    />
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </EffortState>
    </section>
  );
}

export function AllowanceProfiles({
  updating,
  profiles,
  modelEffort,
  effortStatus,
  policy,
  onPolicyChange,
}: {
  updating: boolean;
  profiles: ProfileCard[];
  modelEffort: EffortAggregate | null;
  effortStatus?: EffortIndexStatus | null;
  policy: AllowancePolicy;
  onPolicyChange: (policy: AllowancePolicy) => void;
}) {
  return (
    <section className="data-section">
      <header className="data-section__head allowance-profiles__head">
        <div>
          <span className="overline">SUBSCRIPTION ALLOWANCE</span>
          <h2>
            {policy === "capture"
              ? "Did the included capacity get used?"
              : "Did the allowance stay clear for the next task?"}
          </h2>
          <div
            className="allowance-policy"
            role="group"
            aria-label="Allowance target policy"
          >
            <span>Target policy</span>
            <button
              type="button"
              aria-pressed={policy === "capture"}
              className={policy === "capture" ? "active" : ""}
              title="Score against burning the paid capacity — unused allowance at reset counts against you."
              onClick={() => onPolicyChange("capture")}
            >
              Maximize capture
            </button>
            <button
              type="button"
              aria-pressed={policy === "headroom"}
              className={policy === "headroom" ? "active" : ""}
              title="Score against keeping room free — a week that ends near its cap counts against you."
              onClick={() => onPolicyChange("headroom")}
            >
              Preserve headroom
            </button>
          </div>
        </div>
        <p className="allowance-profiles__intro">
          Graded per provider from locally observed quota history, never blended. The measurements
          never change with the policy — only what counts as a good number does. Scores and effort
          distributions are whole-corpus context; the session facets below do not change them.
        </p>
      </header>
      {updating && <p className="data-updating" role="status">Updating allowance scores…</p>}
      <div className="profile-grid" aria-busy={updating}>
        {profiles.map((profile) => {
          const provider = providerOf(profile.id);
          return (
            <article className="profile-card" key={profile.id} style={{ ["--provider" as string]: providerColor(provider) }}>
              <div className="profile-card__score-column">
                <div className="profile-card__top">
                  <span className="profile-provider">
                    <ShieldCheck /> {providerLabel(provider)}
                  </span>
                  <span className={`profile-band ${profile.band ?? "na"}`}>{profile.band ? profile.band.replace("-", " ") : "not graded"}</span>
                </div>
                <div className="profile-score">
                  {profile.score ?? "—"}
                  <span>/100 · {profile.confidence} confidence</span>
                </div>
                <h3>{profile.policy === "capture" ? "Allowance capture" : "Headroom preservation"}</h3>
                <p>{profile.explanation}</p>
                <dl>
                  {profile.components.map((component) => (
                    <div key={component.id}>
                      <dt>
                        {component.label}
                        <small>{component.weight}% weight</small>
                      </dt>
                      <dd>
                        {component.normalized === null ? "N/A" : Math.round(component.normalized)}
                        {component.value !== null && <small>measured {Math.round(component.value)}</small>}
                      </dd>
                      {component.unavailableReason && <em>{component.unavailableReason}</em>}
                    </div>
                  ))}
                </dl>
                <footer>rubric {profile.rubricVersion}</footer>
              </div>
              <ProviderEffortPie provider={provider} aggregate={modelEffort} effortStatus={effortStatus} />
            </article>
          );
        })}
      </div>
    </section>
  );
}
