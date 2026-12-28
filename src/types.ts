export type MetricRow = {
  agent: string;
  period: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  totalCost: number;
  modelsUsed: string[];
  agents?: Array<MetricRow & { modelBreakdowns: ModelBreakdown[] }>;
  modelBreakdowns: ModelBreakdown[];
  metadata?: { lastActivity?: string; [key: string]: unknown };
};
/** `cacheCreation1hTokens` is the 1-hour-TTL part of `cacheCreationTokens`, reported by ccusage
 * 20.0.49 and later. Absent when any contributor to the row did not report it. */
export type ModelBreakdown = { modelName: string; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheCreationTokens: number; cacheCreation1hTokens?: number; cost: number;
  /** Set where the row had cache tokens that the Show cache control left out. */
  cacheHidden?: true };

/** Adds `entry`'s 1-hour cache writes into `current`. A row whose contributors did not all
 * report the split loses it, so a partial sum is never read as the whole. Start `current` at 0. */
export function addOneHourWrites(current: { cacheCreation1hTokens?: number }, entry: { cacheCreation1hTokens?: number }) {
  if (current.cacheCreation1hTokens === undefined || entry.cacheCreation1hTokens === undefined) delete current.cacheCreation1hTokens;
  else current.cacheCreation1hTokens += entry.cacheCreation1hTokens;
}
/** USD per token. `cacheWrite1h` is null for providers without a 1-hour cache tier. */
export type ModelRate = { input: number; output: number; cacheRead: number; cacheWrite5m: number; cacheWrite1h: number | null };
export type RateCardStatus = "live" | "cached" | "fallback";
/** The slice of the pricing rate card the dashboard needs: one entry per model name ccusage
 * emitted, `null` when the card has no rate for it. Rates only ever split ccusage's own cost;
 * they never price anything on their own. */
export type RateCardSummary = { status: RateCardStatus; fetchedAt: string | null; models: Record<string, ModelRate | null> };
export type ProjectTrendRow = Omit<MetricRow, "agent" | "period"> & { date: string; period?: string; warpCredits?: number };
export type ProjectActivity = {
  date: string;
  provider: "anthropic" | "codex" | "warp" | "antigravity";
  projectId: string;
  projectName: string;
  tokens: number;
  cost: number;
  sessions: number;
  warpCredits?: number;
  models: Array<{model:string;tokens:number;cost:number}>;
};
/** `verdict` is the user's own rating of the session. It is never inferred and is null until
 * they record one. */
export type SessionVerdict = "good" | "mixed" | "bad";
export type SessionAnnotation = { tags: string[]; note: string; verdict: SessionVerdict | null; updatedAt?: string };
export type WarpSessionStats = {
  conversationId: string;
  credits: number;
  lastTurnCredits: number | null;
  contextWindowUsage: number | null;
  wasSummarized: boolean;
  status: string;
  turns: number;
  tasks: number;
  blockCount: number;
  failedCommands: number;
  filesChanged: number;
  linesAdded: number;
  linesRemoved: number;
  commandsExecuted: number;
  toolUsage: Record<string, number>;
  tokensBySource: {
    total: number;
    warp: number;
    byok: number;
    customEndpoint: number;
  };
  tokensByCategory: Record<string, number>;
};
/** Content-free facts about one local Antigravity conversation. Nothing here is read from a
 * prompt, a reply, a title, or a tool payload. */
export type AntigravitySessionStats = {
  conversationId: string;
  /** Usage-bearing model calls: generations plus compaction and other non-turn calls. */
  generations: number;
  /** Thinking tokens inside `outputTokens`, as the usage record splits them. ccusage leaves them
   * out of output; the collector folds them back in, so this is a subset of the session's output. */
  reasoningOutputTokens: number;
  parentConversationId: string | null;
  /** Which install wrote the conversation: T3 Code's Antigravity driver, or the Antigravity app
   * (IDE or CLI, in ccusage's default directories). */
  root: "t3" | "ide";
};
export type Session = MetricRow & {
  sessionId: string;
  cwd: string | null;
  pathTags: string[];
  annotation: SessionAnnotation;
  /** Where the session's detail comes from. An Antigravity session's tokens and cost are ccusage's;
   * its stats are the metadata reader's, and its prompts and replies are read on demand from the
   * conversation's own database. */
  source?: "ccusage" | "warp" | "antigravity";
  warp?: WarpSessionStats;
  antigravity?: AntigravitySessionStats;
  activityIntervals?: Array<{ startAt: number; endAt: number }>;
};
export type FindingDetail = {
  ruleId: string;
  severity: "notice" | "opportunity" | "urgent";
  headline: string;
  metrics: Array<{ label: string; value: string }>;
  cacheReadComparison?: { perOutput: number; groupMedian: number };
  geminiCacheOnly?: boolean;
};

