import { expect, test } from "bun:test";
import { activityDates, activityQuotaHistory, quotaScope } from "./activity-timeline";
import { resolvedDateRange } from "./time-range";
import { antigravityQuotaHistory } from "../tests/fixtures/dashboard";

const now = new Date("2026-07-11T18:00:00Z");
const history = antigravityQuotaHistory(now.getTime());
history.codexBankedResets = {
  usedCount: 1, used: [{ id: "reset", title: "Reset", usedAt: Date.parse("2026-07-08T01:00:00Z") }],
};

test("All time uses only the selected agents' usage, readings, reaches and resets", () => {
  const dates = (source: typeof history | undefined) => activityDates(["2026-07-09"], null, "America/New_York", source, now);
  expect(dates(activityQuotaHistory(history, quotaScope([], null)))).toEqual([
    "2026-07-07", "2026-07-08", "2026-07-09", "2026-07-10", "2026-07-11",
  ]);
  const google = activityQuotaHistory(history, quotaScope(["model:gemini-4-neon"], null));
  expect(dates(google)).toEqual(["2026-07-09"]);
  expect(activityDates([], null, "UTC", google, now)).toEqual([]);
  const codex = activityQuotaHistory(history, quotaScope(["agent:codex", "agent:copilot", "model:gemini-4-neon"], null));
  expect(dates(codex)).toEqual(["2026-07-07", "2026-07-08", "2026-07-09"]);
  const ag = activityQuotaHistory(history, quotaScope(["antigravity:gemini-4-neon"], null))!;
  expect(dates(ag)).toEqual(["2026-07-08", "2026-07-09", "2026-07-10", "2026-07-11"]);
  expect(activityDates([], null, "UTC", { ...ag, series: [] }, now)).toEqual(["2026-07-10"]);
});

test("explicit bounds survive an empty snapshot and future padding stops after recorded days", () => {
  const range = { from: "2026-07-10", to: "2026-07-31" };
  const shorter = { ...range, to: "2026-07-13" };
  expect(activityDates(["2026-07-15"], shorter, "UTC", undefined, now)).toEqual(["2026-07-10", "2026-07-11"]);
  expect(resolvedDateRange([], "custom", range)).toEqual(range);
  expect(resolvedDateRange([], "7")).toBeNull();
  expect(activityDates([], range, "UTC", history, now)).toEqual(["2026-07-10", "2026-07-11"]);
  expect(activityDates(["2026-07-12"], range, "UTC", history, now)).toEqual(["2026-07-10", "2026-07-11", "2026-07-12"]);
  expect(activityDates([], { from: "2026-07-12", to: "2026-07-13" }, "UTC", history, now)).toEqual([]);
});

test("very wide selections use recorded dates without generating thousands of blank columns", () => {
  const range = { from: "0001-01-01", to: "9999-12-31" };
  const rows = ["2000-01-01", "2026-07-06"];
  const expected = [...rows, "2026-07-08", "2026-07-09", "2026-07-10", "2026-07-11"];
  expect(activityDates(rows, range, "UTC", history, now)).toEqual(expected);
  expect(activityDates(rows, null, "UTC", history, now)).toEqual(expected);
  expect(activityDates([], range, "UTC", undefined, now)).toEqual([]);
});
