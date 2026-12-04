import type { DashboardData } from "../types";

/** Render only with a current AIUO response. A browser network failure cannot diagnose
 * quota-service, and an optional integration that is off is not an outage. */
export function QuotaServiceWarning({ quotas }: { quotas: DashboardData["quotas"] }) {
  if (!quotas.sourceState || !["unreachable", "history_only", "degraded"].includes(quotas.sourceState)) return null;
  return (
    <div className="stale-banner" role="status">
      {quotas.error ?? "Live quota-service data is unavailable. Check that quota-service is running and refresh AIUO. Local usage analytics remain available."}
      {" "}{quotas.sourceState === "history_only"
        ? "Read-only local quota history is still available."
        : "Failed sources may show last-known quota readings."}
    </div>
  );
}
