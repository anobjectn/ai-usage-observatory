import { db } from "./store";
import { getSessionFamilies } from "./path-indexer";
import type { EffortUsageRow, EmbeddedQuotaObservation } from "./effort-parse";
import type { EffortGroup } from "../src/types";

/** This module is the only place internal empty-string sentinels ('' date / '' model / ''
 * effort) become typed nulls. Nothing above it should ever compare against ''. */
export type EffortSessionState = {
  sessionId: string;
  parserVersion: number;
  sourceSize: number;
  sourceMtime: number;
  sourceIdentity: string | null;
  lastOffset: number;
  resumeHash: string;
  currentEffort: string | null;
  currentModel: string | null;
  lastUsageKey: string | null;
  codexSessionKey: string | null;
  codexReplaying: boolean;
  /** Cumulative total and fork replay position, as JSON; see `CodexUsageState`. */
  codexUsageState: string | null;
  observations: number;
  unknownObservations: number;
  observedUsageTokens: number;
  attributedTokens: number;
  parseErrors: number;
  contextGaps: number;
  skippedBytes: number;
  coverageState: string;
  lastIndexedAt: string;
};

export type EffortMeta = {
  enabled: boolean;
  indexVersion: number;
  indexedAt: string | null;
  lastError: string | null;
};

export type EffortQuery = {
  group: EffortGroup;
  /** null means "every indexed session"; an empty array means "no session matched". */
  sessionIds: string[] | null;
  /** Inclusive lower bound on calendar activity; only used by the timeline basis. */
  fromDate: string | null;
  /** Inclusive upper bound on calendar activity; only used by the timeline basis. */
  toDate: string | null;
  agents: Array<"claude" | "codex" | "antigravity"> | null;
  model: string | null;
};

export type EffortGroupedRow = {
  key: string;
  effort: string | null;
  observations: number;
  tokens: number;
  outputTokens: number;
  /** Provider-reported reasoning tokens inside `outputTokens`; Codex and Antigravity report them. */
  reasoningOutputTokens: number;
  /** Usage events that carried a reasoning field at all, so a zero can be told from "not reported". */
  reasoningReportedEvents: number;
};

export function getEffortMeta(): EffortMeta {
  const row = db.query("SELECT enabled, index_version, indexed_at, last_error FROM effort_index_meta WHERE id = 1").get() as
    { enabled: number; index_version: number; indexed_at: string | null; last_error: string | null } | null;
  return {
    enabled: Boolean(row?.enabled),
    indexVersion: Number(row?.index_version ?? 0),
    indexedAt: row?.indexed_at ?? null,
    lastError: row?.last_error ?? null,
  };
}

/** Advances whenever derived data is deleted. An indexing pass captures it before reading and
 * passes it with every span; a span from an older generation is discarded, so a pass that was
 * already in flight cannot write rows back into the emptied tables. */
let derivedGeneration = 0;

export function effortGeneration() {
  return derivedGeneration;
}

export function setEffortEnabled(enabled: boolean) {
  db.query("UPDATE effort_index_meta SET enabled = ?, index_version = index_version + 1, last_error = NULL WHERE id = 1").run(enabled ? 1 : 0);
  return getEffortMeta();
}

/** Effort responses and their ETags carry the index phase, and clients reload on a version
 * change. So a change of stored error advances the version; writing the same error again does
 * not. */
export function setEffortError(error: string | null) {
  db.query(`UPDATE effort_index_meta SET last_error = ?1,
    index_version = index_version + (CASE WHEN last_error IS ?1 THEN 0 ELSE 1 END) WHERE id = 1`).run(error);
}

/** `changed` is true when the run that ended indexed something. The phase then moves from
 * "indexing" to "ready", which responses built during the run do not show. */
export function markEffortIndexed(changed = false) {
  db.query(`UPDATE effort_index_meta SET indexed_at = CURRENT_TIMESTAMP,
    index_version = index_version + ? WHERE id = 1`).run(changed ? 1 : 0);
}

