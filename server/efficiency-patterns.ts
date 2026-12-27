import { createHash } from "node:crypto";
import { posix, win32 } from "node:path";
import { comboKind } from "../src/combo";
import { familyOf } from "../src/model-family";
import { projectGroup, repositoryGroup } from "../src/project-grouping";
import { summarizeTokenTypes } from "../src/token-types";
import type { DashboardData, PatternReport, Session } from "../src/types";

type Source = Session & {
  provider: "anthropic" | "codex" | "antigravity";
  family: string;
  raw: number;
  day: string | null;
};

type Row = {
  session: Source;
  day: string;
  input: number;
  events: number | null;
  projectKey: string;
  price: ReturnType<typeof priceOf>;
};

const sum = (rows: Row[], value: (row: Row) => number) => rows.reduce((total, row) => total + value(row), 0);
const distinctDates = (rows: Row[]) => new Set(rows.map(row => row.day)).size;
const hasEnoughSessions = (rows: Row[]) => rows.length >= 8 && distinctDates(rows) >= 2;

function median(rows: Row[], value: (row: Row) => number) {
  const sorted = rows.map(value).sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Lexical only. Never touch the filesystem or expose a full directory as a label. */
export function comparisonDirectory(cwd: string | null) {
  // Whitespace can be part of a valid directory name. Keep it in the comparison key.
  if (!cwd?.trim()) return "";
  // A backslash is a filename character on POSIX. Only Windows roots imply Windows separators.
  // Reserve //host/share and \\host\share for UNC. A mixed prefix can be a POSIX name.
  const windows = /^(?:[a-z]:[\\/]|(?:\\\\|\/\/)[^\\/])/i.test(cwd);
  const normalized = windows ? win32.normalize(cwd).replaceAll("\\", "/") : posix.normalize(cwd);
  const path = normalized.replace(/\/+$/, "");
  return !path || path === "." || path === ".." || path.startsWith("../") || /^[a-z]:$/i.test(path) ? "" : path;
}

function recent(a: Row, b: Row) {
  return b.day.localeCompare(a.day) ||
    (Date.parse(b.session.metadata?.lastActivity ?? "") || 0) - (Date.parse(a.session.metadata?.lastActivity ?? "") || 0) ||
    a.session.sessionId.localeCompare(b.session.sessionId);
}

function example(rows: Row[], includeActivity: boolean) {
  const center = median(rows, row => row.input);
  const [row] = rows.toSorted((a, b) => Math.abs(a.input - center) - Math.abs(b.input - center) || recent(a, b));
  return sessionExample(row, includeActivity);
}

function sessionExample(row: Row, includeActivity: boolean) {
  return { id: row.session.sessionId, day: row.day, input: row.input, output: row.session.outputTokens, events: includeActivity ? row.events : null };
}

function highInput(rows: Row[]) {
  if (!hasEnoughSessions(rows)) return null;
  const baseline = median(rows, row => row.input);
  if (baseline <= 0) return null;
  const cutoff = Math.max(50_000, 2 * baseline);
  const high = rows.filter(row => row.input >= cutoff);
  if (high.length < 3 || distinctDates(high) < 2) return null;
  return { baseline, cutoff, high };
}

function activity(rows: Row[]) {
  return {
    events: median(rows, row => row.events!),
    perEvent: median(rows, row => row.input / row.events!),
  };
}

function inputEvidence(rows: Row[]) {
  const signal = highInput(rows);
  if (!signal) return null;
  const { baseline, cutoff, high } = signal;
  const rest = rows.filter(row => row.input < cutoff);
  const workflow = rest.length >= 3 && rows.every(row => row.events !== null)
    ? { high: activity(high), rest: activity(rest) } : null;
  // A checkpoint needs at least nine sessions so eight remain after this check.
  const stable = highInput(rows.toSorted((a, b) => b.input - a.input || recent(a, b)).slice(1)) !== null;
  const checkpoint = stable && workflow !== null && workflow.high.events >= 2 * workflow.rest.events
    && workflow.high.perEvent <= workflow.rest.perEvent;
  const latest = high.toSorted(recent)[0];
  return {
    baseline, cutoff, matches: high.length, dates: distinctDates(high), latest: latest.day,
    latestAt: Date.parse(latest.session.metadata?.lastActivity ?? "") || 0,
    median: median(high, row => row.input), examples: [example(high, !!workflow), example(rest, !!workflow)], workflow, checkpoint,
  };
}

type Prices = Pick<DashboardData, "rateCard" | "unpricedModels">;

function priceOf(session: Source, prices: Prices) {
  const summary = summarizeTokenTypes(
    session.modelBreakdowns.map(breakdown => ({ agent: session.agent, breakdown })),
    prices.rateCard, prices.unpricedModels,
  );
  if (!summary.costAvailable || summary.totalTokens !== session.totalTokens) return null;
  const total = summary.totalCost;
  if (!total || !Number.isFinite(total) || total <= 0 || !Number.isFinite(session.totalCost) || session.totalCost <= 0 ||
      Math.abs(total - session.totalCost) > Math.max(0.0005, session.totalCost * 0.005)) return null;
  const parts = Object.fromEntries(summary.rows.map(row => [row.type, row]));
  if (parts.input.tokens !== session.inputTokens || parts.cacheWrite.tokens !== session.cacheCreationTokens ||
      parts.cacheRead.tokens !== session.cacheReadTokens || parts.output.tokens !== session.outputTokens) return null;
  const direct = parts.input.cost!;
  const writes = parts.cacheWrite.cost!;
  return { direct, writes, total, share: (direct + writes) / total };
}

// Summing decimal rates can place an exact 50% or 10-point gap just below its threshold.
const meetsShare = (share: number, minimum: number) => share >= minimum - 1e-12;

function costMix(rows: Row[]) {
  if (!hasEnoughSessions(rows) || rows.some(row => !row.price)) return null;
  const matches = rows.filter(row => meetsShare(row.price!.share, 0.5));
  if (matches.length * 2 < rows.length || distinctDates(matches) < 2) return null;
  const direct = sum(rows, row => row.price!.direct);
  const writes = sum(rows, row => row.price!.writes);
  const total = sum(rows, row => row.price!.total);
  if (!meetsShare((direct + writes) / total, 0.5) || sum(rows, row => row.input) > sum(rows, row => row.session.raw) / 4) return null;
  return { direct, writes, median: median(rows, row => row.price!.share) };
}

type PeerStats = { baseline: number; peers: number; hasWrites: boolean };

/** Sort each family once. Exclude all checkouts of the same Projects label together. */
function peerStats(family: Row[]) {
  const result = new Map<string, PeerStats | null>();
  const sorted = family.toSorted((a, b) => (a.price?.share ?? 0) - (b.price?.share ?? 0));
  const projects = new Map<string, { indices: number[]; missing: number; writes: number; exclusiveDays: number }>();
  const owners = new Map<string, string | null>();
  let missing = 0;
  let writes = 0;
  sorted.forEach(({ projectKey, price, day, session }, index) => {
    let project = projects.get(projectKey);
    if (!project) {
      project = { indices: [], missing: 0, writes: 0, exclusiveDays: 0 };
      projects.set(projectKey, project);
    }
    project.indices.push(index);
    if (!price) { missing++; project.missing++; }
    if (session.cacheCreationTokens > 0) { writes++; project.writes++; }
    if (!owners.has(day)) owners.set(day, projectKey);
    else if (owners.get(day) !== projectKey) owners.set(day, null);
  });
  for (const key of owners.values()) {
    if (key !== null) projects.get(key)!.exclusiveDays++;
  }
  for (const [key, project] of projects) {
    const peers = sorted.length - project.indices.length;
    if (peers < 8 || owners.size - project.exclusiveDays < 2) continue;
    if (missing > project.missing) {
      result.set(key, null);
      continue;
    }
    // Each excluded row at or before the desired rank shifts that rank one slot right.
    const shareAt = (rank: number) => {
      for (const index of project.indices) {
        if (index > rank) break;
        rank++;
      }
      return sorted[rank].price!.share;
    };
    const middle = Math.floor(peers / 2);
    const baseline = peers % 2 ? shareAt(middle) : (shareAt(middle - 1) + shareAt(middle)) / 2;
    result.set(key, { baseline, peers, hasWrites: writes > project.writes });
  }
  return result;
}

function costEvidence(rows: Row[], peers: PeerStats | null | undefined) {
  if (!peers) return null;
  const mix = costMix(rows);
  if (!mix || !meetsShare(mix.median - peers.baseline, 0.1)) return null;
  const amount = (row: Row) => row.price!.direct + row.price!.writes;
  const trimmed = costMix(rows.toSorted((a, b) => amount(b) - amount(a) || recent(a, b)).slice(1));
  if (!trimmed || !meetsShare(trimmed.median - peers.baseline, 0.1)) return null;
  return { ...mix, ...peers, hasWrites: peers.hasWrites || rows.some(row => row.session.cacheCreationTokens > 0) };
}

function costExample(rows: Row[], center: number) {
  const distance = (row: Row) => Math.abs(row.price!.share - center);
  const representative = rows.reduce((best, row) =>
    (distance(row) - distance(best) || recent(row, best)) < 0 ? row : best);
  return { ...sessionExample(representative, false), share: representative.price!.share };
}

const tally = () => ({ sessions: 0, tokens: 0, recordedCost: 0 });
function count(target: ReturnType<typeof tally>, session: Source) {
  target.sessions++;
  target.tokens += session.raw;
  if (Number.isFinite(session.totalCost) && session.totalCost > 0) target.recordedCost += session.totalCost;
}

/** Independent of the paginated session rules. Keep directories and per-session prices local. */
export function efficiencyPatterns(sessions: Source[], prices: Prices, events: ReadonlyMap<string, number>): PatternReport {
  const coverage = {
    missing: tally(), mixed: tally(), nonInteractive: tally(), small: tally(),
    eligible: tally(), reconciled: tally(), groups: 0, pricedGroups: 0, missingPeerPrices: 0,
  };
  const groups = new Map<string, Row[]>();
  const families = new Map<string, Row[]>();
  const seen = new Set<string>();
  for (const session of sessions) {
    if (seen.has(session.sessionId)) continue;
    seen.add(session.sessionId);
    const directory = comparisonDirectory(session.cwd);
    const models = session.modelBreakdowns.filter(m => m.inputTokens + m.outputTokens + m.cacheReadTokens + m.cacheCreationTokens > 0);
    if (!directory || !session.day || !models.length || session.raw <= 0) {
      count(coverage.missing, session);
      continue;
    }
    if (comboKind(session.family) !== "interactive" || models.some(model => comboKind(model.modelName) !== "interactive")) {
      count(coverage.nonInteractive, session);
      continue;
    }
    if (models.some(model => familyOf(model.modelName) !== session.family)) {
      count(coverage.mixed, session);
      continue;
    }
    const family = JSON.stringify([session.provider, session.family]);
    const key = JSON.stringify([directory, family]);
    const observations = events.get(session.sessionId);
    const row: Row = {
      session, day: session.day, input: session.inputTokens + session.cacheCreationTokens,
      events: session.provider !== "codex" && observations && Number.isSafeInteger(observations) && observations > 0 ? observations : null,
      projectKey: repositoryGroup(directory).key, price: priceOf(session, prices),
    };
    if (!groups.has(key)) groups.set(key, []);
    if (!families.has(family)) families.set(family, []);
    groups.get(key)!.push(row);
    families.get(family)!.push(row);
  }

  const baselines = new Map([...families].map(([key, rows]) => [key, peerStats(rows)]));
  const candidates = [...groups].flatMap(([key, rows]) => {
    if (!hasEnoughSessions(rows)) {
      for (const row of rows) count(coverage.small, row.session);
      return [];
    }
    coverage.groups++;
    for (const row of rows) count(coverage.eligible, row.session);
    if (rows.every(row => row.price)) {
      coverage.pricedGroups++;
      for (const row of rows) count(coverage.reconciled, row.session);
    }
    const { provider, family, cwd } = rows[0].session;
    const input = inputEvidence(rows);
    const peers = baselines.get(JSON.stringify([provider, family]))!.get(rows[0].projectKey);
    if (peers === null) coverage.missingPeerPrices++;
    const cost = costEvidence(rows, peers);
    if (!input && !cost) return [];
    const project = projectGroup(comparisonDirectory(cwd));
    return [{
      id: createHash("sha256").update(key).digest("hex").slice(0, 16),
      project: project.label, automation: project.automation, provider, family,
      hasWrites: rows.some(row => row.session.cacheCreationTokens > 0),
      sessions: rows.length, input, cost, rows,
    }];
  });
  const costGap = (pattern: (typeof candidates)[number]) => pattern.cost ? pattern.cost.median - pattern.cost.baseline : 0;
  candidates.sort((a, b) =>
    Number(!!b.input?.checkpoint) - Number(!!a.input?.checkpoint) ||
    (b.input?.dates ?? 0) - (a.input?.dates ?? 0) ||
    (b.input?.matches ?? 0) - (a.input?.matches ?? 0) ||
    (b.input?.latest ?? "").localeCompare(a.input?.latest ?? "") ||
    (b.input?.latestAt ?? 0) - (a.input?.latestAt ?? 0) ||
    (a.input || b.input ? 0 : costGap(b) - costGap(a)) || a.id.localeCompare(b.id));
  const patterns = candidates.slice(0, 6);
  // A cost-only comparison needs peers outside its project. Narrowing to that project to
  // find it would erase the baseline, so reserve a slot for the largest cost gap.
  if (!patterns.some(pattern => pattern.cost)) {
    let cost: (typeof candidates)[number] | undefined;
    for (const candidate of candidates) {
      if (candidate.cost && (!cost || costGap(candidate) > costGap(cost))) cost = candidate;
    }
    if (cost) patterns[patterns.length - 1] = cost;
  }
  // The six displayed cards can include different directories with the same Projects
  // label. Use the short distinguishing prefix from the opaque ID, never a path.
  const displayed = patterns.map(({ rows, ...summary }) => {
    // Only inspect peer examples for the bounded set of displayed cost-only cards.
    // A combined card already has two within-directory input examples.
    const { input, cost, provider, family } = summary;
    const examples = cost && !input ? [
      costExample(rows, cost.median),
      costExample(families.get(JSON.stringify([provider, family]))!.filter(row => row.projectKey !== rows[0].projectKey), cost.baseline),
    ] : null;
    const pattern = { ...summary, cost: cost && { ...cost, examples } };
    const others = patterns.filter(other => other.id !== pattern.id && other.project === pattern.project &&
      other.provider === pattern.provider && other.family === pattern.family);
    if (!others.length) return pattern;
    let length = 4;
    while (length < pattern.id.length && others.some(other => other.id.startsWith(pattern.id.slice(0, length)))) length++;
    return { ...pattern, project: `${pattern.project} · Folder ${pattern.id.slice(0, length)}` };
  });
  return { coverage, count: candidates.length, patterns: displayed };
}
