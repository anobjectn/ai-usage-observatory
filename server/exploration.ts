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
export function explorationEvidence(phase: EffortIndexStatus["phase"], timeZone = systemTimeZone()): ExplorationEvidence {
  if (phase === "disabled") return { detail: "off", usage: [], slots: [] };
  const families = getSessionFamilies();
  return {
    detail: phase === "indexing" ? "indexing" : phase === "error" ? "failed" : "ready",
    usage: queryUsageIndex(),
    slots: getActivitySlots(slotMs, timeZone).map((slot) => ({ ...slot, sessionId: families.get(slot.sessionId) ?? slot.sessionId })),
  };
}

const buckets = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens"] as const;
type Tokens = Pick<ModelBreakdown, (typeof buckets)[number]>;
type Project = { key: string; label: string };
/** A share of one day's usage of one model, in whole tokens and millionths of a dollar, so sums are
 * exact. `sessionId` is null for the part no indexed session explains, `project` also for a session
 * without a folder, and `model` for a day ccusage did not break down. */
type Fact = {
  day: string;
  agent: string;
  model: string | null;
  sessionId: string | null;
  project: Project | null;
  effort: string | null;
  /** In the requested metric. Zero for usage without a price; `tokens` says that it happened. */
  value: number;
  /** With cache, whatever the filter. */
  tokens: number;
  /** Priced usage, for cost per million tokens. */
  rated: { tokens: number; cost: number; cacheRead: number } | null;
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
const noTokens = (): Tokens => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 });

/** Splits a whole amount by weight into whole parts that add up to it. */
function split(amount: number, weights: number[]) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let [seen, given] = [0, 0];
  return weights.map((weight) => {
    seen += weight;
    const part = (total > 0 ? Math.round(amount * (seen / total)) : 0) - given;
    given += part;
    return part;
  });
}

/** Divides ccusage's tokens between indexed rows, one token type at a time. The last part is what
 * they leave; rows that add up to more than ccusage counted are scaled down, so its total holds. */
function reconcile(whole: Tokens, rows: Tokens[]) {
  const parts = [...rows, whole].map(noTokens);
  for (const bucket of buckets) {
    const indexed = rows.map((row) => row[bucket]);
    const left = Math.max(0, whole[bucket] - indexed.reduce((sum, value) => sum + value, 0));
    split(whole[bucket], [...indexed, left]).forEach((value, index) => { parts[index]![bucket] = value; });
  }
  return parts;
}

/** Splits ccusage's cost between parts of a day; it never prices anything on its own. Cache writes
 * weigh what the other three types leave of that cost, which holds for any mix of 5-minute and
 * 1-hour writes. */
function costWeight(whole: Tokens & { cost: number }, rate: ModelRate | null | undefined) {
  if (!rate) return allTokens;
  const known = (row: Tokens) => row.inputTokens * rate.input + row.outputTokens * rate.output + row.cacheReadTokens * rate.cacheRead;
  const write = whole.cacheCreationTokens > 0 ? Math.max(0, whole.cost - known(whole)) / whole.cacheCreationTokens : 0;
  const weigh = (row: Tokens) => known(row) + row.cacheCreationTokens * write;
  return weigh(whole) > 0 ? weigh : allTokens;
}