function stateRow(row: Record<string, unknown>): EffortSessionState {
  return {
    sessionId: String(row.session_id),
    parserVersion: Number(row.parser_version),
    sourceSize: Number(row.source_size),
    sourceMtime: Number(row.source_mtime),
    sourceIdentity: row.source_identity === null ? null : String(row.source_identity),
    lastOffset: Number(row.last_offset),
    resumeHash: String(row.resume_hash),
    currentEffort: row.current_effort === null ? null : String(row.current_effort),
    currentModel: row.current_model === null ? null : String(row.current_model),
    lastUsageKey: row.last_usage_key === null || row.last_usage_key === undefined ? null : String(row.last_usage_key),
    codexSessionKey: row.codex_session_key === null || row.codex_session_key === undefined ? null : String(row.codex_session_key),
    codexReplaying: Boolean(row.codex_replaying),
    codexUsageState: row.codex_usage_state === null || row.codex_usage_state === undefined ? null : String(row.codex_usage_state),
    observations: Number(row.observations),
    unknownObservations: Number(row.unknown_observations),
    observedUsageTokens: Number(row.observed_usage_tokens),
    attributedTokens: Number(row.attributed_tokens),
    parseErrors: Number(row.parse_errors),
    contextGaps: Number(row.context_gaps),
    skippedBytes: Number(row.skipped_bytes),
    coverageState: String(row.coverage_state),
    lastIndexedAt: String(row.last_indexed_at),
  };
}

export function getEffortStates(): Map<string, EffortSessionState> {
  const rows = db.query("SELECT * FROM session_effort_state").all() as Array<Record<string, unknown>>;
  return new Map(rows.map((row) => [String(row.session_id), stateRow(row)]));
}

export function getEffortState(sessionId: string): EffortSessionState | null {
  const row = db.query("SELECT * FROM session_effort_state WHERE session_id = ?").get(sessionId) as Record<string, unknown> | null;
  return row ? stateRow(row) : null;
}

export function getEffortCounters() {
  const row = db.query(`SELECT COUNT(*) AS sessions,
      COALESCE(SUM(parse_errors), 0) AS parse_errors,
      COALESCE(SUM(context_gaps), 0) AS context_gaps,
      COALESCE(SUM(skipped_bytes), 0) AS skipped_bytes,
      COALESCE(SUM(last_offset), 0) AS indexed_bytes
    FROM session_effort_state`).get() as Record<string, number>;
  return {
    indexedSessions: Number(row.sessions),
    parseErrors: Number(row.parse_errors),
    contextGaps: Number(row.context_gaps),
    skippedBytes: Number(row.skipped_bytes),
    indexedBytes: Number(row.indexed_bytes),
  };
}

const upsertUsage = db.query(`INSERT INTO session_effort_usage
  (session_id, occurred_on, model, effort, observations, input_tokens, cache_read_tokens, cache_creation_tokens, output_tokens, reasoning_output_tokens, reasoning_reported_events, total_tokens)
  VALUES ($session, $occurredOn, $model, $effort, $observations, $input, $cacheRead, $cacheCreation, $output, $reasoning, $reasoningEvents, $total)
  ON CONFLICT(session_id, occurred_on, model, effort) DO UPDATE SET
    observations = session_effort_usage.observations + excluded.observations,
    input_tokens = session_effort_usage.input_tokens + excluded.input_tokens,
    cache_read_tokens = session_effort_usage.cache_read_tokens + excluded.cache_read_tokens,
    cache_creation_tokens = session_effort_usage.cache_creation_tokens + excluded.cache_creation_tokens,
    output_tokens = session_effort_usage.output_tokens + excluded.output_tokens,
    reasoning_output_tokens = session_effort_usage.reasoning_output_tokens + excluded.reasoning_output_tokens,
    reasoning_reported_events = session_effort_usage.reasoning_reported_events + excluded.reasoning_reported_events,
    total_tokens = session_effort_usage.total_tokens + excluded.total_tokens`);

