import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DashboardData, QuotaProvider } from "../types";
import { quotaCards } from "../app/analytics";
import { glanceBucketRows, QuotaDials } from "./quota-cards";

function renderGlance(
  status: QuotaProvider["status"],
  resetAt: number,
  dataAgeMs?: number,
  resets?: DashboardData["quotas"]["resets"],
) {
  const quotas: DashboardData["quotas"] = {
    available: true,
    collectedAt: new Date().toISOString(),
    usage: {
      generatedAt: Date.now(),
      providers: [{
        provider: "anthropic",
        status,
        source: "fixture",
        dataAgeMs,
        snapshot: {
          kind: "window",
          fiveHour: { usedPercent: 3, resetsAt: resetAt },
          weekly: { usedPercent: 25, resetsAt: Date.now() + 86_400_000 },
        },
      }],
    },
    resets,
  };
  const html = renderToStaticMarkup(createElement(QuotaDials, { quotas, timeZone: "UTC" }));
  // Inspect only the strip: labels in the collapsed cards cannot warn a narrow-screen reader.
  return html.slice(html.indexOf('<dl class="quota-glance">'), html.indexOf("</dl>"));
}

test("the quota strip names a stale reading and its age before provider details are opened", () => {
  const html = renderGlance("stale", Date.now() + 3_600_000, 18 * 60_000);
  expect(html).toContain("stale · 18m");
  expect(html).toContain("97%");
});

test("the quota strip still warns about staleness when the provider omits the age", () => {
  expect(renderGlance("stale", Date.now() + 3_600_000)).toContain(
    '<small class="quota-glance__state">stale</small>',
  );
});

test("an expired quota window cannot present its old percentage as current headroom", () => {
  const html = renderGlance("ok", Date.now() - 60_000);
  expect(html).toContain("<small>expired</small>");
  expect(html).not.toContain("97%");
  expect(html).toContain("75%");
});

test("a current quota reading keeps its headroom and reset countdown", () => {
  const html = renderGlance("ok", Date.now() + 3_600_000);
  expect(html).toContain("97%");
  expect(html).toContain("resets in");
  expect(html).not.toContain("quota-glance__state");
  expect(html).not.toContain("expired");
});

const durationMarkup = (...pairs: Array<[number, string]>) =>
  `<span class="quota-glance__duration">${pairs
    .map(
      ([num, unit]) =>
        `<span class="quota-glance__duration-num">${num}</span><span class="quota-glance__duration-unit">${unit}</span>`,
    )
    .join("")}</span>`;

test("the quota strip shortens window names and styles duration digits and units separately", () => {
  const html = renderGlance("ok", Date.now() + 2 * 3_600_000 + 60_000);
  expect(html).toContain("<b>5h</b>");
  expect(html).toContain('<span class="quota-glance__pct">97%</span>');
  expect(html).toContain("<b>Weekly</b>");
  expect(html).toContain(`</svg>${durationMarkup([2, "h"])}</small>`);
  expect(html).toContain(`</svg>${durationMarkup([1, "d"])}</small>`);
});

