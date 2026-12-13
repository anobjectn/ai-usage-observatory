import { expect, test } from "bun:test";
import { dailyQuotaMarkers, hourlyQuotaMarkers } from "./quota-markers";
import type { QuotaHistory } from "./types";

const timeZone = "America/New_York";
const quotaAt = Date.parse("2026-07-18T14:15:00.000Z");
const weeklyAt = Date.parse("2026-07-18T18:20:00.000Z");
const resetAt = Date.parse("2026-07-18T20:40:00.000Z");
/** What a chart shows for each marker; the React key only has to be unique. */
function shown(markers: ReturnType<typeof dailyQuotaMarkers>) {
  expect(new Set(markers.map((marker) => marker.key)).size).toBe(markers.length);
  return markers.map(({ key: _key, ...marker }) => marker);
}

const history: QuotaHistory = {
  available: true,
  trackingSince: quotaAt,
  windows: [
    { provider: "codex", window: "fiveHour", reachedCount: 1, lastReachedAt: quotaAt, reachedAt: [quotaAt] },
    { provider: "codex", window: "weekly", reachedCount: 1, lastReachedAt: weeklyAt, reachedAt: [weeklyAt] },
  ],
  codexBankedResets: { usedCount: 1, used: [{ id: "reset-1", title: "Reset", usedAt: resetAt }] },
};

test("daily markers combine quota, weekly and reset events that share a day", () => {
  expect(shown(dailyQuotaMarkers(history, ["2026-07-18"], null, timeZone))).toEqual([
    {
      x: "2026-07-18",
      kind: "mixed",
      provider: "codex",
      label: "Codex 5h quota reached · Codex weekly quota reached · Codex reset applied",
      entries: [
        { kind: "quota", label: "5h quota reached", count: 1, timestamps: [quotaAt] },
        { kind: "weekly", label: "weekly quota reached", count: 1, timestamps: [weeklyAt] },
        { kind: "reset", label: "reset applied", count: 1, timestamps: [resetAt] },
      ],
    },
  ]);
});

test("hourly markers preserve separate event hours including weekly limits", () => {
  expect(shown(hourlyQuotaMarkers(history, "2026-07-18", null, timeZone))).toEqual([
    {
      x: "10",
      kind: "quota",
      provider: "codex",
      label: "Codex 5h quota reached",
      entries: [{ kind: "quota", label: "5h quota reached", count: 1, timestamps: [quotaAt] }],
    },
    {
      x: "14",
      kind: "weekly",
      provider: "codex",
      label: "Codex weekly quota reached",
      entries: [{ kind: "weekly", label: "weekly quota reached", count: 1, timestamps: [weeklyAt] }],
    },
    {
      x: "16",
      kind: "reset",
      provider: "codex",
      label: "Codex reset applied",
      entries: [{ kind: "reset", label: "reset applied", count: 1, timestamps: [resetAt] }],
    },
  ]);
});

test("repeated reaches in one bucket count up and keep every instant in order", () => {
  const laterQuotaAt = quotaAt + 45 * 60_000;
  const repeated: QuotaHistory = {
    ...history,
    windows: [
      { provider: "anthropic", window: "fiveHour", reachedCount: 2, lastReachedAt: laterQuotaAt, reachedAt: [laterQuotaAt, quotaAt] },
    ],
    codexBankedResets: { usedCount: 0, used: [] },
  };

  const [marker] = dailyQuotaMarkers(repeated, ["2026-07-18"], "anthropic", timeZone);
  expect(marker?.label).toBe("Claude 5h quota reached ×2");
  expect(marker?.entries).toEqual([
    { kind: "quota", label: "5h quota reached", count: 2, timestamps: [quotaAt, laterQuotaAt] },
  ]);
});

test("agent filtering only returns events for the selected provider", () => {
  const mixedHistory: QuotaHistory = {
    ...history,
    windows: [
      ...history.windows,
      { provider: "anthropic", window: "fiveHour", reachedCount: 1, lastReachedAt: quotaAt, reachedAt: [quotaAt] },
    ],
  };

  expect(shown(dailyQuotaMarkers(mixedHistory, ["2026-07-18"], "anthropic", timeZone))).toEqual([
    {
      x: "2026-07-18",
      kind: "quota",
      provider: "anthropic",
      label: "Claude 5h quota reached",
      entries: [{ kind: "quota", label: "5h quota reached", count: 1, timestamps: [quotaAt] }],
    },
  ]);
  expect(dailyQuotaMarkers(mixedHistory, ["2026-07-18"], "warp", timeZone)).toEqual([]);
});

test("out-of-order providers are numbered by day and by numeric hour", () => {
  const early = Date.parse("2026-07-18T12:00:00Z");
  const late = Date.parse("2026-07-21T12:00:00Z");
  const multi: QuotaHistory = {
    ...history,
    windows: [
      { provider: "anthropic", window: "fiveHour", reachedCount: 2, lastReachedAt: late, reachedAt: [late, quotaAt] },
      { provider: "codex", window: "weekly", reachedCount: 1, lastReachedAt: early, reachedAt: [early] },
    ],
    codexBankedResets: { usedCount: 0, used: [] },
  };
  expect(dailyQuotaMarkers(multi, ["2026-07-18", "2026-07-21"], null, timeZone).map(m => m.x))
    .toEqual(["2026-07-18", "2026-07-18", "2026-07-21"]);
  expect(hourlyQuotaMarkers(multi, "2026-07-18", null, timeZone).map(m => m.x)).toEqual(["8", "10"]);
});

test("Antigravity reaches draw as their own markers, after Claude and Codex at a shared point", () => {
  const withAntigravity: QuotaHistory = {
    ...history,
    windows: [
      { provider: "antigravity", window: "weekly", reachedCount: 1, lastReachedAt: weeklyAt, reachedAt: [weeklyAt] },
      ...history.windows,
      { provider: "anthropic", window: "fiveHour", reachedCount: 1, lastReachedAt: quotaAt, reachedAt: [quotaAt] },
    ],
  };
  const markers = dailyQuotaMarkers(withAntigravity, ["2026-07-18"], null, timeZone);
  expect(markers.map((marker) => marker.provider)).toEqual(["anthropic", "codex", "antigravity"]);
  expect(shown(dailyQuotaMarkers(withAntigravity, ["2026-07-18"], "antigravity", timeZone))).toEqual([
    {
      x: "2026-07-18",
      kind: "weekly",
      provider: "antigravity",
      label: "Antigravity weekly quota reached",
      entries: [{ kind: "weekly", label: "weekly quota reached", count: 1, timestamps: [weeklyAt] }],
    },
  ]);
  // Banked resets stay Codex's: the Antigravity filter carries none.
  expect(hourlyQuotaMarkers(withAntigravity, "2026-07-18", "antigravity", timeZone).map((marker) => marker.x)).toEqual(["14"]);
});
