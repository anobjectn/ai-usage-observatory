import { Fragment, useLayoutEffect, useId, useMemo, useRef, useState } from "react";
import { useActivityCache } from "./activity-settings";
import { ActivityGraph, type ActivityFocus, type GraphPoint } from "./activity-graph";
import {
  activityTotals, addProviderTokens, addTokens, emptyTokens,
  type ProjectTotal, type ProviderTokens, type TimelineProject, type TokenCounts,
} from "../activity-detail";
import { buildEffortDaySeries } from "../effort-model";
import { dateKeyInTimeZone, hourInTimeZone } from "../reporting-time";
import {
  ComboPill,
  EffortCoverage,
  EffortState,
  effortColor,
  effortLabel,
  familyLabel,
  sharePercent,
} from "./effort";
import { buildComboDaySeries, comboKey, comboSeriesColor, comboSeriesLabel, parseComboKey } from "../combo";
import {
  useEffortAggregate,
  useEffortComboDays,
  useEffortRefreshOnIndexChange,
  useEffortStatus,
  type EffortScopeInput,
} from "../hooks/use-effort";
import { ArrowDownRight, ArrowUpRight, ChevronDown, Orbit, Pin, PinOff } from "lucide-react";
import { DayChart } from "./day-chart";
import { timelineHeadroomSeries, type DailyHeadroom, type HeadroomProvider } from "../quota-headroom";
import { modelSignalSlopes, type SlopeMeasure, type SlopeSort } from "../model-slope";
import type {
  DashboardData,
  EffortComboBucket,
  EffortIndexStatus,
  EffortSummary,
  MetricRow,
  ProjectActivity,
  Session,
} from "../types";
import { dailyQuotaMarkers, hourlyQuotaMarkers, markerProviderNames } from "../quota-markers";
import { Empty, Segmented } from "../views/chrome";
import { agentSelectionParams, selectionProvider, selectAgentRow, type AgentSelection } from "../agent-filter";
import { familyOf } from "../model-family";
import { rangeLength, shiftDateKey, type DateRange } from "../time-range";
import { PinnableChartTooltip, useChartTooltipHold } from "./chart-pins";
import { TooltipMoreDisclosure } from "./tooltip-disclosure";
import { PieGlyph } from "./pie-glyph";
import { chartTooltipDateLabel } from "../chart-pins";
import {
  type Metric,
  palette,
} from "../app/preferences";
import {
  formatMoney,
  tokenCountSuffix,
  formatCompact,
  providerSeries,
  providerKey,
  friendlyProject,
} from "../app/format";
import { type MetricCardAverage, average, modelDistribution, effortAbsenceReason } from "../app/analytics";


/** Maps the global Agent / range / path-tag controls onto an effort scope. Dashboard and
 * Explorer read calendar activity, so both use the timeline basis. */
export function globalEffortScope(
  agent: AgentSelection,
  dateRange: DateRange | null,
  pathTag: string,
) {
  const { providers, modelFamilies } = agentSelectionParams(agent);
  return {
    basis: "timeline" as const,
    fromDate: dateRange?.from,
    toDate: dateRange?.to,
    providers,
    modelFamilies,
    pathTag,
  };
}

export function timeEffortScope(
  dateRange: DateRange | null,
  basis: "timeline" | "sessions" = "timeline",
) {
  return {
    basis,
    fromDate: dateRange?.from,
    toDate: dateRange?.to,
    pathTag: "all",
  } satisfies EffortScopeInput;
}

type MetricCardSplit = {
  label: string;
  value: string;
  share: string;
};

function MetricTrend({
  value,
  unit = "%",
  context = "previous equal span",
  size = "compact",
}: {
  value: number;
  unit?: "%" | "% share";
  context?: string;
  /** `lead` is the headline change of a card, sized to be read before its averages. */
  size?: "compact" | "lead";
}) {
  const direction = value >= 0 ? "up" : "down";
  // Past ten times the prior figure a percentage stops reading as a comparison (a tiny baseline
  // turns into "22081%"), so the change shows as a neutral multiple instead.
  if (unit === "%" && value >= 900) {
    const multiple = value / 100 + 1;
    const label = `${multiple >= 100 ? Math.round(multiple) : multiple.toFixed(multiple >= 20 ? 0 : 1)}×`;
    return (
      <span
        className={`trend-up trend--multiple${size === "lead" ? " trend--lead" : ""}`}
        aria-label={`${label} the ${context}`}
      >
        <ArrowUpRight />
        {label}
      </span>
    );
  }
  // A share moves in percentage points, which read as "pts", not as a percent change.
  const amount =
    unit === "% share"
      ? `${Math.abs(value)} ${Math.abs(value) === 1 ? "pt" : "pts"}`
      : `${Math.abs(value)}%`;
  if (value === 0) {
    return (
      <span
        className={`trend-up trend--multiple${size === "lead" ? " trend--lead" : ""}`}
        aria-label={`No change, ${context}`}
      >
        ±{amount}
      </span>
    );
  }
  return (
    <span
      className={`${direction === "up" ? "trend-up" : "trend-down"}${size === "lead" ? " trend--lead" : ""}`}
      aria-label={`${direction === "up" ? "Up" : "Down"} ${amount}, ${context}`}
    >
      {direction === "up" ? <ArrowUpRight /> : <ArrowDownRight />}
      {amount}
    </span>
  );
}