test("the quota strip formats single-unit and compound durations without affecting labels or percentages", () => {
  const now = Date.now();
  const quotas: DashboardData["quotas"] = {
    available: true,
    collectedAt: new Date(now).toISOString(),
    usage: {
      generatedAt: now,
      providers: [
        {
          provider: "codex",
          status: "ok",
          source: "fixture",
          snapshot: {
            kind: "window",
            fiveHour: { usedPercent: 1, resetsAt: now + 28 * 60_000 - 1_000 },
            weekly: { usedPercent: 17, resetsAt: now + (4 * 24 + 18) * 3_600_000 + 60_000 },
          },
        },
        {
          provider: "antigravity",
          status: "ok",
          source: "fixture",
          snapshot: {
            kind: "window",
            fiveHour: { usedPercent: 0, resetsAt: now + 5 * 3_600_000 + 60_000 },
            weekly: { usedPercent: 23, resetsAt: now + 22 * 3_600_000 + 60_000 },
            modelWindows: {
              "Claude and GPT models (5h)": { usedPercent: 0, resetsAt: null },
              "Claude and GPT models (weekly)": { usedPercent: 0, resetsAt: null },
            },
            extra: {
              modelWindowIdentity: {
                "Claude and GPT models (5h)": { model: null, family: null },
                "Claude and GPT models (weekly)": { model: null, family: null },
              },
            },
          },
        },
        {
          provider: "warp",
          status: "ok",
          source: "fixture",
          snapshot: {
            kind: "pool",
            pool: {
              used: 60,
              limit: 1000,
              usedPercent: 6,
              refreshesAt: now + (16 * 24 + 21) * 3_600_000 + 60_000,
            },
          },
        },
      ],
    },
  };
  const html = renderToStaticMarkup(createElement(QuotaDials, { quotas, timeZone: "UTC" }));
  const glance = html.slice(html.indexOf('<dl class="quota-glance">'), html.indexOf("</dl>"));
  // Single-unit and compound clock durations split digits and units cleanly.
  expect(glance).toContain(`</svg>${durationMarkup([28, "m"])}</small>`);
  expect(glance).toContain(`</svg>${durationMarkup([5, "h"])}</small>`);
  expect(glance).toContain(`</svg>${durationMarkup([22, "h"])}</small>`);
  expect(glance).toContain(`</svg>${durationMarkup([4, "d"], [18, "h"])}</small>`);
  expect(glance).toContain(`</svg>${durationMarkup([16, "d"], [21, "h"])}</small>`);
  // Row labels (including those with units) and percentages stay untouched.
  expect(glance).toContain("<b>5h</b>");
  expect(glance).toContain("<b>Weekly</b>");
  expect(glance).toContain("<b>Partner 5h</b>");
  expect(glance).toContain("<b>Partner w</b>");
  expect(glance).toContain("<b>Monthly</b>");
  expect(glance).toContain('<span class="quota-glance__pct">100%</span>');
  expect(glance).toContain('<span class="quota-glance__pct">99%</span>');
  expect(glance).toContain('<span class="quota-glance__pct">83%</span>');
  expect(glance).toContain('<span class="quota-glance__pct">94%</span>');
});

test("the quota strip lists upcoming banked reset expirations on their own line", () => {
  const credit = (id: string, hours: number) => ({
    id,
    title: `Reset ${id}`,
    status: "available",
    expiresAt: new Date(Date.now() + hours * 3_600_000 + 60_000).toISOString(),
  });
  const html = renderGlance("ok", Date.now() + 3_600_000, undefined, {
    codexBankedResetCredits: { credits: [credit("b", 53), credit("a", 5)] },
  } as unknown as DashboardData["quotas"]["resets"]);
  expect(html).toContain("quota-glance__resets");
  expect(html).toContain("<b>2</b><small>banked</small>");
  expect(html.indexOf(`</svg>${durationMarkup([5, "h"])}</small>`)).toBeLessThan(
    html.indexOf(`</svg>${durationMarkup([2, "d"], [5, "h"])}</small>`),
  );
  expect(html).toContain("quota-glance__expiry is-lapsing");
  expect(html).not.toContain("quota-glance__expiry is-soon");
  expect(html).toContain("has-lapsing");
});

