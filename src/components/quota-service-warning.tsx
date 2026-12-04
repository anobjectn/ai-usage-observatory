import type { DashboardData } from "../types";

/** Render only with a current AIUO response. A browser network failure cannot diagnose
 * quota-service, and an optional integration that is off is not an outage. */
export function QuotaServiceWarning({ quotas }: { quotas: DashboardData["quotas"] }) {
  if (!quotas.sourceState || !["unreachable", "history_only", "degraded"].includes(quotas.sourceState)) return null;
  const hasRetainedReadings = Boolean(quotas.usage?.providers?.length);
  const suffix = quotas.sourceState === "history_only"
    ? "Read-only local quota history is still available. Set QUOTA_SERVICE_ENABLED=0 to disable live collection."
    : quotas.sourceState === "degraded" || hasRetainedReadings
      ? "Failed sources may show last-known quota readings."
      : null;
  return (
    <div className="stale-banner" role="status">
      {quotas.error ?? "Live quota-service data is unavailable. Check that quota-service is running and refresh AIUO. Local usage analytics remain available."}
      {suffix ? ` ${suffix}` : null}
    </div>
  );
}
