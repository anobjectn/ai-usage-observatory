import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { version as appVersion } from "../package.json";
import { systemTimeZone } from "./reporting-time";
import { providerFromAgent } from "./provider";
import { accentRamp } from "./accent-ramp";
import {
  ChevronLeft,
  ChevronRight,
  Database,
  Gauge,
  Menu,
  Orbit,
  Power,
  Palette,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  SceneEffectsContext,
  Starfield,
  TesseractCore,
  type ProviderColors,
  type SceneEffects,
} from "./scene";
import type { Session } from "./types";
import { AgentFilter, InformationSources, TimeRangeControl, type AgentFilterGroup } from "./views/chrome";
import {
  branchState,
  agentsByFamily,
  buildAgentTree,
  matchesEntry,
  matchesAgentSelection,
  selectionProvider,
  familyEntry,
  modelEntry,
  toggleBranch,
  toggleFamilyEntry,
  toggleModel,
  type AgentSelection,
} from "./agent-filter";
import { activityDates, activityQuotaHistory, quotaScope } from "./activity-timeline";
import { familyOf } from "./model-family";
import {
  metricRangeRows,
  metricRangeSpanDays,
  resolvedDateRange,
  type DateRange,
  type MetricRange,
} from "./time-range";
import { parseUrlFilters, writeUrlFilters } from "./url-filters";
import { type DataFacets } from "./views/data/insights";
import { ActivitySettingsProvider } from "./components/activity-settings";
import { ChartPinProvider } from "./components/chart-pins";
import {
  type View,
  initialView,
  initialSessionId,
  type Metric,
  savedSidebarCollapsed,
  type QuickOverviewMode,
  savedQuickOverviewMode,
  savedQuickOverviewDense,
  saveQuickOverviewDense,
  savedQuickOverviewShowSeconds,
  saveQuickOverviewShowSeconds,
  savedQuotaStrip,
  saveQuotaStrip,
  savedAccent,
  savedProviderColors,
  savedFavoriteAccents,
  savedDataTextScale,
  savedInterfaceTextScale,
  appearanceModalSizeBounds,
  appearanceModalSizeStorageKey,
  benchmarkModalSizeBounds,
  benchmarkModalSizeStorageKey,
  quickOverviewModalSizeBounds,
  quickOverviewModalSizeStorageKey,
  savedModalSize,
  saveModalSize,
  savedSceneEffects,
  usePrefersReducedMotion,
  sidebarCollapsedStorageKey,
  quickOverviewModeStorageKey,
  faviconHref,
  accentStorageKey,
  providerColorsStorageKey,
  favoriteAccentsStorageKey,
  sceneEffectsStorageKey,
  convertLegacyViewUrl,
  dataTextScaleStorageKey,
  interfaceTextScaleStorageKey,
  viewHref,
  sessionHref,
  selectionHref,
  type OpenSelection,
  type OpenTopic,
  dataHref,
  dataTopicFromUrl,
  defaultAccent,
  defaultProviderColors,
  defaultFavoriteAccents,
  defaultDataTextScale,
  defaultInterfaceTextScale,
  defaultSceneEffects,
  nav,
} from "./app/preferences";
import { providerSeries } from "./app/format";
import { withoutCacheDashboardData, selectedDailyRows, sessionDate } from "./app/analytics";
import { useDashboard } from "./hooks/use-dashboard";
import { useUpdate } from "./hooks/use-update";
import { UpdateControl } from "./components/update-control";
import { QuotaServiceWarning } from "./components/quota-service-warning";
import { type BenchmarkSiteId, BenchmarkSplitLauncher } from "./components/benchmark-launcher";
const Overview = lazy(() => import("./views/overview").then((module) => ({ default: module.Overview })));
const Explorer = lazy(() => import("./views/explorer").then((module) => ({ default: module.Explorer })));
const Sessions = lazy(() => import("./views/sessions").then((module) => ({ default: module.Sessions })));
const Projects = lazy(() => import("./views/projects").then((module) => ({ default: module.Projects })));
const Models = lazy(() => import("./views/models").then((module) => ({ default: module.Models })));
const Sources = lazy(() => import("./views/sources").then((module) => ({ default: module.Sources })));
const AnnotationModal = lazy(() => import("./components/app-modals").then((module) => ({ default: module.AnnotationModal })));
const RulesModal = lazy(() => import("./components/app-modals").then((module) => ({ default: module.RulesModal })));
const BackgroundServiceModal = lazy(() => import("./components/background-service").then((module) => ({ default: module.BackgroundServiceModal })));
const AnthropicWebImportModal = lazy(() => import("./components/app-modals").then((module) => ({ default: module.AnthropicWebImportModal })));
const AppearanceModal = lazy(() => import("./components/app-modals").then((module) => ({ default: module.AppearanceModal })));
const BenchmarkModal = lazy(() => import("./components/app-modals").then((module) => ({ default: module.BenchmarkModal })));
const QuickOverviewModal = lazy(() => import("./components/app-modals").then((module) => ({ default: module.QuickOverviewModal })));
const QuickOverviewStrip = lazy(() => import("./components/quick-overview-strip").then((module) => ({ default: module.QuickOverviewStrip })));