function antigravityQuotas(provider: Partial<QuotaProvider> | null, history?: DashboardData["quotas"]["history"]): DashboardData["quotas"] {
  const reset = Date.now() + 3_600_000;
  return {
    available: true,
    collectedAt: new Date().toISOString(),
    usage: {
      generatedAt: Date.now(),
      providers: provider === null ? [] : [{
        provider: "antigravity",
        status: "ok",
        source: "antigravity_local",
        snapshot: {
          kind: "window",
          fiveHour: { usedPercent: 28.5, resetsAt: reset },
          weekly: { usedPercent: 39.6, resetsAt: reset + 86_400_000 },
          modelWindows: {
            "Claude and GPT models (5h)": { usedPercent: 0, resetsAt: reset },
            "Claude and GPT models (weekly)": { usedPercent: 0, resetsAt: reset + 86_400_000 },
            "Gemini 4 Argon Weekly Limit": { usedPercent: 12, resetsAt: reset + 86_400_000 },
          },
          extra: {
            planType: "pro",
            rawPlanName: "Google AI Pro",
            modelWindowIdentity: {
              "Claude and GPT models (5h)": { model: null, family: null },
              "Claude and GPT models (weekly)": { model: null, family: null },
              "Gemini 4 Argon Weekly Limit": { model: "gemini-4-argon", family: "gemini" },
            },
          },
        },
        ...provider,
      }],
    },
    history,
  };
}

test("no Antigravity card appears until quota-service reports the provider", async () => {
  const { quotaCards } = await import("../app/analytics");
  expect(quotaCards(antigravityQuotas(null)).map((card) => card.provider)).toEqual(["anthropic", "codex", "warp"]);
  const history = { available: true, trackingSince: 1, windows: [{ provider: "antigravity" as const, window: "fiveHour" as const, reachedCount: 1, lastReachedAt: 5, reachedAt: [5] }], codexBankedResets: { usedCount: 0, used: [] } };
  expect(quotaCards(antigravityQuotas(null, history)).map((card) => card.provider)).toEqual(["anthropic", "codex", "antigravity", "warp"]);
});

test("a reported Antigravity subscription sits third, beside Anthropic and OpenAI, before Warp", async () => {
  const { quotaCards, providerCapacityRows } = await import("../app/analytics");
  const quotas = antigravityQuotas({});
  expect(quotaCards(quotas).map((card) => card.provider)).toEqual(["anthropic", "codex", "antigravity", "warp"]);
  const daily = [{ agents: ["claude", "codex", "warp"].map((agent) => ({ agent, totalTokens: 1 })) }] as unknown as Parameters<typeof providerCapacityRows>[0];
  expect(providerCapacityRows(daily, quotas).map((row) => row.provider)).toEqual(["anthropic", "codex", "antigravity", "warp"]);
  const html = renderToStaticMarkup(createElement(QuotaDials, { quotas, timeZone: "UTC" }));
  const glance = html.slice(html.indexOf('<dl class="quota-glance">'), html.indexOf("</dl>"));
  const order = [...glance.matchAll(/class="quota-glance__provider ([a-z]+)"/g)].map((match) => match[1]);
  expect(order).toEqual(["anthropic", "codex", "antigravity", "warp"]);
});

test("the Antigravity card lists its primary windows, then each model window by name and scope", async () => {
  const { quotaCards } = await import("../app/analytics");
  const card = quotaCards(antigravityQuotas({})).find((entry) => entry.provider === "antigravity")!;
  expect(card).toMatchObject({ providerLabel: "Antigravity", planLabel: "Google AI Pro", state: "ok" });
  expect(card.buckets.map((bucket) => [bucket.windowLabel, bucket.scope, bucket.compactLabel ?? null])).toEqual([
    ["5-hour", "Limits: all Gemini models", null],
    ["Weekly", "Limits: all Gemini models", null],
    ["Claude and GPT models (5h)", "Limits: partner models", "Partner 5h"],
    ["Claude and GPT models (weekly)", "Limits: partner models", "Partner w"],
    ["Gemini 4 Argon Weekly Limit", "Limits: Gemini 4 Argon", "Argon w"],
  ]);
  expect(card.buckets.filter((bucket) => bucket.historyWindow).map((bucket) => bucket.historyWindow)).toEqual(["fiveHour", "weekly"]);
});