export type FindingGroup = {
  sessionId: string; provider: "anthropic" | "codex" | "antigravity"; agent: string;
  date: string | null; reportingDay: string | null;
  project: string; model: string; cost: number; processed: number;
  // Keep the counts with the finding even if a newer dashboard arrives first.
  tokens: Pick<Session, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheCreationTokens">;
  findings: FindingDetail[];
};

export type PatternExample = { id: string; day: string; input: number; output: number; events: number | null; share?: number };
type PatternActivity = { events: number; perEvent: number };
type PatternCoverage = { sessions: number; tokens: number; recordedCost: number };

export type EfficiencyPattern = {
  id: string; project: string; automation: boolean; hasWrites: boolean;
  provider: "anthropic" | "codex" | "antigravity"; family: string; sessions: number;
  input: {
    baseline: number; cutoff: number; matches: number; dates: number; latest: string; latestAt: number; median: number;
    examples: PatternExample[];
    workflow: { high: PatternActivity; rest: PatternActivity } | null;
    checkpoint: boolean;
  } | null;
  cost: {
    direct: number; writes: number; hasWrites: boolean; examples: PatternExample[] | null;
    median: number; baseline: number; peers: number;
  } | null;
};

export type PatternReport = {
  coverage: {
    missing: PatternCoverage; mixed: PatternCoverage; nonInteractive: PatternCoverage;
    small: PatternCoverage; eligible: PatternCoverage; reconciled: PatternCoverage;
    groups: number; pricedGroups: number; missingPeerPrices: number;
  };
  count: number;
  patterns: EfficiencyPattern[];
};

export type SessionDetail = {
  available: boolean;
  prompts: Array<{ text: string; timestamp: string | null }>;
  outputs: Array<{ text: string; timestamp: string | null; truncated: boolean }>;
  tools: Array<{ name: string; count: number }>;
  files: Array<{
    path: string;
    status: "added" | "modified" | "deleted";
    additions: number | null;
    deletions: number | null;
  }>;
  additions: number;
  deletions: number;
  eventsRead: number;
  /** Null when transcript-derived indexing is disabled or this session has no derived rows. */
  effort?: EffortSummary | null;
  /** The same derived rows split by model as well as effort. Null in exactly the cases `effort`
   * is null. */
  effortCombos?: SessionEffortCombo[] | null;
  quotaContext?: SessionQuotaContext | null;
};

/** One model × provider-recorded effort inside a single session. `model` is the raw name the
 * transcript recorded, so it lines up with the session's own model breakdown; `family` is the
 * collapsed form used for colour and labels. An empty `effort` means the transcript recorded
 * none — never that the effort was low. */
export type SessionEffortCombo = {
  model: string;
  family: string;
  effort: string;
  observations: number;
  tokens: number;
};
/** Orthogonal status fields. One enum must not try to represent combinations such as
 * "indexing with partial coverage and stale rows". */
export type EffortIndexStatus = {
  enabled: boolean;
  phase: "disabled" | "indexing" | "ready" | "error";
  quality: "ok" | "stale" | "degraded";
  parserVersion: number;
  indexVersion: number;
  indexedAt: string | null;
  error: string | null;
  progress: {
    indexedSessions: number;
    pendingSessions: number;
    indexedBytes: number;
    pendingBytes: number;
  } | null;
  parseErrors: number;
  contextGaps: number;
  skippedBytes: number;
};

export type EffortLevelBucket = {
  effort: string;
  observations: number;
  tokens: number;
};

/** Exactly the fields `EffortCoverage` renders. Combo responses carry these without pretending
 * their buckets are the effort-only `EffortSummary.levels`. */
export type EffortCoverageFields = {
  observedObservations: number;
  unknownObservations: number;
  observationCoverage: number | null;
  eligibleTokens: number;
  attributedTokens: number;
  unknownTokens: number | null;
  tokenCoverage: number | null;
};

/** One scope's provider-recorded reasoning-effort picture. `eligibleTokens` always comes from
 * the matching normalized ccusage scope so the app's existing token totals stay authoritative. */
export type EffortSummary = EffortCoverageFields & {
  coverageState: "unavailable" | "partial" | "complete";
  quality: "ok" | "stale" | "degraded";
  dominant: string | null;
  dominantBasis: "tokens" | "observations" | null;
  mixed: boolean;
  levels: Array<EffortLevelBucket & { tokenShare: number | null }>;
  reconciliationDeltaTokens: number;
  /** Provider-reported reasoning tokens inside output for this scope. `null` when no usage event
   * in scope carried a reasoning field (Claude never does); `reportedEvents` distinguishes an
   * honest zero from that absence. */
  reasoning?: EffortReasoningEvidence | null;
};

