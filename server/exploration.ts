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
  Session,
} from "../src/types";
import { addOneHourWrites } from "../src/types";
import { familyToken, familyTokenLabel } from "../src/agent-filter";
import { effortLabel } from "../src/combo";
import { familyOf } from "../src/model-family";
import { repositoryGroup } from "../src/project-grouping";
import { OTHER_PROVIDER, providerFromAgent } from "../src/provider";
import { dateKeyInTimeZone, hourInTimeZone, systemTimeZone } from "../src/reporting-time";
import { availableDateRange, calendarPeriod, rangeLength, shiftDateKey, validDateKey, validDateRange } from "../src/time-range";
import { decomposeModelRow } from "../src/token-types";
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
/** Costs are whole billionths of a dollar here, so sums are exact and no token rounds to free. */
const dollar = 1e9;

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

/** Rows kept from before indexing was turned off stay out, as they do everywhere else. Warp records
 * its activity without the index. */
export function explorationEvidence(phase: EffortIndexStatus["phase"], timeZone = systemTimeZone()): ExplorationEvidence {
  const families = getSessionFamilies();
  return {
    detail: phase === "disabled" ? "off" : phase === "indexing" ? "indexing" : phase === "error" ? "failed" : "ready",
    usage: phase === "disabled" ? [] : queryUsageIndex(),
    slots: getActivitySlots(slotMs, timeZone).map((slot) => ({ ...slot, sessionId: families.get(slot.sessionId) ?? slot.sessionId })),
  };
}

const buckets = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens"] as const;
type Tokens = Pick<ModelBreakdown, (typeof buckets)[number]>;
type Project = { key: string; label: string };
/** One day's usage of one model by one agent, as ccusage counted it. `model` is null for what it did
 * not break down. */
type Cell = Tokens & Pick<ModelBreakdown, "cacheCreation1hTokens"> & { agent: string; day: string; model: string | null; cost: number };
/** A session's share of a cell. `sessionId` is null for the part no indexed session explains, and
 * `project` also for a session without a folder. */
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

/** Splits a whole amount by weight into whole parts that add up to it. The last part takes all of it
 * when nothing has a weight. */
function split(amount: number, weights: number[]) {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let [seen, given] = [0, 0];
  return weights.map((weight, index) => {
    seen += weight;
    const share = total > 0 ? seen / total : index === weights.length - 1 ? 1 : 0;
    const part = Math.round(amount * share) - given;
    given += part;
    return part;
  });
}

/** Divides ccusage's tokens between the rows that break them down, one token type at a time. The
 * last part is what they leave; rows that add up to more are scaled down, so its total holds. */
function reconcile(whole: Tokens, rows: Tokens[]) {
  const parts = [...rows, whole].map(noTokens);
  for (const bucket of buckets) {
    const indexed = rows.map((row) => row[bucket]);
    const left = Math.max(0, whole[bucket] - indexed.reduce((sum, value) => sum + value, 0));
    split(whole[bucket], [...indexed, left]).forEach((value, index) => { parts[index]![bucket] = value; });
  }
  return parts;
}

const costTypes = { inputTokens: "input", outputTokens: "output", cacheReadTokens: "cacheRead", cacheCreationTokens: "cacheWrite" } as const;

/** Divides ccusage's cost of a cell between its `reconcile` parts, each token type with its own share.
 * Null where the rate card does not explain that cost; nothing is priced here. */
function costByType(cell: Cell, parts: Tokens[], rate: ModelRate | null, unpriced: boolean) {
  const { costs } = decomposeModelRow({ ...cell, modelName: cell.model ?? "", cost: cell.cost / dollar }, rate, unpriced);
  return costs && split(cell.cost, parts.map((part) => buckets.reduce((sum, bucket) => cell[bucket] > 0 ? sum + costs[costTypes[bucket]] * part[bucket] / cell[bucket] : sum, 0)));
}

function projectOf(cwd: string | null | undefined): Project | null {
  const path = cwd?.replace(/\/+$/, "");
  if (!path) return null;
  const { key, label } = repositoryGroup(path);
  return { key, label };
}
const folderOf = (fact: Fact) => fact.project?.label ?? "Unknown folder";

