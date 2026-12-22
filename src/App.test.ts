import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { averageMetricSlices, currentFiveHourWindows, currentWindowSessions, effortAbsenceReason, metricRowCacheShare, observedTermini, pathFilteredRows, selectedDailyRows, projectDayRows, projectModelSessionRows, projectSummaryInRange, projectTrendRowsInRange, sessionModelNames, sessionQuotaBalanceItems, sessionQuotaEvents, quotaRangeSpanLabel, quotaRemainingRangeItems, quotaRemainingRanges, quotaResetBoundaries, quotaResourceApplies, sessionQuotaImpacts, recentFloorLabel, recentSessionFloor, recentSessionRows, reportedTermini, sessionRangeLabel, shareStructure, withoutCacheMetricRow } from "./app/analytics";
import { SessionDetailPanel, SessionMixGroupBreakdown, sessionProviderMix, SessionQuotaBalanceCell } from "./components/session-detail";
import { periodTickLabel } from "./app/format";
import { normalizeTextScale, textScaleBounds } from "./app/preferences";
import type {
  EffortIndexStatus,
  EffortSummary,
  DashboardData,
  MetricRow,
  ProjectActivity,
  ProjectTrendRow,
  Session,
  SessionQuotaContext,
  QuotaHistory,
} from "./types";

/** Rendered text with tags as word breaks, so assertions read what a person sees. */
const visibleText = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

function session(overrides: Partial<Session>): Session {
  return {
    agent: "codex",
    sessionId: "session",
    period: "2026-07-18",
    cwd: "/work/observatory",
    pathTags: ["observatory"],
    annotation: { tags: [], note: "", verdict: null },
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 20,
    cacheCreationTokens: 0,
    totalTokens: 35,
    totalCost: 0.02,
    modelsUsed: ["gpt-test"],
    modelBreakdowns: [
      {
        modelName: "gpt-test",
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 20,
        cacheCreationTokens: 0,
        cost: 0.02,
      },
    ],
    ...overrides,
  };
}

test("with no weekly reset the list reaches back to ten sessions of each provider", () => {
  const hour = 60 * 60 * 1_000;
  const now = 100 * hour;
  const quotas: DashboardData["quotas"] = {
    available: true,
    collectedAt: new Date(now).toISOString(),
    usage: {
      generatedAt: now,
      providers: [
        {
          provider: "anthropic",
          status: "ok",
          source: "test",
          snapshot: {
            kind: "window",
            fiveHour: { usedPercent: 30, resetsAt: now + 3 * hour },
            weekly: null,
          },
        },
      ],
    },
  };
  const at = (milliseconds: number) => new Date(milliseconds).toISOString();
  // Codex ran twelve times in the last twelve hours; Claude only four times, spread wider.
  const sessions = [
    ...Array.from({ length: 12 }, (unused, index) =>
      session({
        sessionId: `codex-${index}`,
        metadata: { lastActivity: at(now - index * hour) },
      }),
    ),
    ...Array.from({ length: 4 }, (unused, index) =>
      session({
        sessionId: `claude-${index}`,
        agent: "claude",
        metadata: { lastActivity: at(now - index * 6 * hour) },
      }),
    ),
    session({
      sessionId: "warp-inside",
      agent: "warp",
      metadata: { lastActivity: at(now - 10 * hour) },
    }),
    session({
      sessionId: "warp-outside",
      agent: "warp",
      metadata: { lastActivity: at(now - 40 * hour) },
    }),
  ];

  // Codex's tenth-newest is nine hours back; Claude has only four, so it offers its oldest at
  // eighteen. The earlier of the two wins, which keeps Codex's ten intact.
  expect(recentSessionFloor(quotas, sessions, now)).toEqual({
    at: now - 18 * hour,
    basis: "sessions",
    providers: ["anthropic", "codex"],
  });

  const kept = currentWindowSessions(sessions, quotas, now).map(
    (item) => item.sessionId,
  );
  expect(kept.filter((id) => id.startsWith("codex-")).length).toBe(12);
  expect(kept.filter((id) => id.startsWith("claude-")).length).toBe(4);
  // Warp is held to the same span as everyone else rather than to its own window rule.
  expect(kept).toContain("warp-inside");
  expect(kept).not.toContain("warp-outside");
});

test("Antigravity's windows bound the recent list like Claude's and Codex's", () => {
  const hour = 60 * 60 * 1_000;
  const day = 24 * hour;
  const now = 30 * day;
  const windowProvider = (provider: "anthropic" | "antigravity", resetsAt: number, weeklyResetsAt: number) => ({
    provider,
    status: "ok" as const,
    source: "test",
    snapshot: {
      kind: "window" as const,
      fiveHour: { usedPercent: 10, resetsAt },
      weekly: { usedPercent: 20, resetsAt: weeklyResetsAt },
      // Model windows limit other models; they never open or close the list.
      modelWindows: { "Gemini 4 Argon Weekly Limit": { usedPercent: 0, resetsAt: now + 7 * day - hour } },
    },
  });
  const quotas: DashboardData["quotas"] = {
    available: true,
    collectedAt: new Date(now).toISOString(),
    usage: {
      generatedAt: now,
      providers: [
        windowProvider("anthropic", now + 3 * hour, now + 5 * day),
        windowProvider("antigravity", now + 4 * hour, now + day),
      ],
    },
  };
  const floor = recentSessionFloor(quotas, [], now);
  // Antigravity's week opened six days ago, before Claude's.
  expect(floor).toEqual({ at: now - 6 * day, basis: "weekly", providers: ["anthropic", "antigravity"] });
  expect(recentFloorLabel(floor!)).toBe("the earlier of Claude's and Antigravity's open weekly cycles");
  expect(reportedTermini(quotas, now).filter((terminus) => terminus.provider === "antigravity").map((terminus) => terminus.key)).toEqual([
    "antigravity-fiveHour-current",
    "antigravity-fiveHour-previous",
    "antigravity-weekly-current",
  ]);
  expect(recentFloorLabel({ at: 0, basis: "weekly", providers: ["anthropic", "codex", "antigravity"] }))
    .toBe("the earliest of Claude's, Codex's, and Antigravity's open weekly cycles");
  expect(recentFloorLabel({ at: 0, basis: "sessions", providers: ["antigravity"] })).toBe("the last ten from Antigravity");
});

