import type { Combo, ComboKind } from "../../combo";
import type { EffortCoverageFields, EffortIndexStatus, EffortSummary } from "../../types";
import { capEffortLevels } from "../../effort-model";
import {
  EFFORT_COMBO_AGENT,
  EFFORT_LEVEL_COUNT,
  comboLabel,
  effortColor,
  effortLevel,
  effortLabel,
  encodeComboFacet,
  familyLabel,
  providerColor,
} from "../../combo";

/** Compact UI says "Effort"; help text says "provider-recorded reasoning effort". Effort is an
 * observed categorical value — never a capability, quality score, model tier, or recommendation.
 * It is comparable only beside the model that recorded it: `High` on two different families is
 * two different cohorts, not one. */
export const EFFORT_HELP = "Provider-recorded reasoning effort, as written by the agent into its own transcript. It is not a quality score, is never inferred, and is only meaningful next to the model that recorded it.";

/** Colour and label vocabulary lives in `src/combo.ts` so the server can use it too; it is
 * re-exported here because every existing view imports it from this module. */
export { comboColor, comboLabel, comboShortLabel, EFFORT_COMBO_AGENT, effortColor, effortLabel, effortShortLabel, familyColor, familyLabel, providerColor } from "../../combo";

/** One combo rendered as its family and its recorded effort, never as effort alone. The whole
 * pill is drawn in its provider's hue; the effort half deepens with the level and carries a
 * five-step meter, so the level reads without relying on hue alone. */
export function ComboPill({ combo, trailing }: { combo: Combo; trailing?: string }) {
  const level = effortLevel(combo.effort);
  const label = effortLabel(combo.effort);
  return (
    <span
      className="split-pill combo-pill"
      data-effort-level={level ?? undefined}
      style={{ ["--split-pill-color" as string]: providerColor(combo.family, EFFORT_COMBO_AGENT) }}
    >
      <span>{familyLabel(combo.family)}</span>
      <span className={level === null ? "combo-pill__effort is-unscaled" : "combo-pill__effort"}>
        {label}
        {level !== null && (
          <i className="combo-pill__meter" aria-hidden="true">
            {Array.from({ length: EFFORT_LEVEL_COUNT }, (_, index) => (
              <i key={index} className={index < level ? "is-on" : undefined} />
            ))}
          </i>
        )}
      </span>
      {trailing && <b>{trailing}</b>}
    </span>
  );
}

const percent = (value: number | null) => (value === null ? "—" : `${Math.round(value * 100)}%`);

/** A present-but-tiny slice must not read as "0%", which looks like nothing at all. */
export function sharePercent(amount: number, total: number) {
  if (total <= 0) return "—";
  const share = (amount / total) * 100;
  if (amount > 0 && share < 0.5) return "<1%";
  return `${Math.round(share)}%`;
}
const compact = (value: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);

/** A session with two or more observed values reads as Mixed; its underlying distribution stays
 * available in the tooltip and in expanded detail. */
export function EffortBadge({ summary, showBasis = false }: { summary: EffortSummary | null; showBasis?: boolean }) {
  if (!summary || summary.coverageState === "unavailable") {
    return <span className="effort-badge effort-badge-unknown" title={EFFORT_HELP}>Unknown</span>;
  }
  const label = summary.mixed ? "Mixed" : effortLabel(summary.dominant);
  const detail = summary.mixed
    ? summary.levels.map((level) => effortLabel(level.effort)).join(" · ")
    : `${effortLabel(summary.dominant)} by ${summary.dominantBasis ?? "observations"}`;
  const color = effortColor(summary.dominant ?? "");
  return (
    <span
      className={`effort-badge${summary.mixed ? " effort-badge-mixed" : ""}`}
      // The level colours its border only: the lighter ramp steps are too dim to be text.
      style={summary.mixed ? undefined : { borderColor: color }}
      title={`${detail} · ${percent(summary.tokenCoverage)} of tokens attributed`}
    >
      {showBasis ? `Recorded: ${label}` : label}
    </span>
  );
}

/** Horizontal token-share bar. Unknown stays in the denominator so a partial index can never
 * look like a complete one. */