const upsertState = db.query(`INSERT INTO session_effort_state
  (session_id, parser_version, source_size, source_mtime, source_identity, last_offset, resume_hash,
   current_effort, current_model, last_usage_key, codex_session_key, codex_replaying, codex_usage_state,
   observations, unknown_observations, observed_usage_tokens, attributed_tokens,
   parse_errors, context_gaps, skipped_bytes, coverage_state, last_indexed_at)
  VALUES ($session, $parserVersion, $sourceSize, $sourceMtime, $sourceIdentity, $lastOffset, $resumeHash,
   $currentEffort, $currentModel, $lastUsageKey, $codexSessionKey, $codexReplaying, $codexUsageState,
   $observations, $unknownObservations, $observedUsageTokens, $attributedTokens,
   $parseErrors, $contextGaps, $skippedBytes, $coverageState, CURRENT_TIMESTAMP)
  ON CONFLICT(session_id) DO UPDATE SET
    parser_version = excluded.parser_version,
    source_size = excluded.source_size,
    source_mtime = excluded.source_mtime,
    source_identity = excluded.source_identity,
    last_offset = excluded.last_offset,
    resume_hash = excluded.resume_hash,
    current_effort = excluded.current_effort,
    current_model = excluded.current_model,
    last_usage_key = excluded.last_usage_key,
    codex_session_key = excluded.codex_session_key,
    codex_replaying = excluded.codex_replaying,
    codex_usage_state = excluded.codex_usage_state,
    observations = session_effort_state.observations + excluded.observations,
    unknown_observations = session_effort_state.unknown_observations + excluded.unknown_observations,
    observed_usage_tokens = session_effort_state.observed_usage_tokens + excluded.observed_usage_tokens,
    attributed_tokens = session_effort_state.attributed_tokens + excluded.attributed_tokens,
    parse_errors = session_effort_state.parse_errors + excluded.parse_errors,
    context_gaps = session_effort_state.context_gaps + excluded.context_gaps,
    skipped_bytes = session_effort_state.skipped_bytes + excluded.skipped_bytes,
    coverage_state = excluded.coverage_state,
    last_indexed_at = CURRENT_TIMESTAMP`);

const upsertEvidenceMeta = db.query(`INSERT INTO session_evidence_meta
  (session_id, provider, source_identity, source_mtime, updated_at)
  VALUES ($session, $provider, $sourceIdentity, $sourceMtime, CURRENT_TIMESTAMP)
  ON CONFLICT(session_id) DO UPDATE SET
    provider = excluded.provider,
    source_identity = excluded.source_identity,
    source_mtime = excluded.source_mtime,
    updated_at = CURRENT_TIMESTAMP`);
const insertActivity = db.query(`INSERT OR IGNORE INTO session_activity_events
  (session_id, provider, occurred_at) VALUES (?, ?, ?)`);