test("reported termini bound the recent list per provider", () => {
  const hour = 60 * 60 * 1_000;
  const day = 24 * hour;
  const now = 30 * day;
  const windowProvider = (
    provider: "anthropic" | "codex",
    resetsAt: number,
    weeklyResetsAt: number | null,
  ) => ({
    provider,
    status: "ok" as const,
    source: "test",
    snapshot: {
      kind: "window" as const,
      fiveHour: { usedPercent: 10, resetsAt },
      weekly: weeklyResetsAt === null ? null : { usedPercent: 20, resetsAt: weeklyResetsAt },
    },
  });
  const quotas: DashboardData["quotas"] = {
    available: true,
    collectedAt: new Date(now).toISOString(),
    usage: {
      generatedAt: now,
      providers: [
        windowProvider("anthropic", now + 3 * hour, now + 2 * day),
        windowProvider("codex", now + 4 * hour, now + 4 * day),
      ],
    },
  };

  // The list runs back to the earlier of the two weekly openings, which is Anthropic's here.
  expect(recentSessionFloor(quotas, [], now)).toEqual({
    at: now - 5 * day,
    basis: "weekly",
    providers: ["anthropic", "codex"],
  });
  expect(reportedTermini(quotas, now)).toEqual([
    { provider: "codex", key: "codex-fiveHour-current", window: "fiveHour", scope: "current", at: now - hour },
    { provider: "anthropic", key: "anthropic-fiveHour-current", window: "fiveHour", scope: "current", at: now - 2 * hour },
    { provider: "codex", key: "codex-fiveHour-previous", window: "fiveHour", scope: "previous", at: now - 6 * hour },
    { provider: "anthropic", key: "anthropic-fiveHour-previous", window: "fiveHour", scope: "previous", at: now - 7 * hour },
    { provider: "codex", key: "codex-weekly-current", window: "weekly", scope: "current", at: now - 3 * day },
    { provider: "anthropic", key: "anthropic-weekly-current", window: "weekly", scope: "current", at: now - 5 * day },
  ]);

  const at = (milliseconds: number) => new Date(milliseconds).toISOString();
  // The floor is what the list is cut at: a session older than it belongs to the sessions view.
  expect(
    currentWindowSessions(
      [
        session({ sessionId: "this-week", metadata: { lastActivity: at(now - hour) } }),
        session({ sessionId: "codex-extra-days", metadata: { lastActivity: at(now - 4 * day) } }),
        session({ sessionId: "older", agent: "claude", metadata: { lastActivity: at(now - 6 * day) } }),
      ],
      quotas,
      now,
    ).map((item) => item.sessionId),
  ).toEqual(["this-week", "codex-extra-days"]);

  const rows = recentSessionRows(
    [
      session({ sessionId: "newest", metadata: { lastActivity: at(now - 30 * 60_000) } }),
      session({ sessionId: "between-windows", metadata: { lastActivity: at(now - 90 * 60_000) } }),
      session({ sessionId: "last-week", metadata: { lastActivity: at(now - 4 * day) } }),
    ],
    reportedTermini(quotas, now),
  );
  expect(
    rows.map((row) =>
      row.kind === "session" ? row.session.sessionId : row.terminus.key,
    ),
  ).toEqual([
    "newest",
    "codex-fiveHour-current",
    "between-windows",
    "anthropic-fiveHour-current",
    "codex-fiveHour-previous",
    "anthropic-fiveHour-previous",
    "codex-weekly-current",
    "last-week",
    "anthropic-weekly-current",
  ]);
});

test("recorded cycle changes keep placing termini past the reported windows", () => {
  const cycle = (provider: "anthropic" | "codex", endCycleId: string) =>
    ({
      provider,
      basis: "bracketed_account_delta",
      coverage: {},
      resources: [{ id: "fiveHour", endCycleId }],
    }) as unknown as SessionQuotaContext;
  // Newest first and interleaved, the way the recent list orders rows: the Claude boundary sits
  // several Codex rows away from the Claude rows it divides.
  const stamp = (milliseconds: number) => new Date(milliseconds).toISOString();
  const sessions = [
    session({ sessionId: "claude-new", agent: "claude", metadata: { lastActivity: stamp(7000) } }),
    session({ sessionId: "codex-new", metadata: { lastActivity: stamp(6000) } }),
    session({ sessionId: "codex-old", metadata: { lastActivity: stamp(2000) } }),
    session({ sessionId: "claude-old", agent: "claude", metadata: { lastActivity: stamp(1000) } }),
  ];
  expect(
    observedTermini(sessions, {
      "claude-new": cycle("anthropic", "reset:9000"),
      "codex-new": cycle("codex", "reset:8000"),
      "codex-old": cycle("codex", "reset:3000"),
      "claude-old": cycle("anthropic", "reset:4000"),
    }),
  ).toEqual([
    { provider: "codex", key: "codex-fiveHour-3000", window: "fiveHour", scope: "observed", at: 3000 },
    { provider: "anthropic", key: "anthropic-fiveHour-4000", window: "fiveHour", scope: "observed", at: 4000 },
  ]);
  // A session whose reading has not been fetched yet simply places no boundary.
  expect(observedTermini(sessions, {})).toEqual([]);
  // A cycle id can change without a reset in the gap — Codex re-anchors its weekly reset instant
  // as the week runs — and an instant outside the gap is not a boundary these two sessions saw.
  expect(
    observedTermini(sessions, {
      "codex-new": cycle("codex", "reset:90000"),
      "codex-old": cycle("codex", "reset:80000"),
    }),
  ).toEqual([]);
});

test("a session with no readable activity time does not place a terminus", () => {
  const termini = [
    {
      provider: "codex" as const,
      key: "codex-current",
      window: "fiveHour" as const,
      scope: "current" as const,
      at: 5_000,
    },
  ];
  const rows = recentSessionRows(
    [
      session({ sessionId: "undated", metadata: { lastActivity: "" } }),
      session({ sessionId: "older", metadata: { lastActivity: new Date(1_000).toISOString() } }),
    ],
    termini,
  );
  expect(
    rows.map((row) =>
      row.kind === "session" ? row.session.sessionId : row.terminus.key,
    ),
  ).toEqual(["undated", "codex-current", "older"]);
});

test("path and model selections use the same scope in the current and previous periods", () => {
  const dates = ["2026-07-17", "2026-07-18"];
  const sessions = dates.map((period, index) => session({
    period, totalTokens: 99,
    modelBreakdowns: [
      { ...session({}).modelBreakdowns[0], modelName: "o3", inputTokens: index + 1 },
      ...session({}).modelBreakdowns,
    ],
  }));
  const compare = (period: string) => selectedDailyRows(
    [session({ period, totalTokens: 500 })], sessions, "observatory", ["model:o3"], "UTC",
  )[0].totalTokens;
  expect(dates.map(compare)).toEqual([26, 27]);
});

test("pathFilteredRows combines matching sessions only within the selected periods", () => {
  const rows = pathFilteredRows(
    [
      session({ sessionId: "first" }),
      session({
        sessionId: "second",
        inputTokens: 4,
        outputTokens: 1,
        cacheReadTokens: 0,
        totalTokens: 5,
        totalCost: 0.01,
        modelBreakdowns: [
          {
            modelName: "gpt-test",
            inputTokens: 4,
            outputTokens: 1,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            cost: 0.01,
          },
        ],
      }),
      session({ sessionId: "outside", period: "2026-07-17" }),
    ],
    new Set(["2026-07-18"]),
  );

  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    period: "2026-07-18",
    totalTokens: 40,
    totalCost: 0.03,
  });
  expect(rows[0]?.modelBreakdowns[0]).toMatchObject({
    modelName: "gpt-test",
    inputTokens: 14,
    outputTokens: 6,
    cacheReadTokens: 20,
    cost: 0.03,
  });
});

test("averageMetricSlices separates active weekdays and weekends", () => {
  const rows = [
    session({ period: "2026-07-20", totalTokens: 100 }),
    session({ period: "2026-07-21", totalTokens: 300 }),
    session({ period: "2026-07-25", totalTokens: 50 }),
    session({ period: "2026-07-26", totalTokens: 150 }),
  ];

  expect(averageMetricSlices(rows, (row) => row.totalTokens)).toEqual({
    day: 150,
    weekday: 200,
    weekend: 100,
  });
  expect(averageMetricSlices([], (row) => row.totalTokens)).toEqual({
    day: null,
    weekday: null,
    weekend: null,
  });
});

test("cache-share averages use each active day's share", () => {
  const rows = [
    session({
      period: "2026-07-20",
      inputTokens: 50,
      outputTokens: 50,
      cacheReadTokens: 100,
      cacheCreationTokens: 0,
    }),
    session({
      period: "2026-07-21",
      inputTokens: 100,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    }),
    session({
      period: "2026-07-25",
      inputTokens: 0,
      outputTokens: 50,
      cacheReadTokens: 50,
      cacheCreationTokens: 0,
    }),
  ];

  expect(metricRowCacheShare(rows[0])).toBe(50);
  expect(
    averageMetricSlices(rows, metricRowCacheShare),
  ).toMatchObject({ weekday: 25, weekend: 50 });
  expect(averageMetricSlices(rows, metricRowCacheShare).day).toBeCloseTo(33.3333, 3);
});

