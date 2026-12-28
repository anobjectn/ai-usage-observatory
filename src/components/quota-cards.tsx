import { type CSSProperties, Fragment, useId, useState } from "react";
import { ChevronRight, CircleDollarSign, Clock3, RefreshCw, Sparkles, Zap } from "lucide-react";
import {
  quotaPlanLabel,
  reachClockSummary,
  reachHourBuckets,
  reachTierBuckets,
  reachTierSummary,
  reachWeekBuckets,
  windowReachRecords,
} from "../quota-reaches";
import {
  buildAnthropicCreditView,
  buildCodexCreditView,
  formatCredit,
  type AnthropicCreditView,
  type CodexCreditView,
  type CreditFreshness,
} from "../quota-credits";
import { warpQuotaSummary } from "../warp-quota";
import { type QuotaNotice } from "../quota-notice";
import type { DashboardData, QuotaReach, QuotaProvider } from "../types";
import { ChartTooltipContext } from "./chart-pins";
import {
  remainingLabel,
  formatDuration,
  formatDate,
  formatWarpCredits,
  formatCompactDate,
  resetCopy,
  expiryCopy,
} from "../app/format";
import { quotaCards, resetCountdownParts, type QuotaBucket, type QuotaCard } from "../app/analytics";
import { saveQuotaDetailsOpen, savedQuotaDetailsOpen } from "../app/preferences";

function WarpQuotaDetails({ report }: { report: QuotaProvider | undefined }) {
  const summary = warpQuotaSummary(report);
  const freshness =
    summary.dataAgeMs === null ? "unknown" : `${formatDuration(summary.dataAgeMs)} ago`;
  const hasVoice =
    summary.voiceRequestsUsed !== null ||
    summary.voiceRequestLimit !== null ||
    summary.voiceUnlimited !== null;
  const hasCodebase =
    summary.codebaseIndicesLimit !== null ||
    summary.codebaseIndicesUnlimited !== null ||
    summary.maxFilesPerRepo !== null;
  const hasDetails =
    summary.remainingRequests !== null ||
    summary.dataAgeMs !== null ||
    summary.addonCredits !== null ||
    hasVoice ||
    hasCodebase;

  if (!hasDetails) return null;

  const addonMeta =
    summary.addonCreditNote ??
    (summary.addonCreditUpdatedAt === null
      ? "manually reported"
      : `updated ${formatDate(new Date(summary.addonCreditUpdatedAt).toISOString())}`);
  const voiceParts = [
    summary.voiceRequestsUsed === null
      ? null
      : `${summary.voiceRequestsUsed.toLocaleString()} used`,
    summary.voiceRequestLimit === null
      ? summary.voiceUnlimited === true
        ? "unlimited"
        : null
      : `of ${summary.voiceRequestLimit.toLocaleString()}`,
  ].filter((part): part is string => part !== null);

  return (
    <div className="warp-quota-details" aria-label="Warp quota details">
      <div className="warp-quota-facts">
        {summary.remainingRequests !== null && (
          <div>
            <span>Remaining</span>
            <b>{summary.remainingRequests.toLocaleString()} requests</b>
          </div>
        )}
        <div>
          <span>Freshness</span>
          <b>{freshness}</b>
        </div>
      </div>
      {summary.addonCredits !== null && (
        <div className="warp-quota-credit">
          <div className="warp-quota-detail-head">
            <span>Manual add-on credits</span>
            <b>{formatWarpCredits(summary.addonCredits)}</b>
          </div>
          <small>{addonMeta} · separate from the request pool</small>
        </div>
      )}
      {(hasVoice || hasCodebase) && (
        <div className="warp-quota-features">
          <div className="warp-quota-detail-head">
            <span>Feature limits</span>
            <small>provider reported</small>
          </div>
          <dl>
            {hasVoice && (
              <div>
                <dt>Voice requests</dt>
                <dd>{voiceParts.length ? voiceParts.join(" ") : "not reported"}</dd>
              </div>
            )}
            {summary.codebaseIndicesLimit !== null || summary.codebaseIndicesUnlimited !== null ? (
              <div>
                <dt>Codebase indices</dt>
                <dd>
                  {summary.codebaseIndicesUnlimited === true
                    ? "Unlimited"
                    : summary.codebaseIndicesLimit === null
                      ? "not reported"
                      : `max ${summary.codebaseIndicesLimit.toLocaleString()}`}
                </dd>
              </div>
            ) : null}
            {summary.maxFilesPerRepo !== null && (
              <div>
                <dt>Files per repository</dt>
                <dd>max {summary.maxFilesPerRepo.toLocaleString()}</dd>
              </div>
            )}
          </dl>
          <small>Feature limits are separate from monthly request usage.</small>
        </div>
      )}
    </div>
  );
}