function projectOf(cwd: string | null | undefined): Project | null {
  const path = cwd?.replace(/\/+$/, "");
  if (!path) return null;
  const { key, label } = repositoryGroup(path);
  return { key, label };
}
const folderOf = (fact: Fact) => fact.project?.label ?? "Unknown folder";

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
  const projects = new Map<string, Project | null>();
  const projectFor = (row: UsageIndexRow) => {
    const cwd = sessions.get(row.sessionId)?.cwd ?? row.cwd ?? "";
    if (!projects.has(cwd)) projects.set(cwd, projectOf(cwd));
    return projects.get(cwd)!;
  };
  const cells = new Map<string, Tokens & { agent: string; day: string; model: string | null; cost: number }>();
  const add = (agent: string, day: string, model: string | null, usage: Tokens & { cost: number }) => {
    const key = keyOf(agent, day, model ?? "");
    const cell = cells.get(key) ?? { agent, day, model, cost: 0, ...noTokens() };
    cell.cost += usage.cost;
    for (const bucket of buckets) cell[bucket] += usage[bucket];
    cells.set(key, cell);
  };
  for (const day of data.daily) {
    for (const source of day.agents?.length ? day.agents : [day]) {
      const rest = { ...source, cost: source.totalCost };
      for (const model of source.modelBreakdowns) {
        add(source.agent, day.period, model.modelName || null, model);
        rest.cost = Math.max(0, rest.cost - model.cost);
        for (const bucket of buckets) rest[bucket] = Math.max(0, rest[bucket] - model[bucket]);
      }
      // The day's total holds even where ccusage did not break all of it down by model.
      if (allTokens(rest) > 0) add(source.agent, day.period, null, rest);
    }
  }
  const everything = scope.providers.length === 0 && scope.modelFamilies.length === 0;
  const shown = scope.cache === "include" ? allTokens : (row: Tokens) => row.inputTokens + row.outputTokens;
  const facts: Fact[] = [];
  let explained = true;
  for (const [key, cell] of cells) {
    const model = cell.model && familyToken(cell.agent, familyOf(cell.model));
    if (!everything && !scope.providers.includes(providerFromAgent(cell.agent) ?? OTHER_PROVIDER) && !(model && scope.modelFamilies.includes(model))) continue;
    const rows = indexed.get(key) ?? [];
    const priced = cell.cost > 0 && !(cell.model && unpriced.has(cell.model)) && providerFromAgent(cell.agent) !== "warp";
    const parts = reconcile(cell, rows);
    const costs = split(Math.round(cell.cost * 1e6), parts.map(costWeight(cell, cell.model ? data.rateCard.models[cell.model] : null)));
    parts.forEach((part, index) => {
      const [tokens, cost, row] = [allTokens(part), costs[index]!, rows[index]];
      if (tokens === 0 && cost === 0) return;
      if (!row) explained = false;
      if (scope.pathTag !== "all" && !(row && sessions.get(row.sessionId)?.pathTags.includes(scope.pathTag))) return;
      facts.push({
        day: cell.day, agent: cell.agent, model, sessionId: row?.sessionId ?? null, project: row ? projectFor(row) : null, effort: row?.effort ?? null,
        value: scope.metric === "cost" ? cost : shown(part), tokens, rated: priced ? { tokens, cost, cacheRead: part.cacheReadTokens } : null,
      });
    });
  }
  return { facts, explained, listed: new Set(sessions.keys()) };
}

const sumOf = (facts: Fact[]) => facts.reduce((sum, fact) => sum + fact.value, 0);

function totalsBy(facts: Fact[], keyOf: (fact: Fact) => string | null | undefined, valueOf = (fact: Fact) => fact.value) {
  const totals = new Map<string, number>();
  for (const fact of facts) {
    const [key, value] = [keyOf(fact), valueOf(fact)];
    if (key !== null && key !== undefined && value > 0) totals.set(key, (totals.get(key) ?? 0) + value);
  }
  return totals;
}