export type EffortReasoningEvidence = { outputTokens: number; reasoningOutputTokens: number; reportedEvents: number };

/** An `agentModel` key is the agent, a space, and the model that agent ran. Its rows hold only what
 * the Agent filter selects; the rows of every other group hold whole sessions. */
export type EffortGroup = "total" | "day" | "project" | "model" | "agentModel" | "provider";

export type EffortGroupRow = { key: string; label: string; summary: EffortSummary };

export type EffortAggregate = {
  group: EffortGroup;
  rows: EffortGroupRow[];
  total: EffortSummary;
  status: EffortIndexStatus;
};

/** One family × effort bucket. Tokens and observations are combo-attributable; session cost,
 * efficiency findings, and verdict are not, and never appear here. */
export type EffortComboBucket = {
  family: string;
  effort: string;
  kind: "interactive" | "automated" | "synthetic" | "unknown";
  observations: number;
  tokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  reasoningReportedEvents: number;
  /** Null when the provider reported no reasoning at all. A reported zero stays zero. */
  reasoningShare: number | null;
};

export type EffortComboDayRow = {
  key: string;
  buckets: EffortComboBucket[];
  coverage: EffortCoverageFields;
  /** Authoritative Warp tokens inside this day's denominator. Warp keeps no transcript, so they
   * are part of `unknownTokens`; the chart draws them as their own named series. */
  warpTokens: number;
  /** Derived combo tokens exceeded the authoritative day total, so this day draws nothing. */
  suppressed: boolean;
};

export type EffortComboDays = {
  rows: EffortComboDayRow[];
  total: EffortCoverageFields;
  coverageState: EffortSummary["coverageState"];
  status: EffortIndexStatus;
};

/** Sessions a combo uniquely led before an outcome statistic may be shown for it. */
export const LED_SESSION_FLOOR = 5;
/** Ratings a combo's led cohort needs before a good-rate may be shown. Separate from the led
 * floor: five led sessions do not make one rating a credible "100% good". */
export const RATED_SESSION_FLOOR = 5;

/** One combo's scoreboard row.
 *
 * Tokens, observations, appearances, and reasoning share are combo-attributable. Every
 * `*PerLedSession` figure, `flagRate`, and `verdict` is a *whole-session* statistic over sessions
 * this combo uniquely led: observational, never causal, and never a recommendation. */
export type EffortComboBoardRow = {
  family: string;
  effort: string;
  kind: EffortComboBucket["kind"];
  tokens: number;
  observations: number;
  /** Distinct scoped sessions containing this combo at all. */
  sessionsAppeared: number;
  /** Sessions where this combo is the unique largest by attributed tokens. */
  sessionsLed: number;
  /** Sessions this combo appeared in that had no unique leader, so entered no outcome cohort. */
  tiesExcluded: number;
  reasoningShare: number | null;
  medianTokensPerLedSession: number | null;
  medianCostPerLedSession: number | null;
  flagRate: number | null;
  verdict: { rated: number; good: number; mixed: number; bad: number; goodRate: number | null };
  /** The three largest, as the board's `project` filter names them (`repositoryGroup`). */
  projects: Array<{ projectId: string; tokens: number }>;
};

/** One observational deviation of a project × combo cohort from that project's own baseline.
 *
 * It is recorded evidence, never a recommendation: nothing here controls for task difficulty, and
 * the copy that renders it must not say "best", "better", or "use". */
export type EffortComboContrast = {
  /** A repository, with its other checkouts and worktrees. */
  project: string;
  family: string;
  effort: string;
  metric: "cost";
  /** Cohort median as a multiple of the project median. */
  value: number;
  cohortValue: number;
  baselineValue: number;
  cohortSessions: number;
  baselineSessions: number;
};

export type EffortComboBoard = {
  rows: EffortComboBoardRow[];
  contrasts: EffortComboContrast[];
  sessionsScoped: number;
  /** Scoped sessions with no unique leading combo. They contribute volume, never outcomes. */
  tiedSessions: number;
  coverage: EffortCoverageFields;
  coverageState: EffortSummary["coverageState"];
  status: EffortIndexStatus;
};