export function EffortStack({
  summary,
  basis = "tokens",
  height = 8,
  showLegend = true,
  showKey = false,
}: {
  summary: EffortSummary;
  basis?: "tokens" | "observations";
  height?: number;
  showLegend?: boolean;
  /** Compact named token/observation key. Every nonzero level stays visible so rounding and
   * unknown coverage cannot make a recorded Mixed badge look like a single known level.
   * The legacy "mixed" option also shows the key for a single visible segment. */
  showKey?: boolean | "mixed";
}) {
  const capped = capEffortLevels(summary.levels);
  const unknownAmount = basis === "tokens" ? summary.unknownTokens ?? 0 : summary.unknownObservations;
  const amountOf = (level: { tokens: number; observations: number }) => (basis === "tokens" ? level.tokens : level.observations);
  const total = capped.reduce((sum, level) => sum + amountOf(level), 0) + unknownAmount;
  const segments = [
    ...capped.map((level) => ({ effort: level.effort, amount: amountOf(level) })),
    ...(unknownAmount > 0 ? [{ effort: "unknown", amount: unknownAmount }] : []),
  ].filter((segment) => segment.amount > 0);

  // An empty scope, or one whose reconciliation failed, must not render a plausible-looking
  // stack. A positive delta is exactly the case `foldEffort` refused to compute shares for.
  if (total <= 0 || summary.reconciliationDeltaTokens > 0) {
    return (
      <p className="effort-empty">
        {summary.reconciliationDeltaTokens > 0
          ? `Token shares are suppressed: derived tokens exceed the scope total by ${compact(summary.reconciliationDeltaTokens)}.`
          : "No attributable effort activity in this scope."}
      </p>
    );
  }

  const summaryText = segments.map((segment) => `${effortLabel(segment.effort)} ${percent(segment.amount / total)}`).join(", ");
  return (
    <div className="effort-stack-wrap">
      <div className="effort-stack" style={{ height }} role="img" aria-label={`Effort by ${basis}: ${summaryText}`}>
        {segments.map((segment) => (
          <i
            key={segment.effort}
            className="effort-stack-segment"
            style={{ width: `${(segment.amount / total) * 100}%`, background: effortColor(segment.effort) }}
            title={`${effortLabel(segment.effort)} · ${compact(segment.amount)} ${basis} · ${percent(segment.amount / total)}`}
          />
        ))}
      </div>
      {showLegend && (
        <ul className="effort-legend">
          {segments.map((segment) => (
            <li key={segment.effort}>
              <i style={{ background: effortColor(segment.effort) }} aria-hidden="true" />
              <span>{effortLabel(segment.effort)}</span>
              <b>{segment.amount / total < 0.01 ? "<1%" : percent(segment.amount / total)}</b>
            </li>
          ))}
        </ul>
      )}
      {showKey && (
        <p className="effort-stack-key" aria-hidden="true">
          {/* Level order, like the bar: a key sorted by share made each dot a colour-matching task. */}
          {segments.map((segment) => (
              <span key={segment.effort}>
                <i style={{ background: effortColor(segment.effort) }} />
                {effortLabel(segment.effort)}{" "}
                <b>{segment.amount / total < 0.01 ? "<1%" : percent(segment.amount / total)}</b>
              </span>
            ))}
        </p>
      )}
      <p className="effort-stack-summary">{summaryText}</p>
    </div>
  );
}

/** Token coverage is always displayed; observation coverage only when the source supplied a
 * supported observation boundary.
 *
 * `detail` adds the counts behind both percentages. A high observation coverage over a low token
 * coverage — every observation carried an effort, but the observations reach only a fraction of
 * the tokens — otherwise reads as full coverage. */
export function EffortCoverage({
  summary,
  indexing = false,
  detail = false,
}: {
  summary: EffortCoverageFields;
  indexing?: boolean;
  detail?: boolean;
}) {
  const observations = summary.observedObservations + summary.unknownObservations;
  const parts = [
    detail
      ? `${compact(summary.attributedTokens)} of ${compact(summary.eligibleTokens)} tokens have a recorded effort (${percent(summary.tokenCoverage)})`
      : `${percent(summary.tokenCoverage)} of tokens have a recorded effort`,
  ];
  if (summary.observationCoverage !== null) {
    parts.push(
      detail
        ? `${compact(summary.observedObservations)} of ${compact(observations)} recorded observations carried one`
        : `${percent(summary.observationCoverage)} of ${compact(observations)} observations`,
    );
  }
  return (
    <p className="effort-coverage">
      {parts.join(" · ")}
      {indexing ? " · indexing in progress, coverage describes parsed observations only" : ""}
    </p>
  );
}

const stateCopy: Record<string, string> = {
  disabled: "Enable transcript-derived effort indexing in Data, under Sources.",
  error: "Effort indexing reported an error; the last derived result is unchanged.",
  unavailable: "No supported effort metadata was found in this scope.",
};

/** Renders the reason effort is not being shown, or `children` once there is something real to
 * draw. Indexing is not a blank state: partial results render alongside the progress line. */