const ranked = (totals: Map<string, number>) => [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
const byTokens = (fact: Fact) => fact.tokens;
const topModel = (rows: Fact[], valueOf?: (fact: Fact) => number) => ranked(totalsBy(rows, (fact) => fact.model, valueOf))[0]?.[0];
/** The model a session used most: by value, or by tokens when none of it has a price. */
const mainModel = (rows: Fact[]) => familyTokenLabel(topModel(rows) ?? topModel(rows, byTokens) ?? "Unknown model");

/** The largest spans of `days` calendar days inside `range` that share no day, largest first.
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

/** How unevenly `whole` is spread over the totals found in it. Null where they do not reach half. */
export function concentration(totals: number[], whole: number) {
  const sorted = totals.filter((value) => value > 0).sort((a, b) => b - a);
  let held = 0;
  const half = sorted.findIndex((value) => (held += value) * 2 >= whole) + 1;
  const tenth = sorted.slice(0, Math.ceil(sorted.length / 10)).reduce((sum, value) => sum + value, 0);
  return { count: sorted.length, half: half || null, topTenth: sorted.length >= 10 ? tenth / whole : null };
}

/** Stands for usage without a project or model among real keys, which are never empty. */
const unmatchedKey = "";
const effortKey = (fact: Fact) => fact.sessionId === null ? null : fact.effort ?? "unknown";
const dimensionKeys: Record<ExplorationDimension, (fact: Fact) => string | null | undefined> = {
  project: (fact) => fact.project?.key,
  model: (fact) => fact.model,
  session: (fact) => fact.sessionId,
  effort: effortKey,
};

/** Activity is any use of tokens, so what it finds does not depend on the metric, prices or cache. */
function activitySpan(facts: Fact[]) {
  const days = [...groupBy(facts, (fact) => fact.day)].map(([day, rows]) => [day, sumOf(rows)] as const).sort((a, b) => a[0].localeCompare(b[0]));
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
  const inMetric = (value: number) => scope.metric === "cost" ? value / 1e6 : value;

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
    return { ...range, total: inMetric(total), matched: scope.pathTag === "all" && total > 0 ? sumOf(rows.filter((fact) => fact.sessionId !== null)) / total : null };
  };

  const projectLabels = new Map(facts.flatMap((fact) => fact.project ? [[fact.project.key, fact.project.label] as const] : []));
  const breakdown = (rows: Fact[], dimension: ExplorationDimension): ExplorationBreakdown => {
    const order = ranked(totalsBy(rows, dimensionKeys[dimension]));
    const identified = order.reduce((sum, [, value]) => sum + value, 0);
    const parts = order.slice(0, partLimit).map(([key, value]) => {
      if (dimension === "session") {
        const own = rows.filter((fact) => fact.sessionId === key);
        return { key, label: folderOf(own[0]!), detail: mainModel(own), value: inMetric(value), listed: collection.listed.has(key) };
      }
      const label = dimension === "project" ? projectLabels.get(key)!
        : dimension === "model" ? familyTokenLabel(key)
          : key === "unknown" ? "Not recorded" : effortLabel(key);
      return { key, label, value: inMetric(value) };
    });
    return {
      count: order.length, parts,
      rest: inMetric(order.slice(partLimit).reduce((sum, [, value]) => sum + value, 0)),
      unmatched: inMetric(Math.max(0, sumOf(rows) - identified)),
    };
  };

  const byDay = totalsBy(facts, (fact) => fact.day);
  const periods = collected ? spanLengths.flatMap((days): ExplorationPeriod[] => {
    const [largest, ...next] = largestSpans(byDay, collected, days).map((span) => ({ ...span, value: inMetric(span.value) }));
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
    if (!collected || !dates) return null;
    // Days after the last collected one are not quiet days, so they count in neither period.
    const current = scope.selected ? dates : { from: shiftDateKey(collected.to, 1 - recentDays), to: collected.to };
    const length = rangeLength(current);
    const previous = { from: shiftDateKey(current.from, -length), to: shiftDateKey(current.to, -length) };
    if (previous.to < collected.from) return null;
    const [now, before] = [within(current), within(previous)];
    const compare = (dimension: ExplorationDimension, labelOf: (key: string) => string) => {
      const [after, earlier] = [now, before].map((rows) => totalsBy(rows, (fact) => dimensionKeys[dimension](fact) ?? unmatchedKey));
      return [...new Set([...after!.keys(), ...earlier!.keys()])]
        .map((key) => ({
          key, label: key === unmatchedKey ? `Not matched to a ${dimension}` : labelOf(key),
          previous: inMetric(earlier!.get(key) ?? 0), current: inMetric(after!.get(key) ?? 0),
        }))
        .filter((row) => row.current !== row.previous)
        .sort((a, b) => Math.abs(b.current - b.previous) - Math.abs(a.current - a.previous) || a.label.localeCompare(b.label))
        .slice(0, changeLimit);
    };
    return {
      current: { ...current, value: inMetric(sumOf(now)) },
      previous: { ...previous, value: inMetric(sumOf(before)) },
      previousComplete: previous.from >= collected.from,
      projects: known ? compare("project", (key) => projectLabels.get(key)!) : null,
      models: compare("model", familyTokenLabel),
    };
  };

  const bySession = known ? [...groupBy(inDates.filter((fact) => fact.sessionId !== null), (fact) => fact.sessionId!)] : [];
  const sessionTotals = totalsBy(inDates, (fact) => fact.sessionId);
  const describe = (sessionId: string, rows: Fact[]): ExplorationSession => {
    const { from, to, days } = activitySpan(rows);
    return {
      sessionId, from, to, project: folderOf(rows[0]!), model: mainModel(rows), value: inMetric(sumOf(rows)),
      days: days.map(([date, value]) => ({ date, value: inMetric(value) })), listed: collection.listed.has(sessionId),
    };
  };
  const multiDay = (): ExplorationReport["multiDay"] => {
    const long = bySession.map(([id, rows]) => ({ id, rows, days: new Set(rows.map((fact) => fact.day)).size })).filter((row) => row.days > 1);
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
      { of: "days" as const, ...concentration([...totalsBy(inDates, (fact) => fact.day).values()], sumOf(inDates)) },
      ...(known ? [
        { of: "sessions" as const, ...concentration([...sessionTotals.values()], sumOf(inDates)) },
        { of: "projects" as const, ...concentration([...totalsBy(inDates, dimensionKeys.project).values()], sumOf(inDates)) },
      ] : []),
    ].filter((row) => row.count > 0),
    largestSessions: known
      ? bySession.map(([id, rows]) => ({ id, rows, value: sumOf(rows) })).filter((row) => row.value > 0).sort((a, b) => b.value - a.value).slice(0, largestLimit).map((row) => describe(row.id, row.rows))
      : null,
    multiDay: known ? multiDay() : null,
    rhythm: known && dates ? workingRhythm(evidence.slots, facts, dates, timeZone) : null,

    periods,
    rate: ratePoints(facts, collected),
    lifecycle: known && collected ? projectLifecycle(facts, collected, inMetric) : null,
    adoption: modelAdoption(facts, collected, inMetric),
  };
}

