import { useState } from "react";
import { ArrowUpRight, Gauge } from "lucide-react";
import { compactTokens, type Insights, percent, providerColor, providerLabel, sessionHref, shortDate } from "./insights";

const pageSize = 8;
const reasonText: Record<string, string> = {
  "long-context": "unusual processed token count",
  "cache-heavy": "unusual cache read count",
  "output-heavy": "unusual output count",
};

export function OutlierSessions({ insights, onOpenSession }: { insights: Insights; onOpenSession: (sessionId: string) => void }) {
  const [limit, setLimit] = useState(pageSize);
  const { outliers } = insights;
  const visible = outliers.sessions.slice(0, limit);

  return (
    <section className="data-section">
      <header className="data-section__head">
        <div>
          <span className="overline">OUTLIER SESSIONS</span>
          <h2>Unusual token counts</h2>
        </div>
        <p>
          We compare processed tokens, cache reads and output within each provider, model family
          and cache mode before applying the session type filter. Counts can be unusually high or low.
          We flag absolute modified z-scores above 3.5 on log counts, skipping groups under eight
          sessions and measures with zero median absolute deviation.
        </p>
      </header>

      <div className="outlier-summary">
        <div>
          <Gauge />
          <div>
            <b>{outliers.count}</b>
            <span>outlier sessions</span>
          </div>
        </div>
        <p>
          {percent(outliers.sessionShare, 1)} of sessions in scope carry {percent(outliers.tokenShare, 1)} of
          processed tokens. {outliers.cohortsEvaluated} cohort{outliers.cohortsEvaluated === 1 ? "" : "s"} were large
          enough to test{outliers.cohortsSkipped ? `; ${outliers.cohortsSkipped} were too small` : ""}.
        </p>
      </div>

      {visible.length === 0 ? (
        <p className="data-empty">{outliers.cohortsEvaluated ? "No measured count crossed the outlier threshold." : "Too few comparable sessions to test for outliers."}</p>
      ) : (
        <ul className="outlier-list">
          {visible.map((row) => (
            <li key={row.sessionId}>
              <div className="outlier-list__head">
                <span className="outlier-list__id">
                  <i style={{ background: providerColor(row.provider) }} />
                  {providerLabel(row.provider)} · {row.project}
                </span>
                <span className="outlier-list__when">
                  {row.date ? <time dateTime={row.date}>{shortDate(row.date)}</time> : shortDate(row.date)}
                </span>
                <a
                  href={sessionHref(row.sessionId)}
                  onClick={(event) => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); onOpenSession(row.sessionId); }}
                >
                  Open session <ArrowUpRight />
                </a>
              </div>
              <p className="outlier-list__why">
                {row.timesCohortMedian === null
                  ? "No cohort median to compare against"
                  : row.timesCohortMedian >= 1
                    ? `${row.timesCohortMedian.toFixed(1)}x the ${row.family} median of ${compactTokens.format(row.cohortMedian)}`
                    : `Below the ${row.family} median of ${compactTokens.format(row.cohortMedian)} processed tokens`}
                {" — "}
                {row.reasons.map((reason) => reasonText[reason] ?? reason).join("; ")}.
              </p>
              <dl>
                <div>
                  <dt>Processed</dt>
                  <dd>{compactTokens.format(row.processed)}</dd>
                </div>
                <div>
                  <dt>Output</dt>
                  <dd>{compactTokens.format(row.output)}</dd>
                </div>
                <div>
                  <dt>Cache read</dt>
                  <dd>{compactTokens.format(row.cacheRead)}</dd>
                </div>
                <div>
                  <dt>Cache write</dt>
                  <dd>{row.cacheCreation ? compactTokens.format(row.cacheCreation) : "N/A"}</dd>
                </div>
                <div>
                  <dt>Model</dt>
                  <dd>{row.model}</dd>
                </div>
                <div>
                  <dt>API-equivalent</dt>
                  <dd>{row.cost === null ? "Unpriced" : `$${row.cost.toFixed(2)}`}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>
      )}

      {limit < outliers.sessions.length && (
        <div className="data-more">
          <button type="button" className="secondary-button" onClick={() => setLimit(limit + pageSize * 2)}>
            Show {Math.min(pageSize * 2, outliers.sessions.length - limit)} more
          </button>
        </div>
      )}
    </section>
  );
}