test("projectTrendRowsInRange uses the dashboard time window", () => {
  const daily = [
    { period: "2026-07-17" },
    { period: "2026-07-18" },
  ] as MetricRow[];
  const trend = [
    { date: "2026-07-16" },
    { date: "2026-07-17" },
    { date: "2026-07-18" },
  ] as ProjectTrendRow[];

  expect(projectTrendRowsInRange(trend, daily).map((row) => row.date)).toEqual([
    "2026-07-17",
    "2026-07-18",
  ]);
});

test("projectSummaryInRange recalculates every project card total", () => {
  const daily = [{ period: "2026-07-18" }] as MetricRow[];
  const trend = [
    {
      date: "2026-07-17",
      totalTokens: 100,
      totalCost: 1,
      modelBreakdowns: [{ modelName: "old", inputTokens: 100, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0, cost: 1 }],
    },
    {
      date: "2026-07-18",
      totalTokens: 25,
      totalCost: 0.25,
      modelBreakdowns: [{ modelName: "current", inputTokens: 20, outputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 0, cost: 0.25 }],
    },
  ] as ProjectTrendRow[];
  const project = {
    name: "/work/example",
    tokens: 125,
    cost: 1.25,
    sessions: 4,
    models: ["old", "current"],
    trend,
  };
  expect(projectSummaryInRange(project, daily, 1)).toMatchObject({
    tokens: 25,
    cost: 0.25,
    sessions: 1,
    models: ["current"],
    trend: [trend[1]],
  });
});

test("projectDayRows exposes provider token segments", () => {
  const trend = [
    {
      date: "2026-07-18",
      inputTokens: 40,
      outputTokens: 10,
      cacheReadTokens: 50,
      cacheCreationTokens: 0,
      totalTokens: 100,
      totalCost: 0.1,
      modelsUsed: [],
      modelBreakdowns: [],
    },
  ] satisfies ProjectTrendRow[];
  const activity = [
    { date: "2026-07-18", provider: "anthropic", tokens: 35, sessions: 1 },
    { date: "2026-07-18", provider: "codex", tokens: 65, sessions: 2 },
  ] as ProjectActivity[];

  expect(projectDayRows(trend, activity)[0]).toMatchObject({
    anthropic: 35,
    codex: 65,
    warp: 0,
    unattributed: 0,
    runs: 3,
  });
});

test("periodTickLabel prepends a locale-aware weekday abbreviation", () => {
  expect(periodTickLabel("2026-07-20")).toBe("Mon Jul 20");
  expect(periodTickLabel("2026-07-21")).toBe("Tue Jul 21");
  expect(periodTickLabel("2026-07-26")).toBe("Sun Jul 26");
});

test("withoutCacheMetricRow removes cache from totals and model breakdowns", () => {
  const row = withoutCacheMetricRow(session({}));

  expect(row).toMatchObject({
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 20,
    cacheCreationTokens: 0,
    totalTokens: 15,
  });
  expect(row.modelBreakdowns[0]).toMatchObject({
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
  });
});

test("session detail columns render in the requested order and default state", () => {
  const mixedSession = session({
    modelsUsed: ["gpt-test", "gpt-second"],
    modelBreakdowns: [
      ...session({}).modelBreakdowns,
      {
        modelName: "gpt-second",
        inputTokens: 2,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        cost: 0.01,
      },
    ],
  });
  const html = renderToStaticMarkup(
    createElement(SessionDetailPanel, {
      session: mixedSession,
      loading: false,
      effortStatus: null,
      detail: {
        available: true,
        prompts: [{ text: "Build it", timestamp: null }],
        outputs: [{ text: "Built", timestamp: null, truncated: false }],
        tools: [{ name: "apply_patch", count: 1 }],
        files: [
          {
            path: "src/App.tsx",
            status: "modified",
            additions: 1,
            deletions: 0,
          },
        ],
        additions: 1,
        deletions: 0,
        eventsRead: 4,
      },
    }),
  );

  const columns = ["prompt", "output", "files", "tools", "models"];
  expect(columns.map((column) => html.indexOf(`data-detail-column="${column}"`)))
    .toEqual([...columns.keys()].map((index) => html.indexOf(`data-detail-column="${columns[index]}"`)).sort((a, b) => a - b));
  for (const column of ["prompt", "output", "files"]) {
    expect(html).toContain(`data-detail-column="${column}" data-state="expanded"`);
  }
  for (const column of ["tools", "models"]) {
    expect(html).toContain(`data-detail-column="${column}" data-state="collapsed"`);
  }
  // Models and effort share one column, so the rail names both and effort never gets its own.
  expect(html).not.toContain('data-detail-column="effort"');
  expect(html).toContain("Expand Models &amp; Effort, OpenAI, effort unknown");
  expect(html).toContain("1 addition and 0 deletions");
  expect(html).toContain('aria-label="Open Prompt source actions"');
  expect(html).toContain('aria-label="Open Output source actions"');
  expect(html).toContain('aria-label="Open actions for src/App.tsx"');
  expect(html).toContain('title="src/App.tsx"');
});

test("session model names join used and billed models once, in first-seen order", () => {
  const breakdown = session({}).modelBreakdowns[0]!;
  expect(sessionModelNames(session({
    modelsUsed: ["gpt-test"],
    modelBreakdowns: [breakdown, { ...breakdown, modelName: "gpt-second" }, { ...breakdown, modelName: "" }],
  }))).toEqual(["gpt-test", "gpt-second"]);
});

test("a failed detail request is not reported as a missing indexed record", () => {
  const html = renderToStaticMarkup(
    createElement(SessionDetailPanel, {
      session: session({}),
      loading: false,
      loadError: "Could not load session details. The local API may be unavailable.",
      onRetry: () => {},
      effortStatus: null,
    }),
  );

  expect(html).toContain('role="alert"');
  expect(html).toContain("The local API may be unavailable.");
  expect(html).toContain(">Retry</button>");
  expect(html).not.toContain("The local transcript is unavailable.");
});

test("a missing transcript keeps session counts and a retry action", () => {
  const html = renderToStaticMarkup(createElement(SessionDetailPanel, {
    session: session({}), loading: false, effortStatus: null, onRetry: () => {},
    detail: { available: false, prompts: [], outputs: [], tools: [], files: [], additions: 0, deletions: 0, eventsRead: 0 },
  }));
  expect(html).toContain("The local transcript is unavailable.");
  expect(html).toContain("Input 10 tokens · Output 5 tokens · Cache reads 20 tokens");
  expect(html).not.toContain("Cache writes 0");
  expect(html).toContain(">Retry</button>");
});

test("provider totals carry model \u00d7 effort subtotals and keep the remainder visible", () => {
  const { groups, comboCount, tokens } = sessionProviderMix(
    [
      { modelName: "claude-opus-5", tokens: 900 },
      { modelName: "claude-sonnet-5", tokens: 100 },
    ],
    [
      // Two transcript spellings of one family at one effort are one combo, not two.
      { model: "claude-opus-5[1m]", family: "claude-opus-5", effort: "high", observations: 2, tokens: 600 },
      { model: "claude-opus-5", family: "claude-opus-5", effort: "high", observations: 1, tokens: 40 },
      { model: "claude-sonnet-5", family: "claude-sonnet-5", effort: "low", observations: 1, tokens: 90 },
    ],
    "anthropic",
  );

  expect(groups.map((group) => [group.label, group.tokens, group.attributed])).toEqual([
    ["Anthropic", 1_000, 730],
  ]);
  expect(groups[0].combos).toEqual([
    { family: "claude-opus-5", effort: "high", tokens: 640, observations: 3 },
    { family: "claude-sonnet-5", effort: "low", tokens: 90, observations: 1 },
  ]);
  // The provider total is authoritative, so what the combos miss is reported, never absorbed.
  expect(groups[0].unattributed).toBe(270);
  expect(comboCount).toBe(2);
  expect(tokens).toBe(1_000);
});

