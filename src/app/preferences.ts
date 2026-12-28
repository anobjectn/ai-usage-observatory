import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, Atom, FolderGit2, Gauge, Layers3, Orbit } from "lucide-react";
import { type ProviderColors, type SceneEffects } from "../scene";
import type { HeadroomProvider } from "../quota-headroom";
import type { AgentSelection } from "../agent-filter";
import type { DateRange } from "../time-range";
import type { DashboardData, ExplorationDimension, ExplorationMetric, Session, SessionDetail } from "../types";
import { normalizeStripPlacement, type StripPlacement } from "../edge-strip";
import { carryUrlFilters, parseUrlFilters, sessionSearch, writeUrlFilters } from "../url-filters";

export type View =
  "overview" | "explorer" | "sessions" | "projects" | "models" | "sources";

export type Metric = "totalTokens" | "totalCost" | "outputTokens";

export type ProjectSummary = DashboardData["projects"][number];

export type ProjectSessionDetail = { session: Session; detail: SessionDetail };

export const nav: Array<{ id: View; label: string; icon: typeof Orbit }> = [
  { id: "overview", label: "Overview", icon: Orbit },
  { id: "explorer", label: "Explorer", icon: Activity },
  { id: "sessions", label: "Sessions", icon: Layers3 },
  { id: "projects", label: "Projects", icon: FolderGit2 },
  { id: "models", label: "Models", icon: Atom },
  { id: "sources", label: "Data", icon: Gauge },
];

/** Series colours live in styles/tokens.css as --color-series-*; SVG presentation attributes and
 * inline styles both resolve var() so charts and marks read the same tokens. The canvas scene
 * and favicon keep literal hex because they cannot. */
export const palette = [1, 2, 3, 4, 5, 6].map((index) => `var(--color-series-${index})`);

export const defaultAccent = "#78a8ff";

export const defaultProviderColors: ProviderColors = {
  anthropic: "#d97757",
  openai: "#eaeaea",
  warp: "#d7b3ff",
  antigravity: "#4285f4",
  google: "#34a853",
};

export const defaultFavoriteAccents = [
  "#78a8ff",
  "#b7f25c",
  "#58d9cf",
  "#f08bb4",
  "#f2d15c",
  "#ff786f",
];

export const accentStorageKey = "usage-observatory:accent";

export const providerColorsStorageKey = "usage-observatory:provider-colors";

export const favoriteAccentsStorageKey = "usage-observatory:favorite-accents";

export const dataTextScaleStorageKey = "usage-observatory:data-text-scale";

export const interfaceTextScaleStorageKey = "usage-observatory:interface-text-scale";

export const sidebarCollapsedStorageKey = "usage-observatory:sidebar-collapsed";

export const quotaDetailsOpenStorageKey = "usage-observatory:quota-details-open";

export const usageYearOpenStorageKey = "usage-observatory:usage-year-open";

export const quickOverviewModeStorageKey = "usage-observatory:quick-overview-mode";
const quickOverviewDenseStorageKey = "usage-observatory:quick-overview-dense";

const quotaStripStorageKey = "usage-observatory:quota-strip";
const quotaStripPlacementStorageKey = "usage-observatory:quota-strip-edge";

export const quickOverviewShowSecondsStorageKey = "usage-observatory:quick-overview-show-seconds";

export const headroomLinesStorageKey = "usage-observatory:headroom-lines";

export const activityDisplayStorageKey = "usage-observatory:activity-display";

export const benchmarkModalSizeStorageKey = "usage-observatory:benchmark-modal-size";

export const appearanceModalSizeStorageKey = "usage-observatory:appearance-modal-size";

export const quickOverviewModalSizeStorageKey = "usage-observatory:quick-overview-modal-size";

export type ModalSize = { width: number; height: number };

export type ModalSizeBounds = { minWidth: number; minHeight: number; max: number };

/** A window's floor, so a drag or a stale saved value can never shrink it past usable.
 * The ceiling is the viewport, applied in CSS and in the drag handler. */
export const benchmarkModalSizeBounds: ModalSizeBounds = { minWidth: 520, minHeight: 420, max: 4000 };

/** The default width sits just above this floor. The height floor is viewport-relative, so it
 * lives in CSS (.appearance-modal--sized). */