export function MetricCard({
  eyebrow,
  value,
  detail,
  trend,
  trendUnit = "%",
  baseline,
  split,
  splitNote,
  averages,
  icon: Icon,
}: {
  eyebrow: string;
  value: string;
  detail: string;
  trend?: number;
  trendUnit?: "%" | "% share";
  /** The prior-span figure the change was measured against, in the metric's own units. */
  baseline?: string;
  /** The parts the headline figure is made of, each with its share of the same denominator. */
  split?: MetricCardSplit[];
  /** Names a coverage limit of the split. It is shown in every filter state, because the
   * default filter is the one where the limit bites. */
  splitNote?: string;
  averages?: MetricCardAverage[];
  icon: typeof Orbit;
}) {
  return (
    <article className="metric-card">
      <div className="metric-card__top">
        <span>{eyebrow}</span>
        <Icon size={16} />
      </div>
      <strong aria-live="polite">{value}</strong>
      <div className="metric-detail">
        <span>{detail}</span>
        {trend !== undefined && (
          <MetricTrend value={trend} unit={trendUnit} size="lead" />
        )}
      </div>
      {trend !== undefined && baseline && (
        <p className="metric-baseline">vs {baseline} prior span</p>
      )}
      {split && split.length > 0 && (
        <div className="metric-card__split">
          {split.map((part) => (
            <div className="metric-card__split-row" key={part.label}>
              <span>{part.label}</span>
              <strong>{part.value}</strong>
              <em>{part.share}</em>
            </div>
          ))}
          {splitNote && <small>{splitNote}</small>}
        </div>
      )}
      {averages && (
        <div className="metric-card__averages" aria-label={`${eyebrow} averages`}>
          <div className="metric-card__averages-heading">
            <span>AVERAGES</span>
            <small>active days · vs prior span</small>
          </div>
          <div className="metric-card__average-grid">
            {averages.map((average) => (
              <div className="metric-card__average" key={average.label}>
                <span>{average.label}</span>
                <strong>{average.value}</strong>
                {average.trend === undefined ? (
                  <span
                    className="metric-card__average-trend metric-card__average-trend--empty"
                    aria-label="No previous matching slice"
                  >
                    —
                  </span>
                ) : (
                  <MetricTrend
                    value={average.trend}
                    unit={trendUnit}
                    context="previous matching slice"
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </article>
  );
}

type TokenTableColumn = {
  key: string;
  label: string;
  value: string;
  detail: string;
  trend?: number;
  /** The prior-span figure the change was measured against, in the column's own units. */
  baseline?: string;
  averages: MetricCardAverage[];
};


/** The Total/Output pair reads as one traffic story, so it merges into a single wide card with
 * Total, In, and Out as columns of one table rather than two side-by-side single-metric cards. */
export function TokenTableCard({
  eyebrow,
  icon: Icon,
  columns,
}: {
  eyebrow: string;
  icon: typeof Orbit;
  columns: TokenTableColumn[];
}) {
  const averageRows = columns[0]?.averages ?? [];
  return (
    <article className="metric-card metric-card--wide">
      <div className="metric-card__top">
        <span>{eyebrow}</span>
        <Icon size={16} />
      </div>
      {/* Narrow cards cannot fit three headline figures side by side, so they lead with a stacked
          list and the table below keeps only the averages. */}
      <dl className="metric-token-headlines">
        {columns.map((column) => (
          <div key={column.key}>
            <dt>{column.label}</dt>
            <dd>
              <strong>{column.value}</strong>
              {column.trend !== undefined && <MetricTrend value={column.trend} />}
              <span className="metric-token-headlines__detail">
                {column.detail}
                {column.trend !== undefined && column.baseline &&
                  ` · vs ${column.baseline} prior`}
              </span>
            </dd>
          </div>
        ))}
      </dl>
      <div
        className="metric-token-table-scroll"
        role="region"
        aria-label={`${eyebrow} table`}
        tabIndex={0}
      >
        <table className="metric-token-table">
          {averageRows.length > 0 && (
            <caption className="metric-token-table__caption">
              <span>AVERAGES</span>
              <small>active days · vs prior span</small>
            </caption>
          )}
          <thead>
            <tr>
              <th scope="col" />
              {columns.map((column) => (
                <th scope="col" key={column.key}>
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="metric-token-table__value-row">
              <th scope="row" className="sr-only">
                Value
              </th>
              {columns.map((column) => (
                <td key={column.key}>
                  <strong aria-live="polite">{column.value}</strong>
                  <div className="metric-detail">
                    <span>{column.detail}</span>
                    {column.trend !== undefined && (
                      <MetricTrend value={column.trend} size="lead" />
                    )}
                    {column.trend !== undefined && column.baseline && (
                      <span className="metric-baseline">
                        vs {column.baseline} prior span
                      </span>
                    )}
                  </div>
                </td>
              ))}
            </tr>
            {averageRows.length > 0 && (
              <tr className="metric-token-table__divider">
                <td colSpan={columns.length + 1}>
                  <span>AVERAGES</span>
                  <small>active days · vs prior span</small>
                </td>
              </tr>
            )}
            {averageRows.map((row, index) => (
              <tr key={row.label} className="metric-token-table__average-row">
                <th scope="row">{row.label}</th>
                {columns.map((column) => {
                  const cell = column.averages[index];
                  return (
                    <td key={column.key}>
                      <strong>{cell.value}</strong>
                      {cell.trend === undefined ? (
                        <span
                          className="metric-token-table__empty-trend"
                          aria-label="No previous matching slice"
                        >
                          —
                        </span>
                      ) : (
                        <MetricTrend
                          value={cell.trend}
                          context="previous matching slice"
                        />
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </article>
  );
}

type ChartTooltipPayload = {
  color?: string;
  dataKey?: string;
  name?: string;
  payload?: unknown;
  value?: number;
};

export type ChartTooltipProps = {
  active?: boolean;
  coordinate?: { x?: number };
  label?: string | number;
  payload?: ChartTooltipPayload[];
};


/** Plot left visible below a hover card, in px, so the axis labels stay read. */
const axisClearance = 30;

const maxTooltipHeight = 470;

const minTooltipHeight = 160;

function ChartTooltip({
  active,
  payload,
  label,
  metric,
}: ChartTooltipProps & { metric: Metric }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="chart-tooltip">
      <span>{label}</span>
      {payload.map((item) => (
        <div key={item.dataKey ?? item.name}>
          <i style={{ background: item.color }} />
          {item.name}:{" "}
          <b>
            {metric === "totalCost"
              ? formatMoney(item.value ?? 0)
              : formatCompact(item.value ?? 0)}
          </b>
        </div>
      ))}
    </div>
  );
}

type ModelSignalRow = ReturnType<typeof modelDistribution>[number] & {
  effort: EffortSummary | null;
};

export function ModelSignalTooltip({
  active,
  payload,
  coordinate,
  metric,
  status,
}: {
  active?: boolean;
  payload?: Array<{ payload: ModelSignalRow; color?: string; value?: number }>;
  coordinate?: { x?: number };
  metric: Metric;
  status: EffortIndexStatus | null;
}) {
  const pinSource = useId();
  const liveRow = payload?.[0]?.payload;
  const claimKey =
    active && liveRow
      ? `${liveRow.provider ?? "unknown"}:${liveRow.rawName}:${metric}`
      : null;
  const hold = useChartTooltipHold(
    active && liveRow ? { row: liveRow, coordinate, metric } : null,
    claimKey,
  );
  const tooltipRef = useClampedTooltip(
    Boolean(hold.snapshot),
    hold.snapshot?.coordinate,
  );
  if (!hold.snapshot) return null;
  const { row, metric: snapshotMetric } = hold.snapshot;
  const summary = row.effort;
  const family = familyOf(row.rawName);
  const levels = summary?.levels ?? [];
  // A fold that could only rank by observations leaves every token count at zero. Those levels
  // are still observed values, so they are listed by observation count rather than dropped.
  const attributed = levels.filter((level) => level.tokens > 0);
  const observed =
    attributed.length > 0
      ? attributed
      : levels.filter((level) => level.observations > 0);
  // Unattributed tokens stay in the denominator so the listed shares add up to the model's own
  // token total rather than to the attributed slice alone. A degraded fold reports null here,
  // and then only the attributed side can be shared out.
  const unattributedTokens = summary?.unknownTokens ?? null;
  const breakdownTotal =
    (summary?.attributedTokens ?? 0) + (unattributedTokens ?? 0);
  // Every row of the breakdown is one combo, including the unattributed remainder, which is the
  // same model with no recorded value. Rows rank by size rather than by canonical effort order:
  // the question this tooltip answers is where the model's tokens went. Observation counts break
  // the tie for a fold that could not attribute tokens at all.
  const breakdown = [
    ...observed.map((level) => ({
      effort: level.effort,
      tokens: level.tokens,
      observations: level.observations,
    })),
    ...(summary && unattributedTokens !== null && unattributedTokens > 0
      ? [
          {
            effort: "",
            tokens: unattributedTokens,
            observations: summary.unknownObservations,
          },
        ]
      : []),
  ].sort(
    (a, b) => b.tokens - a.tokens || b.observations - a.observations,
  );
  return (
    <PinnableChartTooltip
      id={`${pinSource}:${row.provider ?? "unknown"}:${row.rawName}:${snapshotMetric}`}
      ariaLabel={`${row.rawName} model details`}
      contextLabel="Model usage"
      contextDescription="Model tokens or estimated API cost, with recorded reasoning effort when available."
      className="model-signal-tooltip"
      forwardedRef={tooltipRef}
      interactionRef={hold.cardRef}
      retained={hold.retained}
      interactive={hold.interactive}
      cardInteractionProps={hold.cardInteractionProps}
      pinInteractionProps={hold.pinInteractionProps}
    >
      <span>{row.rawName}</span>
      <div>
        <i style={{ background: row.color }} aria-hidden="true" />
        Usage:{" "}
        <b>
          {snapshotMetric === "totalCost"
            ? formatMoney(row.value)
            : formatCompact(row.value)}
        </b>
      </div>
      <div className="model-signal-tooltip__effort">
        {/* Every row is the model and its recorded value together, dominant or not: an effort
         * label on its own would invite comparison across families, and a pill for one row and
         * bare text for the rest would read as two different kinds of fact. */}
        {breakdown.map((entry) => (
          <Fragment key={entry.effort || "unknown"}>
            <ComboPill combo={{ family, effort: entry.effort }} />
            <b>
              {entry.tokens > 0
                ? formatCompact(entry.tokens)
                : `${formatCompact(entry.observations)} obs`}
            </b>
            <em>
              {entry.tokens > 0
                ? sharePercent(entry.tokens, breakdownTotal)
                : "—"}
            </em>
          </Fragment>
        ))}
        {breakdown.length === 0 && (
          <>
            <ComboPill combo={{ family, effort: "" }} />
            <b>—</b>
            <em>—</em>
          </>
        )}
        <small>
          {!summary || summary.tokenCoverage === null
            ? "Token coverage unavailable"
            : `${Math.round(summary.tokenCoverage * 100)}% token coverage`}
        </small>
        {observed.length === 0 && (
          <small>{effortAbsenceReason(summary, status)}</small>
        )}
      </div>
    </PinnableChartTooltip>
  );
}

export function useClampedTooltip(active: boolean, coordinate?: { x?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tooltip = ref.current;
    const chart = tooltip?.closest(".recharts-wrapper");
    const wrapper = tooltip?.parentElement;
    if (
      !active ||
      !tooltip ||
      !(chart instanceof HTMLElement) ||
      !wrapper ||
      typeof coordinate?.x !== "number"
    )
      return;

    const place = () => {
      const chartBounds = chart.getBoundingClientRect();
      const edgePadding = 8;
      tooltip.style.setProperty(
        "--tooltip-width",
        `min(calc(410px + 10ch), ${Math.max(0, chartBounds.width - edgePadding * 2)}px)`,
      );
      const wrapperBounds = wrapper.getBoundingClientRect();
      const centeredOffset =
        chartBounds.left +
        (coordinate.x ?? 0) -
        wrapperBounds.left -
        tooltip.offsetWidth / 2;
      tooltip.style.setProperty("--tooltip-x", `${centeredOffset}px`);

      const tooltipBounds = tooltip.getBoundingClientRect();
      const leftBoundary = Math.max(chartBounds.left, 0) + edgePadding;
      const rightBoundary =
        Math.min(chartBounds.right, window.innerWidth) - edgePadding;
      const shift =
        tooltipBounds.left < leftBoundary
          ? leftBoundary - tooltipBounds.left
          : tooltipBounds.right > rightBoundary
            ? rightBoundary - tooltipBounds.right
            : 0;
      tooltip.style.setProperty("--tooltip-x", `${centeredOffset + shift}px`);

      // Keep the card clear of the x-axis so its labels and a sliver of the
      // plot stay readable, even when that lifts the card past the top of the
      // chart the way a pinned copy can sit.
      const baseOffsetY = -6;
      tooltip.style.setProperty("--tooltip-y", `${baseOffsetY}px`);
      // The grid spans the plot area, so its bottom is the axis baseline: a
      // chart can hide its x-axis, and the axis group measures as an empty box.
      const gridBounds = chart
        .querySelector(".recharts-cartesian-grid")
        ?.getBoundingClientRect();
      const axisBounds = chart
        .querySelector(".recharts-xAxis")
        ?.getBoundingClientRect();
      const baselineY =
        gridBounds && gridBounds.height > 0
          ? gridBounds.bottom
          : axisBounds && axisBounds.height > 0
            ? axisBounds.top
            : chartBounds.bottom;
      const bottomBoundary = baselineY - axisClearance;
      // A card that cannot fit between the top of the window and that boundary
      // gives up height rather than the gap, and scrolls what is left over.
      tooltip.style.setProperty(
        "--tooltip-max-height",
        `${Math.max(
          minTooltipHeight,
          Math.min(maxTooltipHeight, bottomBoundary - edgePadding),
        )}px`,
      );
      const placed = tooltip.getBoundingClientRect();
      const offsetY =
        placed.bottom > bottomBoundary
          ? baseOffsetY - (placed.bottom - bottomBoundary)
          : baseOffsetY;
      tooltip.style.setProperty("--tooltip-y", `${offsetY}px`);
    };

    place();
    // Rows the card opens from a "+N more" toggle grow it downward, and that
    // state lives inside the card, so only its own resize reports the change.
    const observer = new ResizeObserver(place);
    observer.observe(tooltip);
    return () => observer.disconnect();
  });
  return ref;
}

type TimelineTooltipRow = {
  tokenTypes?: ProviderTokens;
  period?: string;
  hour?: string;
  label?: string;
  costs?: Partial<Record<(typeof providerSeries)[number]["key"], number>>;
  models?: Partial<
    Record<
      (typeof providerSeries)[number]["key"],
      Array<{
        name: string;
        tokens: number;
        cost: number;
      }>
    >
  >;
  projectGroups?: Record<string, TimelineProject[]>;
  /** Weekly-window headroom observed on this day, when the chart overlays it. */
  headroom?: DailyHeadroom;
  /** Lowest five-hour-window headroom observed on this day, when the chart overlays it. */
  fiveHourHeadroom?: DailyHeadroom;
} & Partial<Record<(typeof providerSeries)[number]["key"], number>>;


/** The heading a timeline row reads under: its date, else the label the chart
 * gave the point. */
function timelineRowLabel(
  row: TimelineTooltipRow | undefined,
  fallback: string,
) {
  if (row?.period) return chartTooltipDateLabel(row.period);
  return row?.label ?? fallback;
}

function tooltipModels(
  row: unknown,
  provider: (typeof providerSeries)[number]["key"],
) {
  return (row as TimelineTooltipRow | undefined)?.models?.[provider] ?? [];
}

type TooltipProject = {
  projectId: string;
  projectName: string;
  tokens: number;
  cost: number;
  providers: ProjectActivity[];
};

function tooltipProjects(row: unknown): TooltipProject[] {
  const projects = new Map<string, TooltipProject>();
  const groups = (row as TimelineTooltipRow | undefined)?.projectGroups ?? {};
  Object.values(groups)
    .flat()
    .forEach((activity) => {
      const project = projects.get(activity.projectId) ?? {
        projectId: activity.projectId,
        projectName: activity.projectName,
        tokens: 0,
        cost: 0,
        providers: [],
      };
      project.tokens += activity.tokens;
      project.cost += activity.cost;
      project.providers.push(activity);
      projects.set(activity.projectId, project);
    });
  return [...projects.values()]
    .map((project) => ({
      ...project,
      providers: project.providers.sort(
        (a, b) =>
          providerSeries.findIndex((provider) => provider.key === a.provider) -
          providerSeries.findIndex((provider) => provider.key === b.provider),
      ),
    }))
    .sort((a, b) => b.tokens - a.tokens);
}


/** The models a tooltip list left out, folded behind a "+N more" toggle that
 * carries their subtotals and opens to the rows themselves. */
export function TooltipModelTail({
  models,
  listClassName,
  className,
}: {
  models: Array<{ name: string; tokens: number; cost: number }>;
  listClassName: string;
  className?: string;
}) {
  if (models.length === 0) return null;
  return (
    <TooltipMoreDisclosure
      className={className}
      label={`+${models.length} more`}
      tokens={formatCompact(
        models.reduce((sum, model) => sum + model.tokens, 0),
      )}
      cost={formatMoney(models.reduce((sum, model) => sum + model.cost, 0))}
    >
      <ul className={listClassName}>
        {models.map((model) => (
          <li key={model.name}>
            <span>{model.name}</span>
            <b>{formatCompact(model.tokens)}</b>
            <b>{formatMoney(model.cost)}</b>
          </li>
        ))}
      </ul>
    </TooltipMoreDisclosure>
  );
}


/** One project row inside the activity tooltip: its totals, then a provider and
 * model breakdown under it. Provider pies measure against the whole point's total, the same
 * denominator as the provider pies above them, so slices compare across the tooltip. */
function TooltipProjectEntry({ project, pointTotal }: { project: TooltipProject; pointTotal: number }) {
  return (
    <li>
      <div className="tooltip-project-row">
        <span>{project.projectName}</span>
        <b>{formatCompact(project.tokens)}</b>
        <b>{formatMoney(project.cost)}</b>
      </div>
      <div className="tooltip-project-providers">
        {project.providers.map((providerActivity) => {
          const provider = providerSeries.find(
            (item) => item.key === providerActivity.provider,
          )!;
          const visibleModels = providerActivity.models.slice(0, 3);
          return (
            <section key={providerActivity.provider}>
              <div className="tooltip-project-provider">
                <PieGlyph
                  share={pointTotal > 0 ? providerActivity.tokens / pointTotal : 0}
                  color={provider.color}
                />
                <span>{provider.label}</span>
                <b>{formatCompact(providerActivity.tokens)}</b>
                <b>{formatMoney(providerActivity.cost)}</b>
              </div>
              {visibleModels.length > 0 && (
                <ul className="tooltip-project-models">
                  {visibleModels.map((model) => (
                    <li key={model.model}>
                      <span>{model.model}</span>
                      <b>{formatCompact(model.tokens)}</b>
                      <b>{formatMoney(model.cost)}</b>
                    </li>
                  ))}
                </ul>
              )}
              <TooltipModelTail
                models={providerActivity.models
                  .slice(visibleModels.length)
                  .map((model) => ({ ...model, name: model.model }))}
                listClassName="tooltip-project-models"
                className="tooltip-model-more project"
              />
            </section>
          );
        })}
      </div>
    </li>
  );
}


function timelineProviderEntries(
  row: TimelineTooltipRow | undefined,
  keys: Array<(typeof providerSeries)[number]["key"]>,
) {
  return providerSeries
    .filter((provider) => keys.includes(provider.key))
    .map((provider) => ({
      ...provider,
      tokens: row?.[provider.key] ?? 0,
      cost: row?.costs?.[provider.key] ?? 0,
    }))
    .filter((entry) => entry.tokens > 0 || entry.cost > 0);
}

/** The providers with quota history, in the order charts and tooltips list them. */
const quotaProviderOrder: HeadroomProvider[] = ["anthropic", "codex", "antigravity"];
function TooltipHeadroom({ label, values }: { label: string; values: DailyHeadroom | undefined }) {
  const shown = quotaProviderOrder.filter((provider) => values?.[provider] != null);
  if (!values || shown.length === 0) return null;
  return (
    <p className="tooltip-headroom">
      {label}
      {shown.map((provider) => (
        <b key={provider}> · {markerProviderNames[provider]} {Math.round(values[provider]!)}%</b>
      ))}
    </p>
  );
}

/** Point detail stays in the document, below the graph and its project table. */
function ActivityDayCard({ row, seriesKeys }: {
  row: TimelineTooltipRow;
  seriesKeys: Array<(typeof providerSeries)[number]["key"]>;
}) {
  const providers = timelineProviderEntries(row, seriesKeys);
  const providerTotal = providers.reduce((sum, provider) => sum + provider.tokens, 0);
  const projects = tooltipProjects(row);
  const visibleProjects = projects.slice(0, 4);
  const projectTotal = projects.reduce(
    (sum, project) => sum + project.tokens,
    0,
  );
  const projectCost = projects.reduce((sum, project) => sum + project.cost, 0);
  return (
    <>
      <div className="tooltip-columns">
        <span>{timelineRowLabel(row, "")}</span>
        <small>Tokens</small>
        <small>API $</small>
      </div>
      <div className="tooltip-columns">
        <strong>All providers</strong>
        <b>{formatCompact(providerTotal)}</b>
        <b>{formatMoney(providers.reduce((sum, p) => sum + p.cost, 0))}</b>
      </div>
      <TooltipHeadroom label="Weekly headroom at day's end" values={row?.headroom} />
      <TooltipHeadroom label="Lowest 5-hour headroom" values={row?.fiveHourHeadroom} />
      {providers.map((provider) => {
        const models = tooltipModels(row, provider.key);
        const visibleModels = models.slice(0, 3);
        return (
          <section className="tooltip-provider" key={provider.key}>
            <div className="tooltip-provider__head">
              <PieGlyph
                share={providerTotal > 0 ? provider.tokens / providerTotal : 0}
                color={provider.color}
              />
              <strong>{provider.label}</strong>
              <b>{formatCompact(provider.tokens)}</b>
              <b>{formatMoney(provider.cost)}</b>
            </div>
            {visibleModels.length > 0 && (
              <ul className="tooltip-provider-models">
                {visibleModels.map((model) => (
                  <li key={model.name}>
                    <span>{model.name}</span>
                    <b>{formatCompact(model.tokens)}</b>
                    <b>{formatMoney(model.cost)}</b>
                  </li>
                ))}
              </ul>
            )}
            <TooltipModelTail
              models={models.slice(visibleModels.length)}
              listClassName="tooltip-provider-models"
              className="tooltip-model-more"
            />
          </section>
        );
      })}
      {providers.length === 0 && (
        <p className="tooltip-empty-day">No recorded activity.</p>
      )}
      {visibleProjects.length > 0 && (
        <section className="tooltip-projects">
          <div className="tooltip-projects__head">
            <strong>Projects</strong>
            <b>{formatCompact(projectTotal)}</b>
            <b>{formatMoney(projectCost)}</b>
          </div>
          <ol className="tooltip-project-list">
            {visibleProjects.map((project) => (
              <TooltipProjectEntry key={project.projectId} project={project} pointTotal={projectTotal} />
            ))}
          </ol>
          {projects.length > visibleProjects.length && (
            <TooltipMoreDisclosure
              className="tooltip-project-more"
              label={`+${projects.length - visibleProjects.length} more projects`}
              tokens={formatCompact(
                projects
                  .slice(visibleProjects.length)
                  .reduce((sum, project) => sum + project.tokens, 0),
              )}
              cost={formatMoney(
                projects
                  .slice(visibleProjects.length)
                  .reduce((sum, project) => sum + project.cost, 0),
              )}
            >
              <ol className="tooltip-project-list">
                {projects.slice(visibleProjects.length).map((project) => (
                  <TooltipProjectEntry
                    key={project.projectId}
                    project={project}
                    pointTotal={projectTotal}
                  />
                ))}
              </ol>
            </TooltipMoreDisclosure>
          )}
        </section>
      )}
    </>
  );
}

/** Rank-based slope (bump) chart connecting each model's standing across
 * tokens, cost, and output. The three columns share one scale — rank within the
 * shown set — so a line that dives or climbs is the story: a model that is
 * heavy in tokens but cheap, or expensive relative to what it handed back.
 * Headings sort: the clicked measure becomes the leftmost column and picks the
 * shown set, the previous primary slides to the middle as the tie-break, and
 * re-clicking the primary flips the rank axis. Endpoint labels carry the
 * values; middle standings surface on hover. */
export function ModelSignalSlope({
  models,
  sort,
  onSort,
}: {
  models: Array<{
    rawName: string;
    name: string;
    tokens: number;
    cost: number;
    output: number;
    color: string;
  }>;
  sort: SlopeSort;
  onSort: (measure: SlopeMeasure) => void;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  // The same model name can appear once per agent, so identity is positional.
  const slopes = modelSignalSlopes(models, 8, sort.order).map((model, index) => ({
    ...model,
    slopeKey: `${model.rawName}:${index}`,
  }));
  if (slopes.length === 0) return null;
  const rowHeight = 34;
  const topPad = 30;
  const height = topPad + slopes.length * rowHeight + 6;
  const columnX = [24, 55, 86];
  const columns = sort.order.map((measure, index) => ({
    measure,
    label: SLOPE_MEASURE_LABELS[measure],
    x: columnX[index],
    role: index === 0 ? "primary" : index === 1 ? "secondary" : undefined,
  }));
  const [primary, secondary, last] = columns;
  // Ascending flips the whole rank axis so the lines keep their shape, mirrored.
  const rankY = (rank: number) =>
    topPad +
    ((sort.direction === "asc" ? slopes.length + 1 - rank : rank) - 0.5) * rowHeight;
  const valueLabel = (model: (typeof slopes)[number], measure: SlopeMeasure) =>
    measure === "cost" ? formatMoney(model.cost) : formatCompact(measure === "tokens" ? model.tokens : model.output);
  const summary = slopes
    .map(
      (model) =>
        `${model.name}: tokens rank ${model.ranks.tokens} (${formatCompact(model.tokens)}), cost rank ${model.ranks.cost} (${formatMoney(model.cost)}), output rank ${model.ranks.output} (${formatCompact(model.output)})`,
    )
    .join("; ");
  const dimmed = (slopeKey: string) => hovered !== null && hovered !== slopeKey;
  return (
    <div className="slope-chart__frame">
      {columns.map((column) => (
        <button
          key={column.measure}
          type="button"
          className="slope-chart__sort"
          data-role={column.role}
          style={{ left: `${column.x}%` }}
          aria-pressed={column.role === "primary"}
          aria-label={
            column.role === "primary"
              ? `Sorted by ${column.label}, ${sort.direction === "desc" ? "highest first" : "lowest first"}. Flip direction`
              : `Sort by ${column.label}${column.role === "secondary" ? " (current tie-break)" : ""}`
          }
          title={
            column.role === "primary"
              ? "Primary sort · click to flip"
              : column.role === "secondary"
                ? "Secondary sort · breaks ties in the primary"
                : "Click to sort by this column"
          }
          onClick={() => onSort(column.measure)}
        >
          {column.label}
          <span aria-hidden="true">
            {column.role === "primary"
              ? sort.direction === "desc"
                ? "↓"
                : "↑"
              : column.role === "secondary"
                ? "2"
                : "↕"}
          </span>
        </button>
      ))}
      <div
        className="slope-chart"
        style={{ height }}
        role="img"
        aria-label={`Model standing across ${columns.map((column) => column.label).join(", ")}, sorted by ${primary.label}. ${summary}`}
        onMouseLeave={() => setHovered(null)}
      >
        <svg
          viewBox={`0 0 100 ${height}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {slopes.map((model) => (
            <polyline
              key={model.slopeKey}
              points={columns
                .map((column) => `${column.x},${rankY(model.ranks[column.measure])}`)
                .join(" ")}
              fill="none"
              stroke={model.color}
              strokeWidth={hovered === model.slopeKey ? 3 : 2}
              strokeOpacity={dimmed(model.slopeKey) ? 0.18 : 0.9}
              vectorEffect="non-scaling-stroke"
              strokeLinecap="round"
            />
          ))}
        </svg>
        {slopes.map((model) => (
          <Fragment key={model.slopeKey}>
            {columns.map((column) => (
              <i
                key={column.measure}
                className="slope-chart__dot"
                data-dim={dimmed(model.slopeKey) ? "" : undefined}
                style={{
                  left: `${column.x}%`,
                  top: rankY(model.ranks[column.measure]),
                  background: model.color,
                }}
                title={`${model.name} · ${column.label.toLowerCase()} ${valueLabel(model, column.measure)} · ${Math.round(model.shares[column.measure])}% of shown`}
                onMouseEnter={() => setHovered(model.slopeKey)}
              />
            ))}
            <button
              type="button"
              className="slope-chart__name"
              data-dim={dimmed(model.slopeKey) ? "" : undefined}
              style={{ top: rankY(model.ranks[primary.measure]) }}
              onMouseEnter={() => setHovered(model.slopeKey)}
              onFocus={() => setHovered(model.slopeKey)}
              onBlur={() => setHovered(null)}
              aria-label={`Highlight ${model.name}`}
            >
              <span>{model.name}</span>
              <b>{valueLabel(model, primary.measure)}</b>
            </button>
            <span
              className="slope-chart__end"
              data-dim={dimmed(model.slopeKey) ? "" : undefined}
              style={{ top: rankY(model.ranks[last.measure]) }}
            >
              {valueLabel(model, last.measure)}
            </span>
            {hovered === model.slopeKey && (
              <span
                className="slope-chart__mid"
                style={{ left: `${secondary.x}%`, top: rankY(model.ranks[secondary.measure]) }}
              >
                {valueLabel(model, secondary.measure)}
              </span>
            )}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

export const SLOPE_MEASURE_LABELS: Record<SlopeMeasure, string> = {
  tokens: "TOKENS",
  cost: "API $",
  output: "OUTPUT",
};


/** The avatar letter follows the model family, not a guess from "gpt or not":
 * grok is xAI's, and Warp's pseudo-models are neither Claude nor GPT. */
export function modelAvatarLetter(model: string) {
  const normalized = model.toLowerCase();
  if (normalized.startsWith("gpt")) return "G";
  if (normalized.includes("claude") || /^(opus|sonnet|haiku|fable)/.test(normalized)) return "C";
  if (normalized.startsWith("grok")) return "X";
  return (normalized.charAt(0) || "?").toUpperCase();
}

export function modelSignalColor(baseColor: string, dominant: string | null) {
  if (dominant === "low")
    return `color-mix(in oklch, ${baseColor} 82%, white)`;
  if (dominant === "high")
    return `color-mix(in oklch, ${baseColor} 82%, black)`;
  if (dominant === "xhigh")
    return `color-mix(in oklch, ${baseColor} 66%, black)`;
  return baseColor;
}

const tokenFields: Array<{ key: keyof TokenCounts; label: string; color: string }> = [
  { key: "inputTokens", label: "Input", color: palette[1] },
  { key: "outputTokens", label: "Output", color: palette[3] },
  { key: "cacheReadTokens", label: "Cache read", color: palette[0] },
  { key: "cacheCreationTokens", label: "Cache write", color: palette[2] },
];

function useTokenFields() {
  return useActivityCache() ? tokenFields : tokenFields.slice(0, 2);
}

function ActivityTokenTypes({ types, total, warp = 0 }: {
  types: TokenCounts;
  total: number;
  warp?: number;
}) {
  const items = [
    ...useTokenFields().map(({ label, key, color }) => ({ label, color, value: types[key] })),
    ...(warp ? [{ label: "Warp · unsplit", value: warp, color: "var(--activity-warp)" }] : []),
  ];
  return (
    <dl className="activity-token-types" aria-label="Tokens by type">
      {items.map(({ label, value, color }) => (
        <div key={label}>
          <dt><i style={{ background: color }} />{label}</dt>
          <dd>{value.toLocaleString()} <small>{sharePercent(value, total)}</small></dd>
        </div>
      ))}
    </dl>
  );
}

function ProjectTokenRows({ project, providers }: {
  project: ProjectTotal;
  providers: readonly (typeof providerSeries)[number][];
}) {
  const fields = useTokenFields();
  const active = providers.filter(({ key }) => project.counts[key]);
  const available = active.some(({ key }) => project.byProvider[key]);
  const rows = available ? fields.map(({ key, label, color }) => ({
    label, color, values: providers.map((provider) => project.byProvider[provider.key]?.[key]),
  })) : [];
  const missing = providers.map(({ key }) => {
    const types = project.byProvider[key];
    const typed = types ? fields.reduce((sum, field) => sum + types[field.key], 0) : 0;
    const remainder = (project.counts[key] ?? 0) - typed;
    return remainder > 0 ? remainder : undefined;
  });
  if (missing.some(Boolean)) {
    const warpOnly = missing.every((value, i) => !value || providers[i].key === "warp");
    rows.push({
      label: warpOnly ? "Warp · unsplit" : "Unclassified",
      color: warpOnly ? "var(--activity-warp)" : "var(--color-text-muted)",
      values: missing,
    });
  }
  return rows.map(({ label, color, values }) => {
    const sum = values.reduce<number>((n, value) => n + (value ?? 0), 0);
    return (
      <tr key={label} className="activity-project-type" data-single={active.length === 1}>
        <th scope="row">
          <i style={{ background: color }} />{label} <small>{sharePercent(sum, project.total)}</small>
        </th>
        <td>{sum.toLocaleString()}</td>
        {providers.map((provider, i) => (
          <td key={provider.key} data-provider={provider.label} data-empty={values[i] == null}>
            {values[i]?.toLocaleString() ?? "—"}
          </td>
        ))}
      </tr>
    );
  });
}

function ActivityDetail({
  rows, providers, focus, setFocus, pinned,
}: {
  pinned: boolean;
  rows: TimelineTooltipRow[];
  providers: readonly (typeof providerSeries)[number][];
  focus: ActivityFocus;
  setFocus: (focus: ActivityFocus) => void;
}) {
  const showCache = useActivityCache();
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(() => new Set());
  const hourly = rows[0]?.hour !== undefined;
  const spansYears = rows[0]?.period?.slice(0, 4) !== rows.at(-1)?.period?.slice(0, 4);
  const selected = rows.find((row) => (row.period ?? row.hour) === focus?.point);
  const range = hourly ? "All hours" : "All days";
  const totals = activityTotals(selected ? [selected] : rows, providers.map(({ key }) => key));
  const rankedProviders = providers
    .map(({ key, label }) => ({ key, label, tokens: totals.counts[key] ?? 0 }))
    .sort((a, b) => b.tokens - a.tokens);
  const attributed = totals.projects.reduce((sum, project) => sum + project.total, 0);
  const label = selected ? timelineRowLabel(selected, range) : range;
  return (
    <section className="activity-detail" aria-label={`Token breakdown · ${label}`}>
      <header>
        <label className="activity-scope">
          {pinned && <span><Pin aria-hidden="true" />Pinned</span>}
          <select aria-label={hourly ? "Activity hour" : "Activity day"}
            value={selected ? focus?.point : ""}
            onChange={({ target }) => setFocus(target.value ? { point: target.value } : null)}>
            <option value="">{range}</option>
            {rows.map((row) => (
              <option key={row.period ?? row.hour} value={row.period ?? row.hour}>
                {timelineRowLabel(row, "")}{spansYears && ` ${row.period?.slice(0, 4)}`}
              </option>
            ))}
          </select>
        </label>
        <div className="activity-total" aria-live="polite">
          <strong>{totals.total.toLocaleString()} tokens</strong>
          <span>{tokenCountSuffix(totals.total)}</span>
        </div>
        {!showCache && <small>Cache excluded</small>}
        {pinned && <button type="button" onClick={() => setFocus(null)}>
          <PinOff aria-hidden="true" />Show {range.toLowerCase()}
        </button>}
      </header>
      <ActivityTokenTypes types={totals.types} total={totals.total} warp={totals.counts.warp} />
      <div className="activity-breakdowns">
        <section className="activity-providers">
          <h3>By provider <span>All projects</span></h3>
          <ol aria-label={`Tokens by provider across all projects · ${label}`}>
            {rankedProviders.map(({ key, label, tokens }) => {
              const types = totals.byProvider[key];
              const expandable = types && tokens > 0;
              const row = (
                <>
                  <span>{expandable && <ChevronDown aria-hidden="true" />}{label}</span>
                  <b>{tokens.toLocaleString()}</b>
                  <small>{sharePercent(tokens, totals.total)}</small>
                  <div className="activity-provider-share" aria-hidden="true">
                    <i style={{
                      background: `var(--activity-${key})`,
                      width: totals.total ? `${100 * tokens / totals.total}%` : "0%",
                    }} />
                  </div>
                </>
              );
              return (
                <li key={key}>
                  {expandable ? (
                    <details>
                      <summary className="activity-provider-row">{row}</summary>
                      <ActivityTokenTypes types={types} total={tokens} />
                    </details>
                  ) : <div className="activity-provider-row">{row}</div>}
                </li>
              );
            })}
          </ol>
        </section>
        <section className="activity-projects">
          <h3>By project <span>{totals.projects.length} {totals.projects.length === 1 ? "project" : "projects"}</span></h3>
          {totals.projects.length ? (
            <div className="activity-detail__scroll" key={focus?.point ?? "all"}>
              <table aria-label={`Tokens by project and provider · ${label}`}>
                <thead>
                  <tr>
                    <th scope="col">Project</th>
                    <th scope="col">Total tokens</th>
                    {providers.map((p) => <th key={p.key} scope="col"><i style={{ background: `var(--activity-${p.key})` }} />{p.label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {totals.projects.map((project) => {
                    const expanded = expandedProjects.has(project.id);
                    const name = project.name || friendlyProject(project.id);
                    return (
                      <Fragment key={project.id}>
                        <tr className="activity-project-row" data-expanded={expanded}>
                          <th scope="row" title={project.id}>
                            <button type="button" aria-expanded={expanded}
                              aria-label={`Token breakdown for ${name}`}
                              onClick={() => setExpandedProjects((previous) => {
                                const next = new Set(previous);
                                if (expanded) next.delete(project.id);
                                else next.add(project.id);
                                return next;
                              })}>
                              <ChevronDown aria-hidden="true" /><span>{name}</span>
                            </button>
                          </th>
                          <td>{project.total.toLocaleString()}</td>
                          {providers.map(({ key, label }) => <td key={key} data-provider={label}>{project.counts[key]?.toLocaleString() ?? "—"}</td>)}
                        </tr>
                        {expanded && <ProjectTokenRows project={project} providers={providers} />}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : <p className="caption">No project activity recorded for this period.</p>}
          {attributed !== totals.total && (
            <p className="caption">
              Projects account for {attributed.toLocaleString()} tokens{tokenCountSuffix(attributed)}.{" "}
              {hourly ? "Sessions without a project still count toward the total."
                : "Projects count each session on its last active day. Sessions that span days or lack a project can make totals differ."}
            </p>
          )}
        </section>
      </div>
      {selected && (
        <details className="activity-models">
          <summary>Models and API costs by provider and project</summary>
          <div className="activity-models__body">
            <ActivityDayCard row={selected} seriesKeys={providers.map((p) => p.key)} />
          </div>
        </details>
      )}
    </section>
  );
}

function activityDates(
  periods: string[], dateRange: DateRange | null | undefined, timeZone: string, quotaHistory: DashboardData["quotas"]["history"],
) {
  // Include quiet days at either end too. A URL can span millennia, so for
  // unusually wide ranges only pad between recorded activity and quota dates.
  let from = dateRange?.from ?? periods[0];
  let to = dateRange?.to ?? periods.at(-1);
  const today = dateKeyInTimeZone(new Date(), timeZone);
  if (to && today && to > today && dateRange) to = today;
  const maxPaddedDays = 3660;
  if (from && to && rangeLength({ from, to }) > maxPaddedDays) {
    const observed = [
      ...(quotaHistory?.series ?? []).map((point) => point.capturedAt),
      ...(quotaHistory?.windows ?? []).flatMap((window) => window.reachedAt),
      ...(quotaHistory?.codexBankedResets.used ?? []).map((reset) => reset.usedAt),
    ].map((time) => dateKeyInTimeZone(new Date(time), timeZone));
    const start = from;
    const end = to;
    const bounds = [...new Set([...periods, ...observed])].filter((day): day is string =>
      !!day && day >= start && day <= end).sort();
    from = bounds[0];
    to = bounds.at(-1);
    if (from && to && rangeLength({ from, to }) > maxPaddedDays) return bounds;
  }
  const dates: string[] = [];
  for (let day = from; day && to && day <= to; day = shiftDateKey(day, 1)) {
    dates.push(day);
    if (day === to) break;
  }
  return dates;
}

export function ProviderTimeline({
  rows,
  dateRange,
  agent,
  projectActivity,
  activeProvider,
  quotaHistory,
  timeZone,
  emptyText,
  headroomOverlay = false,
}: {
  rows: MetricRow[];
  dateRange?: DateRange | null;
  agent?: AgentSelection;
  projectActivity: TimelineProject[];
  activeProvider: (typeof providerSeries)[number]["key"] | null;
  quotaHistory: DashboardData["quotas"]["history"];
  timeZone: string;
  emptyText: string;
  /** Include the observed weekly close and lowest five-hour balance. */
  headroomOverlay?: boolean;
}) {
  const projectsByDay = new Map<string, Record<string, TimelineProject[]>>();
  projectActivity.forEach((project) => {
    // The selection has already been applied, including families run by more than one agent.
    const day = projectsByDay.get(project.date) ?? {};
    day[project.provider] = [...(day[project.provider] ?? []), project];
    projectsByDay.set(project.date, day);
  });
  // Keep an empty day on the time axis so a quiet day cannot compress the
  // distance between spikes or remove an observed quota event.
  const series = new Map(rows.map((row) => [row.period, row]));
  const dates = activityDates([...series.keys()], dateRange, timeZone, quotaHistory);
  const data = dates.map((period) => {
    const row = series.get(period);
    const values = { anthropic: 0, codex: 0, warp: 0, antigravity: 0 };
    const costs = { anthropic: 0, codex: 0, warp: 0, antigravity: 0 };
    const modelMaps = {
      anthropic: new Map<string, { tokens: number; cost: number }>(),
      codex: new Map<string, { tokens: number; cost: number }>(),
      warp: new Map<string, { tokens: number; cost: number }>(),
      antigravity: new Map<string, { tokens: number; cost: number }>(),
    };
    const tokenTypes: ProviderTokens = {};
    const sources = row?.agents?.length ? row.agents : row ? [row] : [];
    for (const item of sources) {
      const key = providerKey(item.agent);
      if (!key) continue;
      values[key] += item.totalTokens;
      costs[key] += item.totalCost;
      addProviderTokens(tokenTypes, key, item);
      for (const model of item.modelBreakdowns) {
        const current = modelMaps[key].get(model.modelName) ?? { tokens: 0, cost: 0 };
        current.tokens += model.inputTokens + model.outputTokens + model.cacheReadTokens + model.cacheCreationTokens;
        current.cost += model.cost;
        modelMaps[key].set(model.modelName, current);
      }
    }
    const models = Object.fromEntries(
      Object.entries(modelMaps).map(([provider, entries]) => [
        provider,
        [...entries.entries()]
          .map(([name, values]) => ({ name, ...values }))
          .sort((a, b) => b.tokens - a.tokens),
      ]),
    );
    const projectGroups = projectsByDay.get(period) ?? {};
    return {
      ...values,
      period,
      tokenTypes,
      costs,
      models,
      projectGroups,
      label: new Date(`${period}T12:00:00`).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
      }),
    };
  });
  return <ActivityPlot data={data} agent={agent} activeProvider={activeProvider} quotaHistory={quotaHistory}
    timeZone={timeZone} emptyText={emptyText} headroomOverlay={headroomOverlay} />;
}

function ActivityPlot({
  data, agent, activeProvider, quotaHistory, timeZone, emptyText, headroomOverlay, hourlyDate,
}: {
  data: Array<TimelineTooltipRow & GraphPoint>;
  agent?: AgentSelection;
  activeProvider: ProjectActivity["provider"] | null;
  quotaHistory: DashboardData["quotas"]["history"];
  timeZone: string;
  emptyText: string;
  headroomOverlay: boolean;
  hourlyDate?: string;
}) {
  const [focus, setFocus] = useState<ActivityFocus>(null);
  const [hoveredPoint, setHoveredPoint] = useState<string>();
  const { rows, markers, providers } = useMemo(() => {
    const periods = data.map((row) => row.period ?? row.hour!);
    // Scope observations by the explicit selection, independent of token traffic.
    const selected = activeProvider ? [activeProvider] : agent?.map((entry) => selectionProvider([entry]));
    const scope = selected?.length && !selected.includes(null) ? new Set(selected) : null;
    const history = !headroomOverlay ? undefined : scope && quotaHistory
      ? { ...quotaHistory, series: quotaHistory.series?.filter((point) => scope.has(point.provider)) }
      : quotaHistory;
    const weekly = timelineHeadroomSeries(history, periods, timeZone, "weekly", hourlyDate);
    const short = timelineHeadroomSeries(history, periods, timeZone, "fiveHour", hourlyDate);
    const rows = data.map((row, i) => ({
      ...row, headroom: weekly.get(periods[i]), fiveHourHeadroom: short.get(periods[i]),
    }));
    const events = hourlyDate
      ? hourlyQuotaMarkers(quotaHistory, hourlyDate, activeProvider, timeZone)
      : dailyQuotaMarkers(quotaHistory, periods, activeProvider, timeZone);
    const markers = scope ? events.filter((marker) => scope.has(marker.provider)) : events;
    const totals = providerSeries.map((provider) => ({
      ...provider, value: data.reduce((sum, row) => sum + row[provider.key], 0),
      // Hiding cache tokens does not remove their API cost. A provider
      // can also have quota readings on days with no local activity.
      hasCost: data.some((row) => (row.costs?.[provider.key] ?? 0) > 0),
      hasQuota: provider.key !== "warp" && rows.some(({ headroom, fiveHourHeadroom }) =>
        headroom?.[provider.key] != null || fiveHourHeadroom?.[provider.key] != null),
    }));
    return {
      rows,
      markers,
      providers: totals.filter((p) => p.value > 0 || p.hasCost || p.hasQuota ||
        markers.some((marker) => marker.provider === p.key))
        .sort((a, b) => b.value - a.value),
    };
  }, [data, headroomOverlay, quotaHistory, hourlyDate, activeProvider, agent, timeZone]);
  if (!providers.length) return <><h2>{hourlyDate ? "Hourly activity" : "Daily activity"}</h2><Empty text={emptyText} /></>;
  const pinned = focus && rows.some((row) => (row.period ?? row.hour) === focus.point) ? focus : null;
  const hover = hoveredPoint == null ? -1 : rows.findIndex((row) => (row.period ?? row.hour) === hoveredPoint);
  const setHover = (index: number) => setHoveredPoint(rows[index]?.period ?? rows[index]?.hour);
  const preview = !pinned && rows[hover];
  return (
    <ActivityGraph rows={rows} providers={providers} markers={markers} timeZone={timeZone} hourlyDate={hourlyDate}
      focus={pinned} setFocus={setFocus} hover={hover} setHover={setHover}>
      <ActivityDetail rows={rows} providers={providers} setFocus={setFocus} pinned={!!pinned}
        focus={preview ? { point: preview.period ?? preview.hour! } : pinned} />
    </ActivityGraph>
  );
}

export function HourlyProviderTimeline({
  date,
  sessions,
  agent,
  quotaHistory,
  timeZone,
  activeProvider,
  emptyText,
}: {
  date: string;
  sessions: Session[];
  agent: AgentSelection;
  quotaHistory: DashboardData["quotas"]["history"];
  timeZone: string;
  activeProvider: (typeof providerSeries)[number]["key"] | null;
  emptyText: string;
}) {
  type HourlyProject = Omit<ProjectActivity, "provider" | "date" | "models"> & {
    tokenTypes: TokenCounts;
    models: Map<string, { tokens: number; cost: number }>;
  };
  const data = Array.from({ length: 24 }, (_, hour) => ({
    tokenTypes: {} as ProviderTokens,
    anthropic: 0,
    codex: 0,
    warp: 0,
    antigravity: 0,
    costs: { anthropic: 0, codex: 0, warp: 0, antigravity: 0 },
    models: {
      anthropic: [] as Array<{ name: string; tokens: number; cost: number }>,
      codex: [] as Array<{ name: string; tokens: number; cost: number }>,
      warp: [] as Array<{ name: string; tokens: number; cost: number }>,
      antigravity: [] as Array<{ name: string; tokens: number; cost: number }>,
    },
    modelMaps: {
      anthropic: new Map<string, { tokens: number; cost: number }>(),
      codex: new Map<string, { tokens: number; cost: number }>(),
      warp: new Map<string, { tokens: number; cost: number }>(),
      antigravity: new Map<string, { tokens: number; cost: number }>(),
    },
    projectGroups: {} as Record<string, TimelineProject[]>,
    projectMaps: {
      anthropic: new Map<string, HourlyProject>(),
      codex: new Map<string, HourlyProject>(),
      antigravity: new Map<string, HourlyProject>(),
      warp: new Map<string, HourlyProject>(),
    },
    hour: String(hour),
    label: new Date(Date.UTC(2000, 0, 1, hour)).toLocaleTimeString(undefined, {
      hour: "numeric",
      timeZone: "UTC",
    }),
  }));
  sessions.forEach((source) => {
    const activity = source.metadata?.lastActivity;
    if (typeof activity !== "string" || dateKeyInTimeZone(activity, timeZone) !== date) return;
    const session = selectAgentRow(source, agent);
    if (!session) return;
    const hour = hourInTimeZone(activity, timeZone);
    const provider = providerKey(session.agent);
    if (!provider || hour === null) return;
    const bucket = data[hour];
    bucket[provider] += session.totalTokens;
    addProviderTokens(bucket.tokenTypes, provider, session);
    bucket.costs[provider] += session.totalCost;
    session.modelBreakdowns.forEach((model) => {
      const tokens =
        model.inputTokens +
        model.outputTokens +
        model.cacheReadTokens +
        model.cacheCreationTokens;
      const current = bucket.modelMaps[provider].get(model.modelName) ?? {
        tokens: 0,
        cost: 0,
      };
      current.tokens += tokens;
      current.cost += model.cost;
      bucket.modelMaps[provider].set(model.modelName, current);
    });
    if (source.cwd) {
      const projectId = source.cwd.replace(/\/+$/, "");
      const project = bucket.projectMaps[provider].get(projectId) ?? {
        projectId,
        projectName: projectId.split("/").at(-1) ?? projectId,
        tokenTypes: emptyTokens(),
        tokens: 0,
        cost: 0,
        sessions: 0,
        models: new Map<string, { tokens: number; cost: number }>(),
      };
      project.tokens += session.totalTokens;
      addTokens(project.tokenTypes, session);
      project.cost += session.totalCost;
      project.sessions++;
      session.modelBreakdowns.forEach((model) => {
        const tokens =
          model.inputTokens +
          model.outputTokens +
          model.cacheReadTokens +
          model.cacheCreationTokens;
        const current = project.models.get(model.modelName) ?? {
          tokens: 0,
          cost: 0,
        };
        current.tokens += tokens;
        current.cost += model.cost;
        project.models.set(model.modelName, current);
      });
      bucket.projectMaps[provider].set(projectId, project);
    }
  });
  data.forEach((bucket) =>
    providerSeries.forEach((provider) => {
      bucket.models[provider.key] = [
        ...bucket.modelMaps[provider.key].entries(),
      ]
        .map(([name, values]) => ({ name, ...values }))
        .sort((a, b) => b.tokens - a.tokens);
    }),
  );
  data.forEach((bucket) =>
    providerSeries.forEach(({ key: provider }) => {
      bucket.projectGroups[provider] = [
        ...bucket.projectMaps[provider].values(),
      ]
        .map((project) => ({
          ...project,
          provider,
          date,
          models: [...project.models.entries()]
            .map(([model, values]) => ({ model, ...values }))
            .sort((a, b) => b.tokens - a.tokens),
        }))
        .sort((a, b) => b.tokens - a.tokens);
    }),
  );
  return <ActivityPlot data={data} agent={agent} activeProvider={activeProvider} quotaHistory={quotaHistory}
    timeZone={timeZone} emptyText={emptyText} headroomOverlay hourlyDate={date} />;
}

const effortBasisLabel = { tokens: "tokens", observations: "observations" } as const;

type EffortDayMode = "combo" | "effort";


/** Project and path tag are session-derived proxies for the user's task, so this block is
 * labelled "Session context": not every event in a multi-day transcript was directly attributed
 * to the project or tag shown here. */
type EffortDayContextSource =
  | { kind: "project"; activity: ProjectActivity[] }
  | { kind: "pathTag"; sessions: Session[] };

function buildSessionContextByDay(source: EffortDayContextSource, timeZone: string) {
  const byDay = new Map<string, Map<string, number>>();
  const add = (date: string, label: string, tokens: number) => {
    const totals = byDay.get(date) ?? new Map<string, number>();
    totals.set(label, (totals.get(label) ?? 0) + tokens);
    byDay.set(date, totals);
  };
  if (source.kind === "project") {
    for (const row of source.activity) add(row.date, friendlyProject(row.projectId), row.tokens);
  } else {
    for (const session of source.sessions) {
      const date = dateKeyInTimeZone(session.metadata?.lastActivity, timeZone) ?? session.period;
      // A session with no tag contributes no context rather than an invented "untagged" cohort.
      for (const tag of session.pathTags) add(date, tag, session.totalTokens);
    }
  }
  return byDay;
}

type EffortDayViewPoint = {
  date: string;
  suppressed: boolean;
  total: number;
  values: Record<string, number>;
  tokenCoverage: number | null;
  /** Combo buckets recorded that day; drives reasoning share and the effort-only model subline. */
  buckets: EffortComboBucket[];
};


/** Daily stacked distribution of model family × provider-recorded effort. Effort alone is a
 * secondary mode: `High` is only comparable beside the model that recorded it. Tokens is the
 * primary basis; Observations is available because one Claude assistant response and one Codex
 * turn context are counted alike, and the two bases can disagree. */
export function EffortByDay({
  scope,
  providerLabel,
  hasActivity,
  contextSource,
  timeZone,
  emptyText,
}: {
  scope: EffortScopeInput;
  providerLabel: string;
  /** Whether anything at all survived the surrounding filters, so an empty scope reads as a
   * filter result rather than as missing effort data. */
  hasActivity: boolean;
  contextSource: EffortDayContextSource;
  timeZone: string;
  emptyText: string;
}) {
  const selection = useState<ActivityFocus>(null);
  const [mode, setMode] = useState<EffortDayMode>("combo");
  const [basis, setBasis] = useState<"tokens" | "observations">("tokens");
  // Combo days are fetched in both modes: effort-only rows still name the model families that
  // recorded them, and that subline has to come from combo buckets rather than raw model context.
  const comboRequest = useEffortComboDays(scope);
  const aggregateRequest = useEffortAggregate("day", scope, mode === "effort");
  const statusRequest = useEffortStatus();
  const combos = comboRequest.data;
  const aggregate = aggregateRequest.data;
  useEffortRefreshOnIndexChange(statusRequest.data?.indexVersion, [comboRequest.load, aggregateRequest.load]);

  const comboSeries = useMemo(() => buildComboDaySeries(combos?.rows ?? [], basis), [combos, basis]);
  // Warp per day comes from the combo rows in both modes, so the two breakdowns name the same
  // Warp share for the same day.
  const warpByDay = useMemo(
    () => new Map((combos?.rows ?? []).map((row) => [row.key, row.warpTokens])),
    [combos],
  );
  const effortSeries = useMemo(() => buildEffortDaySeries(aggregate?.rows ?? [], basis, warpByDay), [aggregate, basis, warpByDay]);
  const bucketsByDay = useMemo(
    () => new Map((combos?.rows ?? []).map((row) => [row.key, row.buckets])),
    [combos],
  );

  const isCombo = mode === "combo";
  const keys = isCombo ? comboSeries.keys : effortSeries.keys;
  const suppressedDays = isCombo ? comboSeries.suppressedDays : effortSeries.suppressedDays;
  const points = useMemo<EffortDayViewPoint[]>(
    () => isCombo
      ? comboSeries.points.map((point) => ({
          date: point.date,
          suppressed: point.suppressed,
          total: point.total,
          values: point.values,
          tokenCoverage: point.row.coverage.tokenCoverage,
          buckets: point.row.buckets,
        }))
      : effortSeries.points.map((point) => ({
          date: point.date,
          suppressed: point.suppressed,
          total: point.total,
          values: point.values,
          tokenCoverage: point.summary.tokenCoverage,
          buckets: bucketsByDay.get(point.date) ?? [],
        })),
    [isCombo, comboSeries, effortSeries, bucketsByDay],
  );

  const status = isCombo ? combos?.status ?? null : aggregate?.status ?? null;
  const coverage = isCombo ? combos?.total ?? null : aggregate?.total ?? null;
  const coverageState = isCombo ? combos?.coverageState : aggregate?.total.coverageState;
  const seriesLabel = (key: string) => (isCombo ? comboSeriesLabel(key) : effortLabel(key));
  const seriesColor = (key: string) => (isCombo ? comboSeriesColor(key) : effortColor(key));

  const drawable = points.some((point) => point.total > 0);
  const contextByDay = useMemo(
    () => buildSessionContextByDay(contextSource, timeZone),
    [contextSource, timeZone],
  );
  const showFilterEmpty =
    !hasActivity &&
    Boolean(status?.enabled) &&
    status?.phase !== "indexing" &&
    status?.phase !== "error";

  return (
    <section className="panel effort-day-panel">
      <div className="panel-heading">
        <div>
          <span className="overline">REASONING SIGNAL</span>
          <h2>Model × effort by day</h2>
        </div>
        <div className="effort-day-controls">
          <Segmented
            label="Breakdown"
            value={mode}
            onChange={(value) => setMode(value as EffortDayMode)}
            options={[
              { value: "combo", label: "Model × effort" },
              { value: "effort", label: "Effort only" },
            ]}
          />
          <Segmented
            label="Basis"
            value={basis}
            onChange={(value) => setBasis(value as "tokens" | "observations")}
            options={[
              { value: "tokens", label: "Tokens" },
              { value: "observations", label: "Observations" },
            ]}
          />
        </div>
      </div>
      {showFilterEmpty ? (
        <Empty text={emptyText} />
      ) : (
        <EffortState status={status} summary={coverageState ? { coverageState } : null}>
        {drawable ? (
          <>
            <DayChart
              selection={selection}
              label="Model × effort"
              unit={basis === "tokens" ? "Tokens" : "Observations"}
              points={points}
              stacked
              series={keys.map((key) => ({ key, color: seriesColor(key) }))}
              summary={(rows) => {
                if (rows.every((row) => row.suppressed)) return "Day excluded · derived tokens exceed the day total";
                const total = rows.reduce((sum, row) => sum + row.total, 0);
                const attributed = rows[0].tokenCoverage;
                return (
                  <>
                    <strong>{total.toLocaleString()} {basis}</strong>
                    {basis === "tokens" && <span>{tokenCountSuffix(total)}</span>}
                    <span> · {providerLabel}</span>
                    {rows.length === 1 && <span> · {attributed == null ? "Coverage unavailable" : `${Math.round(attributed * 100)}% of tokens attributed`}</span>}
                    {rows.length > 1 && suppressedDays > 0 && <span> · Excludes {suppressedDays} {suppressedDays === 1 ? "day" : "days"}</span>}
                  </>
                );
              }}
            >
              {(rows) => (
                <EffortDayDetails rows={rows} keys={keys} mode={mode} basis={basis}
                  contextByDay={contextByDay} contextLabel={contextSource.kind === "project" ? "Projects" : "Path tags"} />
              )}
            </DayChart>
            <p className="sr-only">
              {`${isCombo ? "Model and effort" : "Effort"} by ${effortBasisLabel[basis]} per day for ${providerLabel}. `}
              {points
                .map((point) =>
                  point.suppressed
                    ? `${point.date}: no stack drawn, derived totals exceeded the day total`
                    : point.total > 0
                      ? `${point.date}: ` +
                        keys
                          .filter((key) => point.values[key] > 0)
                          .map((key) => `${seriesLabel(key)} ${sharePercent(point.values[key], point.total)}`)
                          .join(", ")
                      : null,
                )
                .filter(Boolean)
                .join("; ")}
            </p>
            {coverage && (
              <EffortCoverage
                summary={coverage}
                indexing={status?.phase === "indexing"}
              />
            )}
            {suppressedDays > 0 && (
              <p className="effort-coverage">
                {suppressedDays} day{suppressedDays === 1 ? "" : "s"} drew no stack because derived
                {isCombo ? " combo" : ""} tokens exceeded the authoritative day total.
              </p>
            )}
          </>
        ) : (
          <Empty text={emptyText} />
        )}
        </EffortState>
      )}
    </section>
  );
}


/** `Mostly Sol, Opus 5, Luna (+2)` for the effort-only mode, derived from the same combo buckets
 * the other mode draws — never from a separate raw-model context that could disagree. */
function familySubline(buckets: EffortComboBucket[], basis: "tokens" | "observations") {
  const totals = new Map<string, number>();
  for (const bucket of buckets) {
    if (!bucket.effort) continue;
    const amount = basis === "tokens" ? bucket.tokens : bucket.observations;
    if (amount <= 0) continue;
    totals.set(bucket.family, (totals.get(bucket.family) ?? 0) + amount);
  }
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (ranked.length === 0) return null;
  const shown = ranked.slice(0, 3).map(([family]) => familyLabel(family));
  const more = ranked.length - shown.length;
  return `Mostly ${shown.join(", ")}${more > 0 ? ` (+${more})` : ""}`;
}

function EffortDayDetails({ rows, keys, mode, basis, contextByDay, contextLabel }: {
  rows: EffortDayViewPoint[];
  keys: string[];
  mode: EffortDayMode;
  basis: "tokens" | "observations";
  contextByDay: Map<string, Map<string, number>>;
  contextLabel: string;
}) {
  const visible = rows.filter((point) => !point.suppressed);
  if (!visible.length) return null;
  const combo = mode === "combo";
  const total = visible.reduce((sum, point) => sum + point.total, 0);
  const entries = keys.map((key) => ({
    key, amount: visible.reduce((sum, point) => sum + (point.values[key] ?? 0), 0),
  })).filter(({ amount }) => amount > 0).sort((a, b) => b.amount - a.amount);
  const buckets = visible.flatMap((point) => point.buckets);
  const subline = combo ? null : familySubline(buckets, basis);
  const context = new Map<string, number>();
  for (const point of visible) {
    for (const [name, tokens] of contextByDay.get(point.date) ?? []) {
      context.set(name, (context.get(name) ?? 0) + tokens);
    }
  }
  // Sum the reported counts before taking a share. Each day and session kind can
  // contribute a different number of output tokens to the same combination.
  const reasoning = new Map<string, { reported: number; output: number; reasoning: number }>();
  if (combo) for (const bucket of buckets) {
    const key = comboKey(bucket);
    const item = reasoning.get(key) ?? { reported: 0, output: 0, reasoning: 0 };
    item.reported += bucket.reasoningReportedEvents;
    item.output += bucket.outputTokens;
    item.reasoning += bucket.reasoningOutputTokens;
    reasoning.set(key, item);
  }
  return (
    <div className="day-chart__tables">
      <div>
        <div className="activity-detail__scroll">
          <table className="day-chart__effort" aria-label="Daily effort breakdown">
            <thead><tr>
              <th>{combo ? "Model × effort" : "Effort"}</th>
              <th>{basis === "tokens" ? "Tokens" : "Observations"}</th><th>Share</th>
              {combo && <th>Reasoning</th>}
            </tr></thead>
            <tbody>
              {entries.map(({ key, amount }) => {
                const pair = combo ? parseComboKey(key) : null;
                const item = reasoning.get(key);
                return (
                  <tr key={key}>
                    <th scope="row">
                      <i style={{ background: combo ? comboSeriesColor(key) : effortColor(key) }} />
                      {pair ? <ComboPill combo={pair} /> : combo ? comboSeriesLabel(key) : effortLabel(key)}
                    </th>
                    <td>{amount.toLocaleString()}</td>
                    <td data-label="Share">{sharePercent(amount, total)}</td>
                    {combo && <td data-label="Reasoning">{item?.reported && item.output ? sharePercent(item.reasoning, item.output) : "—"}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {subline && <p className="effort-coverage">{subline}</p>}
      </div>
      {context.size > 0 && (
        <div className="activity-detail__scroll">
          <table className="day-chart__context" aria-label={`Session context · ${contextLabel}`}>
            <thead><tr><th>Session context · {contextLabel}</th><th>Tokens</th></tr></thead>
            <tbody>
              {[...context].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, tokens]) => (
                <tr key={name}><th scope="row" title={name}>{name}</th><td>{tokens.toLocaleString()}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function Composition({ rows }: { rows: MetricRow[] }) {
  const totals = rows.reduce(
    (sum, row) => ({
      input: sum.input + row.inputTokens,
      output: sum.output + row.outputTokens,
      read: sum.read + row.cacheReadTokens,
      create: sum.create + row.cacheCreationTokens,
    }),
    { input: 0, output: 0, read: 0, create: 0 },
  );
  const all = totals.input + totals.output + totals.read + totals.create || 1;
  const groups = [
    {
      label: "Input + output",
      hint: "Direct tokens",
      value: totals.input + totals.output,
      items: [
        { label: "Input", value: totals.input, color: palette[1] },
        { label: "Output", value: totals.output, color: palette[3] },
      ],
    },
    {
      label: "Cache read + write",
      hint: "Cache traffic",
      value: totals.read + totals.create,
      items: [
        { label: "Cache read", value: totals.read, color: palette[0] },
        { label: "Cache write", value: totals.create, color: palette[2] },
      ],
    },
  ];
  const items = groups.flatMap((group) => group.items);
  return (
    <div className="composition">
      <div
        className="composition-bar"
        role="img"
        aria-label={`Token composition: ${formatCompact(totals.input)} input, ${formatCompact(totals.output)} output, ${formatCompact(totals.read)} cache read, and ${formatCompact(totals.create)} cache write`}
      >
        {items.map((item) => (
          <i
            key={item.label}
            style={{
              width: `${(item.value / all) * 100}%`,
              background: item.color,
            }}
          />
        ))}
      </div>
      <div className="composition-groups">
        {groups.map((group) => (
          <section className="composition-group" key={group.label}>
            <header>
              <div>
                <span>{group.hint}</span>
                <b>{group.label}</b>
              </div>
              <div className="composition-subtotal">
                <strong>{formatCompact(group.value)}</strong>
                <small>{Math.round((group.value / all) * 100)}% of total</small>
              </div>
            </header>
            {group.items.map((item) => (
              <div className="composition-row" key={item.label}>
                <PieGlyph share={all > 0 ? item.value / all : 0} color={item.color} />
                <span>{item.label}</span>
                <b>{formatCompact(item.value)}</b>
                <small>{Math.round((item.value / all) * 100)}%</small>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