test("each provider keeps its own total and its own combos", () => {
  const { groups, tokens } = sessionProviderMix(
    [
      { modelName: "claude-opus-5", tokens: 600 },
      { modelName: "gpt-5.6-sol", tokens: 400 },
    ],
    [
      { model: "gpt-5.6-sol", family: "gpt-5.6-sol", effort: "max", observations: 2, tokens: 400 },
      { model: "claude-opus-5", family: "claude-opus-5", effort: "high", observations: 1, tokens: 600 },
    ],
    "anthropic",
  );

  expect(groups.map((group) => [group.label, group.tokens, group.unattributed])).toEqual([
    ["Anthropic", 600, 0],
    ["OpenAI", 400, 0],
  ]);
  expect(groups[1].combos).toEqual([
    { family: "gpt-5.6-sol", effort: "max", tokens: 400, observations: 2 },
  ]);
  expect(tokens).toBe(1_000);
});

test("Gemini a Warp session ran groups as Google, and Antigravity's own Gemini stays Antigravity", () => {
  const warp = sessionProviderMix(
    [
      { modelName: "claude-opus-5", tokens: 600 },
      { modelName: "gemini-3-flash", tokens: 400 },
    ],
    [],
    "warp",
  );
  expect(warp.groups.map((group) => [group.provider, group.label, group.color, group.tokens])).toEqual([
    ["anthropic", "Anthropic", "var(--color-provider-anthropic)", 600],
    ["google", "Google", "var(--color-provider-google)", 400],
  ]);
  const antigravity = sessionProviderMix(
    [{ modelName: "gemini-4-neon", tokens: 1_000 }],
    [{ model: "gemini-4-neon", family: "gemini-4-neon", effort: "high", observations: 3, tokens: 1_000 }],
    "antigravity",
  );
  expect(antigravity.groups.map((group) => [group.provider, group.label, group.color, group.tokens, group.unattributed])).toEqual([
    ["antigravity", "Antigravity", "var(--color-provider-antigravity)", 1_000, 0],
  ]);
});

test("a provider with no recorded token total reports none rather than a partial sum", () => {
  const { groups, tokens } = sessionProviderMix(
    [{ modelName: "claude-opus-5", tokens: null }],
    [{ model: "claude-haiku-4-5", family: "claude-haiku-4-5", effort: "medium", observations: 1, tokens: 20 }],
    "anthropic",
  );

  expect(groups[0].tokens).toBeNull();
  // Without a total there is nothing to take the attributed tokens away from.
  expect(groups[0].unattributed).toBe(0);
  expect(groups[0].combos).toEqual([
    { family: "claude-haiku-4-5", effort: "medium", tokens: 20, observations: 1 },
  ]);
  expect(tokens).toBeNull();
});

test("the collapsed rail names the provider and its combos, not effort alone", () => {
  const effort: EffortSummary = {
    coverageState: "partial",
    quality: "ok",
    dominant: "high",
    dominantBasis: "tokens",
    mixed: true,
    levels: [
      { effort: "low", observations: 1, tokens: 100, tokenShare: 0.1 },
      { effort: "high", observations: 2, tokens: 600, tokenShare: 0.6 },
    ],
    reconciliationDeltaTokens: 0,
    observedObservations: 3,
    unknownObservations: 1,
    observationCoverage: 0.75,
    eligibleTokens: 1_000,
    attributedTokens: 700,
    unknownTokens: 300,
    tokenCoverage: 0.7,
  };
  const render = (mixed: boolean) => renderToStaticMarkup(
    createElement(SessionDetailPanel, {
      session: session({}),
      loading: false,
      effortStatus: null,
      detail: {
        available: true,
        prompts: [], outputs: [], tools: [], files: [], additions: 0, deletions: 0, eventsRead: 1,
        effort: { ...effort, mixed },
        effortCombos: [
          { model: "gpt-test", family: "gpt-test", effort: "high", observations: 2, tokens: 600 },
          { model: "gpt-test", family: "gpt-test", effort: "low", observations: 1, tokens: 100 },
        ],
      },
    }),
  );

  const html = render(true);
  // 70% of the tokens carry an effort, so the collapsed rail says so rather than showing only a
  // dominant value.
  expect(html).toContain("Expand Models &amp; Effort, OpenAI, 2 model \u00d7 effort combos, 70% of tokens tagged");
  // Mixed effort replaces the dominant value; a single effort shows it.
  expect(html).toContain("<b>mixed</b>");
  expect(html).not.toContain("<b>High</b>");
  expect(render(false)).not.toContain("<b>mixed</b>");
  expect(render(false)).toContain("<b>High</b>");
});

test("every subtotal is a model \u00d7 effort pill, and the remainder is labelled", () => {
  const html = renderToStaticMarkup(
    createElement(SessionMixGroupBreakdown, {
      label: "Anthropic",
      color: "var(--color-provider-anthropic)",
      tokens: 1_000,
      combos: [
        { family: "claude-opus-5", effort: "high", tokens: 640, observations: 3 },
        { family: "claude-sonnet-5", effort: "", tokens: 90, observations: 1 },
      ],
      unattributed: 270,
    }),
  );

  // Every subtotal carries the same two metrics, so the untagged share can be compared with the
  // tagged one instead of being read as a footnote.
  expect(html).toContain("64% · 3 obs");
  expect(html).toContain("9% · 1 obs");
  expect(html).toContain("No effort recorded");
  expect(html).toContain("27% · no observations");
  // Effort is never shown without the model that recorded it.
  expect(html).toContain("Anthropic by model and effort: Opus 5 · High 64%, Sonnet 5 · Unknown 9%, unattributed 27%");
});

test("session quota context uses account-level, non-additive language", () => {
  const html = renderToStaticMarkup(
    createElement(SessionDetailPanel, {
      session: session({}),
      loading: false,
      effortStatus: null,
      detail: {
        available: true,
        prompts: [], outputs: [], tools: [], files: [], additions: 0, deletions: 0, eventsRead: 2,
        quotaContext: {
          provider: "codex",
          basis: "embedded_account_observation",
          resources: [{
            id: "fiveHour", kind: "window", unit: "percentage_points",
            deltaPercentagePoints: 49.25, deltaUnits: null, cycleCount: 1,
            measurable: true, limitChanged: false,
            confidence: "high", reason: null,
            endUsedPercent: 99.75, endUsedUnits: null, limitUnits: null,
            endObservedAt: 1, endCycleId: "reset:1", endGapMs: 1_000,
            episodes: [{
              cycleId: "reset:1", startUsedPercent: 50.5, endUsedPercent: 99.75,
              deltaPercentagePoints: 49.25, startUsedUnits: null, endUsedUnits: null, deltaUnits: null,
            }],
          }],
          concurrency: {
            distinctOtherSameProviderSessions: 2, maxOtherSameProviderSessions: 2,
            distinctOtherProviderSessions: 1, maxOtherProviderSessions: 1, externalActivity: "unknown",
          },
          coverage: {
            startGapMs: 1_000, endGapMs: 1_000, activeDurationCoveredPercent: 95,
            snapshotCount: 2, historyReachesSession: true, observationCadenceMs: 60_000,
          },
          confidence: "high", additive: false, reason: null, sourceState: "connected",
        },
      },
    }),
  );

  const text = visibleText(html);
  // Movement reads as a remaining-quota range, not a summed attribution.
  expect(text).toContain("49.5→0.3 % remaining");
  expect(text).toContain("49.3% observed account change");
  // The header states the session's own change per cycle; the range moves to the tooltip.
  expect(text).toContain("QUOTA IMPACT −49.3% 5h");
  expect(html).toContain("Closing reading: 0.3% (5h) remaining.");
  expect(html).toContain("2 other local Codex sessions overlapped");
  expect(html).not.toContain("up to 2 at once");
  expect(html).not.toContain("No local session overlap was recorded");
  expect(html).toContain("account or seat-level observations");
  expect(html).toContain("never additive");
  expect(html).toContain("the window reset, then fell from 100% to 75%");
  expect(html).toContain("last embedded account reading during this session&#x27;s activity");
  expect(html).not.toContain("first account snapshot after");
});

