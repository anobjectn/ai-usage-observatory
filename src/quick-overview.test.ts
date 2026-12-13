import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QuickOverviewModal, benchmarkLoadedAtLabel } from "./components/app-modals";
import { resetCountdownParts, quickOverviewCards } from "./app/analytics";
import {
  quickOverviewModeStorageKey,
  quickOverviewShowSecondsStorageKey,
  savedQuickOverviewDense,
  saveQuickOverviewDense,
  savedQuickOverviewMode,
  savedQuickOverviewShowSeconds,
  saveQuickOverviewShowSeconds,
} from "./app/preferences";
import type { DashboardData } from "./types";

function quotasFixture(): DashboardData["quotas"] {
  const later = Date.now() + 3_600_000;
  return {
    available: true,
    collectedAt: new Date().toISOString(),
    usage: {
      generatedAt: Date.now(),
      providers: [
        {
          provider: "anthropic",
          status: "ok",
          source: "quota-service",
          snapshot: {
            kind: "window",
            fiveHour: { usedPercent: 42, resetsAt: later },
            weekly: { usedPercent: 61, resetsAt: later },
          },
        },
        {
          provider: "codex",
          status: "unavailable",
          source: null,
          snapshot: null,
          error: "not configured",
        },
      ],
    },
  } as DashboardData["quotas"];
}

function renderModal(
  mode: "gauges" | "grid",
  size: { width: number; height: number } | null = null,
  options: { showSeconds?: boolean; refreshing?: boolean } = {},
) {
  return renderToStaticMarkup(
    createElement(QuickOverviewModal, {
      quotas: quotasFixture(),
      mode,
      onModeChange: () => {},
      showSeconds: options.showSeconds,
      refreshing: options.refreshing,
      size,
      onClose: () => {},
    }),
  );
}

test("the quick overview applies a saved size only when one exists", () => {
  const sized = renderModal("gauges", { width: 1000, height: 500 });
  expect(sized).toContain("quick-overview-modal--sized");
  expect(sized).toContain("width:1000px;height:500px");
  const automatic = renderModal("gauges");
  expect(automatic).not.toContain("quick-overview-modal--sized");
  expect(automatic).toContain("modal-resize-handle");
});

test("savedQuickOverviewMode restores grid and defaults everything else to gauges", () => {
  const stored = new Map<string, string>();
  const realStorage = globalThis.localStorage;
  globalThis.localStorage = { getItem: (key: string) => stored.get(key) ?? null } as Storage;
  try {
    expect(savedQuickOverviewMode()).toBe("gauges");
    for (const value of ["grid", "bogus"]) {
      stored.set(quickOverviewModeStorageKey, value);
      expect(savedQuickOverviewMode()).toBe(value === "grid" ? "grid" : "gauges");
    }
  } finally {
    globalThis.localStorage = realStorage;
  }
  // Without storage at all (private mode, or this runtime) it still answers.
  expect(savedQuickOverviewMode()).toBe("gauges");
});

test("savedQuickOverviewShowSeconds defaults to off and persists explicit choices", () => {
  const stored = new Map<string, string>();
  const realStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      stored.set(key, value);
    },
  } as Storage;
  try {
    expect(savedQuickOverviewShowSeconds()).toBe(false);
    saveQuickOverviewShowSeconds(false);
    expect(stored.get(quickOverviewShowSecondsStorageKey)).toBe("false");
    expect(savedQuickOverviewShowSeconds()).toBe(false);
    saveQuickOverviewShowSeconds(true);
    expect(savedQuickOverviewShowSeconds()).toBe(true);
    stored.set(quickOverviewShowSecondsStorageKey, "bogus");
    expect(savedQuickOverviewShowSeconds()).toBe(false);
  } finally {
    globalThis.localStorage = realStorage;
  }
  expect(savedQuickOverviewShowSeconds()).toBe(false);
});

test("Dense defaults to off, restores explicit choices and tolerates blocked storage", () => {
  const realStorage = globalThis.localStorage;
  const stored = new Map<string, string>();
  try {
    globalThis.localStorage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); },
    } as Storage;
    expect(savedQuickOverviewDense()).toBe(false);
    for (const dense of [true, false]) {
      saveQuickOverviewDense(dense);
      expect(savedQuickOverviewDense()).toBe(dense);
    }
    const blocked = () => { throw new DOMException("Storage disabled", "SecurityError"); };
    globalThis.localStorage = { getItem: blocked, setItem: blocked } as unknown as Storage;
    expect(savedQuickOverviewDense()).toBe(false);
    expect(() => saveQuickOverviewDense(true)).not.toThrow();
  } finally {
    globalThis.localStorage = realStorage;
  }
});

