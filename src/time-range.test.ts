import { describe, expect, test } from "bun:test";
import {
  calendarPeriod,
  metricRangeRows,
  resolvedDateRange,
  validDateKey,
  validDateRange,
} from "./time-range";
import type { MetricRow } from "./types";

const rows = ["2026-07-01", "2026-07-10", "2026-07-20"].map(
  (period) => ({ period }) as MetricRow,
);

describe("time ranges", () => {
  test("presets anchor to the latest collected day", () => {
    expect(resolvedDateRange(rows, "7")).toEqual({ from: "2026-07-14", to: "2026-07-20" });
    expect(metricRangeRows(rows, "7").map((row) => row.period)).toEqual(["2026-07-20"]);
  });

  test("custom ranges include both endpoints", () => {
    const custom = { from: "2026-07-01", to: "2026-07-10" };
    expect(metricRangeRows(rows, "custom", custom).map((row) => row.period)).toEqual([
      "2026-07-01",
      "2026-07-10",
    ]);
  });

  test("the previous custom comparison has equal length", () => {
    expect(
      resolvedDateRange(rows, "custom", { from: "2026-07-10", to: "2026-07-20" }, 1),
    ).toEqual({ from: "2026-06-29", to: "2026-07-09" });
  });

  test("invalid and reversed dates are rejected", () => {
    expect(validDateKey("2026-02-30")).toBe(false);
    expect(validDateRange({ from: "2026-07-20", to: "2026-07-10" })).toBe(false);
  });
});

test("calendar periods include the picked day across DST, year and leap boundaries", () => {
  expect(calendarPeriod("2026-03-08", "day")).toEqual({ from: "2026-03-08", to: "2026-03-08" });
  expect(calendarPeriod("2026-03-08", "week")).toEqual({ from: "2026-03-02", to: "2026-03-08" });
  expect(calendarPeriod("2025-12-29", "week")).toEqual({ from: "2025-12-29", to: "2026-01-04" });
  expect(calendarPeriod("2024-02-17", "month")).toEqual({ from: "2024-02-01", to: "2024-02-29" });
  expect(calendarPeriod("2025-02-29", "month")).toBeNull();
});