function comparisonTarget() {
  return initialView() === "sources" ? window.location.hash.match(/^#pattern-([a-f0-9]{16})$/)?.[1] ?? null : null;
}

function resetReviewFilters(current: DataFacets): DataFacets {
  return { ...current, outliers: "all", effort: "all", finding: "all", findingPage: 1 };
}

export function App() {
  const { data: collectedData, error, loading, refreshPhase, load, lastSuccessAt } = useDashboard();
  // Before the loading and error returns below: update recovery must work without a dashboard.
  const update = useUpdate();
  const [initialFilters] = useState(() => parseUrlFilters(window.location.search));
  const [showCache, setShowCache] = useState(initialFilters.showCache);
  const [patternTarget, setPatternTarget] = useState(comparisonTarget);
  const [dataFacets, setDataFacets] = useState<DataFacets>(() => ({
    outliers: "all",
    finding: "all",
    effort: "all",
    findingPage: 1,
    // The allowance target policy is a durable preference, not a per-visit facet.
    policy: localStorage.getItem("allowance-policy") === "headroom" ? "headroom" : "capture",
  }));
  const data = useMemo(
    () =>
      collectedData && !showCache
        ? withoutCacheDashboardData(collectedData)
        : collectedData,
    [collectedData, showCache],
  );
  const [view, setView] = useState<View>(initialView);
  const [dataTopic, setDataTopic] = useState(dataTopicFromUrl);
  const [focusSessionId, setFocusSessionId] = useState<string | null>(
    initialSessionId,
  );
  const [agent, setAgent] = useState<AgentSelection>(initialFilters.agent);
  const [days, setDays] = useState<MetricRange>(initialFilters.range);
  const [customRange, setCustomRange] = useState<DateRange | null>(initialFilters.customRange);
  // The last range longer than a day. Overview's strip returns to it after a single day.
  const [widerRange, setWiderRange] = useState<{ range: MetricRange; customRange: DateRange | null }>({ range: "30", customRange: null });
  if (metricRangeSpanDays(days, customRange) !== 1 && (widerRange.range !== days || widerRange.customRange !== customRange))
    setWiderRange({ range: days, customRange });
  const [pathTag, setPathTag] = useState(initialFilters.pathTag);
  const [metric, setMetric] = useState<Metric>("totalTokens");
  const [sidebar, setSidebar] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement | null>(null);
  // State, not a ref: the bar mounts only after the boot screen, and the observer must follow it.
  const [topbar, setTopbar] = useState<HTMLElement | null>(null);
  // The root's scroll-padding-top reads this, so scrolled-to content clears the bar even when the
  // bar wraps to two rows on narrow screens.
  useEffect(() => {
    const bar = topbar;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const write = () => root.style.setProperty("--topbar-height", `${Math.ceil(bar.getBoundingClientRect().height)}px`);
    write();
    const observer = new ResizeObserver(write);
    observer.observe(bar);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--topbar-height");
    };
  }, [topbar]);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const filtersButton = useRef<HTMLButtonElement | null>(null);
  const filtersTray = useRef<HTMLDivElement | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(savedSidebarCollapsed);
  const sidebarHoverTimeout = useRef<number | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [rules, setRules] = useState(false);
  const [backgroundService, setBackgroundService] = useState(false);
  const [appearance, setAppearance] = useState(false);
  const [webImport, setWebImport] = useState(false);
  const [benchmarkSite, setBenchmarkSite] = useState<BenchmarkSiteId | null>(null);
  const [benchmarkOpen, setBenchmarkOpen] = useState(false);
  const [benchmarkSize, setBenchmarkSize] = useState(() =>
    savedModalSize(benchmarkModalSizeStorageKey, benchmarkModalSizeBounds),
  );
  const [quickOverviewSize, setQuickOverviewSize] = useState(() =>
    savedModalSize(quickOverviewModalSizeStorageKey, quickOverviewModalSizeBounds),
  );
  const [appearanceSize, setAppearanceSize] = useState(() =>
    savedModalSize(appearanceModalSizeStorageKey, appearanceModalSizeBounds),
  );
  const quotaWindow = useRef<Window | null>(null);
  const [quickOverview, setQuickOverview] = useState(false);
  const openQuickOverview = () => {
    if (quotaWindow.current && !quotaWindow.current.closed) quotaWindow.current.focus();
    else setQuickOverview(true);
  };
  const [quotaStrip, setQuotaStrip] = useState(savedQuotaStrip);
  const showQuotaStrip = (shown: boolean) => {
    setQuotaStrip(shown);
    saveQuotaStrip(shown);
  };
  const [quickOverviewMode, setQuickOverviewMode] = useState<QuickOverviewMode>(
    savedQuickOverviewMode,
  );
  const [quickOverviewDense, setQuickOverviewDense] = useState(savedQuickOverviewDense);
  const [quickOverviewShowSeconds, setQuickOverviewShowSeconds] = useState(
    savedQuickOverviewShowSeconds,
  );
  const handleQuickOverviewShowSecondsChange = useCallback((show: boolean) => {
    setQuickOverviewShowSeconds(show);
    saveQuickOverviewShowSeconds(show);
  }, []);
  const [accent, setAccent] = useState(savedAccent);
  const [providerColors, setProviderColors] =
    useState<ProviderColors>(savedProviderColors);
  const [favoriteAccents, setFavoriteAccents] = useState(savedFavoriteAccents);
  const [dataTextScale, setDataTextScale] = useState(savedDataTextScale);
  const [interfaceTextScale, setInterfaceTextScale] = useState(savedInterfaceTextScale);
  const [sceneEffects, setSceneEffects] =
    useState<SceneEffects>(savedSceneEffects);
  const reducedMotion = usePrefersReducedMotion();
  const cancelSidebarHover = useCallback(() => {
    if (sidebarHoverTimeout.current === null) return;
    window.clearTimeout(sidebarHoverTimeout.current);
    sidebarHoverTimeout.current = null;
  }, []);
  const beginSidebarHover = useCallback(() => {
    if (!sidebarCollapsed || sidebarHoverTimeout.current !== null) return;
    sidebarHoverTimeout.current = window.setTimeout(() => {
      sidebarHoverTimeout.current = null;
      setSidebarCollapsed(false);
    }, 560);
  }, [sidebarCollapsed]);
  useEffect(() => {
    try {
      localStorage.setItem(sidebarCollapsedStorageKey, String(sidebarCollapsed));
    } catch {}
  }, [sidebarCollapsed]);
  useEffect(() => {
    try {
      localStorage.setItem(quickOverviewModeStorageKey, quickOverviewMode);
    } catch {}
  }, [quickOverviewMode]);
  useEffect(() => {
    if (!sidebarCollapsed) cancelSidebarHover();
  }, [cancelSidebarHover, sidebarCollapsed]);
  useEffect(() => cancelSidebarHover, [cancelSidebarHover]);
  useEffect(() => {
    document.documentElement.style.setProperty("--color-accent", accent);
    accentRamp(accent).forEach((color, index) =>
      document.documentElement.style.setProperty(`--color-usage-${index + 1}`, color));
    const favicon = document.querySelector<HTMLLinkElement>("link[rel='icon']");
    if (favicon) favicon.href = faviconHref(accent);
    try {
      localStorage.setItem(accentStorageKey, accent);
    } catch {}
  }, [accent]);
  useEffect(() => {
    // The chart uses lighter shades over its dark grid until a custom provider hue is chosen.
    for (const name of ["anthropic", "openai", "warp", "antigravity"] as const) {
      const token = `--activity-${name === "openai" ? "codex" : name}`;
      if (providerColors[name] === defaultProviderColors[name]) document.documentElement.style.removeProperty(token);
      else document.documentElement.style.setProperty(token, providerColors[name]);
    }
    document.documentElement.style.setProperty(
      "--color-provider-anthropic",
      providerColors.anthropic,
    );
    document.documentElement.style.setProperty(
      "--color-provider-openai",
      providerColors.openai,
    );
    document.documentElement.style.setProperty(
      "--color-provider-warp",
      providerColors.warp,
    );
    document.documentElement.style.setProperty(
      "--color-provider-antigravity",
      providerColors.antigravity,
    );
    document.documentElement.style.setProperty(
      "--color-provider-google",
      providerColors.google,
    );
    try {
      localStorage.setItem(
        providerColorsStorageKey,
        JSON.stringify(providerColors),
      );
    } catch {}
  }, [providerColors]);
  useEffect(() => {
    try {
      localStorage.setItem(
        favoriteAccentsStorageKey,
        JSON.stringify(favoriteAccents),
      );
    } catch {}
  }, [favoriteAccents]);
  useEffect(() => {
    try {
      localStorage.setItem(
        sceneEffectsStorageKey,
        JSON.stringify(sceneEffects),
      );
    } catch {}
  }, [sceneEffects]);
  // The mobile drawer takes focus when it opens and returns it to the menu button when it
  // closes. Escape dismisses it, as the scrim and the close button do.
  useEffect(() => {
    if (!sidebar) return;
    const opener = menuButton.current;
    sidebarRef.current?.querySelector<HTMLElement>(".sidebar-close")?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSidebar(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (sidebarRef.current?.contains(document.activeElement)) opener?.focus();
    };
  }, [sidebar]);
  useEffect(() => {
    if (!filtersOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // The Agent popover and the date popover handle their own Escape first.
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (filtersTray.current?.querySelector("[aria-expanded='true']")) return;
      setFiltersOpen(false);
      filtersButton.current?.focus();
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (filtersTray.current?.contains(target) || filtersButton.current?.contains(target)) return;
      setFiltersOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [filtersOpen]);
  const followUrl = useCallback(() => {
    convertLegacyViewUrl();
    setView(initialView());
    setDataTopic(dataTopicFromUrl());
    // Back from a session resumes the existing review. Only opening a new
    // comparison from Overview resets the review controls in navigateToView.
    setPatternTarget(comparisonTarget());
    setFocusSessionId(initialSessionId());
    const filters = parseUrlFilters(window.location.search);
    setAgent(filters.agent);
    setDays(filters.range);
    setCustomRange(filters.customRange);
    setPathTag(filters.pathTag);
    setShowCache(filters.showCache);
  }, []);
  useEffect(() => {
    convertLegacyViewUrl();
    window.addEventListener("popstate", followUrl);
    return () => window.removeEventListener("popstate", followUrl);
  }, [followUrl]);
  // A filter change rewrites the current history entry; it is not a navigation, so Back still
  // returns to the previous view.
  useEffect(() => {
    const url = new URL(window.location.href);
    writeUrlFilters(url.searchParams, { range: days, customRange, agent, pathTag, showCache });
    const next = `${url.pathname}${url.search}${url.hash}`;
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`)
      window.history.replaceState(window.history.state, "", next);
  }, [days, customRange, agent, pathTag, showCache]);
  // One scalar; the --data-text-* tokens in styles/tokens.css multiply their base sizes by it.
  useEffect(() => {
    document.documentElement.style.setProperty(
      "--data-text-scale",
      String(dataTextScale / 100),
    );
    try {
      localStorage.setItem(dataTextScaleStorageKey, String(dataTextScale));
    } catch {}
  }, [dataTextScale]);
  // One scalar; the type tokens in styles/tokens.css multiply their base sizes by it in calc().
  useEffect(() => {
    document.documentElement.style.setProperty(
      "--type-scale-ui",
      String(interfaceTextScale / 100),
    );
    try {
      localStorage.setItem(interfaceTextScaleStorageKey, String(interfaceTextScale));
    } catch {}
  }, [interfaceTextScale]);
  useEffect(() => saveModalSize(benchmarkModalSizeStorageKey, benchmarkSize), [benchmarkSize]);
  useEffect(() => saveModalSize(appearanceModalSizeStorageKey, appearanceSize), [appearanceSize]);
  useEffect(() => saveModalSize(quickOverviewModalSizeStorageKey, quickOverviewSize), [quickOverviewSize]);
  const agents = useMemo(
    () =>
      data
        ? [...new Set(data.sessions.map((session) => session.agent))]
        : [],
    [data],
  );
  // Both grains of the Agent filter come from the same snapshot, so a model can never be offered
  // for a provider that has no activity in the loaded data.
  const agentTree = useMemo(() => {
    const families = data
      ? [
          ...new Set(
            data.sessions.flatMap((session) =>
              session.modelBreakdowns.map((model) => familyOf(model.modelName)),
            ),
          ),
        ].sort((left, right) => left.localeCompare(right))
      : [];
    return buildAgentTree(agents, families, agentsByFamily(data?.sessions ?? []));
  }, [agents, data]);
  const agentFilterGroups = useMemo<AgentFilterGroup[]>(() => {
    const groups: AgentFilterGroup[] = agentTree.branches
      // A model family is parented by its name, so an agent with no recognized provider (Copilot
      // running gpt-5.4) never gets one. It still has sessions, and the agent entry is the only
      // way to select them, so its branch stays, without children.
      .filter((branch) => branch.models.length > 0 || providerFromAgent(branch.agent) === null)
      .map((branch) => ({
        label: branch.agent,
        ...(branch.models.length === 0
          ? { note: "Provider not recognized; its models are listed under the provider their names match." }
          : {}),
        summaryColor: providerSeries.find(
          (provider) => provider.key === providerFromAgent(branch.agent),
        )?.color,
        parent: {
          label: branch.agent,
          state: branchState(agent, branch),
          onToggle: () => setAgent(toggleBranch(agent, branch, agentTree)),
        },
        options: branch.models.map((family) => ({
          value: familyEntry(branch.agent, family),
          label: family,
          checked: matchesEntry(agent, branch, family),
          onToggle: () => setAgent(toggleModel(agent, family, agentTree)),
        })),
      }));
    if (agentTree.google.length > 0) {
      groups.push({
        label: "Google",
        note: "Gemini run by agents other than Antigravity. Those sessions stay with the agent that ran them.",
        summaryColor: "var(--color-provider-google)",
        options: agentTree.google.map((family) => ({
          value: modelEntry(family),
          label: family,
          checked: agent.includes(modelEntry(family)),
          onToggle: () => setAgent(toggleFamilyEntry(agent, family, agentTree)),
        })),
      });
    }
    if (agentTree.unparented.length > 0) {
      groups.push({
        label: `Other models (${agentTree.unparented.length})`,
        note: "Provider not recognized; model remains filterable.",
        options: agentTree.unparented.map((family) => ({
          value: modelEntry(family),
          label: family,
          checked: agent.includes(modelEntry(family)),
          onToggle: () => setAgent(toggleModel(agent, family, agentTree)),
        })),
      });
    }
    return groups;
  }, [agent, agentTree]);
  const pathTags = useMemo(
    () => (data ? [...new Set(data.sessions.flatMap((s) => s.pathTags))] : []),
    [data],
  );
  // A bookmarked Path tag can outlive its rule. Fall back to every path instead of an empty view.
  useEffect(() => {
    if (data && pathTag !== "all" && !pathTags.includes(pathTag)) setPathTag("all");
  }, [data, pathTag, pathTags]);
  const sessions = useMemo(
    () =>
      data?.sessions.filter(
        (s) =>
          matchesAgentSelection(s, agent) &&
          (pathTag === "all" || s.pathTags.includes(pathTag)),
      ) ?? [],
    [data, agent, pathTag],
  );
  const resolvedRange = useMemo(
    () => (data ? resolvedDateRange(data.daily, days, customRange) : null),
    [data, days, customRange],
  );
  const activeDateRange = days === "all" ? null : resolvedRange;
  const rangeRows = useMemo(
    () => (data ? metricRangeRows(data.daily, days, customRange) : []),
    [data, days, customRange],
  );
  const daily = useMemo(() => {
    if (!data) return [];
    return selectedDailyRows(rangeRows, sessions, pathTag, agent, data.timeZone);
  }, [data, agent, pathTag, rangeRows, sessions]);
  const availableRange = useMemo(() => {
    if (!data) return null;
    if (days !== "all" || (view !== "overview" && view !== "explorer")) return resolvedRange;
    const history = activityQuotaHistory(data.quotas.history, quotaScope(agent, selectionProvider(agent)));
    const dates = activityDates(daily.map(row => row.period), null, data.timeZone, history);
    return dates.length ? { from: dates[0], to: dates.at(-1)! } : null;
  }, [data, days, view, daily, agent, resolvedRange]);
  const rangeSessions = useMemo(() => {
    if (!data) return [];
    const periods = new Set(rangeRows.map((row) => row.period));
    return data.sessions.filter((session) => {
      const date = sessionDate(session, data.timeZone);
      return date !== null && periods.has(date);
    });
  }, [data, rangeRows]);
  const datedSessions = useMemo(() => {
    const periods = new Set(rangeRows.map((row) => row.period));
    return sessions.filter((session) => {
      const date = sessionDate(session, data?.timeZone ?? systemTimeZone());
      return date !== null && periods.has(date);
    });
  }, [rangeRows, sessions]);
  const changeTimeRange = (range: MetricRange, nextCustomRange?: DateRange) => {
    if (range === "custom" && nextCustomRange) setCustomRange(nextCustomRange);
    setDays(range);
  };
  const visibleSessions = useMemo(() => {
    if (!data) return datedSessions;
    const focused = focusSessionId
      ? data.sessions.find((session) => session.sessionId === focusSessionId)
      : undefined;
    return focused &&
      !datedSessions.some((session) => session.sessionId === focused.sessionId)
      ? [focused, ...datedSessions]
      : datedSessions;
  }, [data, datedSessions, focusSessionId]);
  const navigateToView = (nextView: View, pattern: string | null = null) => {
    setSidebar(false);
    if (nextView === view && !focusSessionId) return;
    setPatternTarget(pattern);
    if (pattern) setDataFacets(resetReviewFilters);
    window.history.pushState({ view: nextView }, "", pattern ? dataHref("review", `pattern-${pattern}`) : viewHref(nextView));
    setFocusSessionId(null);
    setView(nextView);
    setDataTopic(dataTopicFromUrl());
  };
  const openSession = (sessionId: string) => {
    window.history.pushState(
      { view: "sessions", sessionId },
      "",
      sessionHref(sessionId),
    );
    setFocusSessionId(sessionId);
    setView("sessions");
  };
  /** Narrows the filters in a new history entry, so Back restores the ones the link came from. */
  const openSelection: OpenSelection = (selection) => {
    window.history.pushState({ view: selection.view }, "", selectionHref(selection));
    followUrl();
    window.scrollTo(0, 0);
  };
  const openTopic: OpenTopic = (topic, anchor) => {
    if (view === "sources" && topic === dataTopic && !anchor) return;
    window.history.pushState({ view: "sources" }, "", dataHref(topic, anchor));
    followUrl();
  };
  const openBenchmark = (siteId: BenchmarkSiteId) => {
    setBenchmarkSite(siteId);
    setBenchmarkOpen(true);
  };
  const resetAppearance = () => {
    setAccent(defaultAccent);
    setProviderColors(defaultProviderColors);
    setFavoriteAccents(defaultFavoriteAccents);
    setDataTextScale(defaultDataTextScale);
    setInterfaceTextScale(defaultInterfaceTextScale);
    setSceneEffects(defaultSceneEffects);
    setBenchmarkSize(null);
    setAppearanceSize(null);
    setQuickOverviewSize(null);
  };
  if (loading && !data)
    return (
      <div className="boot">
        {sceneEffects.tesseract ? (
          <TesseractCore accent={accent} className="boot-tesseract" />
        ) : (
          <div className="boot-orbit">
            <Orbit />
          </div>
        )}
        <span>Calibrating local instruments…</span>
      </div>
    );
  if (error && !data)
    return (
      <div className="boot error-state">
        <Database />
        <h1>Observatory is offline</h1>
        <p>{error}</p>
        <button className="primary-button" onClick={() => load()}>
          Try again
        </button>
        <UpdateControl update={update} variant="boot" />
      </div>
    );
  if (!data) return null;
  const current = nav.find((item) => item.id === view)!;
  const showScopeFilters = view !== "models" && view !== "projects";
  const activeFilterCount =
    (showScopeFilters && agent.length > 0 ? 1 : 0) +
    (showScopeFilters && pathTag !== "all" ? 1 : 0) +
    (showCache ? 0 : 1);
  const cacheControl = (
    <label
      className="cache-control"
      data-tooltip="Includes cache read and creation tokens in usage graphs and session, project, and model totals. Cost estimates, cache metrics, and the recent five-hour block are unchanged."
    >
      <input
        type="checkbox"
        checked={showCache}
        onChange={(event) => setShowCache(event.target.checked)}
      />
      <span>Show cache</span>
    </label>
  );
  const pricingIncomplete = Boolean(data.unpricedModels?.length);
  // `error` beside loaded data means a later request failed; the figures on screen are retained.
  const disconnected = Boolean(error);
  const sideStatusLabel = disconnected
    ? "Local server unreachable"
    : pricingIncomplete
      ? "Cost data incomplete"
      : "Local systems nominal";
  // In development Vite serves the UI and proxies the API; a built app serves both from one port.
  const uiPort = window.location.port;
  const portsLabel = Number(uiPort) === data.apiPort
    ? `port ${data.apiPort}`
    : uiPort
      ? `UI :${uiPort} · API :${data.apiPort}`
      : `API :${data.apiPort}`;
  return (
    <SceneEffectsContext.Provider value={sceneEffects}>
    <div className={`app-shell${sidebarCollapsed ? " sidebar-collapsed" : ""}${update.open ? " update-focus" : ""}`}>
      <aside className={sidebar ? "open" : ""} ref={sidebarRef} id="app-sidebar">
        <div className="brand">
          <a
            className={`brand-home${view === "overview" ? " active" : ""}`}
            href={viewHref("overview")}
            onMouseEnter={beginSidebarHover}
            onMouseLeave={cancelSidebarHover}
            onClick={(event) => {
              cancelSidebarHover();
              event.preventDefault();
              navigateToView("overview");
            }}
            aria-current={view === "overview" ? "page" : undefined}
          >
            <span className="brand-orbit">
              <Orbit />
            </span>
            <span className="brand-label">
              <b>AI Usage</b>
              <small>OBSERVATORY</small>
              <em className={`brand-version${update.check?.relationship === "behind" ? " has-update" : ""}`}>
                v{appVersion}
                {update.check?.relationship === "behind" && <span className="sr-only"> (update available)</span>}
              </em>
            </span>
          </a>
          <button
            className="sidebar-close"
            onClick={() => setSidebar(false)}
            aria-label="Close navigation"
          >
            <X />
          </button>
        </div>
        <button
          className="sidebar-toggle"
          onMouseEnter={beginSidebarHover}
          onMouseLeave={cancelSidebarHover}
          onClick={() => {
            cancelSidebarHover();
            setSidebarCollapsed((collapsed) => !collapsed);
          }}
          aria-label={
            sidebarCollapsed ? "Expand navigation" : "Collapse navigation"
          }
          aria-expanded={!sidebarCollapsed}
        >
          <ChevronLeft className={sidebarCollapsed ? "is-collapsed" : undefined} />
        </button>
        <nav>
          {nav.map((item) => (
            <button
              key={item.id}
              className={view === item.id ? "active" : ""}
              onClick={() => navigateToView(item.id)}
              aria-label={item.label}
              data-tooltip={item.label}
            >
              <item.icon />
              <span>{item.label}</span>
              {view === item.id && <i />}
            </button>
          ))}
        </nav>
        <UpdateControl update={update} />
        <div
          className="side-status"
          data-tooltip={`${sideStatusLabel} — ccusage v${data.ccusageVersion} — ${portsLabel}`}
          aria-label={`${sideStatusLabel}, ccusage version ${data.ccusageVersion}, ${portsLabel}`}
          tabIndex={sidebarCollapsed ? 0 : undefined}
        >
          <span
            className={`status-dot ${disconnected || pricingIncomplete ? "degraded" : "healthy"}`}
          />
          <div>
            <b>{sideStatusLabel}</b>
            <small>ccusage v{data.ccusageVersion}</small>
            <small>{portsLabel}</small>
          </div>
        </div>
        <button
          className="settings-link"
          onClick={() => setRules(true)}
          data-tooltip="Path rules"
        >
          <Settings2 /> <b>Path rules</b> <span>{data.rules.length}</span>
        </button>
        <button
          className="settings-link"
          onClick={() => setBackgroundService(true)}
          aria-label="Background service"
          data-tooltip="Background service"
        >
          <Power /> <b>Background service</b>
        </button>
        <p className="privacy-note">No raw usage records leave this machine.</p>
      </aside>
      <main>
        {sceneEffects.starfield && !reducedMotion && (
          <Starfield accent={accent} effects={sceneEffects} />
        )}
        <header className="topbar" ref={setTopbar}>
          <button
            ref={menuButton}
            className="menu-button"
            onClick={() => setSidebar(true)}
            aria-label="Open navigation"
            aria-expanded={sidebar}
            aria-controls="app-sidebar"
          >
            <Menu aria-hidden="true" />
          </button>
          <div className="breadcrumbs">
            <button type="button" onClick={() => navigateToView("overview")}>
              AI Usage Observatory
            </button>
            <ChevronRight />
            <b>{current.label}</b>
          </div>
          <div className="global-controls">
            <button
              type="button"
              className="quick-overview-button"
              onClick={openQuickOverview}
              title="Quick quota overview"
              aria-label="Open quick quota overview"
            >
              <Gauge /><span className="quota-shortcut-label">Quota</span>
            </button>
            <BenchmarkSplitLauncher onOpen={openBenchmark} />
            {/* Below 900px the topbar cannot fit the filters, so this button opens them as a
                tray under the topbar. Above it the tray is `display: contents`. */}
            <button
              ref={filtersButton}
              type="button"
              className={`filters-button${activeFilterCount ? " has-active" : ""}`}
              onClick={() => setFiltersOpen((open) => !open)}
              aria-expanded={filtersOpen}
              aria-controls="global-filters"
              aria-label={
                activeFilterCount
                  ? `Filters, ${activeFilterCount} active`
                  : "Filters"
              }
            >
              <SlidersHorizontal aria-hidden="true" />
              {activeFilterCount > 0 && <b aria-hidden="true">{activeFilterCount}</b>}
            </button>
            <div
              ref={filtersTray}
              id="global-filters"
              className={`filter-tray${filtersOpen ? " open" : ""}`}
              role="group"
              aria-label="Filters"
            >
              {/* A div, not a label: the popover contains its own checkboxes, and a wrapping
                  label would forward stray clicks into the first of them. */}
              {showScopeFilters && (
                <div className="global-filter global-filter--agent">
                  <span>Agent</span>
                  <AgentFilter
                    selection={agent}
                    onChange={setAgent}
                    groups={agentFilterGroups}
                  />
                </div>
              )}
              {showScopeFilters && (
                <label className="global-filter global-filter--path">
                  <span>Path</span>
                  <select
                    value={pathTag}
                    onChange={(e) => setPathTag(e.target.value)}
                  >
                    <option value="all">All paths</option>
                    {pathTags.map((tag) => (
                      <option value={tag} key={tag}>
                        {tag}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {/* The tray's copy of Show cache; CSS shows exactly one of the two. */}
              <span className="cache-control-slot cache-control-slot--tray">{cacheControl}</span>
            </div>
            {view !== "overview" && (
              <TimeRangeControl
                value={days}
                customRange={customRange}
                availableRange={availableRange}
                resolvedRange={activeDateRange}
                onChange={changeTimeRange}
              />
            )}
            <span className="cache-control-slot cache-control-slot--bar">{cacheControl}</span>
            <button
              className="appearance-button"
              onClick={() => setAppearance(true)}
              title="Appearance settings"
            >
              <Palette />
              <span>Appearance</span>
            </button>
            <button
              className="refresh-button"
              onClick={() => load(true)}
              disabled={loading}
              aria-busy={loading}
              title={loading ? "Refreshing quotas and local usage sources…" : "Refresh quotas and local sources"}
            >
              <RefreshCw className={loading ? "spin" : ""} />
              <span>
                {!loading
                  ? "Refresh"
                  : refreshPhase === "quotas"
                    ? "Checking quotas"
                    : refreshPhase === "analytics"
                      ? "Syncing usage"
                      : "Collecting"}
              </span>
            </button>
          </div>
        </header>
        {disconnected && (
          <div className="stale-banner connection-banner" role="status">
            <span>
              A request to the local server failed ({error}). These figures are from the last
              successful refresh
              {lastSuccessAt
                ? ` at ${new Date(lastSuccessAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
                : ""}
              .
              {!error?.startsWith("Server returned ") && (
                " Check that AI Usage Observatory is running at this address; restart it from its project folder if needed."
              )}
            </span>
            <button type="button" onClick={() => load()} disabled={loading}>
              {loading ? "Retrying…" : "Retry"}
            </button>
          </div>
        )}
        {!disconnected && <QuotaServiceWarning quotas={data.quotas} />}
        {data.refresh.stale && (
          <div className="stale-banner">
            Showing the last successful collection. {data.refresh.lastError}
          </div>
        )}
        {Boolean(data.unpricedModels?.length) && (
          <div className="stale-banner">
            ccusage has no pricing for {data.unpricedModels.join(", ")}. Token
            counts are complete, but every cost figure below excludes{" "}
            {data.unpricedModels.length > 1 ? "these models" : "this model"}.
          </div>
        )}
        <ActivitySettingsProvider showCache={showCache}>
          <ChartPinProvider key={view}>
            <div className="content">
          <Suspense fallback={<div className="empty" role="status">Loading view…</div>}>
          {view === "overview" && (
            <Overview
              data={data}
              daily={daily}
              sessions={datedSessions}
              windowSessions={sessions}
              agent={agent}
              pathTag={pathTag}
              metricRange={days}
              customRange={customRange}
              widerRange={widerRange}
              dateRange={activeDateRange}
              availableRange={availableRange}
              onMetricRangeChange={changeTimeRange}
              onOpenSession={openSession}
              onOpenSessions={() => navigateToView("sessions")}
              onOpenData={id => navigateToView("sources", id)}
              onTagSession={setSession}
              onUpdateWebCredits={() => setWebImport(true)}
              onOpenBenchmark={openBenchmark}
              accent={accent}
              providerColors={providerColors}
              sceneEffects={sceneEffects}
            />
          )}
          {view === "explorer" && (
            <Explorer
              data={data}
              rows={daily}
              sessions={sessions}
              agent={agent}
              pathTag={pathTag}
              metricRange={days}
              customRange={customRange}
              dateRange={activeDateRange}
              metric={metric}
              setMetric={setMetric}
            />
          )}
          {view === "sessions" && (
            <Sessions
              sessions={visibleSessions}
              rateCard={data.rateCard}
              unpricedModels={data.unpricedModels}
              showCache={showCache}
              onEdit={setSession}
              focusSessionId={focusSessionId}
              focusOutsideRange={Boolean(
                focusSessionId && !datedSessions.some((session) => session.sessionId === focusSessionId),
              )}
              quotaHistory={data.quotas.history}
              collectedAt={data.collectedAt}
            />
          )}
          {view === "projects" && (
            <Projects
              data={data}
              daily={rangeRows}
              sessions={rangeSessions}
              metricRange={days}
              customRange={customRange}
              dateRange={activeDateRange}
              showCache={showCache}
              onOpenSession={openSession}
            />
          )}
          {view === "models" && (
            <Models
              data={data}
              daily={rangeRows}
              sessions={rangeSessions}
              dateRange={activeDateRange}
              showCache={showCache}
              onOpenSession={openSession}
            />
          )}
          {view === "sources" && (
            <Sources
              data={data}
              onRules={() => setRules(true)}
              onUpdateWebCredits={() => setWebImport(true)}
              days={days}
              dateRange={activeDateRange}
              agent={agent}
              pathTag={pathTag}
              showCache={showCache}
              patternTarget={patternTarget}
              onWiden={() => changeTimeRange("30")}
              onRated={() => void load(false, true, { allowCached: true })}
              facets={dataFacets}
              onFacets={(next) =>
                setDataFacets((current) => {
                  if (next.policy) localStorage.setItem("allowance-policy", next.policy);
                  return { ...current, ...next };
                })
              }
              onOpenSession={openSession}
              onOpen={openSelection}
              topic={dataTopic}
              onOpenTopic={openTopic}
            />
          )}
          </Suspense>
            </div>
          </ChartPinProvider>
        </ActivitySettingsProvider>
        <InformationSources data={data} />
      </main>
      <Suspense fallback={<div className="modal-backdrop" role="status">Loading dialog…</div>}>
      {session && (
        <AnnotationModal
          session={session}
          onClose={() => setSession(null)}
          onSaved={() => load()}
        />
      )}
      {backgroundService && <BackgroundServiceModal onClose={() => setBackgroundService(false)} />}
      {rules && (
        <RulesModal
          data={data}
          onClose={() => setRules(false)}
          onSaved={() => load(true, false, { queueIfBusy: true, forceQuotas: false })}
        />
      )}
      {webImport && (
        <AnthropicWebImportModal
          credits={
            data.quotas.usage?.providers.find(
              (provider) => provider.provider === "anthropic",
            )?.anthropicWebCredits ?? null
          }
          onClose={() => setWebImport(false)}
          onSaved={() => load(false, false, { allowCached: true })}
        />
      )}
      {appearance && (
        <AppearanceModal
          accent={accent}
          onChange={setAccent}
          providerColors={providerColors}
          onProviderColorsChange={setProviderColors}
          favoriteAccents={favoriteAccents}
          onFavoriteAccentsChange={setFavoriteAccents}
          dataTextScale={dataTextScale}
          onDataTextScaleChange={setDataTextScale}
          interfaceTextScale={interfaceTextScale}
          onInterfaceTextScaleChange={setInterfaceTextScale}
          sceneEffects={sceneEffects}
          onSceneEffectsChange={setSceneEffects}
          reducedMotion={reducedMotion}
          size={appearanceSize}
          onSizeChange={setAppearanceSize}
          onReset={resetAppearance}
          onClose={() => setAppearance(false)}
        />
      )}
      {benchmarkSite && (
        <BenchmarkModal
          initialSiteId={benchmarkSite}
          open={benchmarkOpen}
          size={benchmarkSize}
          onSizeChange={setBenchmarkSize}
          onClose={() => setBenchmarkOpen(false)}
        />
      )}
      {quickOverview && (
        <QuickOverviewModal
          popoutRef={quotaWindow}
          dockBlocked={Boolean(session || rules || webImport || appearance || benchmarkOpen)}
          dense={quickOverviewDense}
          onDenseChange={(value) => {
            setQuickOverviewDense(value);
            saveQuickOverviewDense(value);
          }}
          quotas={data.quotas}
          mode={quickOverviewMode}
          onModeChange={setQuickOverviewMode}
          showSeconds={quickOverviewShowSeconds}
          onShowSecondsChange={handleQuickOverviewShowSecondsChange}
          refreshing={loading}
          onRefresh={() => {
            void load(true);
          }}
          size={quickOverviewSize}
          onSizeChange={setQuickOverviewSize}
          onStrip={() => {
            showQuotaStrip(true);
            setQuickOverview(false);
          }}
          onClose={() => setQuickOverview(false)}
        />
      )}
      </Suspense>
      {/* Its own boundary: a dialog's first load must not hide the strip that opened it. */}
      <Suspense fallback={null}>
        {quotaStrip && (
          <QuickOverviewStrip
            quotas={data.quotas}
            mode={quickOverviewMode}
            onExpand={openQuickOverview}
            onClose={() => showQuotaStrip(false)}
          />
        )}
      </Suspense>
      {sidebar && <div className="scrim" onClick={() => setSidebar(false)} />}
    </div>
    </SceneEffectsContext.Provider>
  );
}
