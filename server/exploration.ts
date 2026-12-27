import type {
  DashboardData,
  EffortIndexStatus,
  ExplorationBreakdown,
  ExplorationCoverage,
  ExplorationDates,
  ExplorationDimension,
  ExplorationMetric,
  ExplorationPeriod,
  ExplorationReport,
  ExplorationSession,
  ModelBreakdown,
  ModelRate,
} from "../src/types";
import { familyToken, familyTokenLabel } from "../src/agent-filter";
import { effortLabel } from "../src/combo";
import { familyOf } from "../src/model-family";
import { repositoryGroup } from "../src/project-grouping";
import { OTHER_PROVIDER, providerFromAgent } from "../src/provider";
import { dateKeyInTimeZone, hourInTimeZone, systemTimeZone } from "../src/reporting-time";
import { availableDateRange, calendarPeriod, rangeLength, shiftDateKey, validDateRange } from "../src/time-range";
import { contains, datesIn, weekdayRow } from "../src/usage-strip";
import { resolveModelFamilies, resolveProviders, sessionDate, type ScopeProvider } from "./effort-api";
import { queryUsageIndex, type UsageIndexRow } from "./effort-store";
import { getSessionFamilies } from "./path-indexer";
import { getActivitySlots, type ActivitySlot } from "./session-evidence";

export type ExplorationScope = {
  /** The page's date range; null when it covers all time. */
  selected: ExplorationDates | null;
  metric: ExplorationMetric;
  /** Unioned with `modelFamilies`; empty means everything, as in the Agent filter. */
  providers: ScopeProvider[];
  modelFamilies: string[];
  pathTag: string;
  cache: "include" | "exclude";
};

export type ExplorationEvidence = {
  detail: ExplorationReport["detail"];
  usage: UsageIndexRow[];
  slots: ActivitySlot[];
};

const slotMs = 10 * 60_000;
const recentDays = 30;
const spanLengths = [1, 7, 30];
const partLimit = 5;
const largestLimit = 8;
const changeLimit = 6;
const sessionLimit = 6;
const modelLimit = 14;

export function resolveExplorationScope(params: URLSearchParams): ExplorationScope {
  const selected = { from: params.get("from") ?? "", to: params.get("to") ?? "" };
  return {
    selected: validDateRange(selected) ? selected : null,
    metric: params.get("metric") === "cost" ? "cost" : "tokens",
    providers: resolveProviders(params.get("providers")),
    modelFamilies: resolveModelFamilies(params.get("modelFamilies")),
    pathTag: params.get("pathTag") || "all",
    cache: params.get("cache") === "exclude" ? "exclude" : "include",
  };
}

/** Rows kept from before indexing was turned off stay out, as they do everywhere else. */
export function explorationEvidence(phase: EffortIndexStatus["phase"]): ExplorationEvidence {
  if (phase === "disabled") return { detail: "off", usage: [], slots: [] };
  const families = getSessionFamilies();
  return {
    detail: phase === "indexing" ? "indexing" : "ready",
    usage: queryUsageIndex(),
    slots: getActivitySlots(slotMs).map((slot) => ({ ...slot, sessionId: families.get(slot.sessionId) ?? slot.sessionId })),
  };
}

type Tokens = Pick<ModelBreakdown, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheCreationTokens">;
type Project = { key: string; label: string };
/** A share of one day's usage of one model. `sessionId` and `project` are null for the part no
 * indexed session explains. */
type Fact = {
  day: string;
  agent: string;
  model: string;
  sessionId: string | null;
  project: Project | null;
  effort: string | null;
  value: number;
  /** Priced tokens with cache, their cost and their cache reads, for cost per million tokens. */
  rated: number;
  ratedCost: number;
  ratedCacheRead: number;
};