/** Warp names a model this when its database does not. */
const unnamedModel = "Unknown model";
const modelName = (name: string) => name === unnamedModel ? "" : name;

/** The Agent filter, for usage and activity alike. It can select Warp's unnamed model by that name. */
function selects(scope: ExplorationScope, agent: string, model: string | null) {
  if (scope.providers.length === 0 && scope.modelFamilies.length === 0) return true;
  const provider = providerFromAgent(agent);
  const name = model || (provider === "warp" ? unnamedModel : null);
  return scope.providers.includes(provider ?? OTHER_PROVIDER) || (name !== null && scope.modelFamilies.includes(familyToken(agent, familyOf(name))));
}

/** Warp has no index. Its daily rows are its conversations dated by last activity, so the same
 * conversations explain them completely. */
function warpUsage(data: DashboardData, timeZone: string): UsageIndexRow[] {
  return data.sessions.flatMap((session) => {
    const day = providerFromAgent(session.agent) === "warp" ? sessionDate(session, timeZone) : null;
    return day ? session.modelBreakdowns.map((model) => ({
      ...model, sessionId: session.sessionId, agent: session.agent, cwd: session.cwd, day, model: modelName(model.modelName), effort: null,
    })) : [];
  });
}

/** ccusage's daily rows by agent, day and model. A row's own totals hold even where its models add up
 * to less or more. */
function dailyCells(data: DashboardData) {
  const cells = new Map<string, Cell>();
  for (const day of data.daily) {
    for (const source of day.agents?.length ? day.agents : [day]) {
      const models = source.modelBreakdowns;
      const left = source.totalCost - models.reduce((sum, model) => sum + model.cost, 0);
      // What rounds to nothing is only how the models' costs add up in floating point.
      const costs = split(Math.round(source.totalCost * dollar), [...models.map((model) => model.cost * dollar), Math.max(0, Math.round(left * dollar))]);
      reconcile(source, models).forEach((part, index) => {
        const model = modelName(models[index]?.modelName ?? "");
        const key = cellKey(source.agent, day.period, model);
        const cell = cells.get(key) ?? { agent: source.agent, day: day.period, model: model || null, cost: 0, ...noTokens(), cacheCreation1hTokens: 0 };
        cell.cost += costs[index]!;
        for (const bucket of buckets) cell[bucket] += part[bucket];
        if (part.cacheCreationTokens > 0) addOneHourWrites(cell, models[index] ?? {});
        cells.set(key, cell);
      });
    }
  }
  return cells;
}
const cellKey = (agent: string, day: string, model: string) => `${providerFromAgent(agent) ?? agent}\0${day}\0${model}`;