/** High-cardinality digest: one row per dashboard session.
 *
 * Model family is carried as its own index rather than folded into the effort index: an
 * effort-only tuple cannot render, sort, search, or filter by a dominant combo.
 *
 * Row tuple order is (sessionId, dominant combo index or -1, bit flags, token coverage per mille,
 * hexadecimal recorded-combo bitmask indexed into `combos`).
 * Bit flags: 1 = two or more distinct efforts, 2 = has unknown activity,
 * 4 = unjoinable to any transcript, 8 = two or more distinct combos. */
export type EffortSessionDigest = {
  version: 2;
  families: string[];
  efforts: string[];
  combos: Array<[familyIndex: number, effortIndex: number, kind: EffortComboBucket["kind"]]>;
  rows: Array<[sessionId: string, dominantComboIndex: number, flags: number, coveragePerMille: number, comboMaskHex: string]>;
};
export type QuotaWindow = { usedPercent: number; resetsAt: number | null };
export type BankedResetCredit = {
  id: string;
  title: string;
  status: string;
  expiresAt: string | null;
};
/** Spend-based "usage credits" allowance reported live over provider OAuth.
 * All monetary amounts are major currency units (dollars) — never re-divide. */
export type UsageCredits = {
  enabled: boolean;
  spentAmount: number;
  limitAmount: number | null;
  currency: string;
  resetsAt: number | null;
};
/** OpenAI/Codex account credits. These are provider-defined units, not money. */
export type CodexCredits = {
  hasCredits: boolean;
  unlimited: boolean;
  balance: number | null;
};
/** Claude Web-only prepaid/promotion snapshot. Claude Code OAuth cannot read
 * these endpoints, so this is a user-imported observation with its own
 * timestamps and provenance — never presented as live provider data.
 * All monetary amounts are major currency units (dollars). Date-only expiries
 * ship a canonical `*ExpiresOn` (YYYY-MM-DD, UTC) string to render verbatim;
 * the `*ExpiresAt` epoch companions are UTC-midnight and are for countdown math. */