export function EffortState({
  status,
  summary,
  unavailableMessage,
  children,
}: {
  status: EffortIndexStatus | null;
  /** Only the coverage state is read, so a combo response can supply it without inventing
   * effort-only levels it does not have. */
  summary?: Pick<EffortSummary, "coverageState"> | null;
  /** Replaces the generic no-evidence copy, so a caller can name the filters that emptied it. */
  unavailableMessage?: string;
  children?: React.ReactNode;
}) {
  if (!status) return <p className="effort-empty">Effort information is unavailable right now.</p>;
  if (!status.enabled) return <p className="effort-empty">{stateCopy.disabled}</p>;
  if (status.phase === "error") return <p className="effort-empty">{stateCopy.error}{status.error ? ` (${status.error})` : ""}</p>;
  if (!summary || summary.coverageState === "unavailable") {
    if (status.phase !== "indexing") return <p className="effort-empty">{unavailableMessage ?? stateCopy.unavailable}</p>;
  }
  const usable = summary && summary.coverageState !== "unavailable";
  if (status.phase === "indexing") {
    const progress = status.progress;
    const done = progress && progress.indexedBytes + progress.pendingBytes > 0
      ? Math.round((progress.indexedBytes / (progress.indexedBytes + progress.pendingBytes)) * 100)
      : null;
    // Partial results are shown during a backfill, always paired with progress so the coverage
    // figure is never read as corpus-wide.
    return (
      <>
        {usable ? children : null}
        <p className="effort-empty" aria-live="polite">
          Indexing transcripts{done === null ? "" : ` · ${done}% of known bytes`}
          {progress ? ` · ${progress.pendingSessions} sessions pending` : ""}
        </p>
      </>
    );
  }
  if (status.quality === "stale") {
    return (
      <>
        {children}
        <p className="effort-empty">Showing the last derived result; the index is stale.</p>
      </>
    );
  }
  return <>{children}</>;
}

export function EffortIndexSummary({ status }: { status: EffortIndexStatus }) {
  return (
    <dl className="effort-provenance">
      <div><dt>Status</dt><dd>{status.phase}</dd></div>
      <div><dt>Quality</dt><dd>{status.quality}</dd></div>
      <div><dt>Parser version</dt><dd>{status.parserVersion}</dd></div>
      <div><dt>Indexed at</dt><dd>{status.indexedAt ?? "never"}</dd></div>
      <div><dt>Sessions indexed</dt><dd>{status.progress ? status.progress.indexedSessions : "—"}</dd></div>
      <div><dt>Sessions pending</dt><dd>{status.progress ? status.progress.pendingSessions : "—"}</dd></div>
      <div><dt>Parse errors</dt><dd>{status.parseErrors}</dd></div>
      <div><dt>Context gaps</dt><dd>{status.contextGaps}</dd></div>
      <div><dt>Skipped bytes</dt><dd>{compact(status.skippedBytes)}</dd></div>
    </dl>
  );
}

/** The one effort facet control. Effort-only options and combo options are grouped separately —
 * effort alone is a coarse secondary filter, and a combo is the primary unit — and combos are
 * grouped by family so the list stays usable as models are added.
 *
 * Only observed combos are listed. A synthetic family × effort pairing nobody has recorded must
 * never be offered as something to filter on. */
export function ComboFacetSelect({
  value,
  onChange,
  effortLevels,
  combos,
  disabled = false,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  effortLevels: string[];
  combos: Array<{ family: string; effort: string; kind: ComboKind }>;
  disabled?: boolean;
  id?: string;
}) {
  const interactive = combos.filter((combo) => combo.kind === "interactive");
  const other = combos.filter((combo) => combo.kind !== "interactive");
  const byFamily = (list: typeof combos) => {
    const families = new Map<string, typeof combos>();
    for (const combo of list) families.set(combo.family, [...(families.get(combo.family) ?? []), combo]);
    return [...families.entries()].sort((a, b) => familyLabel(a[0]).localeCompare(familyLabel(b[0])));
  };
  const option = (combo: { family: string; effort: string }) => (
    <option key={encodeComboFacet(combo)} value={encodeComboFacet(combo)}>
      {comboLabel(combo)}
    </option>
  );
  return (
    <select id={id} value={value} disabled={disabled} title={EFFORT_HELP} onChange={(event) => onChange(event.target.value)}>
      <option value="all">All</option>
      {byFamily(interactive).map(([family, list]) => (
        <optgroup key={family} label={familyLabel(family)}>
          {list.map(option)}
        </optgroup>
      ))}
      {other.length > 0 && (
        <optgroup label="Automated, synthetic, and unrecorded">
          {other.map(option)}
        </optgroup>
      )}
      <optgroup label="Effort only (across models)">
        {effortLevels.map((effort) => (
          <option key={effort} value={`value:${effort}`}>{effortLabel(effort)}</option>
        ))}
        <option value="mixed">Mixed effort</option>
        <option value="unknown">Unknown</option>
      </optgroup>
    </select>
  );
}