function collectFacts(data: DashboardData, scope: ExplorationScope, usage: UsageIndexRow[]) {
  const sessions = new Map(data.sessions.map((session) => [session.sessionId, session]));
  const unpriced = new Set(data.unpricedModels);
  const indexed = groupBy(usage, (row) => cellKey(row.agent, row.day, row.model));
  const projects = new Map<string, Project | null>();
  const projectFor = (row: UsageIndexRow) => {
    const cwd = sessions.get(row.sessionId)!.cwd ?? row.cwd ?? "";
    if (!projects.has(cwd)) projects.set(cwd, projectOf(cwd));
    return projects.get(cwd)!;
  };
  const shown = scope.cache === "include" ? allTokens : (row: Tokens) => row.inputTokens + row.outputTokens;
  const cells = [...dailyCells(data)].filter(([, cell]) => selects(scope, cell.agent, cell.model)).map(([key, cell]) => {
    const rows = indexed.get(key) ?? [];
    const parts = reconcile(cell, rows);
    const missingPrice = Boolean(cell.model && unpriced.has(cell.model));
    return {
      cell, rows, parts, missingPrice, costs: costByType(cell, parts, (cell.model && data.rateCard.models[cell.model]) || null, missingPrice),
      sharers: new Set(parts.flatMap((part, index) => allTokens(part) > 0 ? [rows[index]?.sessionId] : [])).size,
    };
  });
  // Who used a day alone pays for all of it, so the days that leave the least doubt come first.
  cells.sort((a, b) => a.sharers - b.sharers);
  const chargedCost = sessionCharges(sessions, cells);
  const facts: Fact[] = [];
  for (const { cell, rows, parts, missingPrice, costs } of cells) {
    const model = cell.model && familyToken(cell.agent, familyOf(cell.model));
    const priced = cell.cost > 0 && !missingPrice && providerFromAgent(cell.agent) !== "warp";
    const shares = costs ?? chargedCost(cell, rows, parts);
    parts.forEach((part, index) => {
      const [tokens, cost, row] = [allTokens(part), shares[index]!, rows[index]];
      if (tokens === 0 && cost === 0) return;
      if (scope.pathTag !== "all" && !(row && sessions.get(row.sessionId)!.pathTags.includes(scope.pathTag))) return;
      // Without the rest of the day, a part whose cost is not matched has no rate. It is not free.
      const rated = priced && (cost > 0 || costs !== null || scope.pathTag === "all");
      facts.push({
        day: cell.day, agent: cell.agent, model, sessionId: row?.sessionId ?? null, project: row ? projectFor(row) : null, effort: row?.effort ?? null,
        value: scope.metric === "cost" ? cost : shown(part), tokens, rated: rated ? { tokens, cost, cacheRead: part.cacheReadTokens } : null,
      });
    });
  }
  const agents = new Set(cells.filter(({ cell }) => allTokens(cell) > 0 || cell.cost > 0).map(({ cell }) => providerFromAgent(cell.agent)));
  return { facts, warpOnly: agents.size === 1 && agents.has("warp") };
}

/** Divides the cost of a cell that the rate card does not explain. A session gets no more than what
 * ccusage charged it for the model. That charge covers all its days: the explained ones use it first,
 * then each other day takes its share of what is left. Call it once for each cell without `costs`. */