export type AnthropicWebCredits = {
  source: "claude_web_manual";
  capturedAt: number;
  updatedAt: number;
  currentBalance: number | null;
  /** @deprecated No distinct source in Claude's current UI — read currentBalance.
   * Retained for backward compatibility; do not drive display from it. */
  balanceCredits: number | null;
  currency: string;
  autoReloadEnabled: boolean | null;
  nextExpiresAt: number | null;
  nextExpiresOn: string | null;
  promotionalTranches: Array<{
    remainingAmount: number;
    grantedAmount: number | null;
    expiresAt: number | null;
    expiresOn: string | null;
  }>;
  campaign: {
    id: string;
    granted: boolean | null;
    amount: number | null;
    expiresAt: number | null;
    expiresOn: string | null;
  } | null;
  purchases: {
    purchasedThisMonthAmount: number | null;
    monthlyCapAmount: number | null;
    resetsAt: number | null;
    maxDiscountPercent: number | null;
  } | null;
};
export type WindowQuotaSnapshot = {
  kind: "window";
  fiveHour: QuotaWindow | null;
  weekly: QuotaWindow | null;
  modelWindows?: Record<string, QuotaWindow>;
  usageCredits?: UsageCredits | null;
  codexCredits?: CodexCredits | null;
  extra?: {
    bankedResetCreditsAvailable?: number;
    rawLimits?: unknown[] | null;
    /** Provider plan id, e.g. Anthropic `max_5x` or Codex `prolite`. */
    planType?: string | null;
    /** Anthropic's generic subscription family (`max`), used when `planType` is absent. */
    subscriptionType?: string | null;
    /** The provider's own plan name ("Google AI Pro"), reported by Antigravity. */
    rawPlanName?: string | null;
    /** Which models each `modelWindows` entry limits, keyed by window name. Antigravity only;
     * read through `coerceWindowIdentity`, never trusted raw. */
    modelWindowIdentity?: Record<string, unknown>;
  };
};
export type QuotaManualEntry = {
  provider: string;
  field: string;
  value: string;
  note: string | null;
  updatedAt: number;
};
export type PoolQuotaSnapshot = {
  kind: "pool";
  pool: { used: number; limit: number; usedPercent: number; refreshesAt: number | null; cadence?: string };
  extra?: {
    isUnlimited?: boolean | null;
    isUnlimitedVoice?: boolean | null;
    voiceRequestLimit?: number | null;
    voiceRequestsUsed?: number | null;
    isUnlimitedCodebaseIndices?: boolean | null;
    maxCodebaseIndices?: number | null;
    maxFilesPerRepo?: number | null;
  };
};
export type QuotaProvider = {
  provider: "anthropic" | "codex" | "warp" | "antigravity";
  status: "ok" | "stale" | "unavailable" | "unknown";
  source: string | null;
  snapshot: WindowQuotaSnapshot | PoolQuotaSnapshot | null;
  error?: string;
  /** How old the underlying provider data is (ms). Optional for tolerance of
   * older quota-service builds that omit it. */
  dataAgeMs?: number | null;
  capturedAt?: number | null;
  /** When quota-service last tried to collect, successful or not. */
  lastAttemptAt?: number | null;
  /** True when the newest collection failed and `snapshot` is the last
   * successful reading. `status` is then "stale". */
  servingLastGood?: boolean;
  /** The tier quota-service resolved for this reading. Older builds omit it. */
  plan?: QuotaPlan;
  manualEntries?: QuotaManualEntry[];
  /** Present only for Anthropic once a Claude Web credit snapshot is imported. */
  anthropicWebCredits?: AnthropicWebCredits | null;
};
export type QuotaResets = {
  codexBankedResetCredits?: {
    availableCount: number;
    totalEarnedCount: number;
    credits: BankedResetCredit[];
    status: string;
  };
};
export type QuotaPlan = {
  id: string | null;
  label: string | null;
  source: "provider" | "configured" | "unknown";
  effectiveFrom: number | null;
  /** Set only when the reading named no plan and this one comes from an earlier
   * reading: when the provider last reported it. */
  lastReportedAt?: number;
};
export type QuotaReach = {
  reachedAt: number;
  plan: QuotaPlan;
};
export type QuotaHistory = {
  available: boolean;
  trackingSince: number | null;
  windows: Array<{provider:"codex"|"anthropic"|"antigravity";window:"fiveHour"|"weekly";reachedCount:number;lastReachedAt:number|null;reachedAt:number[];reaches?:QuotaReach[]}>;
  series?: Array<{provider:"codex"|"anthropic"|"antigravity";window:"fiveHour"|"weekly";capturedAt:number;usedPercent:number;resetsAt:number|null;cycleId:string}>;
  codexBankedResets: {usedCount:number;used:Array<{id:string;title:string;usedAt:number}>};
};
export type QuotaObservation = {
  schemaVersion: 1;
  provider: "anthropic" | "codex" | "warp" | "antigravity";
  capturedAt: number;
  observedAt: number;
  timeSource: "provider" | "source_mtime" | "collector";
  status: "ok" | "stale";
  source: string;
  plan: QuotaPlan;
  /** Which models each model window limits (`snapshot.extra.modelWindowIdentity`), as the
   * snapshot recorded it. Observations read from the local quota database carry it, and so does
   * `/history` when it accepts `include=modelWindows`. */
  modelWindowIdentity?: Record<string, unknown>;
  quota:
    | {
        kind: "windows";
        windows: Array<{
          id: "fiveHour" | "weekly" | string;
          usedPercent: number;
          resetsAt: number | null;
          cycleId: string;
        }>;
      }
    | {
        kind: "pool";
        pool: {
          id: "monthly" | string;
          usedUnits: number;
          limitUnits: number;
          unit: "warp_credit" | "unknown";
          unitSource: "provider_docs_and_local_schema" | "local_schema" | "unknown";
          usedPercent: number;
          refreshesAt: number | null;
          cadence: string | null;
          cycleId: string;
        };
      };
};
export type SessionQuotaContext = {
  provider: "anthropic" | "codex" | "warp" | "antigravity";
  basis: "embedded_account_observation" | "bracketed_account_delta";
  resources: Array<{
    id: "fiveHour" | "weekly" | "monthly" | string;
    kind: "window" | "pool";
    unit: "percentage_points" | "warp_credit" | "unknown";
    deltaPercentagePoints: number | null;
    deltaUnits: number | null;
    cycleCount: number;
    measurable: boolean;
    limitChanged: boolean;
    /** Per resource, because one unreadable window must not blank a sibling that resolved
     * cleanly. `reason` is set exactly when this resource could not be resolved. */
    confidence: "high" | "medium" | "low" | "insufficient";
    reason: string | null;
    /** Account gauge reading at the closing bracket of the last covered episode. An observation
     * rather than a delta: it stays populated when movement is blanked as inconsistent or falls
     * under rounding tolerance, and is null only when no closing snapshot exists within the
     * idle-gap tolerance. */
    endUsedPercent: number | null;
    endUsedUnits: number | null;
    limitUnits: number | null;
    endObservedAt: number | null;
    endCycleId: string | null;
    endGapMs: number | null;
    episodes: Array<{
      cycleId: string;
      /** Activity span this segment covers, clipped to the session's episode. Absent on
       * contexts computed before the field existed. */
      startAt?: number;
      endAt?: number;
      /** The snapshots that measured this segment. Bracketing readings can sit before and after
       * the activity, so movement between them may include idle time. Absent on contexts
       * computed before the field existed. */
      observedStartAt?: number;
      observedEndAt?: number;
      startUsedPercent: number;
      endUsedPercent: number;
      deltaPercentagePoints: number | null;
      startUsedUnits: number | null;
      endUsedUnits: number | null;
      deltaUnits: number | null;
    }>;
  }>;
  concurrency: {
    distinctOtherSameProviderSessions: number;
    maxOtherSameProviderSessions: number;
    distinctOtherProviderSessions: number;
    maxOtherProviderSessions: number;
    /** Local sessions whose activity episodes overlap this session. The quota counter is shared,
     * so these links identify possible contributors rather than causal allocations. */
    sessions?: Array<{
      sessionId: string;
      provider: "anthropic" | "codex" | "warp" | "antigravity";
      overlapMs: number;
    }>;
    externalActivity: "unknown";
  };
  coverage: {
    startGapMs: number | null;
    endGapMs: number | null;
    activeDurationCoveredPercent: number;
    snapshotCount: number;
    historyReachesSession: boolean;
    /** Median interval actually observed between snapshots. Confidence thresholds scale to
     * this rather than to a constant no local collector cadence meets. */
    observationCadenceMs: number | null;
  };
  confidence: "high" | "medium" | "low" | "insufficient";
  additive: false;
  reason: string | null;
  sourceState: "disabled" | "history_only" | "connected" | "degraded" | "unreachable";
};
export type WarpDailyUsage = {
  date: string;
  sessions: number;
  credits: number;
  tokens: number;
};
export type WarpData = {
  available: boolean;
  sourceFile: string | null;
  observedAt: string;
  sessionCount: number;
  queryCount: number;
  linkedQueryCount: number;
  queryCoverage: number;
  totals: { sessions: number; credits: number; tokens: number };
  daily: WarpDailyUsage[];
  schema: { required: string[]; missing: string[] };
  error?: string;
};
export type AntigravityDailyUsage = {
  date: string;
  generations: number;
  tokens: number;
};
export type AntigravityData = {
  available: boolean;
  /** Data directories that exist on this machine, home-relative. */
  roots: string[];
  observedAt: string;
  sessionCount: number;
  generationCount: number;
  /** Usage-bearing calls that were not a model turn: context compaction, mostly. */
  auxiliaryCalls: number;
  totals: { sessions: number; generations: number; tokens: number; reasoningOutputTokens: number };
  daily: AntigravityDailyUsage[];
  /** Degraded-read notes: unreadable databases, schema drift, unknown effort labels. */
  notes: string[];
  subagentConversations: number;
  /** ccusage's Antigravity sessions against this reader's conversations. */
  reconciliation?: AntigravityReconciliation;
  error?: string;
};
/** ccusage supplies Antigravity's sessions, tokens, and cost; the metadata reader reads the same
 * databases for cwd, effort, and reasoning. Both token totals include thinking. */