test("benchmarkLoadedAtLabel includes a full local date and time", () => {
  const loadedAt = new Date(2026, 8, 7, 15, 42).getTime();
  expect(benchmarkLoadedAtLabel(null, "AI Charts")).toBe("Loading AI Charts...");
  const label = benchmarkLoadedAtLabel(loadedAt, "AI Charts");
  expect(label.startsWith("Loaded ")).toBe(true);
  expect(label).toContain("2026");
  expect(label).toContain(new Date(loadedAt).toLocaleString(undefined, { month: "short" }));
  expect(label).toContain("42");
});

test("quickOverviewCards keeps only providers with reported windows", () => {
  const cards = quickOverviewCards(quotasFixture());
  expect(cards.map((card) => card.provider)).toEqual(["anthropic"]);
});

test("quota card details match the remaining percentage shown by the dial", () => {
  const buckets = quickOverviewCards(quotasFixture())[0]!.buckets;
  expect(buckets.map((bucket) => bucket.detail)).toEqual(["58% left", "39% left"]);
});

test("a stale provider without a snapshot is still shown", () => {
  const quotas = {
    available: true,
    collectedAt: new Date().toISOString(),
    usage: {
      generatedAt: Date.now(),
      providers: [
        {
          provider: "anthropic",
          status: "stale",
          source: "quota-service",
          snapshot: null,
          error: "401 from oauth/usage — access token stale",
        },
      ],
    },
  } as DashboardData["quotas"];
  const cards = quickOverviewCards(quotas);
  expect(cards.map((card) => card.provider)).toEqual(["anthropic"]);
  expect(cards[0].state).toBe("stale");
  expect(cards[0].buckets.every((b) => b.usedPercent === null)).toBe(true);
});

test("reset countdowns retain local stamps, optional seconds and day boundaries", () => {
  const resetAt = new Date(2026, 7, 28, 19, 40, 0).getTime();
  const now = resetAt - (3 * 3600 + 12 * 60 + 10) * 1000;
  expect(resetCountdownParts(resetAt, now, true)).toEqual({ countdown: "3h 12m 10s", stamp: "8/28 7:40p" });
  expect(resetCountdownParts(resetAt, now, false)).toEqual({ countdown: "3h 12m", stamp: "8/28 7:40p" });
  const morning = new Date(2026, 8, 2, 4, 0, 0).getTime();
  const earlier = morning - ((4 * 86400 + 11 * 3600 + 22 * 60) * 1000 + 5000);
  expect(resetCountdownParts(morning, earlier, true)).toEqual({ countdown: "4d 11h 22m 5s", stamp: "9/2 4:00a" });
  expect(resetCountdownParts(resetAt, resetAt + 1000, true)).toBeNull();
});

test("both quick layouts distinguish fractional headroom from expired readings", () => {
  const quotas = quotasFixture();
  quotas.usage!.providers[0]!.snapshot = {
    kind: "window",
    fiveHour: { usedPercent: 99.9, resetsAt: Date.now() + 60_000 },
    weekly: { usedPercent: 10, resetsAt: Date.now() - 60_000 },
  };
  for (const mode of ["gauges", "grid"] as const) {
    const html = renderToStaticMarkup(createElement(QuickOverviewModal, {
      quotas, mode, onModeChange: () => {}, onClose: () => {},
    }));
    expect(html).toContain("&lt;1% left");
    expect(html).toContain(">expired<");
    expect(html).not.toContain("90%");
    expect(html.match(/resets in/g)).toHaveLength(1);
  }
});

test("gauges share one split arc and both modes retain window balances without a scene", () => {
  for (const mode of ["gauges", "grid"] as const) {
    const html = renderModal(mode);
    expect(html).not.toContain("headroom-orrery");
    expect(html).not.toContain("<canvas");
    expect(html.match(/class="quota-arc"/g) ?? []).toHaveLength(mode === "gauges" ? 1 : 0);
    if (mode === "gauges") {
      expect(html).toContain('data-window="fiveHour"');
      expect(html).toContain('data-window="weekly"');
    }
    expect(html).toContain("58% left");
    expect(html).toContain("39% left");
    expect(html).toContain('aria-label="Plenty remaining"');
    expect(html).toContain("resets in");
  }
});

test("the modal is named for assistive technology and keeps the footer controls", () => {
  for (const mode of ["gauges", "grid"] as const) {
    const html = renderModal(mode);
    expect(html).toMatch(/role="dialog"[^>]*aria-label="Quick quota overview"/);
    expect(html).toContain('class="quick-overview__footer"');
    expect(html).toContain('class="quick-overview__actions"');
    expect(html).toContain(">Refresh</button>");
    expect(html).toContain("Show seconds");
    expect(html).toContain('role="group" aria-label="Overview layout"');
    // Show seconds is off by default; only the active layout button is pressed.
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(3);
  }
});