test("session quota context panel shows a resolved resource beside an unresolved one", () => {
  type QuotaResource = SessionQuotaContext["resources"][number];
  const resource = (over: Partial<QuotaResource>): QuotaResource => ({
    id: "weekly", kind: "window", unit: "percentage_points",
    deltaPercentagePoints: 3, deltaUnits: null, cycleCount: 1,
    measurable: true, limitChanged: false, confidence: "medium", reason: null,
    endUsedPercent: 43, endUsedUnits: null, limitUnits: null,
    endObservedAt: 2, endCycleId: "reset:2", endGapMs: 180_000,
    episodes: [{
      cycleId: "reset:2", startUsedPercent: 40, endUsedPercent: 43,
      deltaPercentagePoints: 3, startUsedUnits: null, endUsedUnits: null, deltaUnits: null,
    }],
    ...over,
  });
  const html = renderToStaticMarkup(
    createElement(SessionDetailPanel, {
      session: session({}),
      loading: false,
      effortStatus: null,
      detail: {
        available: true,
        prompts: [], outputs: [], tools: [], files: [], additions: 0, deletions: 0, eventsRead: 2,
        quotaContext: {
          provider: "anthropic",
          basis: "bracketed_account_delta",
          resources: [
            resource({
              id: "fiveHour", deltaPercentagePoints: null, measurable: false, cycleCount: 0,
              confidence: "insufficient", episodes: [],
              endUsedPercent: null, endObservedAt: null, endCycleId: null, endGapMs: null,
              reason: "Waiting for the first snapshot after this session's last activity.",
            }),
            resource({}),
          ],
          concurrency: {
            distinctOtherSameProviderSessions: 0, maxOtherSameProviderSessions: 0,
            distinctOtherProviderSessions: 0, maxOtherProviderSessions: 0, externalActivity: "unknown",
          },
          coverage: {
            startGapMs: 200_000, endGapMs: 180_000, activeDurationCoveredPercent: 40,
            snapshotCount: 6, historyReachesSession: true, observationCadenceMs: 200_000,
          },
          confidence: "medium", additive: false, reason: null, sourceState: "connected",
        },
      },
    }),
  );

  expect(visibleText(html)).toContain("60→57 % remaining");
  expect(html).toContain("Unresolved");
  expect(html).toContain("Waiting for the first snapshot");
  expect(html).toContain("1 resolved cycle · medium confidence");
  expect(html).toContain("200s snapshot cadence");
  // The detail summary names only balances backed by a closing reading.
  expect(html).toContain("Closing reading: 57% (w) remaining.");
});

test("sessionQuotaBalanceItems reads remaining quota from closing balances", () => {
  const context = {
    provider: "anthropic",
    coverage: { observationCadenceMs: 60_000 },
    resources: [
      { id: "fiveHour", kind: "window", endUsedPercent: 29, endUsedUnits: null, limitUnits: null, endGapMs: 1_000 },
      { id: "weekly", kind: "window", endUsedPercent: 24, endUsedUnits: null, limitUnits: null, endGapMs: 700_000 },
      { id: "unrecognized", kind: "window", endUsedPercent: 9, endUsedUnits: null, limitUnits: null, endGapMs: 0 },
      { id: "monthly", kind: "pool", endUsedPercent: 10, endUsedUnits: 150, limitUnits: 1_500, endGapMs: 0 },
    ],
  } as SessionQuotaContext;

  expect(sessionQuotaBalanceItems(context)).toEqual([
    { id: "fiveHour", label: "5h", remainingPercent: 71, remainingUnits: null, reason: null, stale: false },
    // A closing snapshot far beyond the movement-confidence threshold is flagged stale.
    { id: "weekly", label: "w", remainingPercent: 76, remainingUnits: null, reason: null, stale: true },
    { id: "monthly", label: "m", remainingPercent: null, remainingUnits: 1_350, reason: null, stale: false },
  ]);
  // A standard resource without a closing balance keeps its labelled slot beside its siblings.
  const mixed = {
    ...context,
    resources: [
      { ...context.resources[0]!, endUsedPercent: null },
      context.resources[1]!,
    ],
  } as SessionQuotaContext;
  expect(sessionQuotaBalanceItems(mixed).map((balance) => [balance.id, balance.remainingPercent])).toEqual([
    ["fiveHour", null],
    ["weekly", 76],
  ]);
});

test("session quota balance values carry the session provider class", () => {
  const context = {
    provider: "codex",
    basis: "embedded_account_observation",
    coverage: { observationCadenceMs: 60_000 },
    resources: [
      { id: "fiveHour", kind: "window", endUsedPercent: 29, endUsedUnits: null, limitUnits: null, endGapMs: 1_000 },
    ],
  } as SessionQuotaContext;

  const html = renderToStaticMarkup(
    createElement(SessionQuotaBalanceCell, {
      context,
      loading: false,
      provider: "codex",
      modelsUsed: ["gpt-test"],
    }),
  );

  expect(html).toContain('class="session-quota-balance codex"');
  expect(html).toContain("<b>71%</b><i>5h</i>");
});

test("the session quota balance leaves out model windows the session did not run, as the detail panel does", () => {
  const context = {
    provider: "anthropic",
    basis: "bracketed_account_delta",
    coverage: { observationCadenceMs: 60_000 },
    resources: [
      { id: "weekly", kind: "window", endUsedPercent: 24, endUsedUnits: null, limitUnits: null, endGapMs: 0 },
      { id: "model:Opus", kind: "window", endUsedPercent: 60, endUsedUnits: null, limitUnits: null, endGapMs: 0 },
    ],
  } as SessionQuotaContext;
  const cell = (modelsUsed: string[]) => renderToStaticMarkup(
    createElement(SessionQuotaBalanceCell, { context, loading: false, provider: "anthropic", modelsUsed }),
  );

  expect(cell(["claude-sonnet-5-5"])).not.toContain("Opus");
  expect(cell(["claude-opus-5-5"])).toContain("<b>40%</b><i>Opus</i>");
});