export type AntigravityReconciliation = {
  ccusageSessions: number;
  ccusageTokens: number;
  ccusageCost: number;
  metadataSessions: number;
  metadataTokens: number;
  joined: number;
  ccusageOnly: number;
  metadataOnly: number;
};
export type DashboardData = {
  collectedAt: string;
  /** IANA timezone used by ccusage and every AIUO calendar boundary in this snapshot. */
  timeZone: string;
  ccusageVersion: string;
  /** Port the local API server listens on. The UI port is the browser's own location. */
  apiPort: number;
  costMethodology: string;
  blockScope: string;
  daily: MetricRow[];
  weekly: MetricRow[];
  monthly: MetricRow[];
  totals: Omit<MetricRow, "agent" | "period" | "modelsUsed" | "modelBreakdowns">;
  sessions: Session[];
  projectActivity: ProjectActivity[];
  blocks: Array<{id:string;startTime:string;endTime:string;actualEndTime?:string|null;isActive:boolean;totalTokens:number;costUSD:number;burnRate?:{tokensPerMinute?:number;costPerHour?:number}|null;projection?:{totalTokens?:number;totalCost?:number}|null;models:string[];entries:number}>;
  projects: Array<{name:string;tokens:number;cost:number;sessions:number;models:string[];trend:ProjectTrendRow[];warpCredits?:number}>;
  models: Array<{model:string;tokens:number;pricedTokens:number;cost:number;inputTokens:number;outputTokens:number;cacheReadTokens:number;cacheCreationTokens:number;agents:string[];priced:boolean;warpCredits?:number}>;
  /** Models ccusage had no rate card for; their tokens are real but excluded from every cost total. */
  unpricedModels: string[];
  rateCard: RateCardSummary;
  quotas: {available:boolean;sourceState?:"disabled"|"history_only"|"connected"|"degraded"|"unreachable";usage?:{generatedAt:number;providers:QuotaProvider[]};resets?:QuotaResets;history?:QuotaHistory;status?:unknown;error?:string;collectedAt:string};
  /** Monotonic server quota revision captured with this snapshot; invalidates same-ms quota refetches. */
  quotaRevision?: number;
  warp: WarpData;
  antigravity?: AntigravityData;
  rules: Array<{id:number;pattern:string;kind:"glob"|"regex";tag:string}>;
  settings: Record<string,string>;
  sources: Array<{name:string;status:string;detail:string;kind:string}>;
  refresh: {inProgress:boolean;lastError:string|null;stale:boolean};
};