function calendarBuckets(range: ExplorationDates, bucket: "day" | "week" | "month") {
  const buckets: ExplorationDates[] = [];
  for (let from = range.from;;) {
    const to = calendarPeriod(from, bucket)?.to;
    if (!to || to >= range.to) return [...buckets, { from, to: range.to }];
    buckets.push({ from, to });
    from = shiftDateKey(to, 1);
  }
}

function ratePoints(facts: Fact[], dates: ExplorationDates | null): ExplorationReport["rate"] {
  const length = dates ? rangeLength(dates) : 0;
  const bucket = length <= 31 ? "day" : length <= 183 ? "week" : "month";
  return {
    bucket,
    points: dates ? calendarBuckets(dates, bucket).map((range) => {
      const rows = facts.filter((fact) => fact.rated && contains(range, fact.day));
      const sum = (part: keyof NonNullable<Fact["rated"]>) => rows.reduce((total, fact) => total + fact.rated![part], 0);
      const [tokens, cost, model] = [sum("tokens"), sum("cost"), topModel(rows, byTokens)];
      return {
        ...range, tokens, cost: cost / 1e6,
        perMillion: tokens > 0 ? cost / tokens : null,
        cacheReadShare: tokens > 0 ? sum("cacheRead") / tokens : null,
        topModel: model ? familyTokenLabel(model) : null,
      };
    }) : [],
  };
}

