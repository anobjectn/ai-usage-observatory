import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DashboardData } from "../types";
import { QuotaServiceWarning } from "./quota-service-warning";

const render = (
  sourceState: DashboardData["quotas"]["sourceState"],
  error?: string,
  providers?: NonNullable<DashboardData["quotas"]["usage"]>["providers"],
) =>
  renderToStaticMarkup(createElement(QuotaServiceWarning, {
    quotas: {
      available: false,
      collectedAt: "",
      sourceState,
      ...(error ? { error } : {}),
      ...(providers ? { usage: { generatedAt: 1, providers } } : {}),
    },
  }));

test("optional disabled, connected and legacy snapshots show no outage warning", () => {
  for (const state of [undefined, "disabled", "connected"] as const) expect(render(state, "old error")).toBe("");
});

test("known service failures are actionable and distinguish history from live readings", () => {
  const html = render("history_only", "Could not reach quota-service. Run bun run serve in the quota-service folder.");
  expect(html).toContain('role="status"');
  expect(html).toContain("Run bun run serve");
  expect(html).toContain("Read-only local quota history is still available");
  expect(html).toContain("QUOTA_SERVICE_ENABLED=0");
  const unreachable = render("unreachable");
  expect(unreachable).toContain("Local usage analytics remain available");
  expect(unreachable).not.toContain("last-known quota readings");
  const unreachableWithCache = render("unreachable", "Could not reach quota-service.", [
    { provider: "anthropic", status: "stale", source: "anthropic_api", snapshot: null },
  ]);
  expect(unreachableWithCache).toContain("last-known quota readings");
  expect(render("degraded", "Some requests to quota-service failed")).toContain("last-known quota readings");
});
