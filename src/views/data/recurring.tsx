import { useCallback, useMemo } from "react";
import { quotaResourceApplies } from "../../app/analytics";
import { SessionQuotaContextPanel, SessionVerdictControl } from "../../components/session-detail";
import { quotaContextVersion, useSessionQuotaContexts } from "../../hooks/use-session-quota-contexts";
import type { DashboardData, EfficiencyPattern, PatternReport, Session } from "../../types";
import { compactTokens, percent, sessionHref } from "./insights";
import { PatternExplanation, patternScope, patternTitle } from "./pattern-copy";

type Actions = {
  onOpenSession: (id: string) => void;
  onRated: () => void;
};

function Examples({ input, sessions, collectedAt, onOpenSession, onRated }: Actions & {
  input: NonNullable<EfficiencyPattern["input"]>;
  sessions: Map<string, Session>;
  collectedAt: string;
}) {
  const version = useCallback((id: string) => {
    const session = sessions.get(id);
    return session ? quotaContextVersion(session, collectedAt) : "";
  }, [sessions, collectedAt]);
  const { contexts, request } = useSessionQuotaContexts(version);
  return (
    <div className="pattern-examples">
      {input.examples.map((example, index) => {
        const session = sessions.get(example.id);
        const context = contexts[example.id];
        const resources = context?.resources.filter(r => r.measurable &&
          (r.confidence === "high" || r.confidence === "medium") &&
          quotaResourceApplies(r.id, session?.modelsUsed ?? [], context.provider));
        return (
          <div key={example.id}>
            <strong>{index ? "Typical input" : "High input"}</strong> · <time>{example.day}</time>
            <p>{compactTokens.format(example.input)} input · {compactTokens.format(example.output)} output
              {example.events !== null && <> · {example.events} events</>}</p>
            <div className="pattern-actions">
              <a className="text-link" href={sessionHref(example.id)} onClick={event => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                onOpenSession(example.id);
              }}>Open session</a>
              {session && <SessionVerdictControl sessionId={example.id} verdict={session.annotation.verdict} onChange={onRated} />}
            </div>
            {session && <details onToggle={event => { if (event.currentTarget.open) request([example.id]); }}>
              <summary>Account quota during this session</summary>
              {context === undefined ? <p>Checking quota readings…</p> :
                context && context.coverage.historyReachesSession && resources?.length ?
                  <SessionQuotaContextPanel context={{ ...context, resources }} sessionId={example.id} modelsUsed={session.modelsUsed} /> :
                  <p>No reliable movement recorded for this session.</p>}
            </details>}
          </div>
        );
      })}
    </div>
  );
}

function Coverage({ report }: { report: PatternReport }) {
  const c = report.coverage;
  const rows = [
    ["Included", c.eligible], ["Too few sessions or dates", c.small], ["Multiple model families", c.mixed],
    ["Automated, synthetic or unknown model", c.nonInteractive], ["Missing date, directory or traffic", c.missing],
  ] as const;
  const total = rows.reduce((sum, [, row]) => sum + row.tokens, 0);
  return (
    <details>
      <summary>How we calculated this · {c.eligible.sessions} sessions in {c.groups} groups</summary>
      <p>Each group uses one working directory, provider and model family. Projects may combine
        several directories. We need eight sessions across two reporting dates, usually the dates
        of last activity. Token shares include cache reads, even when hidden.</p>
      <ul>{rows.map(([label, row]) => <li key={label}>{label} · {row.sessions} sessions · {percent(total ? row.tokens / total : null, 1)} of tokens</li>)}</ul>
      <p>{c.pricedGroups} of {c.groups} groups had complete cost breakdowns
        {c.eligible.recordedCost > 0 && <> covering {percent(c.reconciled.recordedCost / c.eligible.recordedCost)} of recorded cost across eligible groups</>}.
        {" "}Missing prices are unknown. A comparison also needs eight fully priced sessions on two dates
        in other projects with this provider and model family.</p>
      <p>High input means at least 50K tokens and twice the group median in three sessions across two dates.
        Examples are nearest the median in each set. Input counts uncached input and any recorded cache
        writes, including rewrites. Tools and system context can contribute.</p>
      <p>A checkpoint suggestion requires at least nine sessions and at least twice as many events at the median with no increase
        in median input per event. The pattern must persist without the largest input session.
        Claude events are assistant responses with usage data. Antigravity counts model calls including
        background work. Neither counts user messages. Event comparisons require a complete, enabled index.</p>
      <p>Cost comparisons need at least nine sessions. Input must account for at most 25% of tokens and at least half of
        estimated cost overall and in at least half of sessions across two dates. The median cost share
        must exceed peers by ten percentage points, including after removing the largest input cost.</p>
    </details>
  );
}

export function RecurringPatterns({ report, data, onOpenSession, onRated, onWiden, target, filtered }: Actions & {
  report: PatternReport;
  data: DashboardData;
  onWiden?: () => void;
  filtered?: boolean;
  target: string | null;
}) {
  const sessions = useMemo(() => new Map(data.sessions.map(s => [s.sessionId, s])), [data.sessions]);
  const { patterns, coverage } = report;
  return (
    <section className="data-section patterns" id="patterns" tabIndex={-1}>
      <header className="data-section__head">
        <div><span className="overline">EFFICIENCY SIGNAL</span><h2>Recurring patterns</h2></div>
        <p>Compare similar tasks before changing your workflow. Check the result and any follow-up
          work as well as token counts. Input includes recorded cache writes and excludes cache reads.</p>
      </header>
      {filtered && <p>These comparisons use your current session type and model × effort filters.</p>}
      {target && !patterns.some(p => p.id === target) && <p role="status">This comparison is no longer in the current results.</p>}
      {!patterns.length && <p className="data-empty">
        {coverage.groups ? "No recurring pattern in this range." : "Too few comparable sessions. Each group needs eight sessions across two dates."}
        {onWiden && <> <button type="button" className="text-link" onClick={onWiden}>View 30 days</button></>}
      </p>}
      {coverage.pricedGroups < coverage.groups && <p>Cost breakdown unavailable for some groups. Input comparisons still work.</p>}
      {patterns.map(pattern => (
        <article className="pattern" key={pattern.id} id={`pattern-${pattern.id}`} tabIndex={-1}>
          <span className="overline">{patternScope(pattern)}</span>
          <h3>{patternTitle(pattern)}</h3>
          <PatternExplanation pattern={pattern} />
          {pattern.cost && <p>
            {pattern.cost.hasWrites ? "Uncached input and recorded cache writes" : "Uncached input"} accounted for a median {percent(pattern.cost.median, 1)} of estimated
            cost across {pattern.sessions} sessions, versus {percent(pattern.cost.baseline, 1)} across {pattern.cost.peers} sessions
            in other projects. Uncached input totaled ${pattern.cost.direct.toFixed(2)}
            {pattern.cost.hasWrites ? <> and recorded cache writes ${pattern.cost.writes.toFixed(2)}</> : " (no cache writes recorded)"}.
            {" "}These are estimated pay-as-you-go amounts. Your bill and quota may differ.
            Less output or fewer cached reads can increase this share.
          </p>}
          {pattern.input && <Examples input={pattern.input} sessions={sessions} collectedAt={data.collectedAt}
            onOpenSession={onOpenSession} onRated={onRated} />}
        </article>
      ))}
      {report.count > patterns.length && <p>Showing {patterns.length} of {report.count} patterns. Narrow the filters to see more.</p>}
      <Coverage report={report} />
    </section>
  );
}