test("a model window earns a balance row only while it diverges from the weekly reading", () => {
  const context = (modelUsedPercent: number) => ({
    provider: "anthropic",
    coverage: { observationCadenceMs: 60_000 },
    resources: [
      { id: "weekly", kind: "window", endUsedPercent: 24, endUsedUnits: null, limitUnits: null, endGapMs: 0 },
      { id: "model:Fable", kind: "window", endUsedPercent: modelUsedPercent, endUsedUnits: null, limitUnits: null, endGapMs: 0 },
    ],
  }) as SessionQuotaContext;

  expect(sessionQuotaBalanceItems(context(38))).toEqual([
    { id: "weekly", label: "w", remainingPercent: 76, remainingUnits: null, reason: null, stale: false },
    { id: "model:Fable", label: "Fable", remainingPercent: 62, remainingUnits: null, reason: null, stale: false },
  ]);
  expect(sessionQuotaBalanceItems(context(24)).map((balance) => balance.id)).toEqual(["weekly"]);
});

test("quotaRemainingRanges splits at resets and where the counter moved while the session was idle", () => {
  const episode = (cycleId: string, startUsedPercent: number, endUsedPercent: number) => ({
    cycleId, startUsedPercent, endUsedPercent,
    deltaPercentagePoints: endUsedPercent - startUsedPercent,
    startUsedUnits: null, endUsedUnits: null, deltaUnits: null,
  });
  const resource = {
    kind: "window", limitUnits: null, limitChanged: false,
    episodes: [episode("reset:a", 75, 100), episode("reset:b", 0, 12), episode("reset:b", 12, 14), episode("reset:b", 16, 25)],
  } as SessionQuotaContext["resources"][number];

  // A session that ran a window to exhaustion, crossed the reset, and kept going: nothing is
  // summed across the two cycles. Back-to-back episodes join; the 14→16 that moved while the
  // session was idle splits the range and is not counted.
  expect(quotaRemainingRanges(resource)).toEqual(["25→0%", "100→86%", "84→75%"]);
});

test("quotaRemainingRanges reads the used counter when remaining pool units cannot be calculated", () => {
  const resource = (limitChanged: boolean) => ({
    kind: "pool", limitUnits: 1_500, limitChanged,
    episodes: [{
      cycleId: "reset:monthly", startUsedPercent: 10, endUsedPercent: 20,
      deltaPercentagePoints: 10, startUsedUnits: 150, endUsedUnits: 300, deltaUnits: 150,
    }],
  }) as SessionQuotaContext["resources"][number];

  expect(quotaRemainingRanges(resource(false))).toEqual(["1,350→1,200 credits"]);
  // A changed limit leaves no single remaining figure, but the movement itself is still known.
  expect(quotaRemainingRanges(resource(true))).toEqual(["150→300 credits used"]);
});

test("quotaRemainingRangeItems keeps the absolute movement beside each range", () => {
  const resource = {
    kind: "window", limitUnits: null, limitChanged: false,
    episodes: [{
      cycleId: "reset:five-hour",
      startUsedPercent: 33,
      endUsedPercent: 41,
      deltaPercentagePoints: 8,
      startUsedUnits: null,
      endUsedUnits: null,
      deltaUnits: null,
    }],
  } as SessionQuotaContext["resources"][number];

  expect(quotaRemainingRangeItems(resource)).toEqual([{
    cycleId: "reset:five-hour",
    text: "67→59%",
    value: "67→59",
    unit: "%",
    measure: "remaining",
    magnitude: 8,
    magnitudeValue: "8",
    startAt: null,
    endAt: null,
    observedStartAt: null,
    observedEndAt: null,
    bracketed: false,
  }]);
});

test("sessionQuotaImpacts drops unmoved cycles, unmoved windows, and model windows the session did not run", () => {
  const episode = (cycleId: string, startUsedPercent: number, endUsedPercent: number, startAt: number, endAt: number) => ({
    cycleId, startAt, endAt, startUsedPercent, endUsedPercent,
    deltaPercentagePoints: endUsedPercent - startUsedPercent,
    startUsedUnits: null, endUsedUnits: null, deltaUnits: null,
  });
  const resource = (id: string, episodes: ReturnType<typeof episode>[]) => ({
    id, kind: "window", limitUnits: null, limitChanged: false, confidence: "high",
    deltaPercentagePoints: episodes.reduce((sum, value) => sum + value.deltaPercentagePoints, 0), deltaUnits: null,
    episodes,
  });
  const hour = 60 * 60_000;
  const context = {
    resources: [
      resource("fiveHour", [
        episode("reset:a", 3, 27, 0, hour),
        episode("reset:a", 30, 30, 2 * hour, 3 * hour),
        episode("reset:b", 0, 9, 6 * hour, 7 * hour),
        episode("reset:b", 9, 16, 8 * hour, 9 * hour),
        episode("reset:c", 4, 4, 12 * hour, 13 * hour),
      ]),
      resource("weekly", [episode("reset:w", 8, 14, 0, 9 * hour), episode("reset:w", 14, 14, 12 * hour, 13 * hour)]),
      resource("model:Fable", [episode("idle:unstarted", 0, 0, 0, 13 * hour)]),
      resource("model:Opus", [episode("reset:o", 10, 20, 0, 13 * hour)]),
    ],
  } as unknown as SessionQuotaContext;

  const impacts = sessionQuotaImpacts(context, ["claude-sonnet-5-5"]);
  // 27→30 moved while the session was idle, so the first cycle counts only its own 24.
  expect(impacts.map((impact) => [impact.resource.id, impact.ranges.map((range) => range.text)])).toEqual([
    ["fiveHour", ["97→73%", "100→84%"]],
    ["weekly", ["92→86%"]],
  ]);
  expect(impacts[0]!.ranges.map((range) => [range.startAt, range.endAt])).toEqual([[0, hour], [6 * hour, 9 * hour]]);
  expect(impacts[0]!.cycles.map((cycle) => [cycle.cycleId, cycle.magnitudeValue, cycle.startAt])).toEqual([
    ["reset:a", "24", 0],
    ["reset:b", "16", 6 * hour],
  ]);
  // An unmoved trailing episode neither adds a range nor stretches the span before it.
  expect(impacts[1]!.ranges.map((range) => [range.startAt, range.endAt])).toEqual([[0, 9 * hour]]);
  // A model window moves the session's story only when the session ran that model.
  expect(sessionQuotaImpacts(context, ["claude-opus-5-5"]).map((impact) => impact.resource.id))
    .toEqual(["fiveHour", "weekly", "model:Opus"]);
  expect(quotaResourceApplies("model:Fable", ["claude-fable-5-1"])).toBe(true);
  expect(quotaResourceApplies("model:Fable", ["claude-opus-5-5"])).toBe(false);
  // A loosely named window still finds its family, versions aside.
  expect(quotaResourceApplies("model:Opus 4.x", ["claude-opus-4-5"])).toBe(true);
  expect(quotaResourceApplies("model:gpt-5.5", ["gpt-5.5-codex"])).toBe(true);
  // Unknown models rule nothing out.
  expect(quotaResourceApplies("model:Fable", [])).toBe(true);
  expect(quotaResourceApplies("weekly", [])).toBe(true);
});

test("quotaRemainingRangeItems follows a pool's credits, not its percent, across a limit change", () => {
  const episode = (startUsedUnits: number, endUsedUnits: number, limit: number, startAt: number, endAt: number) => ({
    cycleId: "reset:monthly", startAt, endAt,
    startUsedPercent: startUsedUnits / limit * 100, endUsedPercent: endUsedUnits / limit * 100,
    deltaPercentagePoints: null, startUsedUnits, endUsedUnits, deltaUnits: endUsedUnits - startUsedUnits,
  });
  const resource = {
    kind: "pool", limitUnits: 2_000, limitChanged: true,
    episodes: [
      episode(100, 120, 1_500, 0, 10),
      // No credit moved here, though the percent did when the limit rose.
      episode(120, 120, 2_000, 20, 30),
      episode(120, 140, 2_000, 40, 50),
    ],
  } as unknown as SessionQuotaContext["resources"][number];

  expect(quotaRemainingRangeItems(resource).map((range) => [range.text, range.startAt, range.endAt]))
    .toEqual([["100→140 credits used", 0, 50]]);
});