test("the plan falls back to the plan id, and a last-good reading says it is stale", async () => {
  const { quotaCards } = await import("../app/analytics");
  const quotas = antigravityQuotas({ status: "stale", servingLastGood: true, dataAgeMs: 18 * 60_000, error: "local probe budget exhausted" });
  const snapshot = quotas.usage!.providers[0]!.snapshot as import("../types").WindowQuotaSnapshot;
  delete snapshot.extra!.rawPlanName;
  const card = quotaCards(quotas).find((entry) => entry.provider === "antigravity")!;
  expect(card.planLabel).toBe("Pro");
  expect(card.stateLabel).toBe("stale · 18m");

  // A reading without any plan shows the last one quota-service saw, and says when.
  delete snapshot.extra!.planType;
  quotas.usage!.providers[0]!.plan = { id: "ultra", label: "Google AI Ultra", source: "provider", effectiveFrom: null, lastReportedAt: Date.UTC(2026, 11, 15, 9) };
  expect(quotaCards(quotas).find((entry) => entry.provider === "antigravity")).toMatchObject({ planLabel: "Google AI Ultra" });
  expect(renderToStaticMarkup(createElement(QuotaDials, { quotas, timeZone: "UTC" }))).toContain("last reported by the provider on Dec 15");
  expect(card.notice).toMatchObject({ kind: "wait" });
});

test("action-required notices open above the quota buckets while wait notices stay folded below", () => {
  const actQuotas = antigravityQuotas({
    status: "stale",
    servingLastGood: true,
    dataAgeMs: 60 * 60_000,
    error: "local server failed (RetrieveUserQuotaSummary HTTP 500: error getting token source: You are not logged into Antigravity.)",
  });
  const actHtml = renderToStaticMarkup(createElement(QuotaDials, { quotas: actQuotas, timeZone: "UTC" }));
  const actCardStart = actHtml.indexOf('class="quota-card antigravity stale"');
  const actCardHtml = actHtml.slice(actCardStart, actHtml.indexOf("</article>", actCardStart));
  expect(actCardHtml).toContain('<details class="quota-notice act" open="">');
  expect(actCardHtml.indexOf('class="quota-notice act"')).toBeLessThan(actCardHtml.indexOf('class="quota-buckets"'));

  const waitQuotas = antigravityQuotas({
    status: "stale",
    servingLastGood: true,
    dataAgeMs: 18 * 60_000,
    error: "local probe budget exhausted",
  });
  const waitHtml = renderToStaticMarkup(createElement(QuotaDials, { quotas: waitQuotas, timeZone: "UTC" }));
  const waitCardStart = waitHtml.indexOf('class="quota-card antigravity stale"');
  const waitCardHtml = waitHtml.slice(waitCardStart, waitHtml.indexOf("</article>", waitCardStart));
  expect(waitCardHtml).toContain('<details class="quota-notice wait">');
  expect(waitCardHtml.indexOf('class="quota-buckets"')).toBeLessThan(waitCardHtml.indexOf('class="quota-notice wait"'));
});

test("the glance strip shows the current subscription tier only when reported", () => {
  const quotas = antigravityQuotas({});
  quotas.usage!.providers.push(
    { provider: "anthropic", status: "ok", source: "fixture",
      snapshot: { kind: "window", fiveHour: null, weekly: null, extra: { planType: "max_5x" } } },
    { provider: "codex", status: "ok", source: "fixture",
      snapshot: { kind: "window", fiveHour: null, weekly: null, extra: { planType: "prolite" } } },
  );
  const html = renderToStaticMarkup(createElement(QuotaDials, { quotas, timeZone: "UTC" }));
  const glance = html.slice(html.indexOf('<dl class="quota-glance">'), html.indexOf("</dl>"));
  const tiers = [...glance.matchAll(/class="quota-glance__provider (\w+)"><dt>(.*?)<\/dt>/g)]
    .map(([, provider, header]) => [provider, header.match(/<b class="quota-card__plan"[^>]*>(.*?)<\/b>/)?.[1] ?? null]);
  expect(tiers).toEqual([
    ["anthropic", "Max 5x"],
    ["codex", "Pro Lite"],
    ["antigravity", "Google AI Pro"],
    ["warp", null],
  ]);
  expect(renderGlance("ok", Date.now() + 3_600_000)).not.toContain("quota-card__plan");
});

