import { ArrowUpRight, ChevronLeft, ChevronRight, Lightbulb } from "lucide-react";
import { AgentFollowUp } from "./agent-follow-up";
import { ComboPill } from "../../components/effort";
import { type DecodedSessionEffort } from "../../hooks/use-effort";
import { familyOf } from "../../model-family";
import { readableDate } from "../../time-range";
import { compactTokens, type DataFacets, type Insights, percent, providerColor, providerLabel, sessionHref, shortDate } from "./insights";

export function EfficiencyFindings({
  updating,
  insights,
  facets,
  onChange,
  onOpenSession,
  effortBySession,
  aside,
}: {
  updating: boolean;
  insights: Insights;
  facets: DataFacets;
  onChange: (next: Partial<DataFacets>) => void;
  onOpenSession: (sessionId: string) => void;
  effortBySession: Map<string, DecodedSessionEffort>;
  /** Rendered beside the findings list. Both read the same facets, so they belong to one section
   * rather than two stacked ones. */
  aside?: React.ReactNode;
}) {
  const { rules, groups, groupPage, groupPages, totals } = insights.efficiency;
  const active = rules.find((rule) => rule.id === facets.finding);

  return (
    <section className="data-section">
      <header className="data-section__head">
        <div>
          <span className="overline">SESSION REVIEW</span>
          <h2>Individual sessions</h2>
        </div>
        <p>
          Each rule uses whole sessions, including cache activity. Each group needs five sessions
          with the same provider and model family.
          {" "}Compare <a className="text-link" href="#model-breakdown">models</a> or{" "}
          <a className="text-link" href="#effort-analysis">model × effort</a> before changing defaults.
        </p>
      </header>

      <div className="finding-summary">
        <div className="finding-summary__stat">
          <b>{totals.flaggedSessions}</b>
          <span>{totals.flaggedSessions === 1 ? "session" : "sessions"} to review</span>
          <small>{percent(totals.sessionShare, 1)} of sessions in view · {totals.findings} {totals.findings === 1 ? "finding" : "findings"}</small>
        </div>
      </div>

      <div className="rule-chips" role="group" aria-label="Filter findings by rule">
        <button type="button" className={facets.finding === "all" ? "active" : ""} onClick={() => onChange({ finding: "all", findingPage: 1 })}>
          All findings <b>{totals.findings}</b>
        </button>
        {rules.map((rule) => (
          <button
            type="button"
            key={rule.id}
            className={`${facets.finding === rule.id ? "active" : ""} severity-${rule.severity}`}
            disabled={rule.count === 0 && facets.finding !== rule.id}
            onClick={() => onChange({ finding: rule.id, findingPage: 1 })}
            title={rule.question}
          >
            {rule.label} <b>{rule.count}</b>
          </button>
        ))}
      </div>

      {active && (
        <div className="rule-basis">
          <Lightbulb />
          <div>
            <b>{active.question}</b>
            <p>{active.basis}</p>
          </div>
        </div>
      )}

      {updating && <p className="data-updating" role="status">Updating session findings…</p>}
      <div className={aside ? "findings-split" : undefined}>
        <div className="findings-split__list" aria-busy={updating}>
      {groups.length === 0 ? (
        <p className="data-empty">
          No session matches {active ? "this rule" : "a review rule"}. Try a longer date range or change the session type.
        </p>
      ) : (
        <ol className="finding-list">
          {groups.map((group) => (
            <li key={group.sessionId} className="finding-group">
              <div className="finding__top">
                {(() => {
                  // The dominant combo the digest recorded, falling back to this session's own
                  // dominant model with no effort rather than inventing one.
                  const decoded = effortBySession.get(group.sessionId);
                  const combo = decoded?.dominantCombo ?? { family: familyOf(group.model), effort: "" };
                  const extra = (decoded?.combos.length ?? 1) - 1;
                  return <ComboPill combo={combo} trailing={extra > 0 ? `+${extra}` : undefined} />;
                })()}
                <span className="finding__meta">
                  <i style={{ background: providerColor(group.provider) }} />
                  <span className="finding__where">{providerLabel(group.provider)} · {group.project} ·</span>
                  {group.date ? <time dateTime={group.date}>{shortDate(group.date)}</time>
                    : group.reportingDay ? <time dateTime={group.reportingDay}>{readableDate(group.reportingDay)}</time>
                    : <span>{shortDate(null)}</span>}
                </span>
                <span className="finding-group__totals">
                  {compactTokens.format(group.processed)} tokens
                </span>
                <a
                  className="finding__open"
                  href={sessionHref(group.sessionId)}
                  onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); onOpenSession(group.sessionId); }}
                >
                  Open session <ArrowUpRight />
                </a>
              </div>
              <ol className="finding-group__findings">
                {group.findings.map((finding) => (
                  <li key={`${finding.ruleId}-${finding.headline}`} data-rule={finding.ruleId} className={`finding severity-${finding.severity}`}>
                    <div className="finding__top">
                      <span className="finding__rule">{rules.find((rule) => rule.id === finding.ruleId)?.label ?? finding.ruleId}</span>
                      <p className="finding__headline">{finding.headline}</p>
                    </div>
                    <dl className="finding__metrics">
                      {finding.metrics.map((metric) => (
                        <div key={metric.label}>
                          <dt>{metric.label}</dt>
                          <dd>{metric.value}</dd>
                        </div>
                      ))}
                    </dl>
                    <AgentFollowUp topic={finding.ruleId} provider={group.provider} model={group.model} evidence={{ group, finding }} />
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ol>
      )}

      {groupPages > 1 && (
        <nav className="data-more finding-pagination" aria-label="Flagged session pages">
          <button
            type="button"
            className="secondary-button"
            disabled={groupPage <= 1}
            onClick={() => onChange({ findingPage: groupPage - 1 })}
          >
            <ChevronLeft aria-hidden="true" /> Previous
          </button>
          <small>
            page {groupPage} of {groupPages}{!active && ` · ${totals.flaggedSessions} sessions to review`}
          </small>
          <button
            type="button"
            className="secondary-button"
            disabled={groupPage >= groupPages}
            onClick={() => onChange({ findingPage: groupPage + 1 })}
          >
            Next <ChevronRight aria-hidden="true" />
          </button>
        </nav>
      )}
        </div>
        {aside && <div className="findings-split__aside">{aside}</div>}
      </div>
    </section>
  );
}