const insertQuotaObservation = db.query(`INSERT OR IGNORE INTO session_quota_observations
  (session_id, provider, observed_at, resource_id, used_percent, resets_at, cycle_id, plan_id, plan_source)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);

export type EffortSpanCommit = {
  /** `effortGeneration()` when the pass that produced this span started. */
  generation: number;
  sessionId: string;
  parserVersion: number;
  sourceSize: number;
  sourceMtime: number;
  sourceIdentity: string | null;
  lastOffset: number;
  resumeHash: string;
  currentEffort: string | null;
  currentModel: string | null;
  lastUsageKey: string | null;
  codexSessionKey: string | null;
  codexReplaying: boolean;
  /** Cumulative total and fork replay position, as JSON; see `CodexUsageState`. */
  codexUsageState: string | null;
  rows: EffortUsageRow[];
  observations: number;
  unknownObservations: number;
  observedUsageTokens: number;
  attributedTokens: number;
  parseErrors: number;
  contextGaps: number;
  skippedBytes: number;
  coverageState: string;
  provider: "anthropic" | "codex" | "antigravity";
  activityTimestamps: number[];
  quotaObservations: EmbeddedQuotaObservation[];
};

/** One parsed byte span becomes exactly one transaction: grouped rows, counters, resume hash,
 * next offset, and the index-version bump. A crash before it re-reads the span; a crash after it
 * resumes past the committed offset. Neither path double-counts. Returns false, and writes
 * nothing, when derived data was deleted after the pass began. */
export const commitEffortSpan = db.transaction((commit: EffortSpanCommit) => {
  if (commit.generation !== derivedGeneration) return false;
  upsertState.run({
    $session: commit.sessionId,
    $parserVersion: commit.parserVersion,
    $sourceSize: commit.sourceSize,
    $sourceMtime: commit.sourceMtime,
    $sourceIdentity: commit.sourceIdentity,
    $lastOffset: commit.lastOffset,
    $resumeHash: commit.resumeHash,
    $currentEffort: commit.currentEffort,
    $currentModel: commit.currentModel,
    $lastUsageKey: commit.lastUsageKey,
    $codexSessionKey: commit.codexSessionKey,
    $codexReplaying: commit.codexReplaying ? 1 : 0,
    $codexUsageState: commit.codexUsageState,
    $observations: commit.observations,
    $unknownObservations: commit.unknownObservations,
    $observedUsageTokens: commit.observedUsageTokens,
    $attributedTokens: commit.attributedTokens,
    $parseErrors: commit.parseErrors,
    $contextGaps: commit.contextGaps,
    $skippedBytes: commit.skippedBytes,
    $coverageState: commit.coverageState,
  });
  for (const row of commit.rows) {
    upsertUsage.run({
      $session: commit.sessionId,
      $occurredOn: row.occurredOn,
      $model: row.model,
      $effort: row.effort,
      $observations: row.observations,
      $input: row.inputTokens,
      $cacheRead: row.cacheReadTokens,
      $cacheCreation: row.cacheCreationTokens,
      $output: row.outputTokens,
      $reasoning: row.reasoningOutputTokens,
      $reasoningEvents: row.reasoningReportedEvents,
      $total: row.totalTokens,
    });
  }
  upsertEvidenceMeta.run({
    $session: commit.sessionId,
    $provider: commit.provider,
    $sourceIdentity: commit.sourceIdentity,
    $sourceMtime: commit.sourceMtime,
  });
  for (const occurredAt of commit.activityTimestamps) {
    insertActivity.run(commit.sessionId, commit.provider, occurredAt);
  }
  for (const observation of commit.quotaObservations) {
    insertQuotaObservation.run(
      commit.sessionId,
      commit.provider,
      observation.observedAt,
      observation.resourceId,
      observation.usedPercent,
      observation.resetsAt,
      observation.cycleId,
      observation.planId,
      observation.planSource,
    );
  }
  db.query("UPDATE effort_index_meta SET index_version = index_version + 1 WHERE id = 1").run();
  return true;
});

/** A rebuild clears one session's derived rows and state in the same transaction that precedes
 * reading it again from byte zero. */
export const resetEffortSession = db.transaction((sessionId: string) => {
  db.query("DELETE FROM session_activity_events WHERE session_id = ?").run(sessionId);
  db.query("DELETE FROM session_quota_observations WHERE session_id = ?").run(sessionId);
  db.query("DELETE FROM session_evidence_meta WHERE session_id = ?").run(sessionId);
  db.query("DELETE FROM session_effort_usage WHERE session_id = ?").run(sessionId);
  db.query("DELETE FROM session_effort_state WHERE session_id = ?").run(sessionId);
  db.query("UPDATE effort_index_meta SET index_version = index_version + 1 WHERE id = 1").run();
});

/** Removes every derived row. Transcripts, path metadata, annotations, and usage snapshots are
 * untouched. */
export const deleteEffortDerived = db.transaction(() => {
  derivedGeneration += 1;
  db.query("DELETE FROM session_activity_events").run();
  db.query("DELETE FROM session_quota_observations").run();
  db.query("DELETE FROM session_evidence_meta").run();
  db.query("DELETE FROM session_effort_usage").run();
  db.query("DELETE FROM session_effort_state").run();
  db.query("UPDATE effort_index_meta SET enabled = 0, index_version = index_version + 1, indexed_at = NULL, last_error = NULL WHERE id = 1").run();
});

const groupExpressions: Record<EffortGroup, string> = {
  total: "''",
  day: "u.occurred_on",
  project: "rtrim(COALESCE(p.cwd, ''), '/')",
  model: "u.model",
  agentModel: "p.agent || ' ' || u.model",
  provider: "p.agent",
};

const filters = `
  WHERE ($allSessions = 1 OR u.session_id IN (SELECT value FROM json_each($sessionIds)))
    AND ($fromDate IS NULL OR (u.occurred_on <> '' AND u.occurred_on >= $fromDate))
    AND ($toDate IS NULL OR (u.occurred_on <> '' AND u.occurred_on <= $toDate))
    AND ($allAgents = 1 OR p.agent IN (SELECT value FROM json_each($agents)))
    AND ($model IS NULL OR u.model = $model)`;

// SQL text stays constant per grouping; every scope value arrives as a bound parameter.
const groupedQueries = Object.fromEntries(
  (Object.keys(groupExpressions) as EffortGroup[]).map((group) => [
    group,
    db.query(`SELECT ${groupExpressions[group]} AS key, u.effort AS effort,
        SUM(u.observations) AS observations, SUM(u.total_tokens) AS tokens,
        SUM(u.output_tokens) AS output_tokens,
        SUM(u.reasoning_output_tokens) AS reasoning_output_tokens,
        SUM(u.reasoning_reported_events) AS reasoning_reported_events
      FROM session_effort_usage u
      JOIN session_paths p ON p.session_id = u.session_id
      ${filters}
      GROUP BY key, u.effort`),
  ]),
) as Record<EffortGroup, ReturnType<typeof db.query>>;

type GroupedSqlRow = {
  key: string;
  effort: string;
  observations: number;
  tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
  reasoning_reported_events: number;
};

const groupedRow = (row: GroupedSqlRow): EffortGroupedRow => ({
  key: row.key,
  effort: row.effort === "" ? null : row.effort,
  observations: Number(row.observations),
  tokens: Number(row.tokens),
  outputTokens: Number(row.output_tokens),
  reasoningOutputTokens: Number(row.reasoning_output_tokens),
  reasoningReportedEvents: Number(row.reasoning_reported_events),
});

/** Scopes name sessions as the dashboard reports them, and one of those can span several
 * transcript files (a Claude parent plus its subagents). Widening the allowlist to every file in
 * each named session is what keeps a session's derived rows and its authoritative token total
 * describing the same activity. */
function expandSessionIds(sessionIds: string[], families: Map<string, string>) {
  const wanted = new Set(sessionIds.map((sessionId) => families.get(sessionId) ?? sessionId));
  const expanded = new Set(sessionIds);
  for (const [member, representative] of families) if (wanted.has(representative)) expanded.add(member);
  return [...expanded];
}

/** Rows keyed by transcript file are re-keyed to the session that represents that file, then
 * merged, so a subagent's activity reads under its parent session rather than under an id that
 * no dashboard session carries. */
function foldToSessions<T extends { key: string; observations: number; tokens: number; outputTokens: number; reasoningOutputTokens: number; reasoningReportedEvents: number }>(
  rows: T[],
  families: Map<string, string>,
  identity: (row: T) => string,
  mergeExtra?: (existing: T, row: T) => void,
): T[] {
  const merged = new Map<string, T>();
  for (const row of rows) {
    const key = families.get(row.key) ?? row.key;
    const id = `${key}\0${identity(row)}`;
    const existing = merged.get(id);
    if (!existing) merged.set(id, { ...row, key });
    else {
      mergeExtra?.(existing, row);
      existing.observations += row.observations;
      existing.tokens += row.tokens;
      existing.outputTokens += row.outputTokens;
      existing.reasoningOutputTokens += row.reasoningOutputTokens;
      existing.reasoningReportedEvents += row.reasoningReportedEvents;
    }
  }
  return [...merged.values()];
}

function bindings(query: EffortQuery, families = getSessionFamilies()) {
  return {
    $allSessions: query.sessionIds === null ? 1 : 0,
    $sessionIds: JSON.stringify(query.sessionIds === null ? [] : expandSessionIds(query.sessionIds, families)),
    $fromDate: query.fromDate,
    $toDate: query.toDate,
    $allAgents: query.agents === null ? 1 : 0,
    $agents: JSON.stringify(query.agents ?? []),
    $model: query.model,
  };
}

export function queryEffortGrouped(query: EffortQuery): EffortGroupedRow[] {
  return (groupedQueries[query.group].all(bindings(query)) as GroupedSqlRow[]).map(groupedRow);
}

const sessionDigestQuery = db.query(`SELECT u.session_id AS key, u.effort AS effort,
    SUM(u.observations) AS observations, SUM(u.total_tokens) AS tokens,
    SUM(u.output_tokens) AS output_tokens,
    SUM(u.reasoning_output_tokens) AS reasoning_output_tokens,
    SUM(u.reasoning_reported_events) AS reasoning_reported_events
  FROM session_effort_usage u
  JOIN session_paths p ON p.session_id = u.session_id
  ${filters}
  GROUP BY u.session_id, u.effort`);

export function queryEffortBySession(query: Omit<EffortQuery, "group">): EffortGroupedRow[] {
  const families = getSessionFamilies();
  const rows = (sessionDigestQuery.all(bindings({ ...query, group: "total" }, families)) as GroupedSqlRow[]).map(groupedRow);
  return foldToSessions(rows, families, (row) => row.effort ?? "");
}

/** A flat raw-model × effort bucket. Raw models are collapsed to families in TypeScript through
 * `comboOf()`, so this SQL never has to know what a family is. */
export type EffortComboRow = {
  inputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  key: string;
  model: string;
  effort: string | null;
  observations: number;
  tokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  reasoningReportedEvents: number;
};

const comboColumns = `u.model AS model, u.effort AS effort,
    SUM(u.input_tokens) AS input_tokens,
    SUM(u.cache_creation_tokens) AS cache_creation_tokens,
    SUM(u.cache_read_tokens) AS cache_read_tokens,
    SUM(u.observations) AS observations,
    SUM(u.total_tokens) AS tokens,
    SUM(u.output_tokens) AS output_tokens,
    SUM(u.reasoning_output_tokens) AS reasoning_output_tokens,
    SUM(u.reasoning_reported_events) AS reasoning_reported_events`;

const comboDayQuery = db.query(`SELECT u.occurred_on AS key, ${comboColumns}
  FROM session_effort_usage u
  JOIN session_paths p ON p.session_id = u.session_id
  ${filters}
  GROUP BY u.occurred_on, u.model, u.effort`);

const comboSessionQuery = db.query(`SELECT u.session_id AS key, ${comboColumns}
  FROM session_effort_usage u
  JOIN session_paths p ON p.session_id = u.session_id
  ${filters}
  GROUP BY u.session_id, u.model, u.effort`);

function comboRow(row: Record<string, unknown>): EffortComboRow {
  return {
    key: String(row.key),
    model: String(row.model),
    inputTokens: Number(row.input_tokens),
    cacheCreationTokens: Number(row.cache_creation_tokens),
    cacheReadTokens: Number(row.cache_read_tokens),
    effort: row.effort === "" ? null : String(row.effort),
    observations: Number(row.observations),
    tokens: Number(row.tokens),
    outputTokens: Number(row.output_tokens),
    reasoningOutputTokens: Number(row.reasoning_output_tokens),
    reasoningReportedEvents: Number(row.reasoning_reported_events),
  };
}

export function queryEffortCombosByDay(query: Omit<EffortQuery, "group">): EffortComboRow[] {
  return (comboDayQuery.all(bindings({ ...query, group: "total" })) as Array<Record<string, unknown>>).map(comboRow);
}

export function queryEffortCombosBySession(query: Omit<EffortQuery, "group">): EffortComboRow[] {
  const families = getSessionFamilies();
  const rows = (comboSessionQuery.all(bindings({ ...query, group: "total" }, families)) as Array<Record<string, unknown>>).map(comboRow);
  return foldToSessions(rows, families, (row) => `${row.model}\0${row.effort ?? ""}`, (existing, row) => {
    existing.inputTokens += row.inputTokens;
    existing.cacheReadTokens += row.cacheReadTokens;
    existing.cacheCreationTokens += row.cacheCreationTokens;
  });
}

/** One indexed session, day, model and effort. The only grain that says which session spent a
 * day's tokens: dashboard sessions carry one date, their last. */
export type UsageIndexRow = {
  sessionId: string;
  agent: string;
  cwd: string | null;
  day: string;
  model: string;
  effort: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
};

const usageIndexQuery = db.query(`SELECT u.session_id AS sessionId, p.agent AS agent, p.cwd AS cwd,
    u.occurred_on AS day, u.model AS model, NULLIF(u.effort, '') AS effort,
    u.input_tokens AS inputTokens, u.output_tokens AS outputTokens,
    u.cache_read_tokens AS cacheReadTokens, u.cache_creation_tokens AS cacheCreationTokens
  FROM session_effort_usage u
  JOIN session_paths p ON p.session_id = u.session_id
  WHERE u.occurred_on <> '' AND u.model <> ''`);

/** Subagent files read under the session that started them. */
export function queryUsageIndex(): UsageIndexRow[] {
  const families = getSessionFamilies();
  return (usageIndexQuery.all() as UsageIndexRow[])
    .map((row) => ({ ...row, sessionId: families.get(row.sessionId) ?? row.sessionId }));
}

const sessionUnknownObservationsQuery = db.query(`SELECT u.session_id AS key, SUM(u.observations) AS observations
  FROM session_effort_usage u WHERE u.effort = '' GROUP BY u.session_id`);

export function queryUnknownObservationsBySession(): Map<string, number> {
  const families = getSessionFamilies();
  const rows = sessionUnknownObservationsQuery.all() as Array<{ key: string; observations: number }>;
  const totals = new Map<string, number>();
  for (const row of rows) {
    const key = families.get(row.key) ?? row.key;
    totals.set(key, (totals.get(key) ?? 0) + Number(row.observations));
  }
  return totals;
}
