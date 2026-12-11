import { expect, test } from "bun:test";
import { quotaProviderNotice } from "./quota-notice";
import type { QuotaProvider } from "./types";

function report(overrides: Partial<QuotaProvider>): QuotaProvider {
  return {
    provider: "anthropic",
    status: "stale",
    source: "anthropic_api",
    snapshot: null,
    ...overrides,
  };
}

test("a healthy report or an unconfigured provider yields no notice", () => {
  expect(quotaProviderNotice(undefined)).toBeNull();
  expect(quotaProviderNotice(report({ status: "ok", error: "leftover" }))).toBeNull();
  expect(quotaProviderNotice(report({ status: "stale" }))).toBeNull();
  expect(
    quotaProviderNotice(report({ provider: "codex", status: "unavailable", error: "not configured" })),
  ).toBeNull();
});

test("a stale Claude Code token tells the user to run a Claude Code prompt, not to log in", () => {
  const notice = quotaProviderNotice(
    report({
      error:
        "401 from oauth/usage — access token stale; will self-heal on next Claude Code use (no self-refresh by design)",
    }),
  );
  expect(notice?.kind).toBe("act");
  expect(notice?.headline).toContain("expired");
  expect(notice?.nextStep).toContain("Run any prompt in Claude Code");
  expect(notice?.nextStep).toContain("/login");
  expect(notice?.raw).toContain("401 from oauth/usage");
});

test("missing Claude Code credentials point at /login", () => {
  const notice = quotaProviderNotice(
    report({
      status: "unavailable",
      error: 'keychain item "Claude Code-credentials" has no claudeAiOauth.accessToken (config error, not a crash)',
    }),
  );
  expect(notice?.kind).toBe("act");
  expect(notice?.nextStep).toContain("/login");
});

test("keychain denial is distinguished from missing credentials", () => {
  const notice = quotaProviderNotice(
    report({
      status: "unavailable",
      error: "keychain access denied (grant access to the quota-service binary and retry)",
    }),
  );
  expect(notice?.headline).toContain("Keychain");
  expect(notice?.nextStep).toContain("Keychain Access");
});

test("server errors and rate limits need no action", () => {
  expect(quotaProviderNotice(report({ status: "unavailable", error: "oauth/usage HTTP 503" }))?.kind).toBe("wait");
  expect(quotaProviderNotice(report({ status: "unavailable", error: "oauth/usage HTTP 429" }))?.kind).toBe("wait");
  expect(quotaProviderNotice(report({ status: "unavailable", error: "fetch failed" }))?.kind).toBe("wait");
});

test("Codex notices name the Codex CLI", () => {
  const missing = quotaProviderNotice(
    report({ provider: "codex", status: "unavailable", error: "no access token in ~/.codex/auth.json" }),
  );
  expect(missing?.nextStep).toContain("codex login");
  const noSnapshot = quotaProviderNotice(
    report({ provider: "codex", status: "unavailable", error: "no rate_limits snapshot found in recent session rollouts" }),
  );
  expect(noSnapshot?.nextStep).toContain("Codex CLI task");
});

test("a frozen Warp plist suggests opening Warp", () => {
  const notice = quotaProviderNotice(
    report({
      provider: "warp",
      status: "stale",
      error: "plist not updated in over an hour — Warp may not be running; value may be frozen",
    }),
  );
  expect(notice?.headline).toContain("Warp");
  expect(notice?.nextStep).toContain("Open Warp");
});

test("a rate limit with the last reading kept leads with the reading's age", () => {
  const notice = quotaProviderNotice(
    report({
      status: "stale",
      error: "oauth/usage HTTP 429",
      servingLastGood: true,
      dataAgeMs: 18 * 60_000 + 5_000,
      snapshot: { kind: "window", fiveHour: { usedPercent: 42, resetsAt: null }, weekly: null },
    }),
  );
  expect(notice?.kind).toBe("wait");
  expect(notice?.headline).toBe("Showing the last reading, from 18m ago.");
  expect(notice?.nextStep).toContain("Anthropic is rate-limiting quota checks.");
  expect(notice?.readingAgeMs).toBe(18 * 60_000 + 5_000);
  expect(notice?.raw).toBe("oauth/usage HTTP 429");
});

test("an expired token still asks for action when the last reading is kept", () => {
  const notice = quotaProviderNotice(
    report({
      error: "401 from oauth/usage — access token stale",
      servingLastGood: true,
      dataAgeMs: 60_000,
      snapshot: { kind: "window", fiveHour: { usedPercent: 42, resetsAt: null }, weekly: null },
    }),
  );
  expect(notice?.kind).toBe("act");
  expect(notice?.headline).toContain("expired");
});

test("Antigravity failures get their own guidance, and an unknown provider never reads as Warp", () => {
  const antigravity = (error: string) => quotaProviderNotice(report({ provider: "antigravity", status: "unavailable", error }));
  expect(antigravity("Antigravity OAuth access token expired — will self-heal on next Antigravity sign-in or use (no self-refresh by design)"))
    .toMatchObject({ kind: "act", headline: "The Antigravity sign-in the quota service reads has expired." });
  expect(antigravity("HTTP 401 UNAUTHENTICATED: access token expired"))
    .toMatchObject({ kind: "act", headline: "The Antigravity sign-in the quota service reads has expired." });
  expect(antigravity("local server failed (RetrieveUserQuotaSummary HTTP 500: internal: failed to get load code assist response: error getting token source: You are not logged into Antigravity.); OAuth fallback unavailable (no Antigravity OAuth credentials found in env or local credential paths)"))
    .toMatchObject({ kind: "act", headline: "Antigravity is not signed in." });
  expect(antigravity("local server failed (You are not logged into Antigravity.); OAuth fallback failed (401 from Cloud Code loadCodeAssist)"))
    .toMatchObject({ kind: "act", headline: "Antigravity is not signed in." });
  expect(antigravity("RetrieveUserQuotaSummary HTTP 500: error getting token source: network timeout contacting the token server"))
    .toMatchObject({ kind: "wait" });
  expect(antigravity("local server failed (HTTP 503: upstream unavailable); agy usage failed (HTTP 503); OAuth fallback unavailable (no Antigravity OAuth credentials found in env or local credential paths)"))
    .toMatchObject({ kind: "wait", headline: "Google’s quota endpoint returned a server error." });
  expect(antigravity("agy usage failed (HTTP 503); OAuth fallback failed (401 from Cloud Code loadCodeAssist — access token stale)"))
    .toMatchObject({ kind: "wait", headline: "Google’s quota endpoint returned a server error." });
  expect(antigravity("local server failed (HTTP 503: upstream down); OAuth fallback failed (401 from Cloud Code loadCodeAssist — access token stale)"))
    .toMatchObject({ kind: "wait", headline: "Google’s quota endpoint returned a server error." });
  expect(antigravity("no running Antigravity language_server or agy process found; no Antigravity OAuth credentials found in env or local credential paths"))
    .toMatchObject({ kind: "act", headline: "No usable Antigravity sign-in was found on this machine." });
  expect(antigravity("RetrieveUserQuotaSummary: local probe budget exhausted")).toMatchObject({ kind: "wait" });
  expect(antigravity("/v1internal:retrieveUserQuota HTTP 503")).toMatchObject({ kind: "wait" });
  const unknown = quotaProviderNotice(report({ provider: "gemini" as QuotaProvider["provider"], status: "unavailable", error: "not updated" }));
  expect(unknown?.headline).not.toContain("Warp");
});