export const appearanceModalSizeBounds: ModalSizeBounds = { minWidth: 440, minHeight: 420, max: 4000 };

export const quickOverviewModalSizeBounds: ModalSizeBounds = { minWidth: 560, minHeight: 240, max: 4000 };

/** Returns a whole-pixel size inside the bounds, or null for the default (automatic) size. */
export function normalizeModalSize(raw: unknown, bounds: ModalSizeBounds): ModalSize | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { width, height } = raw as Record<string, unknown>;
  if (typeof width !== "number" || typeof height !== "number") return null;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  return {
    width: Math.min(bounds.max, Math.max(bounds.minWidth, Math.round(width))),
    height: Math.min(bounds.max, Math.max(bounds.minHeight, Math.round(height))),
  };
}

export function savedModalSize(key: string, bounds: ModalSizeBounds): ModalSize | null {
  try {
    return normalizeModalSize(JSON.parse(localStorage.getItem(key) ?? "null"), bounds);
  } catch {
    return null;
  }
}

export function saveModalSize(key: string, size: ModalSize | null) {
  try {
    if (size === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(size));
  } catch {
    // Storage can be unavailable; the size still applies until reload.
  }
}

export type HeadroomLineKey =
  | "headroomAnthropic"
  | "headroomCodex"
  | "headroomAntigravity"
  | "fiveHourHeadroomAnthropic"
  | "fiveHourHeadroomCodex"
  | "fiveHourHeadroomAntigravity";

export const headroomLineKeys: HeadroomLineKey[] = [
  "headroomAnthropic",
  "headroomCodex",
  "headroomAntigravity",
  "fiveHourHeadroomAnthropic",
  "fiveHourHeadroomCodex",
  "fiveHourHeadroomAntigravity",
];

/** Both headroom windows start enabled for all agents. */
export const defaultHeadroomLines: HeadroomLineKey[] = [...headroomLineKeys];

/** The lines a saved choice from before Antigravity's lines existed could have named. A key
 * missing from such a choice was never offered, so it takes its default instead of reading as
 * switched off. */
const legacyHeadroomLineKeys: HeadroomLineKey[] = [
  "headroomAnthropic",
  "headroomCodex",
  "fiveHourHeadroomAnthropic",
  "fiveHourHeadroomCodex",
];

export const defaultDataTextScale = 125;

export const defaultInterfaceTextScale = 100;

/** The stepper's range and the range accepted back from storage must agree, or a saved value
 * silently snaps to the default on reload. Both steppers read their bounds from here. */
export const textScaleBounds = {
  data: { min: 90, max: 180, fallback: defaultDataTextScale },
  interface: { min: 90, max: 130, fallback: defaultInterfaceTextScale },
} as const;


/** Accepts a stored or typed percentage and returns a value the control can show: finite,
 * inside the bounds, on the stepper's 10-point grid. Anything else is the default. */
export function normalizeTextScale(
  raw: unknown,
  bounds: { min: number; max: number; fallback: number },
) {
  const value = typeof raw === "number" ? raw : Number(raw);
  if (raw === null || raw === undefined || raw === "" || !Number.isFinite(value)) return bounds.fallback;
  const snapped = Math.round(value / 10) * 10;
  return snapped >= bounds.min && snapped <= bounds.max ? snapped : bounds.fallback;
}