function sessionCharges(sessions: Map<string, Session>, cells: Array<{ rows: UsageIndexRow[]; parts: Tokens[]; costs: number[] | null }>) {
  // `counted` is ccusage's token count and `indexed` the index's; both are what no day has used yet.
  type Charge = { cost: number; counted: number; indexed: number };
  const charges = new Map<string, Charge>();
  const chargeOf = (row: UsageIndexRow) => {
    const key = `${row.sessionId}\0${row.model}`;
    const own = sessions.get(row.sessionId)!.modelBreakdowns.find((model) => modelName(model.modelName) === row.model);
    const charge = charges.get(key) ?? { cost: Math.round((own?.cost ?? 0) * dollar), counted: own ? allTokens(own) : 0, indexed: 0 };
    charges.set(key, charge);
    return charge;
  };
  const use = (charge: Charge, cost: number, tokens: number) => {
    charge.cost = Math.max(0, charge.cost - cost);
    charge.counted -= tokens;
    charge.indexed -= tokens;
  };
  for (const { rows, parts } of cells) rows.forEach((row, index) => { chargeOf(row).indexed += allTokens(parts[index]!); });
  for (const { rows, parts, costs } of cells) if (costs) rows.forEach((row, index) => use(chargeOf(row), costs[index]!, allTokens(parts[index]!)));
  const add = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  const upTo = (amount: number, limits: number[]) => split(Math.min(amount, add(limits)), limits);

  return (cell: Cell, rows: UsageIndexRow[], parts: Tokens[]) => {
    const tokens = parts.map(allTokens);
    // One entry for each session that used this day. It has a row for each effort.
    const used = [...rows.keys()].filter((index) => tokens[index]! > 0);
    const own = [...groupBy(used, (index) => chargeOf(rows[index]!))].map(([charge, indexes]) => ({ charge, indexes, tokens: add(indexes.map((index) => tokens[index]!)) }));
    const given = upTo(cell.cost, own.map(({ charge, tokens }) => Math.floor(charge.cost * tokens / Math.max(charge.counted, charge.indexed))));
    own.forEach(({ charge, tokens }, index) => use(charge, given[index]!, tokens));
    // One day can cost more per token than the session's others. What the day's unmatched tokens do
    // not account for belongs to its sessions, as far as their charges go.
    const spare = cell.cost - add(given) - Math.ceil(cell.cost * tokens.at(-1)! / Math.max(1, add(tokens)));
    upTo(Math.max(0, spare), own.map(({ charge }) => charge.cost)).forEach((more, index) => { given[index]! += more; use(own[index]!.charge, more, 0); });
    let left = cell.cost - add(given);
    // A billionth per session is how ccusage's daily and session costs round, not unmatched cost.
    if (tokens.at(-1) === 0 && left > 0 && left <= own.length) {
      given[given.indexOf(Math.max(...given))]! += left;
      left = 0;
    }
    const shares = parts.map(() => 0);
    shares[rows.length] = left;
    own.forEach(({ indexes }, index) => split(given[index]!, indexes.map((row) => tokens[row]!)).forEach((share, at) => { shares[indexes[at]!] = share; }));
    return shares;
  };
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
const dimensionKeys: Record<ExplorationDimension, (fact: Fact) => string | null | undefined> = {
  project: (fact) => fact.project?.key,
  model: (fact) => fact.model,
  session: (fact) => fact.sessionId,
  effort: (fact) => fact.effort,
};

/** Activity is any use of tokens, so what it finds does not depend on the metric, prices or cache. */
function activitySpan(facts: Fact[]) {
  const days = [...groupBy(facts, (fact) => fact.day)].map(([day, rows]) => [day, sumOf(rows)] as const).sort((a, b) => a[0].localeCompare(b[0]));
  return { from: days[0]![0], to: days.at(-1)![0], days };
}

export function buildExploration(data: DashboardData, scope: ExplorationScope, evidence: ExplorationEvidence): ExplorationReport {
  const timeZone = data.timeZone || systemTimeZone();
  // The index keeps rows of sessions that have left ccusage's totals, so those explain none of them.
  const listed = new Set(data.sessions.map((session) => session.sessionId));
  const usage = [...evidence.usage.filter((row) => listed.has(row.sessionId)), ...warpUsage(data, timeZone)];
  const collection = collectFacts(data, scope, usage);
  const { warpOnly } = collection;
  // Warp's usage is complete without the index, so its state says nothing about Warp alone.
  const detail = warpOnly ? "ready" : evidence.detail;
  const known = detail !== "off";
  // A path tag belongs to a session, so without sessions there is nothing honest to total.
  const facts = known || scope.pathTag === "all" ? collection.facts : [];
  const inMetric = (value: number) => scope.metric === "cost" ? value / dollar : value;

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
    return {
      ...range, total: inMetric(total), activeDays: new Set(rows.map((fact) => fact.day)).size,
      placed: known && scope.pathTag === "all" && total > 0 ? sumOf(rows.filter((fact) => fact.project)) / total : null,
    };
  };

  const projectLabels = new Map(facts.flatMap((fact) => fact.project ? [[fact.project.key, fact.project.label] as const] : []));
  const breakdown = (rows: Fact[], dimension: ExplorationDimension): ExplorationBreakdown => {
    const order = ranked(totalsBy(rows, dimensionKeys[dimension]));
    const identified = order.reduce((sum, [, value]) => sum + value, 0);
    const parts = order.slice(0, partLimit).map(([key, value]) => {
      if (dimension === "session") {
        const own = rows.filter((fact) => fact.sessionId === key);
        return { key, label: folderOf(own[0]!), detail: mainModel(own), value: inMetric(value) };
      }
      const label = dimension === "project" ? projectLabels.get(key)! : dimension === "model" ? familyTokenLabel(key) : effortLabel(key);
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

  const bySession = known ? heaviest(inDates.filter((fact) => fact.sessionId !== null), (fact) => fact.sessionId!) : [];
  const sessionTotals = totalsBy(inDates, (fact) => fact.sessionId);
  const describe = (sessionId: string, rows: Fact[]): ExplorationSession => {
    const { from, to, days } = activitySpan(rows);
    return {
      sessionId, from, to, project: folderOf(rows[0]!), model: mainModel(rows), value: inMetric(sumOf(rows)),
      days: days.map(([date, value]) => ({ date, value: inMetric(value) })),
    };
  };
  const multiDay = (): ExplorationReport["multiDay"] => {
    const long = bySession.map((session) => ({ ...session, days: new Set(session.rows.map((fact) => fact.day)).size })).filter((session) => session.days > 1);
    const attributed = [...sessionTotals.values()].reduce((sum, value) => sum + value, 0);
    return {
      count: long.length, of: bySession.length,
      share: attributed > 0 ? long.reduce((sum, session) => sum + session.value, 0) / attributed : null,
      longest: Math.max(0, ...long.map((session) => session.days)),
      sessions: long.sort((a, b) => b.days - a.days).slice(0, sessionLimit).map((session) => describe(session.key, session.rows)),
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
      ? bySession.filter((session) => session.value > 0).slice(0, largestLimit).map((session) => describe(session.key, session.rows))
      : null,
    multiDay: known ? multiDay() : null,
    // The slots hold no transcript activity while the index is off, only what is recorded without it.
    rhythm: collected && workingRhythm(data, scope, evidence.slots, usage, timeZone),

    periods,
    rate: ratePoints(facts, collected),
    lifecycle: known && collected ? projectLifecycle(facts, collected, inMetric) : null,
    // A model filter can leave out what followed a model.
    adoption: modelAdoption(facts, scope.modelFamilies.length ? collectFacts(data, { ...scope, providers: [], modelFamilies: [] }, usage).facts : facts, collected, inMetric),
  };
}

function calendarBuckets(range: ExplorationDates, bucket: "day" | "week" | "month") {
  const buckets: ExplorationDates[] = [];
  for (let from = range.from;;) {
    const to = calendarPeriod(from, bucket)?.to;
    // The last week of the calendar ends past the last date a key can hold.
    if (!validDateKey(to) || to >= range.to) return [...buckets, { from, to: range.to }];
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
        ...range, tokens, cost: cost / dollar,
        perMillion: tokens > 0 ? cost / dollar / tokens * 1e6 : null,
        cacheReadShare: tokens > 0 ? sum("cacheRead") / tokens : null,
        topModel: model ? familyTokenLabel(model) : null,
      };
    }) : [],
  };
}

/** Largest first. Usage without a value in this metric still ranks by its tokens. */
function heaviest(facts: Fact[], keyOf: (fact: Fact) => string) {
  return [...groupBy(facts, keyOf)]
    .map(([key, rows]) => ({ key, rows, value: sumOf(rows), tokens: rows.reduce((sum, fact) => sum + fact.tokens, 0) }))
    .sort((a, b) => b.value - a.value || b.tokens - a.tokens || a.key.localeCompare(b.key));
}

function projectLifecycle(facts: Fact[], collected: ExplorationDates, inMetric: (value: number) => number): ExplorationReport["lifecycle"] {
  const quietBefore = shiftDateKey(collected.to, 1 - recentDays);
  const projects = heaviest(facts.filter((fact) => fact.project), (fact) => fact.project!.key).map(({ key, rows, value }) => {
    const { from, to, days } = activitySpan(rows);
    return { key, label: rows[0]!.project!.label, from, to, activeDays: days.length, value: inMetric(value) };
  });
  const quiet = projects.filter((project) => project.to < quietBefore);
  const fresh = projects.filter((project) => project.from >= quietBefore);
  return {
    total: projects.length, oneDay: projects.filter((project) => project.activeDays === 1).length,
    quiet: quiet.length, fresh: fresh.length, quietest: quiet.slice(0, partLimit), freshest: fresh.slice(0, partLimit),
  };
}

function modelAdoption(facts: Fact[], everyModel: Fact[], collected: ExplorationDates | null, inMetric: (value: number) => number): ExplorationReport["adoption"] {
  if (!collected) return { bucket: "week", buckets: [], models: [], more: 0 };
  // Past about a year and a half, week columns are too narrow to see.
  const bucket = rangeLength(collected) <= 560 ? "week" : "month";
  const buckets = calendarBuckets(collected, bucket);
  const groups = heaviest(facts.filter((fact) => fact.model), (fact) => fact.model!);
  const models = groups.slice(0, modelLimit).map(({ key, rows, value }) => {
    const { from, to, days } = activitySpan(rows);
    const mainAgent = ranked(totalsBy(rows, (fact) => fact.agent, byTokens))[0]?.[0];
    const following = { from: shiftDateKey(to, 1), to: shiftDateKey(to, recentDays) };
    const retired = following.to <= collected.to;
    const next = retired
      ? topModel(everyModel.filter((fact) => fact.agent === mainAgent && contains(following, fact.day)), byTokens)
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

function workingRhythm(
  data: DashboardData, scope: ExplorationScope, slots: ActivitySlot[], usage: UsageIndexRow[], timeZone: string,
): ExplorationReport["rhythm"] {
  const sessions = new Map(data.sessions.map((session) => [session.sessionId, session]));
  const days = new Map<number, string>();
  const dayOf = (startAt: number) => {
    if (!days.has(startAt)) days.set(startAt, dateKeyInTimeZone(new Date(startAt), timeZone)!);
    return days.get(startAt)!;
  };
  // As with usage, a session that has left ccusage's totals counts nowhere.
  const recorded = slots.filter((slot) => sessions.has(slot.sessionId));
  // Records name no model, so a model keeps the days on which a session used it: from the index, not
  // from ccusage's days, which can lack it. Warp's usage is all dated by the conversation's last day.
  const dayKey = (sessionId: string, provider: string | null, day: string) => provider === "warp" ? sessionId : `${sessionId}\0${day}`;
  const used = new Set(usage.filter((row) => selects(scope, row.agent, row.model)).map((row) => dayKey(row.sessionId, providerFromAgent(row.agent), row.day)));
  const everyAgent = scope.providers.length === 0 && scope.modelFamilies.length === 0;
  const own = recorded.filter((slot) => (scope.pathTag === "all" || sessions.get(slot.sessionId)!.pathTags.includes(scope.pathTag))
    && (everyAgent || scope.providers.includes(slot.provider) || used.has(dayKey(slot.sessionId, slot.provider, dayOf(slot.startAt)))));
  if (!own.length) return null;
  // From every record: a filter must not make its own quiet days look like missing ones.
  const first = new Map<ActivitySlot["provider"], number>(own.map((slot) => [slot.provider, slot.startAt]));
  for (const { provider, startAt } of recorded) if (startAt < (first.get(provider) ?? -Infinity)) first.set(provider, startAt);
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  let [active, parallel, peak, from, to] = [0, 0, { sessions: 0, at: 0 }, "", ""];
  for (const [startAt, together] of [...groupBy(own, (slot) => slot.startAt)].sort((a, b) => a[0] - b[0])) {
    const [day, hour] = [dayOf(startAt), hourInTimeZone(new Date(startAt), timeZone)];
    // Activity has its own days: Warp dates a whole conversation's usage by the last of them.
    if (hour === null || (scope.selected && !contains(scope.selected, day))) continue;
    // Subagents share their parent's id, so one session's helpers never count as parallel work.
    const running = new Set(together.map((slot) => slot.sessionId)).size;
    active += 1;
    from ||= day;
    to = day;
    if (running > 1) parallel += 1;
    if (running > peak.sessions) peak = { sessions: running, at: startAt };
    grid[weekdayRow(day)]![hour]! += slotMs / 60_000;
  }
  if (!active) return null;
  return {
    from, to, grid, activeMinutes: active * slotMs / 60_000, parallelShare: parallel / active, peak,
    since: [...first].map(([provider, at]) => ({ provider, date: dayOf(at) })).sort((a, b) => a.date.localeCompare(b.date)),
  };
}