test("the glance strip shows Antigravity's windows with readable short names", () => {
  const html = renderToStaticMarkup(createElement(QuotaDials, { quotas: antigravityQuotas({}), timeZone: "UTC" }));
  const glance = html.slice(html.indexOf('<dl class="quota-glance">'), html.indexOf("</dl>"));
  expect(glance).toContain('class="quota-glance__provider antigravity"');
  expect(glance).toContain("<b>Partner 5h</b>");
  expect(glance).toContain("<b>Argon w</b>");
  expect(glance).toContain("72%");
  expect(html).toContain("Google AI Pro");
  expect(html).toContain("Limits: Gemini 4 Argon");
});

test("capacity and headroom read Antigravity's primary windows only", async () => {
  const { providerCapacityRows } = await import("../app/analytics");
  const { providerHeadroom } = await import("../quota-headroom");
  const quotas = antigravityQuotas({});
  const row = providerCapacityRows([], quotas).find((entry) => entry.provider === "antigravity")!;
  expect(row.windows.map((window) => window.label)).toEqual(["5-hour", "Weekly"]);
  expect(row.highestUsedPercent).toBe(39.6);
  expect(providerHeadroom(quotas).find((entry) => entry.provider === "antigravity")?.percent).toBeCloseTo(60.4, 5);
  expect(providerHeadroom(antigravityQuotas(null)).map((entry) => entry.provider)).toEqual(["anthropic", "openai", "warp"]);
});

test("a depleted short window is visible beside a healthy week, and a suspended one uses a single arc", () => {
  const render = (usedPercent: number | null, status: QuotaProvider["status"] = "ok") => {
    const quotas: DashboardData["quotas"] = {
      available: true, collectedAt: new Date().toISOString(),
      usage: { generatedAt: Date.now(), providers: [{
        provider: "codex", status, source: "test",
        snapshot: {
          kind: "window",
          fiveHour: usedPercent === null ? null : { usedPercent, resetsAt: null },
          weekly: { usedPercent: 18, resetsAt: null },
        },
      }] },
    };
    const html = renderToStaticMarkup(createElement(QuotaDials, { quotas, timeZone: "UTC" }));
    return html.split('class="quota-glance__provider codex"')[1]!.split("</dd>")[0]!;
  };
  expect(render(100)).toContain("Limit reached");
  expect(render(100)).toContain("82%");
  expect(render(100)).toContain('data-window="fiveHour"');
  expect(render(100, "stale")).not.toContain("Limit reached");
  expect(render(99.9)).toContain("&lt;1%");
  expect(render(99.9)).not.toContain("Limit reached");
  expect(render(null)).not.toContain('data-window="fiveHour"');
  expect(render(null)).toContain('data-window="weekly"');
});

test("expired quota details distinguish fractional last readings from empty and full", () => {
  const collectedAt = "2026-07-10T12:00:00Z";
  for (const [usedPercent, label] of [[99.9, "&lt;1%"], [0.1, "&gt;99%"], [100, "0%"], [0, "100%"]] as const) {
    const quotas: DashboardData["quotas"] = {
      available: true, collectedAt,
      usage: { generatedAt: Date.parse(collectedAt), providers: [{
        provider: "codex", source: "test", status: "stale",
        snapshot: {
          kind: "window", weekly: null,
          fiveHour: { usedPercent, resetsAt: Date.parse("2026-07-10T13:00:00Z") },
        },
      }] },
    };
    const html = renderToStaticMarkup(createElement(QuotaDials, { quotas, timeZone: "UTC" }));
    expect(html).toContain("Last reading · " + label + " left");
  }
});

