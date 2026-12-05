import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QuickOverviewModal, benchmarkLoadedAtLabel } from "./components/app-modals";
import { condensedResetCopy, quickOverviewCards } from "./app/analytics";
import {
  quickOverviewModeStorageKey,
  quickOverviewShowSecondsStorageKey,
  savedQuickOverviewMode,
  savedQuickOverviewShowSeconds,
  saveQuickOverviewShowSeconds,
} from "./app/preferences";
import type { SceneEffects, ProviderColors } from "./scene";
import type { DashboardData } from "./types";

const sceneEffects: SceneEffects = {
  starfield: false,
  parallax: false,
  twinkle: false,
  tesseract: false,
  speed: 3,
  starDensity: 4,
};

const providerColors: ProviderColors = {
  anthropic: "#d97757",
  openai: "#7d8fff",
  warp: "#58d9cf",
  antigravity: "#3f8f86",
  google: "#34a853",
};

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
  effects: SceneEffects = sceneEffects,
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
      accent: "#78a8ff",
      providerColors,
      sceneEffects: effects,
      size,
      onClose: () => {},
    }),
  );
}

test("the quick overview applies a saved size only when one exists", () => {
  const sized = renderModal("gauges", sceneEffects, { width: 1000, height: 500 });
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

test("condensedResetCopy formats a live countdown with a short stamp", () => {
  const resetAt = new Date(2026, 7, 28, 19, 40, 0).getTime();
  const now = resetAt - (3 * 3600 + 12 * 60 + 10) * 1000;
  expect(condensedResetCopy(resetAt, "resets", now, true)).toBe(
    "resets in 3h 12m 10s · 8/28 7:40p",
  );
  expect(condensedResetCopy(resetAt, "resets", now, false)).toBe(
    "resets in 3h 12m · 8/28 7:40p",
  );
});

test("condensedResetCopy covers days, morning stamps, and elapsed resets", () => {
  const resetAt = new Date(2026, 8, 2, 4, 0, 0).getTime();
  const now = resetAt - ((4 * 86400 + 11 * 3600 + 22 * 60) * 1000 + 5000);
  expect(condensedResetCopy(resetAt, "renews", now, true)).toBe(
    "renews in 4d 11h 22m 5s · 9/2 4:00a",
  );
  expect(condensedResetCopy(resetAt, "resets", resetAt + 1000, true)).toBe(
    "resets now",
  );
});

test("gauges mode renders a headroom dial with a reset countdown per window", () => {
  const html = renderModal("gauges");
  // Buckets report 42% and 61% used; dials read out what is left.
  expect(html).toContain('aria-label="Anthropic 5-hour: 58% left"');
  expect(html).toContain('aria-label="Anthropic Weekly: 39% left"');
  expect(html).not.toContain("42%");
  expect(html).toContain("reset in");
  // The orrery legend names every provider; only the reported one gets a dial.
  expect(html).not.toContain('aria-label="OpenAI');
});

test("grid mode lists each window as a row with headroom and reset info", () => {
  const html = renderModal("grid");
  expect(html).toContain("58% left");
  expect(html).toContain('aria-label="Plenty remaining"');
  expect(html).toContain("resets in");
  expect(html).not.toContain('aria-label="Anthropic 5-hour: 58% left"');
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
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(2);
  }
});

test("the show seconds toggle removes seconds from countdowns in both modes", () => {
  for (const mode of ["gauges", "grid"] as const) {
    const withSeconds = renderModal(mode, sceneEffects, null, { showSeconds: true });
    const withoutSeconds = renderModal(mode, sceneEffects, null, { showSeconds: false });
    expect(withSeconds).toMatch(/\d+m \d+s/);
    expect(withoutSeconds).not.toMatch(/\d+m \d+s/);
    expect(withoutSeconds).toMatch(/\d+m/);
    expect(withoutSeconds.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(withoutSeconds.match(/aria-pressed="false"/g)).toHaveLength(2);
  }
});

test("the refresh button reflects in-flight refreshes", () => {
  const idle = renderModal("gauges", sceneEffects, null, { refreshing: false });
  expect(idle).toContain("Refresh</button>");
  expect(idle).not.toContain("Refreshing</button>");
  const busy = renderModal("gauges", sceneEffects, null, { refreshing: true });
  expect(busy).toContain("Refreshing</button>");
  expect(busy).toContain("disabled");
  expect(busy).toContain("spin");
});

test("the orrery is interactive and tesseract only swaps its core icon", () => {
  const withoutTesseract = renderModal("gauges");
  expect(withoutTesseract).toContain("headroom-orrery");
  expect(withoutTesseract).not.toContain("headroom-orrery--static");
  expect(withoutTesseract).toContain('title="Drag to rotate"');
  expect(withoutTesseract).toContain("<canvas");
  expect(withoutTesseract).toContain("scene-icon");
  const withTesseract = renderModal("gauges", {
    ...sceneEffects,
    tesseract: true,
  });
  expect(withTesseract).toContain("headroom-orrery");
  expect(withTesseract).not.toContain("scene-icon");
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
        accent: "#78a8ff",
        providerColors,
        sceneEffects,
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
      accent: "#78a8ff",
      providerColors,
      sceneEffects,
      onClose: () => {},
    }),
  );
  expect(html).toContain("stale · 18m");
  expect(html).toContain("60%");
  expect(html).toContain("Showing the last reading, from 18m ago.");
});