function projectLifecycle(facts: Fact[], collected: ExplorationDates, inMetric: (value: number) => number): ExplorationReport["lifecycle"] {
  const quietBefore = shiftDateKey(collected.to, 1 - recentDays);
  const projects = [...groupBy(facts.filter((fact) => fact.project), (fact) => fact.project!.key)].map(([key, rows]) => {
    const { from, to, days } = activitySpan(rows);
    return { key, label: rows[0]!.project!.label, from, to, activeDays: days.length, value: inMetric(sumOf(rows)) };
  }).sort((a, b) => b.value - a.value);
  const quiet = projects.filter((project) => project.to < quietBefore);
  const fresh = projects.filter((project) => project.from >= quietBefore);
  return {
    total: projects.length, oneDay: projects.filter((project) => project.activeDays === 1).length,
    quiet: quiet.length, fresh: fresh.length, quietest: quiet.slice(0, partLimit), freshest: fresh.slice(0, partLimit),
  };
}

function modelAdoption(facts: Fact[], collected: ExplorationDates | null, inMetric: (value: number) => number): ExplorationReport["adoption"] {
  if (!collected) return { bucket: "week", buckets: [], models: [], more: 0 };
  // Past about a year and a half, week columns are too narrow to see.
  const bucket = rangeLength(collected) <= 560 ? "week" : "month";
  const buckets = calendarBuckets(collected, bucket);
  const groups = [...groupBy(facts.filter((fact) => fact.model), (fact) => fact.model!)]
    .map(([key, rows]) => ({ key, rows, value: sumOf(rows) }))
    .sort((a, b) => b.value - a.value);
  const models = groups.slice(0, modelLimit).map(({ key, rows, value }) => {
    const { from, to, days } = activitySpan(rows);
    const mainAgent = ranked(totalsBy(rows, (fact) => fact.agent, byTokens))[0]?.[0];
    const following = { from: shiftDateKey(to, 1), to: shiftDateKey(to, recentDays) };
    const retired = following.to <= collected.to;
    const next = retired
      ? topModel(facts.filter((fact) => fact.agent === mainAgent && contains(following, fact.day)), byTokens)
      : undefined;
    return {
      key, label: familyTokenLabel(key), from, to, activeDays: days.length, value: inMetric(value),
      buckets: buckets.map((range) => {
        const used = rows.filter((fact) => contains(range, fact.day));
        return used.length ? inMetric(sumOf(used)) : null;
      }),
      next: next ? familyTokenLabel(next) : null,
    };
  });
  return { bucket, buckets, models: models.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)), more: groups.length - models.length };
}

function workingRhythm(slots: ActivitySlot[], facts: Fact[], dates: ExplorationDates, timeZone: string): ExplorationReport["rhythm"] {
  const used = new Set(facts.map((fact) => `${fact.sessionId}\0${fact.day}`));
  const days = new Map<number, string>();
  const dayOf = (startAt: number) => {
    if (!days.has(startAt)) days.set(startAt, dateKeyInTimeZone(new Date(startAt), timeZone)!);
    return days.get(startAt)!;
  };
  // Records do not name a model, so a filter keeps the days on which a session used it.
  const own = slots.filter((slot) => used.has(`${slot.sessionId}\0${dayOf(slot.startAt)}`));
  if (!own.length) return null;
  // From every slot: a filter must not make its own quiet days look like missing records.
  const first = new Map<ActivitySlot["provider"], number>(own.map((slot) => [slot.provider, slot.startAt]));
  for (const { provider, startAt } of slots) if (startAt < (first.get(provider) ?? -Infinity)) first.set(provider, startAt);
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  let [active, parallel, peak] = [0, 0, { sessions: 0, at: 0 }];
  for (const [startAt, together] of [...groupBy(own, (slot) => slot.startAt)].sort((a, b) => a[0] - b[0])) {
    const [day, hour] = [dayOf(startAt), hourInTimeZone(new Date(startAt), timeZone)];
    if (hour === null || !contains(dates, day)) continue;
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
    since: [...first].map(([provider, at]) => ({ provider, date: dayOf(at) })).sort((a, b) => a.date.localeCompare(b.date)),
  };
}