export function faviconHref(accent: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="1.5 1.5 21 21" fill="none" stroke="${accent}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.341 6.484A10 10 0 0 1 10.266 21.85"/><path d="M3.659 17.516A10 10 0 0 1 13.74 2.152"/><circle cx="12" cy="12" r="3"/><circle cx="19" cy="5" r="2" fill="${accent}"/><circle cx="5" cy="19" r="2" fill="${accent}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** Stored as `{ shown, known }`: `known` lists every line the chart offered when the choice was
 * saved, so a line added later starts at its default. A bare array is the older format. */
export function savedHeadroomLines(): HeadroomLineKey[] {
  try {
    const value = JSON.parse(localStorage.getItem(headroomLinesStorageKey) ?? "null");
    const stored = Array.isArray(value)
      ? { shown: value, known: legacyHeadroomLineKeys as unknown[] }
      : value && typeof value === "object" && Array.isArray(value.shown) && Array.isArray(value.known)
        ? { shown: value.shown as unknown[], known: value.known as unknown[] }
        : null;
    if (!stored) return defaultHeadroomLines;
    return headroomLineKeys.filter((key) =>
      stored.known.includes(key) ? stored.shown.includes(key) : defaultHeadroomLines.includes(key));
  } catch {
    return defaultHeadroomLines;
  }
}

export function saveHeadroomLines(lines: HeadroomLineKey[]) {
  try {
    localStorage.setItem(headroomLinesStorageKey, JSON.stringify({ shown: lines, known: headroomLineKeys }));
  } catch {
    // Storage can be unavailable; the choice still applies until reload.
  }
}

export type ActivityDisplay = {
  layout: "separate" | "overlay" | "agents";
  cost: boolean;
  headroom: HeadroomProvider | "all";
};

export function savedActivityDisplay(): ActivityDisplay {
  try {
    const value = JSON.parse(localStorage.getItem(activityDisplayStorageKey) ?? "null");
    const headroom = value?.headroom;
    return {
      layout: value?.layout === "overlay" || value?.layout === "agents" ? value.layout : "separate",
      cost: value?.cost === true,
      headroom: headroom === "anthropic" || headroom === "codex" || headroom === "antigravity" ? headroom : "all",
    };
  } catch {
    return { layout: "separate", cost: false, headroom: "all" };
  }
}

export function saveActivityDisplay({ layout, cost, headroom }: ActivityDisplay) {
  try {
    localStorage.setItem(activityDisplayStorageKey, JSON.stringify({ layout, cost, headroom }));
  } catch {
    // The current chart still works when browser storage is disabled.
  }
}

export function savedAccent() {
  try {
    const value = localStorage.getItem(accentStorageKey);
    return value && /^#[0-9a-f]{6}$/i.test(value) ? value : defaultAccent;
  } catch {
    return defaultAccent;
  }
}

export function savedFavoriteAccents() {
  try {
    const value = JSON.parse(
      localStorage.getItem(favoriteAccentsStorageKey) ?? "[]",
    );
    return Array.isArray(value) &&
      value.length === defaultFavoriteAccents.length &&
      value.every(
        (color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color),
      )
      ? value
      : defaultFavoriteAccents;
  } catch {
    return defaultFavoriteAccents;
  }
}

export function savedProviderColors(): ProviderColors {
  try {
    const value = JSON.parse(
      localStorage.getItem(providerColorsStorageKey) ?? "{}",
    );
    return {
      anthropic:
        typeof value.anthropic === "string" &&
        /^#[0-9a-f]{6}$/i.test(value.anthropic)
          ? value.anthropic
          : defaultProviderColors.anthropic,
      openai:
        typeof value.openai === "string" && /^#[0-9a-f]{6}$/i.test(value.openai)
          ? value.openai
          : defaultProviderColors.openai,
      warp:
        typeof value.warp === "string" && /^#[0-9a-f]{6}$/i.test(value.warp)
          ? value.warp
          : defaultProviderColors.warp,
      antigravity:
        typeof value.antigravity === "string" &&
        /^#[0-9a-f]{6}$/i.test(value.antigravity)
          ? value.antigravity
          : defaultProviderColors.antigravity,
      google:
        typeof value.google === "string" && /^#[0-9a-f]{6}$/i.test(value.google)
          ? value.google
          : defaultProviderColors.google,
    };
  } catch {
    return defaultProviderColors;
  }
}

export function savedDataTextScale() {
  try {
    return normalizeTextScale(localStorage.getItem(dataTextScaleStorageKey), textScaleBounds.data);
  } catch {
    return defaultDataTextScale;
  }
}

export function savedInterfaceTextScale() {
  try {
    return normalizeTextScale(
      localStorage.getItem(interfaceTextScaleStorageKey),
      textScaleBounds.interface,
    );
  } catch {
    return defaultInterfaceTextScale;
  }
}

export function savedSidebarCollapsed() {
  try {
    return localStorage.getItem(sidebarCollapsedStorageKey) === "true";
  } catch {
    return false;
  }
}

export function savedQuotaDetailsOpen() {
  try {
    return localStorage.getItem(quotaDetailsOpenStorageKey) === "true";
  } catch {
    return false;
  }
}

export function saveQuotaDetailsOpen(open: boolean) {
  try {
    localStorage.setItem(quotaDetailsOpenStorageKey, String(open));
  } catch {}
}

export function savedUsageYearOpen() {
  try {
    return localStorage.getItem(usageYearOpenStorageKey) === "true";
  } catch {
    return false;
  }
}

export function saveUsageYearOpen(open: boolean) {
  try {
    localStorage.setItem(usageYearOpenStorageKey, String(open));
  } catch {}
}

export type QuickOverviewMode = "gauges" | "grid";

export function savedQuickOverviewDense() {
  try {
    return localStorage.getItem(quickOverviewDenseStorageKey) === "true";
  } catch {
    return false;
  }
}

export function saveQuickOverviewDense(dense: boolean) {
  try {
    localStorage.setItem(quickOverviewDenseStorageKey, String(dense));
  } catch { /* Keep the in-memory choice when storage is disabled. */ }
}

/** Unlike the overview dialog, the strip is part of the page and returns after a reload. */
export function savedQuotaStrip() {
  try {
    return localStorage.getItem(quotaStripStorageKey) === "true";
  } catch {
    return false;
  }
}

export function saveQuotaStrip(shown: boolean) {
  try {
    localStorage.setItem(quotaStripStorageKey, String(shown));
  } catch { /* Keep the in-memory choice when storage is disabled. */ }
}

export function savedStripPlacement(): StripPlacement {
  try {
    return normalizeStripPlacement(JSON.parse(localStorage.getItem(quotaStripPlacementStorageKey) ?? "null"));
  } catch {
    return normalizeStripPlacement(null);
  }
}

export function saveStripPlacement(placement: StripPlacement) {
  try {
    localStorage.setItem(quotaStripPlacementStorageKey, JSON.stringify(placement));
  } catch { /* The strip stays where it is until it closes. */ }
}

export function savedQuickOverviewMode(): QuickOverviewMode {
  try {
    return localStorage.getItem(quickOverviewModeStorageKey) === "grid"
      ? "grid"
      : "gauges";
  } catch {
    return "gauges";
  }
}

export function savedQuickOverviewShowSeconds(): boolean {
  try {
    const stored = localStorage.getItem(quickOverviewShowSecondsStorageKey);
    if (stored === "true") return true;
    if (stored === "false") return false;
  } catch {}
  return false;
}

export function saveQuickOverviewShowSeconds(show: boolean) {
  try {
    localStorage.setItem(quickOverviewShowSecondsStorageKey, String(show));
  } catch {}
}

export const sessionPageSizeStorageKey = "usage-observatory:session-page-size";

/** The Sessions table's rows-per-page choices. 15 was the table's fixed size before it had a
 * choice, so it stays the default. */
export const sessionPageSizeOptions = [10, 15, 25, 50, 100] as const;

export type SessionPageSize = (typeof sessionPageSizeOptions)[number];

export const defaultSessionPageSize: SessionPageSize = 15;

/** Returns one of the offered sizes, or the default for anything else (a stale or hand-edited
 * value must never page the table by 7 or by 0). */
export function normalizeSessionPageSize(raw: unknown): SessionPageSize {
  const value = typeof raw === "string" ? Number(raw) : raw;
  return sessionPageSizeOptions.find((size) => size === value) ?? defaultSessionPageSize;
}

export function savedSessionPageSize() {
  try {
    return normalizeSessionPageSize(localStorage.getItem(sessionPageSizeStorageKey));
  } catch {
    return defaultSessionPageSize;
  }
}

export function saveSessionPageSize(size: SessionPageSize) {
  try {
    localStorage.setItem(sessionPageSizeStorageKey, String(size));
  } catch {}
}

/** The page that holds the current page's first row, so a new page size keeps the reader near
 * the rows they were reading instead of sending them back to page 1. */
export function pageAfterResize(page: number, previousSize: number, nextSize: number) {
  return Math.floor(((page - 1) * previousSize) / nextSize) + 1;
}

export function initialView(): View {
  const value = new URLSearchParams(window.location.search).get("view");
  if (value === "limits") return "sources";
  return nav.some((item) => item.id === value) ? (value as View) : "overview";
}

/** Links from before Data had topics get theirs in the address, so it outlasts the anchor, which goes
 * once the page has scrolled to it. */
export function convertLegacyViewUrl() {
  const url = new URL(window.location.href);
  const anchored = url.searchParams.get("view") === "sources" && !url.searchParams.has("topic") && url.hash !== "";
  if (url.searchParams.get("view") !== "limits" && !anchored) return;
  url.searchParams.set("view", "sources");
  url.searchParams.set("topic", dataTopicFromUrl());
  window.history.replaceState(
    { ...window.history.state, view: "sources" },
    "",
    `${url.pathname}${url.search}${url.hash}`,
  );
}

export function initialSessionId() {
  return new URLSearchParams(window.location.search).get("session");
}


/** Links rebuild the query string, but the date, Agent, Path, and cache selections must survive
 * navigation so a bookmark of any view reproduces the analysis. */
function clearSearchKeepingFilters(url: URL) {
  const filters = new URLSearchParams(url.search);
  url.search = "";
  return filters;
}

/** Links also render outside a browser, in tests. */
const currentUrl = () => new URL(typeof window === "undefined" ? "http://localhost/" : window.location.href);

export function sessionHref(sessionId: string) {
  const url = currentUrl();
  return url.pathname + sessionSearch(sessionId, parseUrlFilters(url.searchParams));
}

export function viewHref(view: View) {
  const url = currentUrl();
  const filters = clearSearchKeepingFilters(url);
  url.searchParams.set("view", view);
  carryUrlFilters(filters, url.searchParams);
  return `${url.pathname}${url.search}`;
}

/** The groups of panels in Data, one at a time. The first is where Data opens. */
export const dataTopics = [
  { id: "time", label: "Time" },
  { id: "work", label: "Projects & sessions" },
  { id: "models", label: "Models & cost" },
  { id: "review", label: "Session review" },
  { id: "allowance", label: "Allowance" },
  { id: "sources", label: "Sources" },
] as const;
export type DataTopic = (typeof dataTopics)[number]["id"];
/** `anchor` names the panel to scroll to once it is on the page. */
export type OpenTopic = (topic: DataTopic, anchor?: string) => void;

/** Links from before Data had topics name a panel by its anchor alone. */
const anchorTopics: Record<string, DataTopic> = { "#model-breakdown": "models", "#effort-analysis": "models", "#patterns": "review" };

export function dataTopicFromUrl(): DataTopic {
  const params = new URLSearchParams(window.location.search);
  if (params.get("view") === "limits") return "allowance";
  const wanted = params.get("topic");
  const { hash } = window.location;
  return dataTopics.find((topic) => topic.id === wanted)?.id ?? (hash.startsWith("#pattern-") ? "review" : anchorTopics[hash] ?? "time");
}

export function dataHref(topic: DataTopic, anchor?: string) {
  return `${viewHref("sources")}&topic=${topic}${anchor ? `#${anchor}` : ""}`;
}

/** Another view on a narrower selection. What it leaves out keeps the current filter; `range: null`
 * means all time. */
export type Selection = { view: View; range?: DateRange | null; agent?: AgentSelection; project?: string };
export type OpenSelection = (selection: Selection) => void;

export function selectionHref({ view, range, agent, project }: Selection) {
  const url = currentUrl();
  const filters = parseUrlFilters(url.searchParams);
  url.search = "";
  url.searchParams.set("view", view);
  if (project) url.searchParams.set("project", project);
  writeUrlFilters(url.searchParams, {
    ...filters,
    ...(range === undefined ? {} : range ? { range: "custom" as const, customRange: range } : { range: "all" as const, customRange: null }),
    ...(agent ? { agent } : {}),
  });
  return `${url.pathname}${url.search}`;
}

/** The project a link opened Projects on. */
export const projectFromUrl = () => new URLSearchParams(window.location.search).get("project") ?? "";

/** Searching for something else replaces the linked project, so a reload must not bring it back. */
export function forgetProjectInUrl() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("project")) return;
  url.searchParams.delete("project");
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