/** Data's starting points (`/api/exploration`, server/exploration.ts). Every `value` is in the
 * requested metric. A key identifies one project, model or session across the whole report. */
export type ExplorationMetric = "tokens" | "cost";
export type ExplorationDates = { from: string; to: string };
export type ExplorationDimension = "project" | "model" | "session" | "effort";
export type ExplorationPart = { key: string; label: string; detail?: string; value: number };
export type ExplorationBreakdown = {
  /** Distinct projects, models, sessions or effort levels, including those past `parts`. */
  count: number;
  parts: ExplorationPart[];
  /** Everything identified but past `parts`. */
  rest: number;
  /** Usage without a known project, model, session or effort. */
  unmatched: number;
};
export type ExplorationPeriod = ExplorationDates & {
  days: number;
  value: number;
  /** Null where the effort index is needed and off. */
  breakdowns: Record<ExplorationDimension, ExplorationBreakdown | null>;
  /** The next largest spans that share no day with this one or each other. */
  next: Array<ExplorationDates & { value: number }>;
};
/** The empty key holds usage without a known project or model. */
export type ExplorationChange = { key: string; label: string; previous: number; current: number };
export type ExplorationSession = ExplorationDates & {
  sessionId: string;
  project: string;
  model: string;
  value: number;
  /** One entry per day with usage, oldest first. */
  days: Array<{ date: string; value: number }>;
};
export type ExplorationConcentration = {
  of: "days" | "sessions" | "projects";
  count: number;
  /** The fewest that together hold half of all usage; null when those known hold less. */
  half: number | null;
  /** Share held by the largest tenth; null below ten entries. */
  topTenth: number | null;
};
export type ExplorationRatePoint = ExplorationDates & {
  /** Priced usage only, cache always included: the same basis as `$ / Mtok` by model. */
  tokens: number;
  cost: number;
  perMillion: number | null;
  cacheReadShare: number | null;
  topModel: string | null;
};
export type ExplorationModelUse = ExplorationDates & {
  key: string;
  label: string;
  value: number;
  activeDays: number;
  /** Aligned with `adoption.buckets`; null without use, zero for use without a price. */
  buckets: Array<number | null>;
  /** For a model out of use: the same agent's most used model in the 30 days that followed. */
  next: string | null;
};
export type ExplorationProject = ExplorationDates & { key: string; label: string; value: number; activeDays: number };
export type ExplorationCoverage = ExplorationDates & {
  total: number;
  /** Days with any usage, also where `total` is zero because none of it has a price or cache is hidden. */
  activeDays: number;
  /** Share of `total` with a known project; null without the index, a total, or, under a path filter,
   * anything to compare it with. */
  placed: number | null;
};
/** Every figure covers one of two ranges, so a reader never has to guess which: `history` is every
 * collected day, and `dates` is the part of it the date filter selects. */