for (const provider of ["codex", "anthropic"] as const) {
  test(`${provider} keeps last-good balances separate from refresh errors`, () => {
    const render = (fiveHour: number, weekly: number, expired: boolean) => {
      const now = Date.now();
      const resetsAt = now + (expired ? -1 : 1) * 3_600_000;
      const quotas: DashboardData["quotas"] = {
        available: true, collectedAt: new Date(now).toISOString(),
        usage: { generatedAt: now, providers: [{
          provider, source: "test", status: "stale", servingLastGood: true, error: "token expired",
          snapshot: {
            kind: "window",
            fiveHour: { usedPercent: fiveHour, resetsAt },
            weekly: { usedPercent: weekly, resetsAt },
          },
        }] },
      };
      const html = renderToStaticMarkup(createElement(QuotaDials, { quotas, timeZone: "UTC" }));
      expect(html).toContain("Reported: token expired");
      expect(html.match(/token expired/g)).toHaveLength(1);
      return html;
    };
    const fractional = render(99.9, 0.1, true);
    expect(fractional).toContain("Last reading · &lt;1% left");
    expect(fractional).toContain("Last reading · &gt;99% left");
    const exact = render(100, 0, true);
    expect(exact).toContain("Last reading · 0% left");
    expect(exact).toContain("Last reading · 100% left");
    const unexpired = render(42, 18, false);
    expect(unexpired).toContain("42% used");
    expect(unexpired).toContain("18% used");
  });
}

test("only unavailable or missing windows use the provider error as their status", () => {
  for (const provider of ["codex", "anthropic", "antigravity"] as const) {
    for (const status of ["unavailable", "unknown", "stale"] as const) {
      const error = "token expired";
      const card = quotaCards({
        available: true, collectedAt: new Date().toISOString(),
        usage: { generatedAt: Date.now(), providers: [{
          provider, status, source: "fixture", error,
          snapshot: { kind: "window", fiveHour: null, weekly: { usedPercent: 42, resetsAt: null } },
        }] },
      }).find(item => item.provider === provider)!;
      expect(card.buckets[0]!.detail).toBe(error);
      expect(card.buckets[1]!.detail).toBe(status === "stale" ? "58% left" : error);
      expect(card.notice?.raw).toBe(error);
    }
  }
});

test("the glance popover includes recorded reach tiers when available", () => {
  const reachedAt = Date.parse("2026-07-10T12:00:00Z");
  const withTiers = antigravityQuotas({}, {
    available: true,
    trackingSince: reachedAt - 86_400_000,
    windows: [
      {
        provider: "antigravity",
        window: "fiveHour",
        reachedCount: 1,
        lastReachedAt: reachedAt,
        reachedAt: [reachedAt],
        reaches: [{ reachedAt, plan: { id: "pro", label: "Google AI Pro", source: "provider", effectiveFrom: null } }],
      },
      { provider: "antigravity", window: "weekly", reachedCount: 0, lastReachedAt: null, reachedAt: [] },
    ],
    codexBankedResets: { usedCount: 0, used: [] },
  });
  const card = quotaCards(withTiers).find((entry) => entry.provider === "antigravity")!;
  expect(glanceBucketRows(card, card.buckets[0]!, "Jul 9")).toContainEqual(["By tier", "Google AI Pro 1"]);

  const withoutTiers = antigravityQuotas({}, {
    available: true,
    trackingSince: reachedAt - 86_400_000,
    windows: [
      { provider: "antigravity", window: "fiveHour", reachedCount: 1, lastReachedAt: reachedAt, reachedAt: [reachedAt] },
      { provider: "antigravity", window: "weekly", reachedCount: 0, lastReachedAt: null, reachedAt: [] },
    ],
    codexBankedResets: { usedCount: 0, used: [] },
  });
  const plainCard = quotaCards(withoutTiers).find((entry) => entry.provider === "antigravity")!;
  expect(glanceBucketRows(plainCard, plainCard.buckets[0]!, "Jul 9").map(([label]) => label)).not.toContain("By tier");
});
