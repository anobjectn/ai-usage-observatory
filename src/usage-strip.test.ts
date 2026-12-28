import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { selectedDailyRows, withoutCacheMetricRow } from "./app/analytics";
import { UsageStrip } from "./components/usage-strip";
import type { MetricRow } from "./types";
import {
  datesIn, fitRange, rangeOutline, stripRange, tickIndexes, usageCeiling, usageLevel, usageLevelFloor, weekdayRow, yearRange,
} from "./usage-strip";
import { rangeLength } from "./time-range";

const latest = "2026-12-24";
const month = { from: "2026-11-25", to: latest };
const day = (date: string) => ({ from: date, to: date });

describe("usage levels", () => {
  test("only a day without usage is empty, and the ceiling is full brightness", () => {
    expect([0, 1, 40, 41, 360, 361, 1000, 9999].map((total) => usageLevel(total, 1000))).toEqual([0, 1, 1, 2, 3, 4, 5, 5]);
    expect(usageLevel(5, 0)).toBe(0);
  });

  test("level floors match the levels", () => {
    for (const level of [2, 3, 4, 5]) {
      const floor = usageLevelFloor(level, 1000);
      expect(usageLevel(floor - 1, 1000)).toBe((level - 1) as 1);
      expect(usageLevel(floor + 1, 1000)).toBe(level as 2);
    }
  });

  test("one exceptional day does not set the ceiling", () => {
    expect(usageCeiling([0, 0, ...Array.from({ length: 100 }, (_, index) => index + 1), 1_000_000])).toBe(99);
    expect(usageCeiling([])).toBe(0);
    expect(usageCeiling([0, 7])).toBe(7);
  });
});

describe("strip range", () => {
  test("a selected day keeps the period it was chosen from", () => {
    const week = { from: "2026-12-07", to: "2026-12-13" };
    expect(stripRange(week, month, latest)).toEqual(week);
    expect(stripRange(day("2026-12-09"), week, latest)).toEqual(week);
    expect(stripRange(day("2026-12-20"), week, latest)).toEqual(month);
    expect(stripRange(day("2026-12-20"), null, latest)).toEqual(month);
    expect(stripRange(day("2026-08-30"), null, latest)).toEqual({ from: "2026-08-01", to: "2026-08-30" });
  });

  test("a long range shows its latest days unless an older day is selected", () => {
    const long = { from: "2026-08-27", to: latest };
    expect(fitRange(month, 30, null)).toEqual(month);
    expect(fitRange(long, 30, "2026-12-01")).toEqual(month);
    expect(fitRange(long, 30, "2026-10-31")).toEqual({ from: "2026-10-02", to: "2026-10-31" });
    expect(fitRange(long, 30, "2025-10-31")).toEqual(month);
    // Near the start of the range, it fills the row from there instead of showing days before it.
    expect(fitRange(long, 30, "2026-09-01")).toEqual({ from: "2026-08-27", to: "2026-09-25" });
  });
});

describe("year grid", () => {
  test("ends on the latest day, or pages back for an older range", () => {
    expect(yearRange(month, latest)).toEqual({ from: "2025-12-25", to: latest });
    expect(yearRange(day("2025-12-26"), latest).to).toBe(latest);
    const older = yearRange(day("2025-06-01"), latest);
    expect(older.from <= "2025-06-01" && older.to >= "2025-06-01").toBe(true);
    expect(rangeLength(older)).toBe(365);
    expect(weekdayRow(older.to)).toBe(weekdayRow(latest));
    // Selecting any day in the page leaves the page in place, also the day it shares with the next.
    const newest = yearRange(month, latest);
    for (const page of [older, newest]) for (const date of [page.from, page.to]) expect(yearRange(day(date), latest, page)).toEqual(page);
    expect(yearRange(month, latest, older)).toEqual(newest);
    expect(yearRange(month, "2026-12-25", newest).to).toBe("2026-12-25");
    // A calendar month can end after the latest collected day.
    expect(yearRange({ from: "2026-12-01", to: "2026-12-31" }, latest).to).toBe(latest);
  });

  test("the outline follows week columns", () => {
    const year = { from: "2026-01-05", to: "2026-02-01" }; // Monday to Sunday, four weeks
    expect(rangeOutline(year, { from: "2026-01-06", to: "2026-01-08" })).toBe("M0 1H1V4H0Z");
    expect(rangeOutline(year, { from: "2026-01-07", to: "2026-01-20" })).toBe("M0 2H1V0H3V2H2V7H0Z");
    expect(rangeOutline(year, { from: "2025-01-01", to: "2027-01-01" })).toBe("M0 0H4V7H0Z");
    expect(rangeOutline(year, { from: "2025-01-01", to: "2025-02-01" })).toBeNull();
  });

  test("dates and ticks cover both ends", () => {
    expect(datesIn({ from: "2026-02-27", to: "2026-03-01" })).toEqual(["2026-02-27", "2026-02-28", "2026-03-01"]);
    expect(tickIndexes(30, 4)).toEqual([0, 10, 19, 29]);
    expect(tickIndexes(3, 7)).toEqual([0, 1, 2]);
    expect(tickIndexes(1, 7)).toEqual([0]);
    expect(tickIndexes(0, 7)).toEqual([]);
  });
});

describe("the strip on a history of one day", () => {
  const range = day(latest);
  const row: MetricRow = {
    agent: "all", period: latest, inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000, cacheCreationTokens: 0, totalTokens: 1_000, totalCost: 2, modelsUsed: [], modelBreakdowns: [],
  };
  const strip = (rows: MetricRow[], selectedDay: string | null) => renderToStaticMarkup(createElement(UsageStrip, {
    rows, range, selectedDay, collected: range, previousRange: range, returnLabel: "all time", onReturn: () => {}, onSelectDay: () => {},
  }));

  test("only a day the reader chose is pressed and offers a way back", () => {
    expect(strip([row], null)).not.toMatch(/aria-pressed="true"|Back to/);
    expect(strip([row], latest)).toMatch(/aria-pressed="true".*Back to all time/);
  });

  test("hidden cache use is not called no usage", () => {
    const hidden = strip([withoutCacheMetricRow(row)], null);
    expect(hidden).toContain("only cache use · $2.00");
    expect(hidden).toContain("Only cache use in the latest days");
    expect(strip([], null)).toContain("No usage in the latest days");
    const model = { modelName: "claude-a", inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000, cacheCreationTokens: 0, cost: 2 };
    const byModel = selectedDailyRows([withoutCacheMetricRow({ ...row, modelBreakdowns: [model] })], [], "all", ["model:claude-a"], "UTC");
    expect(strip(byModel, null)).toContain("only cache use · $2.00");
  });
});