test("the show seconds toggle removes seconds from countdowns in both modes", () => {
  for (const mode of ["gauges", "grid"] as const) {
    const withSeconds = renderModal(mode, null, { showSeconds: true });
    const withoutSeconds = renderModal(mode, null, { showSeconds: false });
    expect(withSeconds).toMatch(/\d+m \d+s/);
    expect(withoutSeconds).not.toMatch(/\d+m \d+s/);
    expect(withoutSeconds).toMatch(/\d+m/);
    expect(withoutSeconds.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(withoutSeconds.match(/aria-pressed="false"/g)).toHaveLength(3);
  }
});

test("the refresh button reflects in-flight refreshes", () => {
  const idle = renderModal("gauges", null, { refreshing: false });
  expect(idle).toContain("Refresh</button>");
  expect(idle).not.toContain("Refreshing</button>");
  const busy = renderModal("gauges", null, { refreshing: true });
  expect(busy).toContain("Refreshing</button>");
  expect(busy).toContain("disabled");
  expect(busy).toContain("spin");
});

test("a stale Claude Code token renders a next-step notice in both modes", () => {
  const quotas = {
    available: true,
    collectedAt: new Date().toISOString(),
    usage: {
      generatedAt: Date.now(),
      providers: [
        {
          provider: "anthropic",
          status: "stale",
          source: "anthropic_api",
          snapshot: null,
          error:
            "401 from oauth/usage — access token stale; will self-heal on next Claude Code use (no self-refresh by design)",
        },
      ],
    },
  } as DashboardData["quotas"];
  for (const mode of ["gauges", "grid"] as const) {
    const html = renderToStaticMarkup(
      createElement(QuickOverviewModal, {
        quotas,
        mode,
        onModeChange: () => {},
        onClose: () => {},
      }),
    );
    expect(html).toContain("Run any prompt in Claude Code");
    // The notice folds to its mark inside the card header; the words stay in the markup for
    // screen readers and the tooltip.
    expect(html).toMatch(/<header><span>Anthropic<\/span><details class="quota-notice act compact"><summary title="[^"]+">/);
    expect(html).toContain("Reading needs attention");
    // The compact variant omits the producer's raw wording.
    expect(html).not.toContain("401 from oauth/usage");
  }
});

test("a rate-limited provider keeps its last values under an aged stale label", () => {
  const quotas = {
    available: true,
    collectedAt: new Date().toISOString(),
    usage: {
      generatedAt: Date.now(),
      providers: [
        {
          provider: "anthropic",
          status: "stale",
          source: "anthropic_api",
          dataAgeMs: 18 * 60_000,
          servingLastGood: true,
          snapshot: {
            kind: "window",
            fiveHour: { usedPercent: 40, resetsAt: Date.now() + 3_600_000 },
            weekly: { usedPercent: 70, resetsAt: Date.now() + 86_400_000 },
          },
          error: "oauth/usage HTTP 429",
        },
      ],
    },
  } as DashboardData["quotas"];
  const [card] = quickOverviewCards(quotas);
  expect(card.state).toBe("stale");
  expect(card.stateLabel).toBe("stale · 18m");
  expect(card.buckets.map((bucket) => bucket.usedPercent)).toEqual([40, 70]);
  const html = renderToStaticMarkup(
    createElement(QuickOverviewModal, {
      quotas,
      mode: "gauges",
      onModeChange: () => {},
      onClose: () => {},
    }),
  );
  expect(html).toContain("stale · 18m");
  expect(html).toContain("60%");
  expect(html).toContain("Showing the last reading, from 18m ago.");
});

test("dense layouts keep short timers, expired states and plans without a five-hour window distinct", () => {
  const quotas = quotasFixture();
  const now = Date.now();
  quotas.usage!.providers[0]!.snapshot = {
    kind: "window",
    fiveHour: { usedPercent: 99.9, resetsAt: now + 330_000 },
    weekly: { usedPercent: 25, resetsAt: now - 1_000 },
  };
  Object.assign(quotas.usage!.providers[1]!, {
    status: "ok", error: undefined,
    snapshot: { kind: "window", fiveHour: null, weekly: { usedPercent: 5, resetsAt: now + 189_000_000 } },
  });
  const render = (mode: "gauges" | "grid", showSeconds: boolean) =>
    renderToStaticMarkup(createElement(QuickOverviewModal, {
      quotas, mode, dense: true, showSeconds, onModeChange: () => {}, onClose: () => {},
    }));
  for (const mode of ["gauges", "grid"] as const) {
    const html = render(mode, true);
    expect(html).toContain('data-dense="true"');
    expect(html).toContain("&lt;1% left");
    expect(html).toContain(">expired<");
    expect(html).not.toContain("75%");
    expect(html).not.toContain("suspended");
    expect(html.match(/class="quick-balance"/g)).toHaveLength(3);
    expect(html).toContain(">5m<");
    expect(html).toContain(">2d4h<");
    expect(render(mode, false)).toContain(">5m<");
    expect(html).toContain('data-tone="low"');
    expect(html).toContain(">Wk<");
    expect(html).toContain(">5h<");
  }
});
