import { useCallback, useMemo } from "react";
import { quotaResourceApplies } from "../../app/analytics";
import { SessionQuotaContextPanel, SessionVerdictControl } from "../../components/session-detail";
import { quotaContextVersion, useSessionQuotaContexts } from "../../hooks/use-session-quota-contexts";
import type { DashboardData, PatternExample, PatternReport, Session } from "../../types";
import { anchorTarget, compactTokens, percent, sessionHref } from "./insights";
import type { DateRange, MetricRange } from "../../time-range";
import { exampleLabel } from "./investigation";
import { AgentFollowUp } from "./agent-follow-up";
import { CostExplanation, PatternExplanation, PatternScope, patternTitle } from "./pattern-copy";

type Actions = {
  onOpenSession: (id: string) => void;
  onRated: () => void;
};

function SessionLink({ id, onOpenSession, description }: Pick<Actions, "onOpenSession"> & { id: string; description: string }) {
  return (
    <a className="text-link" aria-label={`Open session · ${description}`} href={sessionHref(id)} onClick={event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      onOpenSession(id);
    }}>Open session</a>
  );
}

function Examples({ examples, kind, provider, sessions, collectedAt, onOpenSession, onRated }: Actions & {
  examples: PatternExample[];
  kind: "input" | "cost";
  provider: PatternReport["patterns"][number]["provider"];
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
      {examples.map((example, index) => {
        const label = exampleLabel(kind, index);
        const session = sessions.get(example.id);
        const context = contexts[example.id];
        const resources = context?.resources.filter(r => r.measurable && r.episodes.length > 0 && (r.deltaPercentagePoints !== null || r.deltaUnits !== null) &&
          (r.confidence === "high" || r.confidence === "medium") &&
          quotaResourceApplies(r.id, session?.modelsUsed ?? [], context.provider));
        return (
          <div key={example.id}>
            <strong>{label}</strong> · <time>{example.day}</time>
            <p>{compactTokens.format(example.input)} input · {compactTokens.format(example.output)} output
              {example.share !== undefined && <> · {percent(example.share, 1)} of cost for input</>}
              {example.events !== null && <> · {example.events} {provider === "anthropic"
                ? (example.events === 1 ? "event" : "events")
                : (example.events === 1 ? "call" : "calls")}</>}</p>
            <div className="pattern-actions">
              <SessionLink id={example.id} description={`${label} · ${example.day}`} onOpenSession={onOpenSession} />
              {session && <SessionVerdictControl sessionId={example.id} verdict={session.annotation.verdict} onChange={onRated} />}
            </div>
            {session && <details onToggle={event => { if (event.currentTarget.open) request([example.id]); }}>
              <summary>Account quota during this session</summary>
              {context === undefined ? <p>Checking quota readings…</p> :
                context && (context.confidence === "medium" || context.confidence === "high") && context.coverage.historyReachesSession && resources?.length ?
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
  const groupCount = `${c.groups} ${c.groups === 1 ? "group" : "groups"}`;
  const rows = [
    ["Eligible for a separate comparison", c.eligible],
    ["Too few sessions or dates for a separate comparison", c.small],
    ["Multiple model families", c.mixed],
    ["Automated, synthetic or unknown model", c.nonInteractive], ["Missing date, directory or traffic", c.missing],
  ] as const;
  const total = rows.reduce((sum, [, row]) => sum + row.tokens, 0);
  return (
    <details>
      <summary>How we calculated this · {c.eligible.sessions} sessions in {groupCount}</summary>
      <p>Each group uses one working directory, provider and model family. Projects may combine
        several directories. We need eight sessions across two reporting dates, usually the dates
        of last activity. These dates count each session once, even if it spanned several days.
        Token shares include cache reads, even when hidden. Warp credits and unrecognized providers are outside these groups.</p>
      <ul>{rows.map(([label, row]) => <li key={label}>{label} · {row.sessions} {row.sessions === 1 ? "session" : "sessions"} · {percent(total ? row.tokens / total : null, 1)} of tokens</li>)}</ul>
      <p>{c.pricedGroups} of {groupCount} had complete cost breakdowns
        {c.eligible.recordedCost > 0 && <> covering {percent(c.reconciled.recordedCost / c.eligible.recordedCost)} of recorded cost across eligible groups</>}.
        {" "}For the cost baseline, we pool sessions from other projects
        with the same provider and model family. Even small groups can contribute. We need at least
        eight sessions across two dates and complete pricing for the entire pool.</p>
      <p>We look for high input only when the group median is above zero. At least three sessions
        across two dates must each reach 50K input tokens and twice the group median.
        Input examples are nearest the median input in each set. Input counts uncached input and any recorded cache
        writes, including rewrites. Tools and system context can contribute.</p>
      <p><strong>Checkpoint.</strong> We need nine sessions and a complete, enabled activity index.
        High input must still recur after we remove the session with the most input.
        We compare the high-input sessions with the rest. Each set needs at least three sessions.
        The median event count must be at least twice as high in the high-input set.
        Its median input per event must be the same or lower.</p>
      <p>Claude events are assistant responses with usage data. Antigravity counts model calls, including background work.
        We exclude Codex turn contexts. Counts cannot identify messages, retries or elapsed time.</p>
      <p><strong>Cost.</strong> We need at least nine sessions. Across the group, input must account for at most 25% of tokens
        and at least half of estimated cost. Input must also account for half the cost or more in at least half the sessions.
        These sessions must span at least two dates.
        The median input share of cost must exceed the peer median by at least ten percentage points.
        We check again without the session with the highest input cost. Cost examples are nearest each median share.</p>
    </details>
  );
}

export function RecurringPatterns({ report, data, onOpenSession, onRated, onWiden, target, filtered, range, preset, indexKey }: Actions & {
  report: PatternReport;
  range: DateRange | null;
  preset: MetricRange;
  indexKey: string;
  data: DashboardData;
  onWiden?: () => void;
  filtered?: boolean;
  target: string | null;
}) {
  const sessions = useMemo(() => new Map(data.sessions.map(s => [s.sessionId, s])), [data.sessions]);
  const { patterns, coverage } = report;
  return (
    <section className="data-section patterns" id="patterns" tabIndex={-1} ref={anchorTarget}>
      <header className="data-section__head">
        <div><span className="overline">EFFICIENCY SIGNAL</span><h3>Recurring patterns</h3></div>
        <p>Compare tasks with the same goal. Check the result and any extra work.
          Input includes cache writes and excludes cache reads. Cost includes all token types, even when you hide cache reads.</p>
      </header>
      {filtered && <p>These comparisons use your current session type and model × effort filters.</p>}
      {target && !patterns.some(p => p.id === target) && <p role="status">This comparison is no longer in the current results.</p>}
      {!patterns.length && <p className="data-empty">
        {coverage.groups ? "No recurring pattern in this range." : "Too few comparable sessions. Each group needs eight sessions across two dates."}
        {onWiden && <> <button type="button" className="text-link" onClick={onWiden}>View 30 days</button></>}
      </p>}
      {coverage.pricedGroups < coverage.groups && <p>Cost breakdown unavailable for some groups. Input comparisons still work.</p>}
      {coverage.missingPeerPrices > 0 && <p>Peer costs are missing or inconsistent for {coverage.missingPeerPrices} {coverage.missingPeerPrices === 1 ? "group" : "groups"}. We omit those cost comparisons.</p>}
      {patterns.map(pattern => {
        const examples = pattern.input?.examples ?? pattern.cost?.examples;
        return (
          <article className="pattern" key={pattern.id} id={`pattern-${pattern.id}`} tabIndex={-1}>
            <span className="overline"><PatternScope pattern={pattern} range={range} preset={preset} /></span>
            <h4>{patternTitle(pattern)}</h4>
            <PatternExplanation pattern={pattern} />
            <CostExplanation pattern={pattern} />
            <AgentFollowUp provider={pattern.provider} model={pattern.family} includeCost={Boolean(pattern.cost)} evidence={{ pattern, range }}
              topic={pattern.input?.checkpoint ? "checkpoint" : pattern.input ? "input" : "cost"} />
            {/* Drop settled and pending quota readings even when insights outruns the index poll. */}
            {examples && <Examples key={indexKey} kind={pattern.input ? "input" : "cost"} examples={examples} provider={pattern.provider} sessions={sessions} collectedAt={data.collectedAt}
              onOpenSession={onOpenSession} onRated={onRated} />}
          </article>
        );
      })}
      {report.count > patterns.length && <p>Showing {patterns.length} of {report.count} patterns. Narrow the filters to see more.</p>}
      <Coverage report={report} />
    </section>
  );
}