export type ExplorationView = { metric: ExplorationMetric; by: ExplorationDimension };
const explorationViewStorageKey = "usage-observatory:exploration-view";

export function savedExplorationView(): ExplorationView {
  try {
    const saved = JSON.parse(localStorage.getItem(explorationViewStorageKey) ?? "{}") as Partial<ExplorationView>;
    return {
      metric: saved.metric === "cost" ? "cost" : "tokens",
      by: saved.by === "model" || saved.by === "session" || saved.by === "effort" ? saved.by : "project",
    };
  } catch {
    return { metric: "tokens", by: "project" };
  }
}

export function saveExplorationView(view: ExplorationView) {
  try {
    localStorage.setItem(explorationViewStorageKey, JSON.stringify(view));
  } catch {}
}

export function modelIdsFromUrl() {
  return [
    ...new Set(
      new URLSearchParams(window.location.search)
        .getAll("model")
        .filter(Boolean),
    ),
  ];
}

export function modelsHref(models: Iterable<string>) {
  const url = new URL(window.location.href);
  const filters = clearSearchKeepingFilters(url);
  url.searchParams.set("view", "models");
  for (const model of models) url.searchParams.append("model", model);
  carryUrlFilters(filters, url.searchParams);
  return `${url.pathname}${url.search}`;
}