test("quotaRangeSpanLabel names the day and the am/pm marker once each", () => {
  const at = (value: string) => Date.parse(value);
  expect(quotaRangeSpanLabel({ startAt: at("2026-11-17T14:10:00Z"), endAt: at("2026-11-17T16:55:00Z") }, "UTC"))
    .toBe("Nov 17 2:10–4:55p");
  expect(quotaRangeSpanLabel({ startAt: at("2026-11-17T10:10:00Z"), endAt: at("2026-11-17T13:05:00Z") }, "UTC"))
    .toBe("Nov 17 10:10a–1:05p");
  expect(quotaRangeSpanLabel({ startAt: at("2026-11-17T23:40:00Z"), endAt: at("2026-11-18T01:05:00Z") }, "UTC"))
    .toBe("Nov 17 11:40p–Nov 18 1:05a");
  // Ends in different minutes keep both, however close; one minute is named once.
  expect(quotaRangeSpanLabel({ startAt: at("2026-11-17T14:10:59Z"), endAt: at("2026-11-17T14:11:30Z") }, "UTC"))
    .toBe("Nov 17 2:10–2:11p");
  expect(quotaRangeSpanLabel({ startAt: at("2026-11-17T14:10:05Z"), endAt: at("2026-11-17T14:10:50Z") }, "UTC"))
    .toBe("Nov 17 2:10p");
  expect(quotaRangeSpanLabel({ startAt: null, endAt: null })).toBeNull();
});

test("quotaResetBoundaries reports the window that reset between two adjacent sessions", () => {
  const context = (fiveHourCycle: string) => ({
    provider: "anthropic",
    resources: [
      { id: "fiveHour", endCycleId: fiveHourCycle },
      { id: "weekly", endCycleId: "reset:7000" },
    ],
  }) as SessionQuotaContext;

  expect(quotaResetBoundaries(context("reset:2000"), context("reset:1000"))).toEqual([
    { provider: "anthropic", id: "fiveHour", label: "5-hour", at: 1000 },
  ]);
  expect(quotaResetBoundaries(context("reset:2000"), context("reset:2000"))).toEqual([]);
  // Cross-provider neighbours share no counter, so no boundary is drawn between them.
  const codex = { ...context("reset:1000"), provider: "codex" } as SessionQuotaContext;
  expect(quotaResetBoundaries(context("reset:2000"), codex)).toEqual([]);
});

test("projectModelSessionRows keeps only sessions that touched the model, newest first", () => {
  const rows = projectModelSessionRows(
    [
      session({
        sessionId: "older",
        metadata: { lastActivity: "2026-07-16T09:00:00Z" },
      }),
      session({
        sessionId: "other-model",
        modelsUsed: ["gpt-other"],
        modelBreakdowns: [
          {
            modelName: "gpt-other",
            inputTokens: 1,
            outputTokens: 1,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            cost: 0.5,
          },
        ],
        metadata: { lastActivity: "2026-07-19T09:00:00Z" },
      }),
      session({
        sessionId: "newer",
        metadata: { lastActivity: "2026-07-18T09:00:00Z" },
      }),
    ],
    "gpt-test",
  );

  expect(rows.map((row) => row.session.sessionId)).toEqual(["newer", "older"]);
  expect(rows[0]?.tokens).toBe(35);
  expect(rows[0]?.cost).toBeCloseTo(0.02);
});

test("projectModelSessionRows counts only the model's share of a mixed session", () => {
  const [row] = projectModelSessionRows(
    [
      session({
        sessionId: "mixed",
        totalTokens: 135,
        totalCost: 0.52,
        modelsUsed: ["gpt-test", "gpt-second"],
        modelBreakdowns: [
          {
            modelName: "gpt-test",
            inputTokens: 10,
            outputTokens: 5,
            cacheReadTokens: 20,
            cacheCreationTokens: 0,
            cost: 0.02,
          },
          {
            modelName: "gpt-second",
            inputTokens: 60,
            outputTokens: 40,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            cost: 0.5,
          },
        ],
      }),
    ],
    "gpt-second",
  );

  expect(row?.tokens).toBe(100);
  expect(row?.cost).toBeCloseTo(0.5);
});

test("sessionRangeLabel collapses a single-day range and reports empty sets", () => {
  const rows = projectModelSessionRows(
    [
      session({ sessionId: "a", period: "2026-07-16" }),
      session({ sessionId: "b", period: "2026-07-18" }),
    ],
    "gpt-test",
  );

  expect(sessionRangeLabel(rows)).toBe("Jul 16, 2026 — Jul 18, 2026");
  expect(sessionRangeLabel(rows.slice(0, 1))).toBe("Jul 18, 2026");
  expect(sessionRangeLabel([])).toBe("No dated sessions");
});

const effortIndexStatus = (
  overrides: Partial<EffortIndexStatus> = {},
): EffortIndexStatus => ({
  enabled: true,
  phase: "ready",
  quality: "ok",
  parserVersion: 5,
  indexVersion: 1,
  indexedAt: "2026-08-30 14:20:25",
  error: null,
  progress: null,
  parseErrors: 0,
  contextGaps: 0,
  skippedBytes: 0,
  ...overrides,
});

const unattributedSummary = (unknownObservations: number): EffortSummary => ({
  coverageState: "unavailable",
  quality: "ok",
  dominant: null,
  dominantBasis: null,
  mixed: false,
  levels: [],
  reconciliationDeltaTokens: 0,
  observedObservations: 0,
  unknownObservations,
  observationCoverage: 0,
  eligibleTokens: 30_530_826,
  attributedTokens: 0,
  unknownTokens: 30_530_826,
  tokenCoverage: 0,
});

test("a model with no effort levels says why, instead of leaving only a token count", () => {
  // The bar is real usage either way, so every case names a cause the Data view can act on.
  expect(
    effortAbsenceReason(unattributedSummary(455), effortIndexStatus()),
  ).toBe("455 observations, none recording an effort value.");
  expect(
    effortAbsenceReason(unattributedSummary(0), effortIndexStatus()),
  ).toBe("No effort metadata recorded for this model.");
  expect(effortAbsenceReason(null, effortIndexStatus())).toBe(
    "No indexed transcripts for this model in this scope.",
  );
});

test("an incomplete or switched-off index is named as the reason, not the model", () => {
  expect(
    effortAbsenceReason(null, effortIndexStatus({ phase: "indexing" })),
  ).toBe("No indexed transcripts yet; indexing is still running.");
  expect(
    effortAbsenceReason(unattributedSummary(0), effortIndexStatus({ phase: "indexing" })),
  ).toBe("No effort recorded yet; indexing is still running.");
  expect(
    effortAbsenceReason(
      unattributedSummary(455),
      effortIndexStatus({ enabled: false, phase: "disabled" }),
    ),
  ).toBe("Effort indexing is off; enable it in Data.");
  expect(
    effortAbsenceReason(null, effortIndexStatus({ phase: "error", error: "boom" })),
  ).toBe("Effort indexing reported an error.");
});