export const CLAUDE_USAGE_URL = "https://claude.ai/new#settings/usage";

const freshnessLabel: Record<CreditFreshness, string> = {
  fresh: "fresh",
  aging: "aging",
  stale: "stale",
};

function importedAgo(capturedAt: number): string {
  const ms = Date.now() - capturedAt;
  if (ms < 60_000) return "just now";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function FableCreditBox({
  fable,
  importedAt,
  importFreshness,
}: {
  fable: NonNullable<AnthropicCreditView["fable"]>;
  importedAt: number | null;
  importFreshness: CreditFreshness | null;
}) {
  return (
    <div className={`fable-credit${fable.expired ? " fable-credit--expired" : ""}`}>
      <div className="fable-credit__head">
        <span>
          <Sparkles /> Fable transition credit
        </span>
        {fable.expired && <i className="fable-credit__badge">expired</i>}
      </div>
      <strong>{formatCredit(fable.remaining, fable.currency)}</strong>
      <div className="fable-credit__meta">
        {fable.grant !== null && (
          <span>of {formatCredit(fable.grant, fable.currency)} granted</span>
        )}
        {fable.expiresOn && (
          <span>
            {fable.expired ? "expired" : "expires"} {fable.expiresOn}
          </span>
        )}
        {fable.campaignId && (
          <span>
            {fable.campaignId}
            {fable.campaignGranted === false ? " · not granted" : ""}
          </span>
        )}
        {importedAt !== null && (
          <span>
            imported {importedAgo(importedAt)}
            {importFreshness && importFreshness !== "fresh"
              ? ` · ${freshnessLabel[importFreshness]}`
              : ""}
          </span>
        )}
      </div>
    </div>
  );
}

function AnthropicCredits({
  view,
  onUpdate,
}: {
  view: AnthropicCreditView;
  onUpdate?: () => void;
}) {
  const { usageCredit, prepaid, fable, importedAt, importFreshness } = view;
  if (!usageCredit && !prepaid && !fable) {
    // Nothing to show, but still offer the import affordance so a first-time
    // user can seed the Claude Web snapshot.
    return onUpdate ? (
      <div className="quota-credits quota-credits--empty">
        <button type="button" className="ghost-button" onClick={onUpdate}>
          <CircleDollarSign /> Add Claude Web credits
        </button>
      </div>
    ) : null;
  }
  return (
    <div className="quota-credits">
      {usageCredit && (
        <div className="credit-line">
          <span className="credit-line__label">
            <Zap /> Usage credit spend
          </span>
          <b>
            {formatCredit(usageCredit.spent, usageCredit.currency)}
            {usageCredit.limit !== null && (
              <span className="credit-line__cap">
                {" / "}
                {formatCredit(usageCredit.limit, usageCredit.currency)}
              </span>
            )}
          </b>
          <small>
            {usageCredit.percent !== null ? `${usageCredit.percent.toFixed(0)}% used · ` : ""}
            {usageCredit.enabled ? "enabled" : "disabled"} · live OAuth
          </small>
        </div>
      )}
      {prepaid && (
        <div className="credit-line">
          <span className="credit-line__label">
            <CircleDollarSign /> Prepaid balance
          </span>
          <b>{formatCredit(prepaid.balance, prepaid.currency)}</b>
          <small>
            imported {importedAgo(prepaid.capturedAt)}
            {prepaid.freshness && prepaid.freshness !== "fresh"
              ? ` · ${freshnessLabel[prepaid.freshness]}`
              : ""}{" "}
            · Claude Web import
          </small>
        </div>
      )}
      {fable && fable.expired && (
        // An expired credit is a record, not headroom, so it stays folded.
        <details className="fable-credit-history">
          <summary>
            <span>
              <ChevronRight aria-hidden="true" />
              <Sparkles aria-hidden="true" /> Fable transition credit
            </span>
            <b>expired</b>
          </summary>
          <FableCreditBox fable={fable} importedAt={importedAt} importFreshness={importFreshness} />
        </details>
      )}
      {fable && !fable.expired && (
        <FableCreditBox fable={fable} importedAt={importedAt} importFreshness={importFreshness} />
      )}
      {onUpdate && (
        <button type="button" className="ghost-button credit-update" onClick={onUpdate}>
          <RefreshCw /> Update Claude Web snapshot
        </button>
      )}
    </div>
  );
}

function CodexCredits({ view }: { view: CodexCreditView }) {
  if (!view) return null;
  return (
    <div className="quota-credits">
      <div className="credit-line">
        <span className="credit-line__label">
          <Sparkles /> Codex credits
        </span>
        <b>{view.unlimited ? "Unlimited" : view.balance === null ? "—" : view.balance.toLocaleString()}</b>
        <small>{view.hasCredits ? "available · OpenAI account balance" : "not currently available · OpenAI account balance"}</small>
      </div>
    </div>
  );
}


/** The reach history as a pattern instead of a list: reaches per trailing week
 * (is this getting more frequent?) and a wall-clock strip (when do walls land?).
 * The raw timestamps stay available behind a disclosure. */
function ReachPattern({
  providerLabel,
  windowLabel,
  reachedAt,
  reaches,
  timeZone,
}: {
  providerLabel: string;
  windowLabel: string;
  reachedAt: number[];
  reaches?: QuotaReach[];
  timeZone: string;
}) {
  const weeks = reachWeekBuckets(reachedAt, timeZone);
  const hours = reachHourBuckets(reachedAt, timeZone);
  const clockSummary = reachClockSummary(hours);
  const weekMax = Math.max(1, ...weeks.map((week) => week.count));
  const hourMax = Math.max(1, ...hours.map((bucket) => bucket.count));
  const reachDetails = windowReachRecords({ reachedAt, reaches });
  const tierBuckets = reachTierBuckets(reachDetails);
  const tierSource = (source: QuotaReach["plan"]["source"], lastReportedAt?: number) =>
    source === "provider"
      ? lastReportedAt
        ? `Last provider report: ${formatCompactDate(new Date(lastReportedAt).toISOString(), { timeZone, separator: ", " })}`
        : "Provider reported"
      : source === "configured"
        ? "Configured plan assignment"
        : "No tier recorded";
  return (
    <div className="reach-pattern">
      <div className="reach-pattern__charts">
        {weeks.length > 0 && (
          <div>
            <span>Last {weeks.length} weeks</span>
            <div className="reach-pattern__weeks" role="img"
              aria-label={`${providerLabel} ${windowLabel} reaches per week: ${weeks.map((week) => `${week.label} ${week.count}`).join(", ")}`}>
              {weeks.map((week) => (
                <div className="reach-pattern__week" key={week.key}
                  title={`Week of ${week.label}: ${week.count === 1 ? "1 reach" : `${week.count} reaches`}`}>
                  {week.count > 0 && <span>{week.count}</span>}
                  <i style={{ "--reach": `${week.count / weekMax * 100}%` } as CSSProperties}
                    data-empty={week.count === 0 ? "" : undefined} />
                </div>
              ))}
            </div>
            <div className="reach-pattern__axis" aria-hidden="true">
              <span>{weeks[0].label}</span><span>This week</span>
            </div>
          </div>
        )}
        <div>
          <span>Time of day · all reaches</span>
          <div className="reach-pattern__hours" role="img"
            aria-label={`${providerLabel} ${windowLabel} reaches by hour of day: ${hours.filter((h) => h.count).map((h) => `${h.hour}:00 · ${h.count}`).join(", ")}`}>
            {hours.map((bucket) => (
              <i key={bucket.hour}
                style={{ "--reach": `${bucket.count / hourMax * 100}%` } as CSSProperties}
                data-empty={bucket.count === 0 ? "" : undefined}
                title={`${bucket.hour}:00 · ${bucket.count === 1 ? "1 reach" : `${bucket.count} reaches`}`} />
            ))}
          </div>
          <div className="reach-pattern__axis" aria-hidden="true">
            <span>00</span><span>06</span><span>12</span><span>18</span><span>24</span>
          </div>
        </div>
      </div>
      {clockSummary && <small className="reach-pattern__clock">{clockSummary}</small>}
      {reachedAt.length > 0 && (
        <details className="reach-pattern__log">
          <summary>
            <ChevronRight aria-hidden="true" /> Reach log <span>({reachedAt.length})</span>
          </summary>
          <div className="reach-pattern__tiers">
            <span>Reaches by account tier</span>
            <div>
              {tierBuckets.map((tier) => (
                <span
                  className={tier.source}
                  key={tier.key}
                  title={tierSource(tier.source)}
                >
                  {tier.label} <b>{tier.count}</b>
                </span>
              ))}
            </div>
            <small>Compare within one tier.</small>
          </div>
          <ol aria-label={`${providerLabel} ${windowLabel} quota reaches`}>
            {reachDetails.map((reach) => (
              <li key={reach.reachedAt}>
                <time dateTime={new Date(reach.reachedAt).toISOString()}>
                  {formatCompactDate(new Date(reach.reachedAt).toISOString(), { timeZone, separator: ", " })}
                </time>
                <span
                  className={`reach-pattern__tier ${reach.plan.source}`}
                  title={tierSource(reach.plan.source, reach.plan.lastReportedAt)}
                >
                  {quotaPlanLabel(reach.plan.label)}
                </span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}

/* The dial fits about six characters inside its ring; the row beside it keeps the full word. */
function dialStateLabel(state: string): string {
  if (state === "unavailable") return "n/a";
  if (state === "suspended") return "paused";
  return state;
}

/* The glance keeps the plan window readable; its info popover spells the window out.
   A window named in several words (Antigravity's model windows) carries a short form of its own,
   since one letter would not tell "Claude and GPT models (5h)" from "Claude and GPT models (weekly)". */
function glanceWindowLabel(bucket: Pick<QuotaBucket, "windowLabel" | "compactLabel">): string {
  if (bucket.compactLabel) return bucket.compactLabel;
  if (bucket.windowLabel === "5-hour") return "5h";
  return bucket.windowLabel.replace(/ bucket$/, "");
}

/* Whole hours past the first hour: the glance answers "how long, roughly"; the popover is exact.
   Returning [value, unit] pairs lets accessible labels join with a space while visual rendering
   styles digits and units separately without re-parsing. */
function glanceCountdownParts(ms: number): Array<[number, string]> {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  if (days > 0) return hours > 0 ? [[days, "d"], [hours, "h"]] : [[days, "d"]];
  return hours > 0 ? [[hours, "h"]] : [[minutes, "m"]];
}

function GlanceCountdown({ ms }: { ms: number }) {
  return (
    <span className="quota-glance__duration">
      {glanceCountdownParts(ms).map(([num, unit]) => (
        <Fragment key={unit}>
          <span className="quota-glance__duration-num">{num}</span>
          <span className="quota-glance__duration-unit">{unit}</span>
        </Fragment>
      ))}
    </span>
  );
}

/* A banked reset escalates as it nears expiry: tinted inside a week, glowing inside three days,
   pulsing red inside the last day. */
type ExpiryStage = "soon" | "near" | "lapsing" | null;
function expiryStage(ms: number): ExpiryStage {
  if (ms <= 86_400_000) return "lapsing";
  if (ms <= 3 * 86_400_000) return "near";
  if (ms <= 7 * 86_400_000) return "soon";
  return null;
}

/** Headroom the glance may present as current; an expired window's old percentage is not. */
export function glanceLeft(bucket: QuotaBucket): number | null {
  if (bucket.usedPercent === null || (bucket.state !== "ok" && bucket.state !== "stale")) return null;
  return Math.max(0, Math.min(100, 100 - bucket.usedPercent));
}

function arcPoint(angle: number) {
  const radians = angle * Math.PI / 180;
  return [80 * Math.sin(radians), -80 * Math.cos(radians)];
}

function arcPath(from: number, to: number) {
  return `M${arcPoint(from)} A80 80 0 ${Math.abs(to - from) > 180 ? 1 : 0} ${to > from ? 1 : 0} ${arcPoint(to)}`;
}

export function primaryWindows(card: QuotaCard) {
  return card.buckets.filter((bucket) =>
    (bucket.historyWindow || card.provider === "warp") && bucket.state !== "suspended",
  );
}

/** The same scale draws each half of the overview and the individual window dials. */
function ArcScale({ left, from, to, steps, color, compact = false }: {
  left: number | null;
  from: number;
  to: number;
  steps: number;
  color: string;
  compact?: boolean;
}) {
  const end = from + (to - from) * (left ?? 0) / 100;
  const [x, y] = arcPoint(end);
  const track = "var(--color-border)";
  return (
    <>
      {Array.from({ length: steps + 1 }, (_, tick) => (
        <line key={tick} y1={-102} y2={tick % 6 ? -89 : -85}
          transform={`rotate(${from + (to - from) * tick / steps})`}
          stroke={left && tick / steps <= left / 100 ? color : track}
          strokeWidth={compact ? 5 : 3.5} strokeLinecap="round" />
      ))}
      <path d={arcPath(from, to)} stroke={track} strokeWidth={compact ? 3 : 2} />
      {left !== null && left > 0 && <path d={arcPath(from, end)} stroke={color} strokeWidth={compact ? 3 : 2} />}
      {left !== null && <circle cx={x} cy={y} r={compact ? 5 : 4} fill={color} />}
    </>
  );
}

export function shortWindowLabel(bucket: QuotaBucket) {
  if (bucket.historyWindow === "fiveHour") return "5h";
  if (bucket.historyWindow === "weekly") return "Wk";
  return bucket.windowLabel.toLowerCase() === "monthly" ? "Mo" : bucket.windowLabel;
}

export function quickHeadroomState(left: number | null) {
  if (left === null) return null;
  if (left > 50) return { tone: "go", label: "Plenty remaining" } as const;
  if (left > 20) return { tone: "coast", label: "Use with care" } as const;
  return { tone: "low", label: "Very low remaining" } as const;
}

/** One window's balance and reset for the overview's compact forms. They show the short parts and
 * keep the full reading in `label`. */
export function quickWindowReading(bucket: QuotaBucket, now: number) {
  const left = glanceLeft(bucket);
  const reset = left !== null && bucket.resetAt !== null
    ? resetCountdownParts(bucket.resetAt, now, false) : null;
  const value = left === null ? "—" : remainingLabel(left);
  return {
    left,
    value,
    status: bucket.state === "unavailable" ? "n/a" : bucket.state,
    countdown: reset?.countdown.split(" ").slice(0, 2).join(""),
    label: [
      bucket.windowLabel,
      left === null ? bucket.state : value + " left",
      reset && `${bucket.resetVerb} in ${reset.countdown} · ${reset.stamp}`,
      !bucket.historyWindow && bucket.detail,
    ].filter(Boolean).join(" · "),
  };
}

/** `mini` is the compact arc drawn at three quarters of its size without shrinking the balances. Two
 * of them fit side by side only without percent signs, and the caller names the windows. */
export function SplitArc({ card, compact = false, mini = false }: { card: QuotaCard; compact?: boolean; mini?: boolean }) {
  const windows = primaryWindows(card);
  const split = windows.length === 2;
  return (
    <svg className="quota-arc" viewBox={compact ? "-110 -110 220 174" : "-135 -115 270 181"} fill="none" aria-hidden="true">
      {windows.map((bucket, i) => {
        const left = glanceLeft(bucket);
        const color = left === 0 ? "var(--color-danger)" :
          split && !i ? "var(--color-text)" : "var(--provider-color)";
        return (
          <g key={bucket.id} data-window={bucket.historyWindow ?? "pool"}>
            <ArcScale left={left} color={color} from={i ? 123 : -123} to={split ? (i ? 4 : -4) : 123}
              compact={compact} steps={compact ? (split ? 18 : 38) : (split ? 36 : 76)} />
            <g textAnchor="middle" transform={`translate(${split ? (i ? 40 : -40) : 0} 0)`}>
              <text fill={compact && left !== null && left <= 20 ? "var(--color-danger)" : left === 0 ? color : "var(--color-text)"}
                y={mini ? (split ? 13 : 19) : undefined} fontSize={mini ? (split ? 35 : 56) : split ? 26 : 42}
                fontWeight={550} letterSpacing="-1">
                {left === null ? "—" : mini ? remainingLabel(left).replace("%", "") : remainingLabel(left)}
              </text>
              {!mini && (
                <text y={compact ? 28 : 23} fontSize={compact ? 21 : 14} fill="var(--color-text-muted)">
                  {compact ? shortWindowLabel(bucket) : bucket.windowLabel}
                </text>
              )}
            </g>
          </g>
        );
      })}
      {split && <path d="M0 -24V24" stroke="var(--color-border)" />}
    </svg>
  );
}

function QuotaWindowDetail({ provider, bucket, timeZone, trackingSince }: {
  provider: string;
  bucket: QuotaBucket;
  timeZone: string;
  trackingSince: string | null;
}) {
  const left = glanceLeft(bucket);
  const remaining = left === null ? dialStateLabel(bucket.state) : remainingLabel(left);
  const color = left === 0 ? "var(--color-danger)" : "var(--quota-color)";
  const count = bucket.reachedCount;
  const hasLog = Boolean(bucket.reachedAt?.length);
  const historyLabel = count === undefined ? "Reaches not tracked" : `${count} recorded ${count === 1 ? "reach" : "reaches"}`;
  const since = count !== undefined && trackingSince ? ` since ${trackingSince}` : "";
  // Most providers repeat the dial's percentage. Keep additional detail such as Warp request totals.
  const detail = bucket.state === "expired" ? `Last reading · ${bucket.detail}` : left === null ? bucket.state :
    bucket.detail === `${remainingLabel(left)} left` ? `${remainingLabel(100 - left)} used` : bucket.detail;
  return (
    <div className={`quota-bucket ${bucket.state}`}
      aria-label={`${provider} ${bucket.windowLabel}: ${left === null ? bucket.state : remaining + " left"}`}>
      <svg className="quota-window-dial" viewBox="-110 -110 220 178" fill="none" textAnchor="middle" aria-hidden="true">
        <ArcScale left={left} color={color} from={-123} to={123} steps={48} compact />
        <text y={5} fill={left === 0 ? color : "var(--color-text)"} fontSize={43} fontWeight={600} letterSpacing="-1">
          {left === null ? "—" : remaining}
        </text>
        <text y={42} fontSize={28} fill="var(--color-text-muted)">{left === null ? remaining : "left"}</text>
      </svg>
      <div className="quota-bucket__copy">
        <div className="quota-bucket__top">
          <b>{bucket.windowLabel}</b>
          <span>{detail}</span>
        </div>
        {bucket.scope && <small className="quota-bucket__scope">{bucket.scope}</small>}
        <small className="quota-bucket__reset">
          <Clock3 aria-hidden="true" />
          {bucket.state === "suspended" ? "Rate limit temporarily suspended" : resetCopy(bucket.resetAt, bucket.resetVerb)}
        </small>
        {bucket.historyWindow && !hasLog && <small>{historyLabel}{since}</small>}
      </div>
      {bucket.historyWindow && hasLog && bucket.reachedAt && (
        <div className="quota-history">
          <div className="quota-history__head">
            <strong>{historyLabel}</strong>
            {since && <span>{since}</span>}
            <ChartTooltipContext
              className="reach-pattern__tier-note"
              infoLabel={`${provider} ${bucket.windowLabel} reach history`}
              description="The expanded log uses the plan recorded when each quota cycle first reached its limit. Compare reach frequency within the same tier."
            />
          </div>
          <ReachPattern providerLabel={provider} windowLabel={bucket.windowLabel}
            reachedAt={bucket.reachedAt} reaches={bucket.reaches} timeZone={timeZone} />
        </div>
      )}
    </div>
  );
}

/** Label/value rows for a glance popover; the popover sizes to its longest row. */
function GlanceTip({
  title,
  aside,
  rows,
  note,
}: {
  title: string;
  aside?: string | null;
  rows: Array<[label: string, value: string] | false | null | undefined>;
  note?: string;
}) {
  return (
    <span className="quota-glance-tip">
      <span className="quota-glance-tip__head">
        <b>{title}</b>
        {aside && <i>{aside}</i>}
      </span>
      <span className="quota-glance-tip__rows">
        {rows.filter((row): row is [string, string] => Boolean(row)).map(([label, value]) => (
          <span key={label}>
            <span>{label}</span>
            <span>{value}</span>
          </span>
        ))}
      </span>
      {note && <small>{note}</small>}
    </span>
  );
}

export function glanceBucketRows(
  card: Pick<QuotaCard, "state" | "stateLabel">,
  bucket: QuotaBucket,
  trackingSince: string | null,
): Array<[label: string, value: string]> {
  const left = glanceLeft(bucket);
  const resetLabel = bucket.resetVerb === "renews" ? "Renews" : "Resets";
  const reachTiers = bucket.historyWindow
    ? reachTierSummary(windowReachRecords({ reachedAt: bucket.reachedAt ?? [], reaches: bucket.reaches }))
    : null;
  const rows: Array<[label: string, value: string] | false | null | undefined> = [
    left === null
      ? ["Status", bucket.detail]
      : ["Left", `${remainingLabel(left)} · ${remainingLabel(100 - left)} used`],
    left !== null && bucket.detail !== `${remainingLabel(left)} left` && ["Used", bucket.detail],
    Boolean(bucket.scope) && ["Limits", bucket.scope!.replace(/^Limits: /, "")],
    bucket.state === "suspended"
      ? ["Status", "Rate limit temporarily suspended"]
      : [resetLabel, resetCopy(bucket.resetAt, bucket.resetVerb).replace(/^(resets|renews) /, "")],
    bucket.historyWindow && [
      "Limit hit",
      bucket.reachedCount === undefined
        ? "not tracked"
        : `${bucket.reachedCount}×${trackingSince ? ` since ${trackingSince}` : ""}`,
    ],
    Boolean(reachTiers) && ["By tier", reachTiers!],
    card.state !== "ok" && ["Reading", card.stateLabel],
  ];
  return rows.filter((row): row is [string, string] => Boolean(row));
}

function GlanceBucket({
  card,
  bucket,
  trackingSince,
}: {
  card: QuotaCard;
  bucket: QuotaBucket;
  trackingSince: string | null;
}) {
  const left = glanceLeft(bucket);
  const untilReset =
    left !== null && bucket.resetAt !== null && bucket.resetAt > Date.now()
      ? bucket.resetAt - Date.now()
      : null;
  const summary = `${bucket.windowLabel}: ${left === null ? bucket.state : `${remainingLabel(left)} left`}${
    untilReset === null
      ? ""
      : `, ${bucket.resetVerb} in ${glanceCountdownParts(untilReset).map(([n, u]) => `${n}${u}`).join(" ")}`
  }`;
  return (
    <span
      role="group"
      aria-label={summary}
      className={`quota-glance__bucket ${bucket.state}${left !== null && left < 20 ? " is-low" : ""}`}
    >
      <b>{glanceWindowLabel(bucket)}</b>
      {left === null ? (
        <small>{dialStateLabel(bucket.state)}</small>
      ) : (
        <>
          <span className="quota-glance__pct">{remainingLabel(left)}</span>
          {untilReset !== null && (
            <small className="quota-glance__reset">
              <Clock3 aria-hidden="true" />
              <GlanceCountdown ms={untilReset} />
            </small>
          )}
        </>
      )}
      <ChartTooltipContext
        className="quota-glance__info"
        infoLabel={`${card.providerLabel} ${bucket.windowLabel} details`}
        description={
          <GlanceTip
            title={`${card.providerLabel} · ${bucket.windowLabel}`}
            aside={card.planLabel}
            rows={glanceBucketRows(card, bucket, trackingSince)}
            note={
              bucket.historyWindow && bucket.reachedCount !== undefined
                ? "Window levels are provider reported; limit hits are counted locally."
                : "Provider reported."
            }
          />
        }
      />
    </span>
  );
}

/** Banked resets restore headroom on demand; the glance lists when each unused one lapses. */
function GlanceResets({ card }: { card: QuotaCard }) {
  const now = Date.now();
  const credits = card.bankedResets
    .map((credit) => ({ ...credit, at: credit.expiresAt ? Date.parse(credit.expiresAt) : NaN }))
    .sort((a, b) => (Number.isFinite(a.at) ? a.at : Infinity) - (Number.isFinite(b.at) ? b.at : Infinity));
  const upcoming = credits.filter((credit) => Number.isFinite(credit.at) && credit.at > now);
  const lapsing = upcoming.some((credit) => expiryStage(credit.at - now) === "lapsing");
  return (
    <div
      className={`quota-glance__provider ${card.provider} quota-glance__resets${lapsing ? " has-lapsing" : ""}`}
    >
      <dt>Resets</dt>
      <dd>
        <span className="quota-glance__bucket">
          <b>{credits.length}</b>
          <small>banked</small>
        </span>
        {upcoming.length > 0 && (
          <span className="quota-glance__bucket quota-glance__expiries">
            <small>{upcoming.length === 1 ? "expires" : "expire"}</small>
            {upcoming.map((credit) => (
              <small
                className={`quota-glance__reset quota-glance__expiry${
                  expiryStage(credit.at - now) ? ` is-${expiryStage(credit.at - now)}` : ""
                }`}
                key={credit.id}
              >
                <Clock3 aria-hidden="true" />
                <GlanceCountdown ms={credit.at - now} />
              </small>
            ))}
            <ChartTooltipContext
              className="quota-glance__info"
              infoLabel={`${card.providerLabel} banked reset expirations`}
              description={
                <GlanceTip
                  title={`${card.providerLabel} · banked resets`}
                  rows={credits.map((credit, index) => [
                    credits.length > 1 ? `${credit.title} ${index + 1}` : credit.title,
                    expiryCopy(credit.expiresAt).text.replace(/^expires /, ""),
                  ])}
                  note="Unused resets lapse at expiry."
                />
              }
            />
          </span>
        )}
      </dd>
    </div>
  );
}

function SubscriptionTier({ card, timeZone }: { card: QuotaCard; timeZone: string }) {
  const { planLabel: label, planReportedAt } = card;
  if (!label) return null;
  return (
    <b
      className="quota-card__plan"
      title={planReportedAt
        ? `Subscription tier last reported by the provider on ${formatCompactDate(new Date(planReportedAt).toISOString(), { timeZone, separator: ", " })}`
        : "Subscription tier reported by the provider"}
    >
      {label}
    </b>
  );
}

export function QuotaDials({
  quotas,
  timeZone,
  onUpdateWebCredits,
}: {
  quotas: DashboardData["quotas"];
  timeZone: string;
  onUpdateWebCredits?: () => void;
}) {
  const cards = quotaCards(quotas);
  const codexCard = cards.find((card) => card.provider === "codex");
  // The glance strip always shows; the full cards (reset clocks, reach history, credits) fold
  // behind one toggle. The choice is saved locally, so a reader who keeps them open is not
  // re-opening them on every visit.
  const [detailsOpen, setDetailsOpen] = useState(savedQuotaDetailsOpen);
  const quotaGridId = useId();
  const anthropicCredits = buildAnthropicCreditView(
    quotas.usage?.providers.find((provider) => provider.provider === "anthropic"),
  );
  const codexCredits = buildCodexCreditView(
    quotas.usage?.providers.find((provider) => provider.provider === "codex"),
  );
  const warpReport = quotas.usage?.providers.find(
    (provider) => provider.provider === "warp",
  );
  const trackingSince = quotas.history?.trackingSince
    ? new Date(quotas.history.trackingSince).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      })
    : null;
  return (
    <section className="quota-panel panel">
      {/* One heading line: the title and the toggle for the full provider cards. */}
      <div className="quota-panel__heading">
        <h2>Quota remaining</h2>
        <button
          type="button"
          className="quota-details-toggle"
          aria-expanded={detailsOpen}
          aria-controls={quotaGridId}
          aria-label="Provider details: reset times, reach history, credits"
          title="Reset times, reach history, credits"
          onClick={() => {
            const next = !detailsOpen;
            setDetailsOpen(next);
            saveQuotaDetailsOpen(next);
          }}
        >
          {detailsOpen ? "Hide details" : "Details"}
          <ChevronRight aria-hidden="true" />
        </button>
      </div>
      <dl className="quota-glance">
        {cards.map((card) => (
          <div className={`quota-glance__provider ${card.provider}`} key={card.provider}>
            <dt>
              {card.providerLabel}
              <SubscriptionTier card={card} timeZone={timeZone} />
              {primaryWindows(card).some((bucket) => bucket.state === "ok" && glanceLeft(bucket) === 0) && (
                <small className="quota-glance__reached">Limit reached</small>
              )}
              {card.state === "stale" && (
                <small className="quota-glance__state">{card.stateLabel}</small>
              )}
            </dt>
            <dd>
              <SplitArc card={card} />
              {card.buckets.map((bucket) => (
                <GlanceBucket card={card} bucket={bucket} trackingSince={trackingSince} key={bucket.id} />
              ))}
            </dd>
          </div>
        ))}
        {codexCard && codexCard.bankedResets.length > 0 && <GlanceResets card={codexCard} />}
      </dl>
      <div
        className={`quota-grid${detailsOpen ? "" : " is-collapsed"}`}
        id={quotaGridId}
      >
        {cards.map((card) => {
          const stateLabel = card.stateLabel;
          return (
            <article
              className={`quota-card ${card.provider} ${card.state}`}
              key={card.provider}
            >
              <div className="quota-card__head">
                <span>
                  {card.providerLabel}
                  <SubscriptionTier card={card} timeZone={timeZone} />
                </span>
                <i>{stateLabel}</i>
              </div>
              {card.notice?.kind === "act" && <QuotaNoticeCallout notice={card.notice} />}
              <div className="quota-buckets">
                {card.buckets.map((bucket) => (
                  <QuotaWindowDetail key={bucket.id} provider={card.providerLabel} bucket={bucket}
                    trackingSince={trackingSince} timeZone={timeZone} />
                ))}
              </div>
              {card.notice?.kind === "wait" && <QuotaNoticeCallout notice={card.notice} />}
              {card.provider === "warp" && <WarpQuotaDetails report={warpReport} />}
              {card.provider === "anthropic" && (
                <AnthropicCredits
                  view={anthropicCredits}
                  onUpdate={onUpdateWebCredits}
                />
              )}
              {card.provider === "codex" && <CodexCredits view={codexCredits} />}
              {card.provider === "codex" && (
                <div className="banked-resets">
                  <div className="reset-summary">
                    <div className="reset-summary__heading">
                      <span>Banked resets</span>
                      <b>{card.bankedResets.length} available</b>
                    </div>
                    {card.bankedResets.map((credit) => {
                      const expiry = expiryCopy(credit.expiresAt);
                      return (
                        <small
                          className={expiry.urgent ? "expiring-soon" : undefined}
                          key={credit.id}
                        >
                          <Sparkles /> {credit.title} · {expiry.text}
                        </small>
                      );
                    })}
                  </div>
                  {/* Used resets are history, not headroom: they stay folded so the card ends
                      on what is still available. */}
                  <details className="reset-summary reset-use">
                    <summary className="reset-summary__heading">
                      <span>
                        <ChevronRight aria-hidden="true" />
                        Resets used
                      </span>
                      <b>
                        {quotas.history?.available
                          ? `${card.usedResetCount} observed`
                          : "Not tracked"}
                      </b>
                    </summary>
                    {card.usedResets.map((reset) => (
                      <small key={reset.id}>
                        <Sparkles /> {reset.title}
                        <time dateTime={new Date(reset.usedAt).toISOString()}>
                          {new Date(reset.usedAt).toLocaleString(undefined, {
                            month: "short",
                            day: "numeric",
                            ...(new Date(reset.usedAt).getFullYear() !== new Date().getFullYear()
                              ? { year: "numeric" as const }
                              : {}),
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </time>
                      </small>
                    ))}
                  </details>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}


/** Turns a provider collection failure into a next step. `compact` drops the
 * raw producer message for the quick-overview modal. */
export function QuotaNoticeCallout({
  notice,
  compact = false,
}: {
  notice: QuotaNotice;
  compact?: boolean;
}) {
  return (
    <details
      className={`quota-notice ${notice.kind}${compact ? " compact" : ""}`}
      open={notice.kind === "act" && !compact ? true : undefined}
    >
      <summary title={compact ? notice.headline : undefined}><span className="quota-notice__mark" aria-hidden="true">
        {notice.kind === "act" ? "!" : "…"}
      </span><b>{notice.kind === "act" ? "Reading needs attention" : "Reading may be out of date"}</b></summary>
      <div>
        <b>{notice.headline}</b>
        <span>{notice.nextStep}</span>
        {!compact && <small>Reported: {notice.raw}</small>}
      </div>
    </details>
  );
}