export const autoScrollDelayMs = 200;

export const userScrollCancelWindowMs = 260;

export function useUserScrollIntent() {
  const lastUserScrollAt = useRef(0);

  useEffect(() => {
    const markUserScrollIntent = () => {
      lastUserScrollAt.current = performance.now();
    };

    const markKeyboardScrollIntent = (event: KeyboardEvent) => {
      if (
        [
          "ArrowDown",
          "ArrowUp",
          "PageDown",
          "PageUp",
          "Home",
          "End",
        ].includes(event.key)
      ) {
        markUserScrollIntent();
      }
    };

    const options: AddEventListenerOptions = { passive: true };
    window.addEventListener("wheel", markUserScrollIntent, options);
    window.addEventListener("touchmove", markUserScrollIntent, options);
    window.addEventListener("keydown", markKeyboardScrollIntent);
    return () => {
      window.removeEventListener("wheel", markUserScrollIntent, options);
      window.removeEventListener("touchmove", markUserScrollIntent, options);
      window.removeEventListener("keydown", markKeyboardScrollIntent);
    };
  }, []);

  return lastUserScrollAt;
}

export function useModalFocusTrap(onEscape: () => void, active = true) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    if (!active) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusableSelector =
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const focusInitial = window.requestAnimationFrame(() => {
      const initial =
        dialog.querySelector<HTMLElement>("[data-autofocus], [autofocus]") ??
        dialog.querySelector<HTMLElement>(focusableSelector);
      (initial ?? dialog).focus();
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onEscapeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = [
        ...dialog.querySelectorAll<HTMLElement>(focusableSelector),
      ];
      if (!focusable.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable.at(-1)!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last ||
          !dialog.contains(document.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(focusInitial);
      document.removeEventListener("keydown", onKeyDown, true);
      document.body.style.overflow = previousBodyOverflow;
      previouslyFocused?.focus();
    };
  }, [active]);

  return dialogRef;
}