test("shareStructure keeps identity for unchanged subtrees and always reflects the new values", () => {
  const prev = {
    daily: [{ date: "2026-08-29", tokens: 10 }, { date: "2026-08-30", tokens: 20 }],
    quotas: { history: { windows: [{ provider: "codex", reachedCount: 2 }] } },
    totals: { tokens: 30 },
  };
  const next = {
    daily: [{ date: "2026-08-29", tokens: 10 }, { date: "2026-08-30", tokens: 25 }],
    quotas: { history: { windows: [{ provider: "codex", reachedCount: 2 }] } },
    totals: { tokens: 35 },
  };
  const shared = shareStructure(prev, next);
  // The shared result is value-identical to the fresh payload…
  expect(shared).toEqual(next);
  // …unchanged subtrees keep their previous identity…
  expect(shared.quotas).toBe(prev.quotas);
  expect(shared.daily[0]).toBe(prev.daily[0]);
  // …and changed subtrees (and their ancestors) do not.
  expect(shared).not.toBe(prev);
  expect(shared.daily).not.toBe(prev.daily);
  expect(shared.daily[1]).not.toBe(prev.daily[1]);
  expect(shared.totals).not.toBe(prev.totals);
});

test("shareStructure never resurrects removed keys, rows, or mismatched shapes", () => {
  expect(shareStructure({ a: 1, b: 2 }, { a: 1 })).toEqual({ a: 1 });
  expect(shareStructure({ a: 1 }, { a: 1, b: 2 })).toEqual({ a: 1, b: 2 });
  const shrunk = shareStructure([{ id: 1 }, { id: 2 }], [{ id: 1 }]);
  expect(shrunk).toEqual([{ id: 1 }]);
  expect(shareStructure({ rows: [1] }, { rows: null })).toEqual({ rows: null });
  expect(shareStructure(null, { rows: [1] })).toEqual({ rows: [1] });
  const identical = { a: [1, 2], b: { c: "x" } };
  expect(shareStructure(identical, structuredClone(identical))).toBe(identical);
});

test("normalizeTextScale keeps values the stepper can show and rejects the rest", () => {
  expect(normalizeTextScale("90", textScaleBounds.data)).toBe(90);
  expect(normalizeTextScale("150", textScaleBounds.data)).toBe(150);
  // The stepper reaches 180, so a saved 180 must survive a reload and anything above it falls back.
  expect(normalizeTextScale("180", textScaleBounds.data)).toBe(180);
  expect(normalizeTextScale("250", textScaleBounds.data)).toBe(125);
  expect(normalizeTextScale("80", textScaleBounds.data)).toBe(125);
  expect(normalizeTextScale("abc", textScaleBounds.data)).toBe(125);
  expect(normalizeTextScale(null, textScaleBounds.data)).toBe(125);
  expect(normalizeTextScale(undefined, textScaleBounds.data)).toBe(125);
  expect(normalizeTextScale("", textScaleBounds.data)).toBe(125);
  // Off-grid values snap to the nearest step rather than showing a value no button reaches.
  expect(normalizeTextScale("134", textScaleBounds.data)).toBe(130);
  expect(normalizeTextScale("130", textScaleBounds.interface)).toBe(130);
  expect(normalizeTextScale("140", textScaleBounds.interface)).toBe(100);
});

test("sessionQuotaEvents places limit hits and banked resets between two adjacent sessions", () => {
  const history = {
    available: true,
    trackingSince: 0,
    windows: [
      { provider: "codex", window: "fiveHour", reachedCount: 2, lastReachedAt: 3000, reachedAt: [1500, 3000] },
      { provider: "anthropic", window: "weekly", reachedCount: 1, lastReachedAt: 2500, reachedAt: [2500] },
    ],
    codexBankedResets: { usedCount: 1, used: [{ id: "r1", title: "Reset 5h", usedAt: 3100 }] },
  } as QuotaHistory;

  // Bounds are order-insensitive, exclusive on the older side and inclusive on the newer one.
  expect(sessionQuotaEvents(history, 4000, 1500).map((event) => [event.provider, event.kind, event.at])).toEqual([
    ["codex", "reset", 3100],
    ["codex", "quota", 3000],
    ["anthropic", "weekly", 2500],
  ]);
  expect(sessionQuotaEvents(history, 1000, 1500).map((event) => event.label)).toEqual(["5-hour quota exhausted"]);
  expect(sessionQuotaEvents(history, 3050, Number.POSITIVE_INFINITY).map((event) => event.label)).toEqual([
    "Banked reset applied · Reset 5h",
  ]);
  expect(sessionQuotaEvents({ ...history, available: false }, 0, 5000)).toEqual([]);

  const tiered = {
    ...history,
    windows: [
      {
        provider: "codex" as const,
        window: "fiveHour" as const,
        reachedCount: 2,
        lastReachedAt: 3000,
        reachedAt: [3000, 1500],
        reaches: [
          { reachedAt: 3000, plan: { id: "prolite", label: "prolite", source: "provider" as const, effectiveFrom: null } },
          { reachedAt: 1500, plan: { id: null, label: null, source: "unknown" as const, effectiveFrom: null } },
        ],
      },
      {
        provider: "anthropic" as const,
        window: "weekly" as const,
        reachedCount: 1,
        lastReachedAt: 2500,
        reachedAt: [2500],
        reaches: [
          { reachedAt: 2500, plan: { id: "max_20x", label: "Claude Max 20x", source: "configured" as const, effectiveFrom: 2000 } },
        ],
      },
    ],
  } as QuotaHistory;
  expect(sessionQuotaEvents(tiered, 4000, 1000).map((event) => [event.provider, event.kind, event.planLabel ?? null])).toEqual([
    ["codex", "reset", null],
    ["codex", "quota", "Pro Lite"],
    ["anthropic", "weekly", "Claude Max 20x"],
    ["codex", "quota", null],
  ]);
});

test("insight comparisons stay mounted through refreshes and paging but not price or scope changes", async () => {
  const { insightsRequest } = await import("./views/data/insights");
  const rateCard: DashboardData["rateCard"] = {
    status: "cached", fetchedAt: null,
    models: { example: { input: 1, output: 1, cacheRead: 1, cacheWrite5m: 1, cacheWrite1h: null } },
  };
  const scope = { days: "7", dateRange: { from: "2026-07-01", to: "2026-07-07" }, providers: [], modelFamilies: [], pathTag: "", showCache: false, rateCard, unpricedModels: [] };
  const facets = { outliers: "all", finding: "all", effort: "all", findingPage: 1, policy: "capture" } as const;
  const first = { ...scope, collectedAt: "2026-07-07T12:00:00Z" };
  const { key, query } = insightsRequest(first, facets);
  // A routine snapshot refresh changes collectedAt and copies the same rate card into a new object.
  const refreshed = { ...scope, collectedAt: "2026-07-07T12:01:00Z", rateCard: structuredClone(rateCard) };
  expect(insightsRequest(refreshed, facets).key).toBe(key);
  const models = rateCard.models;
  const reordered = insightsRequest({ ...scope, rateCard: { ...rateCard, models: { other: null, ...models } },
    unpricedModels: ["other", "missing"] }, facets);
  expect(insightsRequest({ ...scope, rateCard: { status: "live", fetchedAt: refreshed.collectedAt, models: { ...models, other: null } },
    unpricedModels: ["missing", "other"] }, facets).key).toBe(reordered.key);
  const paged = insightsRequest(scope, { ...facets, finding: "cold-cache", findingPage: 3, policy: "headroom" });
  expect(paged.key).toBe(key);
  expect(paged.query).not.toBe(query);
  for (const changed of [
    insightsRequest({ ...scope, unpricedModels: ["example"] }, facets),
    insightsRequest({ ...scope, rateCard: { ...rateCard, models: {} } }, facets),
    insightsRequest({ ...scope, dateRange: { from: "2026-07-02", to: "2026-07-08" } }, facets),
    insightsRequest(scope, { ...facets, effort: "value:high" }),
  ]) expect(changed.key).not.toBe(key);
});