function groupBy<T, K>(rows: T[], keyOf: (row: T) => K) {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

const allTokens = (row: Tokens) => row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheCreationTokens;
/** Splits ccusage's cost between sessions; it never prices anything on its own. */
const costWeight = (rate: ModelRate | null | undefined) => (row: Tokens) => rate
  ? row.inputTokens * rate.input + row.outputTokens * rate.output + row.cacheReadTokens * rate.cacheRead + row.cacheCreationTokens * rate.cacheWrite5m
  : allTokens(row);

/** Divides ccusage's `amount` between indexed rows by weight. Rows that add up to less than ccusage
 * counted leave a remainder; rows that add up to more are scaled down, so ccusage's total holds. */
function divide(amount: number, whole: Tokens, rows: Tokens[], weigh: (row: Tokens) => number) {
  const weights = rows.map(weigh);
  const basis = Math.max(weigh(whole), weights.reduce((sum, weight) => sum + weight, 0));
  const parts = weights.map((weight) => basis > 0 ? amount * weight / basis : 0);
  const left = amount - parts.reduce((sum, part) => sum + part, 0);
  return { parts, left: left > amount * 1e-9 ? left : 0 };
}

const unknownProject: Project = { key: "", label: "Unknown folder" };

function projectOf(cwd: string | null | undefined): Project {
  const path = cwd?.replace(/\/+$/, "");
  if (!path) return unknownProject;
  const { key, label } = repositoryGroup(path);
  return { key, label };
}

/** Warp has no index. Its daily rows are its conversations dated by last activity, so the same
 * conversations explain them completely. */
function warpUsage(data: DashboardData, timeZone: string): UsageIndexRow[] {
  return data.sessions.flatMap((session) => {
    const day = providerFromAgent(session.agent) === "warp" ? sessionDate(session, timeZone) : null;
    return day ? session.modelBreakdowns.map((model) => ({
      ...model, sessionId: session.sessionId, agent: session.agent, cwd: session.cwd, day, model: model.modelName, effort: null,
    })) : [];
  });
}

function collectFacts(data: DashboardData, scope: ExplorationScope, evidence: ExplorationEvidence, timeZone: string) {
  const sessions = new Map(data.sessions.map((session) => [session.sessionId, session]));
  const unpriced = new Set(data.unpricedModels);
  const keyOf = (agent: string, day: string, model: string) => `${providerFromAgent(agent) ?? agent}\0${day}\0${model}`;
  const indexed = groupBy([...evidence.usage, ...warpUsage(data, timeZone)], (row) => keyOf(row.agent, row.day, row.model));
  const projects = new Map<string, Project>();
  const projectFor = (row: UsageIndexRow) => {
    const cwd = sessions.get(row.sessionId)?.cwd ?? row.cwd ?? "";
    const known = projects.get(cwd) ?? projectOf(cwd);
    projects.set(cwd, known);
    return known;
  };
  const cells = new Map<string, { agent: string; day: string; model: string; cost: number } & Tokens>();
  for (const day of data.daily) {
    for (const source of day.agents?.length ? day.agents : [day]) {
      for (const model of source.modelBreakdowns) {
        const key = keyOf(source.agent, day.period, model.modelName);
        const cell = cells.get(key) ?? { agent: source.agent, day: day.period, model: model.modelName, cost: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
        cell.cost += model.cost;
        cell.inputTokens += model.inputTokens;
        cell.outputTokens += model.outputTokens;
        cell.cacheReadTokens += model.cacheReadTokens;
        cell.cacheCreationTokens += model.cacheCreationTokens;
        cells.set(key, cell);
      }
    }
  }
  const everything = scope.providers.length === 0 && scope.modelFamilies.length === 0;
  const shown = scope.cache === "include" ? allTokens : (row: Tokens) => row.inputTokens + row.outputTokens;
  const facts: Fact[] = [];
  let explained = true;
  for (const [key, cell] of cells) {
    const model = familyToken(cell.agent, familyOf(cell.model));
    if (!everything && !scope.providers.includes(providerFromAgent(cell.agent) ?? OTHER_PROVIDER) && !scope.modelFamilies.includes(model)) continue;
    const rows = indexed.get(key) ?? [];
    const weigh = costWeight(data.rateCard.models[cell.model]);
    const priced = cell.cost > 0 && !unpriced.has(cell.model) && providerFromAgent(cell.agent) !== "warp";
    const cost = divide(cell.cost, cell, rows, weigh);
    const value = scope.metric === "cost" ? cost : divide(shown(cell), cell, rows, shown);
    const rated = divide(priced ? allTokens(cell) : 0, cell, rows, allTokens);
    const cacheRead = divide(priced ? cell.cacheReadTokens : 0, cell, rows, (row) => row.cacheReadTokens);
    const base = { day: cell.day, agent: cell.agent, model };
    rows.forEach((row, index) => {
      if (scope.pathTag !== "all" && !sessions.get(row.sessionId)?.pathTags.includes(scope.pathTag)) return;
      facts.push({
        ...base, sessionId: row.sessionId, project: projectFor(row), effort: row.effort, value: value.parts[index]!,
        rated: rated.parts[index]!, ratedCost: priced ? cost.parts[index]! : 0, ratedCacheRead: cacheRead.parts[index]!,
      });
    });
    if (value.left > 0) explained = false;
    if (scope.pathTag === "all" && (value.left > 0 || rated.left > 0)) {
      facts.push({
        ...base, sessionId: null, project: null, effort: null, value: value.left,
        rated: rated.left, ratedCost: priced ? cost.left : 0, ratedCacheRead: cacheRead.left,
      });
    }
  }
  return { facts, explained, listed: new Set(sessions.keys()) };
}

const sumOf = (facts: Fact[]) => facts.reduce((sum, fact) => sum + fact.value, 0);

function totalsBy(facts: Fact[], keyOf: (fact: Fact) => string | null | undefined) {
  const totals = new Map<string, number>();
  for (const fact of facts) {
    const key = keyOf(fact);
    if (key !== null && key !== undefined && fact.value > 0) totals.set(key, (totals.get(key) ?? 0) + fact.value);
  }
  return totals;
}

const ranked = (totals: Map<string, number>) => [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

/** The largest spans of `days` calendar days inside `range` that share no day, largest first.
 * `values` must be whole numbers: sums of fractions would order equal spans by rounding error.
 * Of equal spans the latest wins, so a span never opens on a quiet day. */
export function largestSpans(values: Map<string, number>, range: ExplorationDates, days: number, limit = 3) {
  const dates = datesIn(range);
  if (days >= dates.length) return [];
  const running = [0];
  for (const date of dates) running.push(running.at(-1)! + (values.get(date) ?? 0));
  const spans = dates.slice(0, dates.length - days + 1)
    .map((from, start) => ({ from, to: dates[start + days - 1]!, value: running[start + days]! - running[start]! }))
    .filter((span) => span.value > 0)
    .sort((a, b) => b.value - a.value || b.from.localeCompare(a.from));
  const chosen: typeof spans = [];
  for (const span of spans) {
    if (chosen.length === limit) break;
    if (chosen.every((other) => span.to < other.from || span.from > other.to)) chosen.push(span);
  }
  return chosen;
}

/** How unevenly a set of totals is spread. */
export function concentration(totals: number[]) {
  const sorted = totals.filter((value) => value > 0).sort((a, b) => b - a);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  let held = 0;
  const half = sorted.findIndex((value) => (held += value) >= total / 2) + 1;
  const tenth = sorted.slice(0, Math.ceil(sorted.length / 10)).reduce((sum, value) => sum + value, 0);
  return { count: sorted.length, half, topTenth: sorted.length >= 10 ? tenth / total : null };
}

const effortKey = (fact: Fact) => fact.sessionId === null ? null : fact.effort ?? "unknown";
const dimensionKeys: Record<ExplorationDimension, (fact: Fact) => string | null | undefined> = {
  project: (fact) => fact.project?.key,
  model: (fact) => fact.model,
  session: (fact) => fact.sessionId,
  effort: effortKey,
};

function activitySpan(facts: Fact[]) {
  const days = [...totalsBy(facts, (fact) => fact.day)].sort((a, b) => a[0].localeCompare(b[0]));
  return { from: days[0]![0], to: days.at(-1)![0], days };
}

export function buildExploration(data: DashboardData, scope: ExplorationScope, evidence: ExplorationEvidence): ExplorationReport {
  const timeZone = data.timeZone || systemTimeZone();
  const collection = collectFacts(data, scope, evidence, timeZone);
  // A selection the index has no part in, such as Warp alone, is complete without it.
  const detail = evidence.detail === "off" && collection.explained ? "ready" : evidence.detail;
  const known = detail !== "off";
  // A path tag belongs to a session, so without sessions there is nothing honest to total.
  const facts = known || scope.pathTag === "all" ? collection.facts : [];
  // Tokens are whole and costs keep six decimals: exact sums, and no noise in the response.
  const unit = scope.metric === "cost" ? 1e6 : 1;
  const tidy = (value: number) => Math.round(value * unit) / unit;

  const collected = availableDateRange(data.daily);
  const wanted = collected && scope.selected ? {
    from: scope.selected.from > collected.from ? scope.selected.from : collected.from,
    to: scope.selected.to < collected.to ? scope.selected.to : collected.to,
  } : collected;
  const dates = validDateRange(wanted) ? wanted : null;
  const within = (range: ExplorationDates) => facts.filter((fact) => contains(range, fact.day));
  const inDates = dates ? within(dates) : [];
  const covered = (range: ExplorationDates, rows: Fact[]): ExplorationCoverage => {
    const total = sumOf(rows);
    return { ...range, total: tidy(total), matched: scope.pathTag === "all" && total > 0 ? sumOf(rows.filter((fact) => fact.sessionId !== null)) / total : null };
  };

  const projectLabels = new Map(facts.flatMap((fact) => fact.project ? [[fact.project.key, fact.project.label] as const] : []));
  const topModel = (rows: Fact[]) => ranked(totalsBy(rows, (fact) => fact.model))[0]?.[0] ?? null;
  const breakdown = (rows: Fact[], dimension: ExplorationDimension): ExplorationBreakdown => {
    const order = ranked(totalsBy(rows, dimensionKeys[dimension]));
    const identified = order.reduce((sum, [, value]) => sum + value, 0);
    const parts = order.slice(0, partLimit).map(([key, value]) => {
      if (dimension === "session") {
        const own = rows.filter((fact) => fact.sessionId === key);
        const model = topModel(own);
        return { key, label: own[0]!.project!.label, ...(model ? { detail: familyTokenLabel(model) } : {}), value: tidy(value) };
      }
      const label = dimension === "project" ? projectLabels.get(key)!
        : dimension === "model" ? familyTokenLabel(key)
          : key === "unknown" ? "Not recorded" : effortLabel(key);
      return { key, label, value: tidy(value) };
    });
    return {
      count: order.length, parts,
      rest: tidy(order.slice(partLimit).reduce((sum, [, value]) => sum + value, 0)),
      unmatched: tidy(Math.max(0, sumOf(rows) - identified)),
    };
  };

  const wholeByDay = new Map([...totalsBy(facts, (fact) => fact.day)].map(([day, value]) => [day, Math.round(value * unit)]));
  const periods = collected ? spanLengths.flatMap((days): ExplorationPeriod[] => {
    const [largest, ...next] = largestSpans(wholeByDay, collected, days).map((span) => ({ ...span, value: span.value / unit }));
    if (!largest) return [];
    const rows = within(largest);
    return [{
      days, ...largest, next,
      breakdowns: {
        model: breakdown(rows, "model"),
        project: known ? breakdown(rows, "project") : null,
        session: known ? breakdown(rows, "session") : null,
        effort: known ? breakdown(rows, "effort") : null,
      },
    }];
  }) : [];

  const changes = (): ExplorationReport["changes"] => {
    if (!collected) return null;
    const latest = { from: shiftDateKey(collected.to, 1 - recentDays), to: collected.to };
    const current = scope.selected ?? latest;
    const length = rangeLength(current);
    const previous = { from: shiftDateKey(current.from, -length), to: shiftDateKey(current.to, -length) };
    if (previous.to < collected.from) return null;
    const [now, before] = [within(current), within(previous)];
    const compare = (dimension: ExplorationDimension, labelOf: (key: string) => string) => {
      const [after, earlier] = [totalsBy(now, dimensionKeys[dimension]), totalsBy(before, dimensionKeys[dimension])];
      return [...new Set([...after.keys(), ...earlier.keys()])]
        .map((key) => ({ key, label: labelOf(key), previous: tidy(earlier.get(key) ?? 0), current: tidy(after.get(key) ?? 0) }))
        .filter((row) => row.current !== row.previous)
        .sort((a, b) => Math.abs(b.current - b.previous) - Math.abs(a.current - a.previous) || a.label.localeCompare(b.label))
        .slice(0, changeLimit);
    };
    return {
      current: { ...current, value: tidy(sumOf(now)) },
      previous: { ...previous, value: tidy(sumOf(before)) },
      previousComplete: previous.from >= collected.from,
      projects: known ? compare("project", (key) => projectLabels.get(key)!) : null,
      models: compare("model", familyTokenLabel),
    };
  };

  const bySession = known ? [...groupBy(inDates.filter((fact) => fact.sessionId !== null && fact.value > 0), (fact) => fact.sessionId!)] : [];
  const sessionTotals = totalsBy(inDates, (fact) => fact.sessionId);
  const describe = (sessionId: string, rows: Fact[]): ExplorationSession => {
    const { from, to, days } = activitySpan(rows);
    return {
      sessionId, from, to, project: rows[0]!.project!.label, model: familyTokenLabel(topModel(rows)!), value: tidy(sumOf(rows)),
      days: days.map(([date, value]) => ({ date, value: tidy(value) })), listed: collection.listed.has(sessionId),
    };
  };
  const multiDay = (): ExplorationReport["multiDay"] => {
    const long = bySession.map(([id, rows]) => ({ id, rows, days: totalsBy(rows, (fact) => fact.day).size })).filter((row) => row.days > 1);
    const attributed = [...sessionTotals.values()].reduce((sum, value) => sum + value, 0);
    return {
      count: long.length, of: bySession.length,
      share: attributed > 0 ? long.reduce((sum, row) => sum + sumOf(row.rows), 0) / attributed : 0,
      longest: Math.max(0, ...long.map((row) => row.days)),
      sessions: long.sort((a, b) => b.days - a.days || sumOf(b.rows) - sumOf(a.rows)).slice(0, sessionLimit).map((row) => describe(row.id, row.rows)),
    };
  };

  return {
    metric: scope.metric, detail, indexed: evidence.detail !== "off",
    dates: dates && covered(dates, inDates),
    history: collected && covered(collected, facts),

    changes: changes(),
    concentration: [
      { of: "days" as const, ...concentration([...totalsBy(inDates, (fact) => fact.day).values()]) },
      ...(known ? [
        { of: "sessions" as const, ...concentration([...sessionTotals.values()]) },
        { of: "projects" as const, ...concentration([...totalsBy(inDates, dimensionKeys.project).values()]) },
      ] : []),
    ].filter((row) => row.count > 0),
    largestSessions: known
      ? bySession.map(([id, rows]) => ({ id, rows, value: sumOf(rows) })).sort((a, b) => b.value - a.value).slice(0, largestLimit).map((row) => describe(row.id, row.rows))
      : null,
    multiDay: known ? multiDay() : null,
    rhythm: known && dates ? workingRhythm(evidence.slots, new Set(facts.flatMap((fact) => fact.sessionId ?? [])), dates, timeZone) : null,

    periods,
    rate: ratePoints(facts, collected, topModel),
    lifecycle: known && collected ? projectLifecycle(facts, collected, tidy) : null,
    adoption: modelAdoption(facts, collected, tidy),
  };
}

function calendarBuckets(range: ExplorationDates, bucket: "day" | "week" | "month") {
  const buckets: ExplorationDates[] = [];
  for (let from = range.from; from <= range.to;) {
    const { to } = calendarPeriod(from, bucket)!;
    buckets.push({ from, to: to < range.to ? to : range.to });
    from = shiftDateKey(to, 1);
  }
  return buckets;
}

function ratePoints(facts: Fact[], dates: ExplorationDates | null, topModel: (rows: Fact[]) => string | null): ExplorationReport["rate"] {
  const length = dates ? rangeLength(dates) : 0;
  const bucket = length <= 31 ? "day" : length <= 183 ? "week" : "month";
  return {
    bucket,
    points: dates ? calendarBuckets(dates, bucket).map((range) => {
      const rows = facts.filter((fact) => fact.rated > 0 && contains(range, fact.day));
      const tokens = rows.reduce((sum, fact) => sum + fact.rated, 0);
      const cost = rows.reduce((sum, fact) => sum + fact.ratedCost, 0);
      const model = topModel(rows);
      return {
        ...range, tokens: Math.round(tokens), cost: Math.round(cost * 1e6) / 1e6,
        perMillion: tokens > 0 ? cost / tokens * 1e6 : null,
        cacheReadShare: tokens > 0 ? rows.reduce((sum, fact) => sum + fact.ratedCacheRead, 0) / tokens : null,
        topModel: model && familyTokenLabel(model),
      };
    }) : [],
  };
}

function projectLifecycle(facts: Fact[], collected: ExplorationDates, tidy: (value: number) => number): ExplorationReport["lifecycle"] {
  const quietBefore = shiftDateKey(collected.to, 1 - recentDays);
  const projects = [...groupBy(facts.filter((fact) => fact.project && fact.value > 0), (fact) => fact.project!.key)].map(([key, rows]) => {
    const { from, to, days } = activitySpan(rows);
    return { key, label: rows[0]!.project!.label, from, to, activeDays: days.length, value: tidy(sumOf(rows)) };
  }).sort((a, b) => b.value - a.value);
  const quiet = projects.filter((project) => project.to < quietBefore);
  const fresh = projects.filter((project) => project.from >= quietBefore);
  return {
    total: projects.length, oneDay: projects.filter((project) => project.activeDays === 1).length,
    quiet: quiet.length, fresh: fresh.length, quietest: quiet.slice(0, partLimit), freshest: fresh.slice(0, partLimit),
  };
}

function modelAdoption(facts: Fact[], collected: ExplorationDates | null, tidy: (value: number) => number): ExplorationReport["adoption"] {
  if (!collected) return { bucket: "week", buckets: [], models: [], more: 0 };
  // Past about a year and a half, week columns are too narrow to see.
  const bucket = rangeLength(collected) <= 560 ? "week" : "month";
  const buckets = calendarBuckets(collected, bucket);
  const groups = [...groupBy(facts.filter((fact) => fact.value > 0), (fact) => fact.model)]
    .map(([key, rows]) => ({ key, rows, value: sumOf(rows) }))
    .sort((a, b) => b.value - a.value);
  const models = groups.slice(0, modelLimit).map(({ key, rows, value }) => {
    const { from, to, days } = activitySpan(rows);
    const mainAgent = ranked(totalsBy(rows, (fact) => fact.agent))[0]![0];
    const following = { from: shiftDateKey(to, 1), to: shiftDateKey(to, recentDays) };
    const retired = following.to <= collected.to;
    const next = retired
      ? ranked(totalsBy(facts.filter((fact) => fact.agent === mainAgent && contains(following, fact.day)), (fact) => fact.model))[0]?.[0]
      : undefined;
    return {
      key, label: familyTokenLabel(key), from, to, activeDays: days.length, value: tidy(value),
      buckets: buckets.map((range) => tidy(sumOf(rows.filter((fact) => contains(range, fact.day))))),
      next: next ? familyTokenLabel(next) : null,
    };
  });
  return { bucket, buckets, models: models.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)), more: groups.length - models.length };
}

function workingRhythm(slots: ActivitySlot[], sessions: Set<string>, dates: ExplorationDates, timeZone: string): ExplorationReport["rhythm"] {
  const own = slots.filter((slot) => sessions.has(slot.sessionId));
  if (!own.length) return null;
  const first = new Map<ActivitySlot["provider"], number>();
  for (const slot of own) first.set(slot.provider, Math.min(slot.startAt, first.get(slot.provider) ?? Infinity));
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  let [active, parallel, peak] = [0, 0, { sessions: 0, at: 0 }];
  for (const [startAt, together] of [...groupBy(own, (slot) => slot.startAt)].sort((a, b) => a[0] - b[0])) {
    const at = new Date(startAt);
    const [day, hour] = [dateKeyInTimeZone(at, timeZone), hourInTimeZone(at, timeZone)];
    if (!day || hour === null || !contains(dates, day)) continue;
    // Subagents share their parent's id, so one session's helpers never count as parallel work.
    const running = new Set(together.map((slot) => slot.sessionId)).size;
    active += 1;
    if (running > 1) parallel += 1;
    if (running > peak.sessions) peak = { sessions: running, at: startAt };
    grid[weekdayRow(day)]![hour]! += slotMs / 60_000;
  }
  if (!active) return null;
  return {
    grid, activeMinutes: active * slotMs / 60_000, parallelShare: parallel / active, peak,
    since: [...first].map(([provider, at]) => ({ provider, date: dateKeyInTimeZone(new Date(at), timeZone)! })).sort((a, b) => a.date.localeCompare(b.date)),
  };
}