export function useVisibleViewportHeight() {
  const [height, setHeight] = useState<number | null>(() => {
    if (typeof window === "undefined" || !window.visualViewport) return null;
    return Math.round(window.visualViewport.height);
  });

  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => setHeight(Math.round(viewport.height));
    update();
    viewport.addEventListener("resize", update);
    window.addEventListener("resize", update);
    return () => {
      viewport.removeEventListener("resize", update);
      window.removeEventListener("resize", update);
    };
  }, []);

  return height;
}

export const sceneEffectsStorageKey = "usage-observatory:scene-effects";

export const defaultSceneEffects: SceneEffects = {
  starfield: true,
  parallax: true,
  twinkle: false,
  tesseract: true,
  speed: 0.3,
  starDensity: 3,
};

export function savedSceneEffects(): SceneEffects {
  try {
    const value = JSON.parse(
      localStorage.getItem(sceneEffectsStorageKey) ?? "",
    );
    const speed = Number(value.speed);
    const starDensity = Number(value.starDensity);
    return {
      starfield: value.starfield !== false,
      parallax: value.parallax !== false,
      twinkle: value.twinkle === true,
      tesseract: value.tesseract === true,
      speed:
        Number.isFinite(speed) && speed >= 0 && speed <= 3
          ? speed
          : defaultSceneEffects.speed,
      starDensity:
        Number.isInteger(starDensity) && starDensity >= 1 && starDensity <= 6
          ? starDensity
          : defaultSceneEffects.starDensity,
    };
  } catch {
    return defaultSceneEffects;
  }
}

export function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  return reduced;
}