export type ExplorationReport = {
  metric: ExplorationMetric;
  /** Whether sessions, projects, effort and hours can be told apart. */
  detail: "ready" | "indexing" | "failed" | "off";
  /** Whether the effort index took part. Warp is `ready` without it. */
  indexed: boolean;
  /** Whether all of this usage is Warp's, which has no index and no effort. */
  warpOnly: boolean;
  /** Null when the selected dates hold no collected day. */
  dates: ExplorationCoverage | null;
  /** Null before any usage. */
  history: ExplorationCoverage | null;

  // Of `dates`.
  /** Against the equal period before; the latest 30 days when nothing is selected. */
  changes: {
    current: ExplorationDates & { value: number };
    previous: ExplorationDates & { value: number };
    /** False when collection began part way through the previous span. */
    previousComplete: boolean;
    projects: ExplorationChange[] | null;
    models: ExplorationChange[];
  } | null;
  concentration: ExplorationConcentration[];
  largestSessions: ExplorationSession[] | null;
  multiDay: { count: number; of: number; share: number | null; longest: number; sessions: ExplorationSession[] } | null;
  /** Of the selected dates, or of every record: activity can start before usage or end after it. */
  rhythm: {
    /** The first and last active day counted. */
    from: string;
    to: string;
    /** Minutes with at least one active session, by weekday from Monday, then hour. */
    grid: number[][];
    activeMinutes: number;
    parallelShare: number;
    peak: { sessions: number; at: number };
    /** The first recorded activity per provider: earlier hours are missing, not idle. */
    since: Array<{ provider: "anthropic" | "codex" | "warp" | "antigravity"; date: string }>;
  } | null;

  // Of `history`.
  /** Spans shorter than the history, so a record is always one of several candidates. */
  periods: ExplorationPeriod[];
  rate: { bucket: "day" | "week" | "month"; points: ExplorationRatePoint[] };
  lifecycle: { total: number; oneDay: number; quiet: number; fresh: number; quietest: ExplorationProject[]; freshest: ExplorationProject[] } | null;
  adoption: { bucket: "week" | "month"; buckets: ExplorationDates[]; models: ExplorationModelUse[]; more: number };
};

/** In-app update. The server and the browser share these shapes; see docs/ARCHITECTURE.md. */
export type UpdateRelationship = "equal" | "ahead" | "behind" | "diverged" | "unknown";
export type UpdateCheckState =
  | "eligible" | "up-to-date" | "ahead" | "diverged" | "dirty" | "collision" | "incompatible"
  | "git-busy" | "unsupported" | "failed";
export type UpdateCheck = {
  id: string;
  checkedAt: string;
  expiresAt: string;
  branch: string | null;
  upstream: string | null;
  remoteDisplay: string | null;
  head: string | null;
  target: string | null;
  relationship: UpdateRelationship;
  state: UpdateCheckState;
  /** `unsupported/not-main`, `failed/auth`, `dirty`, and similar codes. */
  reason: string | null;
  eligible: boolean;
  dirty: boolean;
  ahead: number;
  behind: number;
  blockers: string[];
  /** Up to 10 dirty or colliding paths. */
  paths: string[];
  currentVersion: string | null;
  targetVersion: string | null;
  incomingCommits: Array<{ sha: string; subject: string }>;
  dependenciesChanged: boolean;
  migrationsChanged: boolean;
  launcherChanged: boolean;
  protocolCompatible: boolean;
};
export type UpdatePhase =
  | "validating" | "stopping" | "backing-up" | "applying" | "installing" | "building" | "starting"
  | "verifying" | "complete" | "failed";
export type UpdateGitState = "unchanged" | "target" | "unexpected" | "unknown";
export type UpdateJob = {
  id: string;
  checkId: string;
  from: string;
  target: string;
  phase: UpdatePhase;
  failedPhase?: UpdatePhase;
  gitState: UpdateGitState;
  installComplete: boolean;
  buildComplete: boolean;
  startupAttempted: boolean;
  backupPath?: string;
  launcherRestartRequired: boolean;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  failure?: { code: string; message: string; logTail: string[] };
  retryable: boolean;
};
export type UpdateRunning = { commit: string | null; version: string | null; bootId: string | null; startedAt: string | null };
export type UpdateStatus = {
  managed: boolean;
  mode: "prod" | "dev" | "unmanaged";
  canApply: boolean;
  blockingReason: "dev" | "unmanaged" | "remote-restricted" | "job-active" | null;
  running: UpdateRunning | null;
  check: UpdateCheck | null;
  job: UpdateJob | null;
  schemaAhead: boolean;
  backupPath: string | null;
  autoCheckDue: boolean;
  launcherRestartRequired: boolean;
  /** True while the maintenance server answers in place of the app server. */
  maintenance?: boolean;
};

export type BackgroundServiceOption = "atLogin" | "restartOnCrash";
/** `GET /api/service`: how the process that answers was started, and its startup options. */
export type BackgroundServiceStatus = {
  /** `active` only when the answering app itself runs as the background service. */
  state: "active" | "inactive" | "unsupported" | "failed";
  /** Why the state is `failed`, or what else is worth knowing about `inactive`. */
  message: string | null;
  /** The process under the service manager. A new one means that the app restarted. */
  pid: number | null;
  atLogin: boolean;
  restartOnCrash: boolean;
  /** False for a browser on another computer. */
  canChange: boolean;
  /** Whether a change of `restartOnCrash` restarts the app. */
  crashOptionRestarts: boolean;
  restarting: boolean;
  /** Why the last restart for a new option did not happen. */
  restartError: string | null;
};
