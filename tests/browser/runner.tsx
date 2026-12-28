import { createRoot } from "react-dom/client";
import { useCallback } from "react";
import { useExploration } from "../../src/views/data/exploration";
import { useInsights } from "../../src/views/data/insights";
import { App } from "../../src/App";
import { withoutCacheMetricRow } from "../../src/app/analytics";
import { quotaRetryDelaysMs, useSessionQuotaContexts } from "../../src/hooks/use-session-quota-contexts";
import { useUpdate } from "../../src/hooks/use-update";
import { UpdateControl } from "../../src/components/update-control";
import { Sessions } from "../../src/views/sessions";
import { AgentFilter, TimeRangeControl } from "../../src/views/chrome";
import { QuickOverviewModal } from "../../src/components/app-modals";
import { QuickOverviewStrip } from "../../src/components/quick-overview-strip";
import { QuotaDials } from "../../src/components/quota-cards";
import { geminiGuides, practiceGuides } from "../fixtures/practice-guides";
import { antigravityDailyRows, antigravityQuotaFixture, antigravityQuotaHistory, antigravitySessionFixture, dashboardFixture, fixtureDays, quickQuotaFixture } from "../fixtures/dashboard";
import { EffortByDay, ProviderTimeline } from "../../src/components/activity-charts";
import { ChartPinProvider } from "../../src/components/chart-pins";
import type { BackgroundServiceStatus, DashboardData, ExplorationReport, Session, UpdateCheck, UpdateJob, UpdateStatus } from "../../src/types";
import "../../src/styles/index.css";

// Never run mutation scenarios against the user's normal app server.
const ready = await fetch("/__browser-test/ready").then((response) => response.json()).catch(() => null);
if (ready?.isolatedFixture !== true) throw new Error("Start bun run test:browser before opening this page");

const activityDisplayStorageKey = "usage-observatory:activity-display";
const result = { passed: [] as string[], failed: [] as string[] };
const rootElement = document.getElementById("root")!;
let root = createRoot(rootElement);
const status = document.getElementById("test-status")!;
status.style.cssText = "position:fixed;bottom:0;right:0;z-index:10000;background:#111;color:#fff;padding:8px;max-width:80vw";
window.addEventListener("error", (event) => result.failed.push(event.message));
window.addEventListener("unhandledrejection", (event) => result.failed.push(String(event.reason)));
localStorage.setItem("usage-observatory:scene-effects", JSON.stringify({ starfield: false, parallax: false, twinkle: false, tesseract: false, speed: 3, starDensity: 1 }));

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
async function waitFor(check: () => boolean, message: string) {
  const deadline = Date.now() + 15_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}
function click(selector: string) {
  const node = document.querySelector<HTMLElement>(selector);
  assert(node, `Missing ${selector}`);
  node.click();
}
async function state(state: string) {
  const response = await fetch("/__browser-test/state", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ state }) });
  assert(response.ok, "Fixture state could not change");
}
const topicLink = (id: string) => `.data-topics a[href*="topic=${id}"]`;
async function test(name: string, run: () => Promise<void>) {
  status.textContent = `Running: ${name}`;
  try { await run(); result.passed.push(name); }
  catch (error) { result.failed.push(`${name}: ${error instanceof Error ? error.message : String(error)}`); }
}
function enter(selector: string, value: string) {
  const input = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  assert(input, `Missing ${selector}`);
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

// Capture active 60 s background poll callbacks without changing timer behavior so
// overlap tests can trigger a real background GET /api/dashboard deterministically.
const pollCallbacks = new Map<number, () => void>();
const originalSetInterval = window.setInterval.bind(window);
const originalClearInterval = window.clearInterval.bind(window);
window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
  const id = originalSetInterval(handler, timeout, ...args);
  if (timeout === 60_000 && typeof handler === "function") {
    pollCallbacks.set(id, () => (handler as () => void)());
  }
  return id;
}) as typeof window.setInterval;
window.clearInterval = ((id?: number) => {
  if (typeof id === "number") pollCallbacks.delete(id);
  return originalClearInterval(id);
}) as typeof window.clearInterval;
const triggerBackgroundPoll = () => {
  assert(pollCallbacks.size > 0, "Background poll timer was not registered");
  for (const run of pollCallbacks.values()) run();
};

root.render(<App />);
await test("a custom day stays hourly across views and returns to the rolling range", async () => {
  await waitFor(() => Boolean(document.querySelector(".metric-range .time-range-custom")), "Overview date picker missing");
  const calendar = () => document.querySelector<HTMLButtonElement>(".time-range-custom")!;
  const hourly = () => Boolean(document.querySelector('select[aria-label="Activity hour"]'));
  calendar().click();
  await waitFor(() => document.querySelectorAll(".date-range-fields input").length === 2, "Date picker did not open");
  const date = document.querySelector<HTMLInputElement>(".date-range-fields label:last-child input")!.value;
  enter(".date-range-fields input", date);
  await waitFor(() => document.querySelector<HTMLInputElement>(".date-range-fields input")?.value === date, "Start did not change");
  click(".date-range-actions .primary-button");
  await waitFor(() => hourly() && location.search.includes("range=custom"), "Custom day did not produce hourly activity");
  const params = new URLSearchParams(location.search);
  assert(params.get("from") === date && params.get("to") === date, "Day did not round-trip through the URL");
  click('aside nav button[aria-label="Explorer"]');
  await waitFor(() => Boolean(document.querySelector(".explorer-main")) && hourly(), "Explorer lost the hourly selection");
  calendar().click();
  await waitFor(() => Boolean(document.querySelector("[aria-label='Rolling periods']")), "Explorer did not open the presets");
  const preset = [...document.querySelectorAll<HTMLButtonElement>("[aria-label='Rolling periods'] button")].find((b) => b.textContent === "30d")!;
  preset.click();
  await waitFor(() => !hourly() && !location.search.includes("from=") && !location.search.includes("to="), "Rolling range kept a custom bound");
  click('aside nav button[aria-label="Overview"]');
  await waitFor(() => Boolean(document.querySelector(".metric-range")), "Could not return to Overview");
});

await test("the usage strip narrows Overview to a day, returns, and remembers the full year", async () => {
  const originalFetch = window.fetch;
  const originalUrl = location.href;
  const yearKey = "usage-observatory:usage-year-open";
  localStorage.removeItem(yearKey);
  const data = dashboardFixture();
  // Forty days: the newest is the busiest and the day before it has no usage.
  data.daily = fixtureDays(40, Date.parse(data.collectedAt)).flatMap((period, index) => index === 38 ? [] : [{
    ...data.daily[0]!, period, totalTokens: (index + 1) * 1_000,
  }]);
  const [newest, quiet, earlier] = [data.daily.at(-1)!.period, fixtureDays(2, Date.parse(data.collectedAt))[0]!, data.daily[2]!.period];
  window.fetch = (async (input, init) => String(input).startsWith("/api/dashboard")
    ? Response.json(data) : originalFetch(input, init)) as typeof window.fetch;
  history.replaceState(null, "", "?view=overview&range=7");
  const tiles = () => document.querySelectorAll<HTMLButtonElement>(".usage-tiles--days button");
  const tile = (date: string, grid = "days") => document.querySelector<HTMLButtonElement>(`.usage-tiles--${grid} [data-date="${date}"]`)!;
  const range = () => new URLSearchParams(location.search);
  root.unmount();
  let appRoot = createRoot(rootElement);
  try {
    appRoot.render(<App />);
    await waitFor(() => tiles().length === 7, "The strip did not follow the seven-day range");
    assert(tile(newest).dataset.level === "5" && tile(quiet).dataset.level === "0", "Levels do not follow usage");
    assert(getComputedStyle(tile(newest)).backgroundColor !== getComputedStyle(tile(quiet)).backgroundColor, "Levels look the same");

    tile(newest).focus();
    tile(newest).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    await waitFor(() => document.activeElement === tile(quiet) && tile(quiet).tabIndex === 0, "Arrow key did not move the day");
    assert([...tiles()].filter((node) => node.tabIndex === 0).length === 1, "The strip has more than one keyboard stop");

    tile(quiet).click();
    await waitFor(() => range().get("from") === quiet && range().get("to") === quiet, "Selecting a day did not set the range");
    assert(tiles().length === 7 && tile(quiet).getAttribute("aria-pressed") === "true", "The strip lost the period it came from");
    assert(document.querySelector(".usage-strip__return")?.textContent === "Back to last 7 days", "Wrong return label");
    click('aside nav button[aria-label="Explorer"]');
    await waitFor(() => Boolean(document.querySelector(".explorer-main")), "Explorer did not open");
    click('aside nav button[aria-label="Overview"]');
    await waitFor(() => tiles().length > 0, "The strip did not come back");
    assert(document.querySelector(".usage-strip__return")?.textContent === "Back to last 7 days", "Another view made the strip forget its range");
    tile(quiet).click();
    await waitFor(() => range().get("range") === "7" && !range().has("from"), "Selecting the day again did not return");

    click(".usage-strip__toggle");
    await waitFor(() => Boolean(tile(earlier, "weeks")), "The full year did not open");
    assert(document.querySelectorAll(".usage-tiles--weeks .usage-tile").length === 365, "The year is incomplete");
    assert(document.querySelectorAll('.usage-tiles--weeks [data-level="none"]').length === 325, "Days before collection look like quiet days");
    assert(tile(newest, "weeks").dataset.level === tile(newest).dataset.level, "A day changed level in the year");
    tile(earlier, "weeks").click();
    await waitFor(() => range().get("from") === earlier, "Selecting a day in the year did not set the range");
    click(".usage-strip__return");
    await waitFor(() => range().get("range") === "7", "The return button did not restore the range");

    appRoot.unmount();
    appRoot = createRoot(rootElement);
    appRoot.render(<App />);
    await waitFor(() => document.querySelector(".usage-strip__toggle")?.getAttribute("aria-expanded") === "true", "The open year was not remembered");
  } finally {
    appRoot.unmount();
    localStorage.removeItem(yearKey);
    window.fetch = originalFetch;
    history.replaceState(null, "", originalUrl);
    root = createRoot(rootElement);
    root.render(<App />);
  }
});

await test("starting points open a narrower view, survive Back, and fail apart from the rest of Data", async () => {
  const originalFetch = window.fetch;
  const originalUrl = location.href;
  const viewKey = "usage-observatory:exploration-view";
  localStorage.removeItem(viewKey);
  const day = dashboardFixture().daily[0]!.period;
  const period = { from: day, to: day, value: 2_000_000 };
  const part = (key: string, label: string) => ({ count: 1, parts: [{ key, label, value: 1_500_000 }], rest: 0, unmatched: 500_000 });
  let failing = false;
  let hold: Promise<void> | null = null;
  window.fetch = (async (input, init) => {
    if (String(input).startsWith("/api/dashboard")) {
      // Other projects whose name contains the linked one's.
      const body = await (await originalFetch(input, { ...init, headers: {} })).json() as DashboardData;
      const trend = body.daily.map((row) => ({ ...row, date: row.period }));
      const projects = ["/fixture/project", "/fixture/project-two", "/fixture/project "].map((name) => ({ name, tokens: 1, cost: 1, sessions: 1, models: ["gpt-fixture"], trend }));
      return Response.json({ ...body, projects } satisfies DashboardData);
    }
    if (!String(input).startsWith("/api/exploration")) return originalFetch(input, init);
    if (failing) return new Response(null, { status: 503 });
    await hold;
    // The route answers for real; the fixture has one day, so the test adds a period to open.
    const report = await (await originalFetch(input, init)).json() as ExplorationReport;
    return Response.json({ ...report, detail: "ready", history: { ...report.history!, total: 4_000_000 }, periods: [{
      days: 1, ...period, next: [],
      breakdowns: { project: part("project", "project"), model: part("gpt-fixture", "gpt-fixture"), session: part("fixture-session", "project"), effort: part("high", "High") },
    }] } satisfies ExplorationReport);
  }) as typeof window.fetch;
  history.replaceState(null, "", "?view=sources&range=7");
  const card = () => document.querySelector(".period-card");
  const params = () => new URLSearchParams(location.search);
  root.unmount();
  const appRoot = createRoot(rootElement);
  try {
    appRoot.render(<App />);
    await waitFor(() => Boolean(card()), "Starting points did not load");
    assert(card()!.textContent!.includes("75%") && card()!.textContent!.includes("not matched to a project · 25%"), "The unmatched share is missing");

    click(".period-card .ranked-parts a");
    await waitFor(() => Boolean(document.querySelector<HTMLInputElement>(".project-controls .search input")), "Projects did not open");
    assert(params().get("view") === "projects" && params().get("from") === day && params().get("to") === day, "The project opened on other dates");
    const search = document.querySelector<HTMLInputElement>(".project-controls .search input")!;
    const listed = () => [...document.querySelectorAll(".project-card h3")].map((name) => name.textContent).join();
    assert(search.value === "project" && listed() === "project", `The link opened other projects: ${listed()}`);
    history.replaceState(history.state, "", location.href.replace("project=project", "project=project+"));
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() => listed() === "project ", `A name that ends in a space opened ${listed()}`);
    enter(".project-controls .search input", "projec");
    await waitFor(() => listed().includes("project-two"), "Typing did not search project names");
    enter(".project-controls .search input", "other");
    await waitFor(() => !params().has("project"), "A new search kept the linked project in the address");
    history.back();
    await waitFor(() => Boolean(card()) && params().get("range") === "7", "Back did not restore the filters");

    click('[data-panel="periods"] .segmented button:nth-child(2)');
    await waitFor(() => card()?.querySelector("a[href*=explorer][href*=gpt-fixture]") != null, "The period was not broken up by model");
    click(".period-card .ranked-parts a");
    await waitFor(() => params().get("view") === "explorer", "Explorer did not open");
    assert(params().get("agent") === "model:gpt-fixture" && params().get("from") === day, "The model link lost its selection");
    history.back();
    await waitFor(() => Boolean(card()?.textContent?.includes("gpt-fixture")), "The chosen breakdown was not remembered");

    let release!: () => void;
    hold = new Promise((resolve) => { release = resolve; });
    click(".exploration-controls .segmented button:last-child");
    await waitFor(() => document.querySelector(".exploration")?.getAttribute("aria-busy") === "true", "A pending change is not marked");
    assert(card()!.textContent!.includes("2M") && !card()!.textContent!.includes("$"), "Tokens were shown as cost while loading");
    const inert = () => document.querySelector<HTMLElement>(".exploration")!.inert;
    assert(!inert(), "Changing the measure blocked its own control");
    release();
    await waitFor(() => document.querySelector(".exploration")?.getAttribute("aria-busy") === "false" && card()!.textContent!.includes("$"), "Cost did not arrive");

    failing = true;
    click(".exploration-controls .segmented button:first-child");
    await waitFor(() => Boolean(document.querySelector(".exploration [role=alert]")), "The failure is not shown");
    failing = false;
    hold = new Promise((resolve) => { release = resolve; });
    const days = (range: number) => {
      history.replaceState(history.state, "", location.href.replace(/range=\d+/, `range=${range}`));
      window.dispatchEvent(new PopStateEvent("popstate"));
    };
    days(14);
    await waitFor(() => !document.querySelector(".exploration [role=alert]") && document.querySelector(".exploration")?.getAttribute("aria-busy") === "true", "An earlier failure hides that the next choice loads");
    assert(Boolean(card()) && inert(), "Figures of the earlier dates can open the next ones");
    release();
    await waitFor(() => document.querySelector(".exploration")?.getAttribute("aria-busy") === "false", "The next choice did not load");
    assert(!inert(), "The figures cannot be used after they loaded");
    failing = true;
    days(7);
    await waitFor(() => Boolean(document.querySelector(".exploration [role=alert]")), "The second failure is not shown");
    click(topicLink("models"));
    await waitFor(() => Boolean(document.querySelector("#model-breakdown") && document.querySelector(".exploration [role=alert]")), "A failure took the session figures with it");
    history.back();
    await waitFor(() => Boolean(document.querySelector('[data-topic="time"] .exploration [role=alert]')), "Back did not return to the failure");
    failing = false;
    click(".exploration [role=alert] button");
    await waitFor(() => !document.querySelector(".exploration [role=alert]") && card()!.textContent!.includes("2M"), "Retry did not recover");
  } finally {
    appRoot.unmount();
    localStorage.removeItem(viewKey);
    window.fetch = originalFetch;
    history.replaceState(null, "", originalUrl);
    root = createRoot(rootElement);
    root.render(<App />);
  }
});

await test("Data shows one topic at a time and states the dates of each group", async () => {
  const originalUrl = location.href;
  history.replaceState(null, "", "?view=sources&range=7");
  root.unmount();
  const appRoot = createRoot(rootElement);
  const open = () => document.querySelector(".data-topics [aria-current=page]")?.textContent?.trim();
  const bands = () => [...document.querySelectorAll(".date-band > header h2")].map((heading) => heading.textContent);
  const dates = () => [...document.querySelectorAll(".date-band > header b")].map((range) => range.textContent);
  const params = () => new URLSearchParams(location.search);
  try {
    appRoot.render(<App />);
    await waitFor(() => bands().join() === "Selected dates,All history", "Time did not open with both groups");
    assert(open() === "Time" && dates()[0]!.endsWith("7 days"), `The selection is not stated: ${dates()[0]}`);
    const history7 = dates()[1];
    // A new entry would replace this state. The history length can stay the same when it drops forward entries.
    history.replaceState({ entry: "open topic" }, "");
    click(topicLink("time"));
    assert(history.state.entry === "open topic", "The open topic was added to the history again");

    click(topicLink("models"));
    await waitFor(() => Boolean(document.querySelector('[data-panel="adoption"]')?.textContent?.includes("gpt-fixture") && document.querySelector("#model-breakdown")), "Models & cost did not load");
    assert(open() === "Models & cost" && document.querySelectorAll("[data-topic]").length === 1, "Two topics are open");
    assert(params().get("topic") === "models" && params().get("range") === "7", "The address lost the topic or the filter");
    assert(bands().join() === "Selected dates,All history" && dates()[1] === history7, "A topic states other dates");

    for (const [id, first] of [["work", "Selected dates"], ["review", "Selected dates"], ["allowance", "Quota history"], ["sources", "Latest collection"]]) {
      click(topicLink(id!));
      await waitFor(() => bands()[0] === first, `${id} did not open on its dates`);
      assert(document.documentElement.scrollWidth <= innerWidth, `${id} is wider than the page`);
    }
    history.back();
    await waitFor(() => open() === "Allowance", "Back did not return to the last topic");

    history.replaceState(null, "", "?view=limits&range=7");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() => open() === "Allowance" && params().get("view") === "sources", "The old limits address opens another topic");
    history.replaceState(null, "", "?view=sources&range=7#model-breakdown");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() => open() === "Models & cost" && document.activeElement?.id === "model-breakdown", "An old anchor does not reach its panel");
    assert(!location.hash && params().get("topic") === "models", "A reload after an old anchor opens another topic");

    const search = () => document.querySelector<HTMLInputElement>(".project-controls .search input")?.value;
    history.replaceState(null, "", "?view=projects&project=first");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() => search() === "first", "The linked project was not searched for");
    history.pushState(null, "", "?view=projects&project=second");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() => search() === "second", "Projects kept the project it opened with");
  } finally {
    appRoot.unmount();
    history.replaceState(null, "", originalUrl);
    root = createRoot(rootElement);
    root.render(<App />);
  }
});

await test("all six views load without a runtime error", async () => {
  await waitFor(() => Boolean(document.querySelector("aside nav")), "App did not load");
  const views = [
    ["Overview", "Daily activity"], ["Explorer", "Usage explorer"], ["Sessions", "Trace sessions"],
    ["Projects", "Where the work happened"], ["Models", "Model mix and efficiency"],
    ["Data", "Patterns, limits and sources"],
  ];
  for (const [label, text] of views) {
    click(`aside nav button[aria-label="${label}"]`);
    await waitFor(() => document.querySelector("main .content")?.textContent?.includes(text) === true, `${label} did not render`);
  }
});
await test("collection failure and recovery update the stale banner", async () => {
  await state("stale");
  click(".refresh-button");
  await waitFor(() => document.querySelector(".stale-banner")?.textContent?.includes("Fixture collection failed") === true, "Stale banner stayed hidden behind the previous ETag");
  await state("healthy");
  click(".refresh-button");
  await waitFor(() => !document.querySelector(".stale-banner"), "Stale banner did not clear after recovery");
});
await test("a failed dashboard request keeps the view and recovers on retry", async () => {
  await state("offline");
  click(".refresh-button");
  await waitFor(() => Boolean(document.querySelector(".connection-banner")), "Connection banner did not appear");
  assert(document.querySelector("main .content")?.textContent?.includes("Patterns, limits and sources"), "Previous data disappeared during the failure");
  await state("healthy");
  click(".connection-banner button");
  await waitFor(() => !document.querySelector(".connection-banner"), "Retry did not recover");
});
// Two dashboard reads overlap: an older background poll is held while a newer manual
// refresh finishes first. The banner must follow the newer request whichever way they turn out.
async function overlappingRefreshes(first: "fail" | "pass", second: "fail" | "pass") {
  const originalFetch = window.fetch;
  let releaseFirst!: () => void;
  const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let reads = 0;
  let finished = 0;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/quotas/refresh") return new Response(null, { status: 503 });
    if (!url.startsWith("/api/dashboard")) return originalFetch(input, init);
    const read = ++reads;
    // No ETag, so a passing read returns a body rather than a 304.
    const response = await originalFetch(input, { ...init, headers: {} });
    if (read === 1) await firstHeld;
    finished += 1;
    return (read === 1 ? first : second) === "fail" ? Response.json({ error: "Fixture read failed" }, { status: 503 }) : response;
  }) as typeof window.fetch;
  try {
    triggerBackgroundPoll();
    await waitFor(() => reads === 1, "The first background read did not start");
    click(".refresh-button");
    await waitFor(() => finished === 1 && document.querySelector(".refresh-button span")?.textContent === "Refresh", "The second refresh did not finish");
    releaseFirst();
    await waitFor(() => finished === 2, "The first read did not finish");
    await new Promise((resolve) => setTimeout(resolve, 100));
  } finally {
    window.fetch = originalFetch;
    releaseFirst();
  }
}
await test("a slow older dashboard request does not decide the connection banner", async () => {
  await waitFor(() => !document.querySelector(".connection-banner"), "The banner was up before the check");
  await overlappingRefreshes("fail", "pass");
  assert(!document.querySelector(".connection-banner"), "An older failed request raised the banner after a newer one succeeded");
  await overlappingRefreshes("pass", "fail");
  assert(document.querySelector(".connection-banner"), "An older successful request cleared the banner a newer failure raised");
  click(".connection-banner button");
  await waitFor(() => !document.querySelector(".connection-banner"), "Retry did not recover");
});
// A refresh's collection POST is held while a background poll reads the dashboard to the end,
// then released with `firstCollection`.
async function heldCollection(firstCollection: "fail" | "pass", secondRead: "fail" | "pass") {
  const originalFetch = window.fetch;
  let releaseFirst!: () => void;
  const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let collections = 0;
  let reads = 0;
  let readsFinished = 0;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/quotas/refresh") return new Response(null, { status: 503 });
    if (url.startsWith("/api/refresh")) {
      collections += 1;
      await firstHeld;
      return firstCollection === "fail" ? Response.json({ error: "Fixture collection failed" }, { status: 500 }) : originalFetch(input, init);
    }
    if (!url.startsWith("/api/dashboard")) return originalFetch(input, init);
    const read = ++reads;
    const response = await originalFetch(input, { ...init, headers: {} });
    readsFinished += 1;
    return read === 1 && secondRead === "fail" ? Response.json({ error: "Fixture read failed" }, { status: 503 }) : response;
  }) as typeof window.fetch;
  const label = () => document.querySelector(".refresh-button span")?.textContent;
  try {
    click(".refresh-button");
    await waitFor(() => collections === 1, "The refresh did not start collecting");
    triggerBackgroundPoll();
    await waitFor(() => readsFinished === 1, "The overlapping poll did not finish reading the dashboard");
    assert(label() !== "Refresh", "The overlapping poll finishing cleared loading while the refresh was still running");
    releaseFirst();
    await waitFor(() => label() === "Refresh", "Loading did not clear after the refresh ended");
    await new Promise((resolve) => setTimeout(resolve, 100));
  } finally {
    window.fetch = originalFetch;
    releaseFirst();
  }
}
await test("a refresh that was collecting is newer than a read sent meanwhile", async () => {
  await waitFor(() => !document.querySelector(".connection-banner"), "The banner was up before the check");
  await heldCollection("pass", "fail");
  assert(!document.querySelector(".connection-banner"), "A read sent during collection kept the banner up over the refresh's fresh data");
  await heldCollection("fail", "pass");
  assert(document.querySelector(".connection-banner"), "A failed collection was hidden by a read that finished while it ran");
  click(".connection-banner button");
  await waitFor(() => !document.querySelector(".connection-banner"), "Retry did not recover");
});
await test("manual refresh coalesces clicks, does not block on a slow quota refresh, and shows a late 204 quota commit", async () => {
  const originalFetch = window.fetch;
  let releaseQuotaPost!: () => void;
  const quotaPostHeld = new Promise<void>((resolve) => { releaseQuotaPost = resolve; });
  let releaseFullPost!: () => void;
  const fullPostHeld = new Promise<void>((resolve) => { releaseFullPost = resolve; });
  let refreshCalls = 0;
  let quotaCalls = 0;
  let quotaCommitted = false;
  let dashReadsAfterQuota = 0;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/quotas/refresh") {
      quotaCalls += 1;
      await quotaPostHeld;
      quotaCommitted = true;
      return new Response(null, { status: 204 });
    }
    if (url.startsWith("/api/refresh")) {
      refreshCalls += 1;
      await fullPostHeld;
      return new Response(null, { status: 204 });
    }
    if (url.startsWith("/api/dashboard")) {
      const response = await originalFetch(input, { ...init, headers: {} });
      const body = await response.json();
      if (quotaCommitted) {
        assert(url === "/api/dashboard?cached=1", `Expected quota-phase GET to opt into cached reads, got ${url}`);
        dashReadsAfterQuota += 1;
        return Response.json({
          ...body,
          quotas: { ...body.quotas, collectedAt: "2026-12-08T19:09:00.000Z", sourceState: "degraded", error: "Late quota commit visible" },
        });
      }
      return Response.json(body);
    }
    return originalFetch(input, init);
  }) as typeof window.fetch;
  try {
    click(".refresh-button");
    await waitFor(() => refreshCalls === 1 && quotaCalls === 1, "Refresh did not start both endpoints");
    const button = document.querySelector<HTMLButtonElement>(".refresh-button");
    assert(button?.disabled === true, "Refresh button was not disabled while collecting");
    click(".refresh-button");
    assert(refreshCalls === 1, "Second click started a duplicate refresh");
    // Full refresh finishes while POST /api/quotas/refresh is still pending; button must re-enable promptly.
    releaseFullPost();
    await waitFor(() => document.querySelector(".refresh-button span")?.textContent === "Refresh" && !button?.disabled, "Refresh button stayed disabled waiting on quota refresh");
    // Now the late 204 arrives and must trigger a dashboard GET that renders the newer quota state.
    releaseQuotaPost();
    await waitFor(() => dashReadsAfterQuota === 1 && document.body.textContent?.includes("Late quota commit visible") === true, "Late 204 quota commit did not refresh the dashboard");
  } finally {
    window.fetch = originalFetch;
    releaseFullPost();
    releaseQuotaPost();
  }
  // Restore clean healthy state for subsequent tests.
  click(".refresh-button");
  await waitFor(() => !document.body.textContent?.includes("Late quota commit visible") && document.querySelector(".refresh-button span")?.textContent === "Refresh", "Could not restore healthy state");
});
await test("an older quota-phase dashboard read finishing after full refresh does not roll back newer state", async () => {
  const originalFetch = window.fetch;
  let releaseQuotaDash!: () => void;
  const quotaDashHeld = new Promise<void>((resolve) => { releaseQuotaDash = resolve; });
  let releaseRefresh!: () => void;
  const refreshHeld = new Promise<void>((resolve) => { releaseRefresh = resolve; });
  let dashReads = 0;
  let quotaJsonDecoded = false;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/quotas/refresh") return new Response(null, { status: 204 });
    if (url.startsWith("/api/refresh")) {
      await refreshHeld;
      return new Response(null, { status: 204 });
    }
    if (url.startsWith("/api/dashboard")) {
      const read = ++dashReads;
      const response = await originalFetch(input, { ...init, headers: {} });
      const body = await response.json();
      if (read === 1) {
        await quotaDashHeld;
        const staleResponse = Response.json({
          ...body,
          quotas: { ...body.quotas, sourceState: "degraded", error: "Delayed stale quota read" },
        });
        const originalJson = staleResponse.json.bind(staleResponse);
        staleResponse.json = async () => {
          const decoded = await originalJson();
          quotaJsonDecoded = true;
          return decoded;
        };
        return staleResponse;
      }
      return Response.json({
        ...body,
        refresh: { inProgress: false, stale: true, lastError: "Full refresh newer marker" },
      });
    }
    return originalFetch(input, init);
  }) as typeof window.fetch;
  try {
    click(".refresh-button");
    await waitFor(() => dashReads === 1, "Quota-phase dashboard read did not start");
    // Let full refresh finish and wait deterministically for its visible marker to render before releasing read #1.
    releaseRefresh();
    await waitFor(() => document.querySelector(".stale-banner")?.textContent?.includes("Full refresh newer marker") === true, "Full refresh marker did not render");
    releaseQuotaDash();
    await waitFor(() => quotaJsonDecoded, "Delayed quota-phase read did not decode");
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    assert(document.querySelector(".stale-banner")?.textContent?.includes("Full refresh newer marker") === true, "Delayed quota-phase read overwrote newer full refresh state");
    assert(!document.body.textContent?.includes("Delayed stale quota read"), "Delayed quota-phase read rolled back quotas");
  } finally {
    window.fetch = originalFetch;
    releaseRefresh();
    releaseQuotaDash();
  }
  click(".refresh-button");
  await waitFor(() => !document.querySelector(".stale-banner") && document.querySelector(".refresh-button span")?.textContent === "Refresh", "Could not clear marker state");
});
await test("a late quota commit updates quotas without clearing a failed full refresh banner", async () => {
  click('aside nav button[aria-label="Overview"]');
  await waitFor(() => document.querySelector("main .content")?.textContent?.includes("Daily activity") === true, "Overview did not load");
  const originalFetch = window.fetch;
  let releaseQuotaPost!: () => void;
  const quotaPostHeld = new Promise<void>((resolve) => { releaseQuotaPost = resolve; });
  let quotaReads = 0;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/refresh")) return Response.json({ error: "Analytics failed" }, { status: 503 });
    if (url === "/api/quotas/refresh") {
      await quotaPostHeld;
      return new Response(null, { status: 204 });
    }
    if (url.startsWith("/api/dashboard")) {
      quotaReads += 1;
      const response = await originalFetch(input, { ...init, headers: {} });
      const body = await response.json();
      return Response.json({
        ...body,
        quotas: antigravityQuotaFixture(),
      });
    }
    return originalFetch(input, init);
  }) as typeof window.fetch;
  try {
    click(".refresh-button");
    await waitFor(() => document.querySelector(".connection-banner")?.textContent?.includes("Server returned 503") === true, "Failed full refresh did not raise connection banner");
    releaseQuotaPost();
    await waitFor(() => quotaReads === 1 && Boolean(document.querySelector(".quota-glance__provider.antigravity")), "Late quota commit did not update quotas");
    assert(document.querySelector(".connection-banner")?.textContent?.includes("Server returned 503") === true, "Late quota commit cleared failed full refresh banner");
  } finally {
    window.fetch = originalFetch;
    releaseQuotaPost();
  }
  click(".connection-banner button");
  await waitFor(() => !document.querySelector(".connection-banner") && !document.querySelector(".quota-glance__provider.antigravity"), "Retry did not recover");
});
await test("saving a path rule during an active manual refresh queues a follow-up refresh", async () => {
  const originalFetch = window.fetch;
  let releaseFirstRefresh!: () => void;
  const firstRefreshHeld = new Promise<void>((resolve) => { releaseFirstRefresh = resolve; });
  let refreshCalls = 0;
  let quotaCalls = 0;
  const refreshUrls: string[] = [];
  let ruleSaved = false;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/quotas/refresh") {
      quotaCalls += 1;
      return new Response(null, { status: 503 });
    }
    if (url.startsWith("/api/refresh")) {
      refreshCalls += 1;
      refreshUrls.push(url);
      if (refreshCalls === 1) await firstRefreshHeld;
      return new Response(null, { status: 204 });
    }
    if (url === "/api/rules" && init?.method === "POST") {
      ruleSaved = true;
      return originalFetch(input, init);
    }
    return originalFetch(input, init);
  }) as typeof window.fetch;
  try {
    click('aside nav button[aria-label="Projects"]');
    await waitFor(() => Boolean(document.querySelector('button[aria-label="Manage path rules"], .path-rules-button')) || document.body.textContent?.includes("Path rules") === true, "Projects view did not load");
    const openRules = [...document.querySelectorAll<HTMLButtonElement>("button")].find((btn) => /path rules/i.test(btn.textContent ?? ""));
    assert(openRules, "Path rules button not found");
    click(".refresh-button");
    await waitFor(() => refreshCalls === 1, "Initial refresh did not start");
    openRules.click();
    await waitFor(() => Boolean(document.querySelector(".modal-backdrop input")), "Rules modal did not open");
    const inputs = [...document.querySelectorAll<HTMLInputElement>(".modal-backdrop input")];
    assert(inputs.length >= 2, "Rules modal inputs not found");
    const proto = HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(inputs[0]!, "**/mid-refresh-rule");
    inputs[0]!.dispatchEvent(new Event("input", { bubbles: true }));
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(inputs[1]!, "mid-refresh-tag");
    inputs[1]!.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const addBtn = [...document.querySelectorAll<HTMLButtonElement>(".modal-backdrop button")].find((btn) => /add rule/i.test(btn.textContent ?? ""));
    assert(addBtn, "Add rule button not found");
    addBtn.click();
    await waitFor(() => ruleSaved, "Rule POST did not complete");
    releaseFirstRefresh();
    await waitFor(() => refreshCalls === 2 && document.querySelector(".refresh-button span")?.textContent === "Refresh", "Queued follow-up refresh did not run after saving rule mid-refresh");
    assert(refreshUrls[0] === "/api/refresh?skipQuotas=1", `Expected initial warm refresh to use skipQuotas=1, got ${refreshUrls[0]}`);
    assert(refreshUrls[1] === "/api/refresh?forceQuotas=0", `Expected queued mutation refresh to keep quotas polite (?forceQuotas=0), got ${refreshUrls[1]}`);
    assert(quotaCalls === 1, `Expected mutation save not to trigger an extra /api/quotas/refresh, got ${quotaCalls}`);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor(() => !document.querySelector(".modal-backdrop"), "Rules modal did not close");
  } finally {
    window.fetch = originalFetch;
    releaseFirstRefresh();
  }
});
await test("annotations survive save, remount, and keyboard dismissal", async () => {
  click('aside nav button[aria-label="Sessions"]');
  await waitFor(() => Boolean(document.querySelector('[aria-label="Edit annotation"]')), "Fixture session did not appear");
  const originalFetch = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input === "/api/sessions/fixture-session/detail") {
      return Response.json({ available: true, prompts: [], outputs: [], tools: [], files: [], additions: 0, deletions: 0, eventsRead: 0 });
    }
    return originalFetch(input, init);
  }) as typeof window.fetch;
  try {
    // Rating first, then saving a note: the row must show the note, not the annotation the
    // rating returned.
    click('[aria-label="Open session details"]');
    await waitFor(() => Boolean(document.querySelector('[title="Rate this session good"]')), "Verdict controls did not appear");
    click('[title="Rate this session good"]');
    await waitFor(() => Boolean(document.querySelector(".session-verdict-badge.is-good")), "Verdict did not save");
    click('[aria-label="Edit annotation"]');
    await waitFor(() => Boolean(document.querySelector('[aria-labelledby="annotation-modal-title"]')), "Annotation dialog did not load");
    enter('[aria-labelledby="annotation-modal-title"] input', "browser-fixture");
    enter('[aria-labelledby="annotation-modal-title"] textarea', "Saved browser fixture note\nSecond line of the note");
    await new Promise((resolve) => setTimeout(resolve, 0));
    click('[aria-labelledby="annotation-modal-title"] .primary-button');
    await waitFor(() => !document.querySelector('[aria-labelledby="annotation-modal-title"]'), "Annotation did not save");
    const label = () => document.querySelector(".session-row .session-col--model small")?.textContent;
    await waitFor(() => label() === "Saved browser fixture note", "The row did not show the note saved after the verdict");
    assert(document.querySelector(".session-verdict-badge.is-good"), "Saving the note cleared the verdict");
    const search = 'input[placeholder="Search sessions…"]';
    for (const query of ["no such session", "line OF THE note", "no such session", "browser-fixture", "no such session", "FIXTURE-SESSION"]) {
      enter(search, query);
      await waitFor(
        () => Boolean(document.querySelector(".session-row")) === (query !== "no such session"),
        `Unexpected search result for "${query}"`,
      );
    }
    enter(search, "");
  } finally {
    window.fetch = originalFetch;
  }
  root.unmount();
  root = createRoot(rootElement);
  root.render(<App />);
  await waitFor(() => Boolean(document.querySelector('[aria-label="Edit annotation"]')), "Sessions did not reload");
  click('[aria-label="Edit annotation"]');
  await waitFor(() => Boolean(document.querySelector('[aria-labelledby="annotation-modal-title"] textarea')), "Saved annotation did not reopen");
  assert(document.querySelector<HTMLTextAreaElement>('[aria-labelledby="annotation-modal-title"] textarea')?.value === "Saved browser fixture note\nSecond line of the note", "Note was not retained");
  assert(document.querySelector<HTMLInputElement>('[aria-labelledby="annotation-modal-title"] input')?.value === "browser-fixture", "Tags were not retained");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await waitFor(() => !document.querySelector('[aria-labelledby="annotation-modal-title"]'), "Escape did not dismiss the saved dialog");
});
// Starts from a freshly mounted app, so the check does not depend on the state an earlier one
// leaves behind.
async function freshSessions() {
  root.unmount();
  root = createRoot(rootElement);
  root.render(<App />);
  await waitFor(() => Boolean(document.querySelector('aside nav button[aria-label="Sessions"]')), "App did not reload");
  click('aside nav button[aria-label="Sessions"]');
  await waitFor(() => Boolean(document.querySelector('[aria-label="Edit annotation"]')), "Fixture session did not appear");
}
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
await test("a late save acknowledgment does not replace a newer note", async () => {
  await freshSessions();
  const originalFetch = window.fetch;
  const originalConfirm = window.confirm;
  window.confirm = () => true;
  let releaseFirst!: () => void;
  const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let saves = 0;
  // The first save is stored at once, but its response reaches the browser only after the second.
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input !== "/api/sessions/fixture-session/annotations" || init?.method !== "PUT") return originalFetch(input, init);
    saves += 1;
    const response = await originalFetch(input, init);
    if (saves === 1) await firstHeld;
    return response;
  }) as typeof window.fetch;
  const modal = '[aria-labelledby="annotation-modal-title"]';
  const label = () => document.querySelector(".session-row .session-col--model small")?.textContent;
  const saveNote = async (note: string) => {
    click('[aria-label="Edit annotation"]');
    await waitFor(() => Boolean(document.querySelector(`${modal} textarea`)), "Annotation dialog did not open");
    enter(`${modal} textarea`, note);
    await settle(0);
    click(`${modal} .primary-button`);
  };
  try {
    await saveNote("First late note");
    await waitFor(() => saves === 1, "The first save was not sent");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor(() => !document.querySelector(modal), "The dialog did not close during the first save");
    await saveNote("Second newer note");
    await waitFor(() => !document.querySelector(modal), "The second save did not finish");
    await waitFor(() => label() === "Second newer note", "The row did not show the second note");
    await settle(500);
    releaseFirst();
    await settle(1_000);
    assert(label() === "Second newer note", `The late first acknowledgment replaced the newer note (row shows "${label()}")`);
    // A refresh must not bring the older note back either.
    click(".refresh-button");
    await settle(1_000);
    assert(label() === "Second newer note", `A refresh brought back the older note (row shows "${label()}")`);
    enter('input[placeholder="Search sessions…"]', "second newer");
    await waitFor(() => Boolean(document.querySelector(".session-row")), "Search did not find the newer note");
    enter('input[placeholder="Search sessions…"]', "");
  } finally {
    window.fetch = originalFetch;
    window.confirm = originalConfirm;
    releaseFirst();
  }
});
root.unmount();

await test("Overview and Explorer show quota events for an explicit day without local usage", async () => {
  const originalFetch = window.fetch;
  const originalUrl = location.href;
  const data = dashboardFixture();
  data.daily = [];
  data.sessions = [];
  data.quotas = antigravityQuotaFixture();
  data.quotas.history = antigravityQuotaHistory(Date.parse("2026-07-11T18:00:00Z"));
  window.fetch = (async (input, init) => String(input).startsWith("/api/dashboard")
    ? Response.json(data) : originalFetch(input, init)) as typeof window.fetch;
  history.replaceState(null, "", "?range=custom&from=2026-07-10&to=2026-07-10");
  const appRoot = createRoot(rootElement);
  const event = '[data-event="13:antigravity:quota"]';
  try {
    appRoot.render(<App />);
    await waitFor(() => !!document.querySelector(event), "Overview lost the quota-only hour");
    click('aside nav button[aria-label="Explorer"]');
    await waitFor(() => !!document.querySelector(".explorer-main " + event), "Explorer lost the quota-only hour");
    assert(document.querySelectorAll(".explorer-main g[data-window]").length === 2, "Missing hourly headroom");
  } finally {
    appRoot.unmount();
    history.replaceState(null, "", originalUrl);
    window.fetch = originalFetch;
  }
});

for (const aggregateDay of ["2026-07-09", "2026-07-10"]) {
  for (const view of ["overview", "explorer"]) {
    await test(`${view} pins July 10 session activity with the daily aggregate on ${aggregateDay}`, async () => {
      const originalFetch = window.fetch;
      const originalUrl = location.href;
      const data = dashboardFixture();
      data.daily[0]!.period = aggregateDay;
      data.sessions = [{ ...data.sessions[0]!, metadata: { lastActivity: "2026-07-10T14:00:00Z" } }];
      window.fetch = (async (input, init) => String(input).startsWith("/api/dashboard")
        ? Response.json(data) : originalFetch(input, init)) as typeof window.fetch;
      history.replaceState(null, "", `?view=${view}&range=custom&from=2026-07-10&to=2026-07-10`);
      const appRoot = createRoot(rootElement);
      try {
        appRoot.render(<App />);
        await waitFor(() => [...document.querySelectorAll("h2")].some(h => h.textContent === "Hourly activity"),
          "Missing hourly chart");
        const hour = document.querySelector<HTMLSelectElement>('select[aria-label="Activity hour"]');
        assert(hour, "Missing hourly activity for the selected session");
        hour.value = "14";
        hour.dispatchEvent(new Event("change", { bubbles: true }));
        await waitFor(() => !!document.querySelector(".activity-pin"), "Hour did not pin");
        assert(hour.value === "14" && document.querySelector(".activity-reading b")?.textContent === "150",
          "Expected 150 tokens at 14:00 UTC");
      } finally {
        appRoot.unmount();
        history.replaceState(null, "", originalUrl);
        window.fetch = originalFetch;
      }
    });
  }
}

await test("Overview and Explorer classify project tokens without a matching daily rollup", async () => {
  const originalFetch = window.fetch;
  const originalUrl = location.href;
  const data = dashboardFixture();
  data.timeZone = "UTC";
  data.daily[0]!.period = "2026-07-09";
  const session = data.sessions[0]!;
  session.metadata = { lastActivity: "2026-07-10T14:00:00Z" };
  data.sessions = [session, { ...session, sessionId: "invalid", metadata: { lastActivity: "invalid" } }];
  data.projectActivity = [{
    date: "2026-07-10", provider: "codex", projectId: session.cwd!, projectName: "project",
    tokens: 150, cost: 0.001, sessions: 1, models: [{ model: "gpt-fixture", tokens: 150, cost: 0.001 }],
  }];
  window.fetch = (async (input, init) => String(input).startsWith("/api/dashboard")
    ? Response.json(data) : originalFetch(input, init)) as typeof window.fetch;
  history.replaceState(null, "", "?view=overview&range=custom&from=2026-07-09&to=2026-07-10");
  const appRoot = createRoot(rootElement);
  try {
    appRoot.render(<App />);
    await waitFor(() => !!document.querySelector(".activity-project-row button"), "Missing Overview project");
    assert([...document.querySelectorAll(".recent-session__activity")].some(cell => cell.textContent === "—"),
      "Invalid session timestamp should use the missing-time fallback");
    for (const view of ["Overview", "Explorer"]) {
      if (view === "Explorer") {
        click('aside nav button[aria-label="Explorer"]');
        await waitFor(() => !!document.querySelector(".explorer-main .activity-project-row button"), "Missing Explorer project");
      }
      click(".activity-project-row button");
      await waitFor(() => !!document.querySelector(".activity-project-type"), "Missing project breakdown");
      const rows = [...document.querySelectorAll(".activity-project-type")];
      const value = (type: string) => rows.find(row => row.querySelector("th")?.textContent?.startsWith(type))
        ?.querySelector("td")?.textContent;
      assert(value("Input") === "100" && value("Output") === "50" && !value("Unclassified"),
        `${view} lost input/output attribution`);
    }
  } finally {
    appRoot.unmount();
    history.replaceState(null, "", originalUrl);
    window.fetch = originalFetch;
  }
});

await test("All time follows selected quota dates and restores a temporarily excluded headroom choice", async () => {
  const originalFetch = window.fetch;
  const originalUrl = location.href;
  const data = dashboardFixture();
  const now = Date.parse("2026-07-11T18:00:00Z");
  data.timeZone = "UTC";
  data.daily = [{ ...data.daily[0]!, period: "2020-01-01" }, antigravityDailyRows(now)[1]!];
  data.quotas = antigravityQuotaFixture();
  const quota = antigravityQuotaHistory(now);
  quota.series!.push(...quota.series!.map(point => ({ ...point, provider: "codex" as const })));
  data.quotas.history = quota;
  window.fetch = (async (input, init) => String(input).startsWith("/api/dashboard")
    ? Response.json(data) : originalFetch(input, init)) as typeof window.fetch;
  localStorage.setItem(activityDisplayStorageKey, JSON.stringify({ headroom: "codex" }));
  history.replaceState(null, "", "?range=all&agent=agent:antigravity");
  const appRoot = createRoot(rootElement);
  const selected = () => document.querySelector('.activity-tools button[aria-pressed="true"]')?.textContent;
  try {
    appRoot.render(<App />);
    for (const view of ["Overview", "Explorer"]) {
      if (view === "Explorer") click('aside nav button[aria-label="Explorer"]');
      const toolbar = view === "Explorer" ? ".explorer-main .activity-toolbar" : ".activity-toolbar";
      await waitFor(() => !!document.querySelector(toolbar), "Missing " + view + " chart");
      const dates = document.querySelector(toolbar + " span")!.textContent!;
      assert(document.querySelector<HTMLButtonElement>(".time-range-custom")!.title.includes(dates),
        view + " All time label disagrees with chart dates");
      click(".time-range-custom");
      await waitFor(() => !!document.querySelector(".date-range-fields input"), "Missing calendar");
      const bounds = [...document.querySelectorAll<HTMLInputElement>(".date-range-fields input")].map(input => input.value);
      assert(bounds.join() === "2026-07-08,2026-07-11", view + " calendar missed scoped quota dates");
      click(".time-range-custom");
      await waitFor(() => !document.querySelector(".date-range-popover"), "Calendar stayed open");
      assert(selected() === "All agents" && document.querySelectorAll('g[data-window][data-provider="antigravity"]').length === 2,
        "An excluded preference hid the selected agent's readings");
    }
    click(".agent-filter__button");
    await waitFor(() => !!document.querySelector(".agent-filter__menu-head button"), "Missing Agent filter");
    click(".agent-filter__menu-head button");
    await waitFor(() => selected() === "Codex" && !!document.querySelector('g[data-window][data-provider="codex"]'),
      "Clearing the filter did not restore the saved headroom choice");
  } finally {
    appRoot.unmount();
    localStorage.removeItem(activityDisplayStorageKey);
    history.replaceState(null, "", originalUrl);
    window.fetch = originalFetch;
  }
});

await test("date changes keep global agents and the chosen headroom through missing readings and hourly activity", async () => {
  localStorage.removeItem(activityDisplayStorageKey);
  const originalFetch = window.fetch;
  const originalUrl = location.href;
  const data = dashboardFixture();
  const now = Date.parse(data.collectedAt);
  const codex = data.daily[0]!;
  data.daily = antigravityDailyRows(now).map((day) => ({
    ...day, agents: [...day.agents!, { ...codex, period: day.period }],
  }));
  const quota = antigravityQuotaHistory(now);
  // The latest day has usage for both agents but only Antigravity has readings.
  quota.series!.push(...quota.series!.slice(0, -2).map((point) => ({ ...point, provider: "codex" as const })));
  data.quotas.history = quota;
  window.fetch = (async (input, init) => String(input).startsWith("/api/dashboard")
    ? Response.json(data) : originalFetch(input, init)) as typeof window.fetch;
  window.history.replaceState(null, "", "?view=overview&agent=agent:codex&agent=agent:antigravity");
  const appRoot = createRoot(rootElement);
  const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(".activity-graph button, [aria-label='Rolling periods'] button")]
    .find((node) => node.textContent === label);
  const active = (label: string) => button(label)?.getAttribute("aria-pressed") === "true";
  const changeRange = async (preset: string) => {
    click(".time-range-custom");
    await waitFor(() => !!button(preset), "Missing date preset");
    button(preset)!.click();
    await waitFor(() => !document.querySelector(".date-range-popover") &&
      new URLSearchParams(location.search).get("range") === preset.slice(0, -1), "Range did not apply");
    assert(new URLSearchParams(location.search).getAll("agent").join() === "agent:codex,agent:antigravity", "Date change replaced Agent filters");
  };
  try {
    appRoot.render(<App />);
    await waitFor(() => !!button("Codex"), "Missing second headroom provider");
    assert(active("All agents"), "Headroom should default to all agents regardless of usage rank");
    assert(!!document.querySelector('.activity-plot [data-window][data-provider="codex"]') &&
      !!document.querySelector('.activity-plot [data-window][data-provider="antigravity"]'),
      "Default headroom did not show both providers");
    button("Codex")!.click();
    button("Overlay")!.click();
    button("Cost")!.click();
    await waitFor(() => active("Codex") && active("Overlay") && active("Cost"), "Could not set chart preferences");
    await changeRange("3d");
    assert(active("Codex") && active("Cost") && active("Overlay"), "A rolling period reset chart controls");
    const clickMarker = (part: string) => {
      const target = document.querySelector(`.activity-plot [data-event] ${part}`);
      assert(target, `Missing quota marker ${part}`);
      target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    };
    clickMarker("text");
    await waitFor(() => !!document.querySelector(".activity-pin"), "Quota number did not pin its day");
    const day = document.querySelector<HTMLSelectElement>('select[aria-label="Activity day"]')!;
    assert(day.value === data.daily[2].period && active("Codex"), "Quota number changed the day or headroom filter");
    assert(document.querySelector(".activity-events button")?.getAttribute("aria-pressed") === "true", "Quota number did not highlight its event card");
    assert(document.querySelector(".activity-events button")?.textContent?.includes("Antigravity 5h quota reached (Google AI Pro)") === true, "Quota event card did not include the then-active tier");
    assert(document.querySelector(".activity-event-note")?.textContent?.includes("Antigravity 5h quota reached (Google AI Pro)") === true, "Selected quota event note did not include the then-active tier");
    clickMarker("path");
    await waitFor(() => !document.querySelector(".activity-pin"), "Quota guide did not toggle the same day off");
    assert(!document.querySelector('.activity-events [aria-pressed="true"]'), "Unpinning left a card highlighted");
    assert(active("Codex"), "Unpinning a quota day changed the headroom filter");
    click(".activity-events button");
    await waitFor(() => active("Antigravity"), "The event did not highlight its provider");
    await changeRange("1d");
    await waitFor(() => Boolean(document.querySelector('select[aria-label="Activity hour"]')), "Latest day was not hourly");
    assert(active("Codex") && Boolean(document.querySelector(".activity-tools [role=status]")), "Missing headroom silently switched agents");
    const hourPicker = document.querySelector<HTMLSelectElement>('select[aria-label="Activity hour"]')!;
    hourPicker.value = String(new Date(data.collectedAt).getUTCHours());
    hourPicker.dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor(() => !!document.querySelector(".activity-pin"), "Picking an hour did not pin the chart");
    assert(document.querySelector(".activity-detail > .activity-token-types dd")?.firstChild?.textContent === (4100).toLocaleString(), "Hourly input was not scoped to sessions");
    click(".activity-project-row button");
    await waitFor(() => document.querySelectorAll(".activity-project-type").length === 4, "Missing hourly project breakdown");
    assert(document.querySelector(".activity-project-type td")?.textContent === (4000).toLocaleString(), "Wrong project input");
    click(".cache-control-slot--bar input");
    await waitFor(() => document.querySelectorAll(".activity-detail > .activity-token-types dd").length === 2, "Cache toggle did not hide cache counts");
    assert(document.querySelectorAll(".activity-project-type").length === 2, "Project row still showed cache");
    assert(document.querySelector(".activity-total strong")?.textContent === (5050).toLocaleString() + " tokens", "Hourly total included hidden cache");
    click(".cache-control-slot--bar input");
    await waitFor(() => document.querySelectorAll(".activity-detail > .activity-token-types dd").length === 4, "Cache toggle did not restore cache counts");
    assert(!document.querySelector(".activity-plot [data-window]"), "Wrong provider's readings replaced missing ones");
    await changeRange("7d");
    assert(active("Codex") && !!document.querySelector('.activity-plot [data-window][data-provider="codex"]'), "Headroom did not return");
    click(".time-range-custom");
    await waitFor(() => !!document.querySelector(".date-range-fields input"), "Missing date fields");
    enter(".date-range-fields input", "2020-01-01");
    enter(".date-range-fields label:last-child input", "2020-01-01");
    click(".date-range-actions .primary-button");
    await waitFor(() => !document.querySelector(".activity-graph") && location.search.includes("range=custom"), "Empty period did not clear data");
    await changeRange("3d");
    assert(active("Codex") && active("Overlay") && active("Cost"), "Empty period discarded chart settings");
    click(".activity-events button");
    await waitFor(() => active("Antigravity"), "The quota event did not focus its provider");
    const focusedPlot = document.querySelector(".activity-plot")!;
    appRoot.render(<App key="reopened-with-choice" />);
    await waitFor(() => !focusedPlot.isConnected && active("Codex"),
      "A temporary quota event replaced the saved headroom choice on reopen");
    button("All agents")!.click();
    await changeRange("14d");
    assert(active("All agents"), "Combined headroom was reset");
    const oldPlot = document.querySelector(".activity-plot")!;
    appRoot.render(<App key="reopened" />);
    await waitFor(() => !oldPlot.isConnected && active("Overlay") && active("Cost") && active("All agents"),
      "Reopening the app lost the chart style, measure or combined headroom");
    assert(!document.querySelector(".activity-pin"), "A previous date was pinned on reopen");
  } finally {
    appRoot.unmount();
    localStorage.removeItem(activityDisplayStorageKey);
    window.history.replaceState(null, "", originalUrl);
    window.fetch = originalFetch;
  }
});

await test("compact session sorting returns to page one for field and direction changes", async () => {
  const data = dashboardFixture();
  const sessions = Array.from({ length: 45 }, (_, index) => ({
    ...data.sessions[0],
    sessionId: `sort-fixture-${index}`,
    totalCost: index + 1,
    metadata: { lastActivity: new Date(Date.now() - index * 60_000).toISOString() },
  }));
  const fixtureRoot = createRoot(rootElement);
  try {
    fixtureRoot.render(<Sessions
      sessions={sessions}
      rateCard={data.rateCard}
      unpricedModels={[]}
      showCache={true}
      onEdit={() => {}}
      collectedAt={data.collectedAt}
    />);
    const page = () => document.querySelector<HTMLInputElement>(".session-pager .page-jump__input")?.value;
    await waitFor(() => page() === "1", "Session pager did not render");
    for (const [sort, highestOrLowest] of [["cost:desc", "$45.00"], ["cost:asc", "$1.00"]]) {
      click('[aria-label="Next session page"]');
      await waitFor(() => page() === "2", "Session pager did not advance");
      const select = document.querySelector<HTMLSelectElement>(".compact-sort select");
      assert(select, "Compact sort missing");
      select.value = sort;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await waitFor(() => page() === "1", "Changing compact sort did not return to page one");
      assert(document.querySelector(".session-row .session-col--cost b")?.textContent === highestOrLowest,
        "Sorting did not show the first session in the new order");
    }
  } finally { fixtureRoot.unmount(); }
});

await test("rows per page lands on the page holding the current first row, is saved, and is restored", async () => {
  const data = dashboardFixture();
  // Newest first, so row N is the session costing $N.00.
  const sessions = Array.from({ length: 60 }, (_, index) => ({
    ...data.sessions[0],
    sessionId: `page-size-fixture-${index}`,
    totalCost: index + 1,
    metadata: { lastActivity: new Date(Date.now() - index * 60_000).toISOString() },
  }));
  const mount = () => {
    const fixtureRoot = createRoot(rootElement);
    fixtureRoot.render(<Sessions
      sessions={sessions}
      rateCard={data.rateCard}
      unpricedModels={[]}
      showCache={true}
      onEdit={() => {}}
      collectedAt={data.collectedAt}
    />);
    return fixtureRoot;
  };
  const page = () => document.querySelector<HTMLInputElement>(".session-pager .page-jump__input")?.value;
  const sizeSelect = () => document.querySelector<HTMLSelectElement>(".session-page-size select");
  const rows = () => [...document.querySelectorAll(".session-row")];
  const firstCost = () => document.querySelector(".session-row .session-col--cost b")?.textContent;
  localStorage.removeItem("usage-observatory:session-page-size");
  let fixtureRoot = mount();
  try {
    await waitFor(() => page() === "1" && rows().length === 15, "Sessions did not render 15 rows by default");
    // The select sits beside the footer pager, so it matches that pager's arrow buttons.
    const sizeHeight = document.querySelector(".session-page-size")!.getBoundingClientRect().height;
    const arrowHeight = document.querySelector(".session-footer-pagination div > button")!.getBoundingClientRect().height;
    assert(sizeHeight === arrowHeight, `Rows per page is ${sizeHeight}px tall beside ${arrowHeight}px pager buttons`);
    const jump = ".session-pager .page-jump__input";
    enter(jump, "3");
    document.querySelector(jump)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await waitFor(() => page() === "3" && firstCost() === "$31.00", "Page 3 did not start at row 31");
    const select = sizeSelect();
    assert(select, "Rows per page select missing");
    select.value = "25";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    // Row 31 sits on page 2 at 25 rows (rows 26–50).
    await waitFor(() => page() === "2" && rows().length === 25 && firstCost() === "$26.00",
      `25 rows per page did not land on rows 26–50 (page ${page()}, ${rows().length} rows, first ${firstCost()})`);
    assert(localStorage.getItem("usage-observatory:session-page-size") === "25", "The chosen page size was not saved");
    fixtureRoot.unmount();
    fixtureRoot = mount();
    await waitFor(() => sizeSelect()?.value === "25" && page() === "1" && rows().length === 25,
      "The chosen page size was not restored on the next mount");
  } finally {
    fixtureRoot.unmount();
    // Later checks count rows on the default page size.
    localStorage.removeItem("usage-observatory:session-page-size");
  }
});

await test("jumping to a later session page loads its border reading and shows quota dividers", async () => {
  const data = dashboardFixture();
  const firstAt = Date.parse(data.collectedAt);
  const sessions = Array.from({ length: 31 }, (_, index) => ({
    ...data.sessions[0],
    sessionId: `quota-fixture-${index}`,
    metadata: { lastActivity: new Date(firstAt - index * 60_000).toISOString() },
  }));
  const reachedAt = firstAt - 29.5 * 60_000;
  const history = data.quotas.history!;
  history.available = true;
  history.windows.push({
    provider: "codex",
    window: "fiveHour",
    reachedCount: 1,
    lastReachedAt: reachedAt,
    reachedAt: [reachedAt],
    reaches: [{ reachedAt, plan: { id: "prolite", label: "prolite", source: "provider", effectiveFrom: null } }],
  });
  const requests: string[][] = [];
  const originalFetch = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input !== "/api/session-quota-contexts") return originalFetch(input, init);
    const { sessionIds } = JSON.parse(String(init?.body)) as { sessionIds: string[] };
    requests.push(sessionIds);
    const items = Object.fromEntries(sessionIds.filter((id) => id === "quota-fixture-29" || id === "quota-fixture-30").map((id) => [
      id, {
        provider: "codex",
        coverage: { observationCadenceMs: null },
        resources: [{ id: "fiveHour", kind: "window", endUsedPercent: 10, endCycleId: `reset:${id.endsWith("29") ? firstAt : reachedAt}` }],
      },
    ]));
    return Response.json({ items });
  }) as typeof window.fetch;
  const fixtureRoot = createRoot(rootElement);
  try {
    fixtureRoot.render(<Sessions
      sessions={sessions}
      rateCard={data.rateCard}
      unpricedModels={[]}
      showCache={true}
      onEdit={() => {}}
      quotaHistory={history}
      collectedAt={data.collectedAt}
    />);
    await waitFor(() => requests.length > 0, "The first page did not request its quota readings");
    assert(requests[0].length === 15, "The first page requested extra quota readings");
    const jump = ".session-pager .page-jump__input";
    enter(jump, "3");
    document.querySelector(jump)!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await waitFor(() => requests.length === 2, "The last page did not request its quota readings");
    assert(requests[1].join(",") === "quota-fixture-29,quota-fixture-30", "The last page did not ask for its unloaded neighbour and its only row");
    const boundary = () => document.querySelector(".session-reset-divider:not(.session-reset-divider--event)");
    await waitFor(() => Boolean(boundary()), "The reset boundary did not appear after the neighbour loaded");
    assert(boundary()?.previousElementSibling?.textContent?.includes("5-hour quota exhausted"), "The cross-page exhaustion event did not appear above the first row");
    assert(boundary()?.previousElementSibling?.querySelector(".session-reset-divider__plan")?.textContent === "Pro Lite", "The exhaustion divider did not show the then-active tier");
    click('[aria-label="Previous session page"]');
    await waitFor(() => requests.length === 3, "The middle page did not request its quota readings");
    assert(!requests[2].includes("quota-fixture-29") && !requests[2].includes("quota-fixture-14"), "The middle page refetched cached readings");
    assert(!document.querySelector(".session-reset-divider"), "The last page's dividers also appeared on the middle page");
  } finally {
    fixtureRoot.unmount();
    window.fetch = originalFetch;
  }
});

/** A synthetic Antigravity detail as the on-demand reader returns it. */
function antigravityDetailResponse() {
  return {
    available: true,
    prompts: [{ text: "Add a retry to the fixture loader", timestamp: "2026-11-21T20:00:00.000Z" }],
    outputs: [{ text: "Added the retry and a test for it.", timestamp: "2026-11-21T20:01:00.000Z", truncated: false }],
    tools: [{ name: "read_file", count: 3 }, { name: "edit_file", count: 1 }, { name: "write_file", count: 1 }],
    files: [
      { path: "/fixture/gemini-project/src/loader.ts", status: "modified", additions: 4, deletions: 1 },
      { path: "/fixture/gemini-project/src/loader.test.ts", status: "added", additions: 12, deletions: 0 },
    ],
    additions: 16, deletions: 1, eventsRead: 3,
  };
}

await test("an Antigravity session is filterable, priced by ccusage, and opens its prompts, replies, tools, and files", async () => {
  const originalFetch = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    input === "/api/sessions/antigravity-fixture-conversation/detail" ? Response.json(antigravityDetailResponse()) : originalFetch(input, init)) as typeof window.fetch;
  const appRoot = createRoot(rootElement);
  try {
    appRoot.render(<App />);
    await waitFor(() => Boolean(document.querySelector('aside nav button[aria-label="Sessions"]')), "App did not load");
    click('aside nav button[aria-label="Sessions"]');
    const row = () => [...document.querySelectorAll<HTMLElement>(".session-row")].find((item) => item.textContent?.includes("gemini-4-neon"));
    await waitFor(() => Boolean(row()), "The Antigravity session did not appear");
    const cost = row()!.querySelector(".session-col--cost")?.textContent ?? "";
    assert(cost.includes("$0.03") && !cost.includes("no price"), `The Antigravity session did not show its ccusage cost: "${cost}"`);
    click(".agent-filter__button");
    await waitFor(() => Boolean(document.querySelector(".agent-filter__menu")), "The Agent filter did not open");
    const groups = [...document.querySelectorAll<HTMLElement>(".agent-filter__group")];
    const groupLabels = (group: HTMLElement | undefined) => [...(group?.querySelectorAll("label span") ?? [])].map((node) => node.textContent);
    const antigravityGroup = groups.find((group) => group.querySelector(".agent-filter__parent")?.textContent?.includes("antigravity"));
    const googleGroup = groups.find((group) => group.querySelector(".overline")?.textContent === "Google");
    assert(groupLabels(antigravityGroup).includes("gemini-4-neon"), `The Agent filter did not list Neon under Antigravity: ${groupLabels(antigravityGroup).join(", ")}`);
    // Warp's Gemini is Google's, never Antigravity's.
    assert(!groupLabels(antigravityGroup).includes("gemini-3-flash"), "Warp's Gemini was listed under Antigravity");
    assert(groupLabels(googleGroup).includes("gemini-3-flash"), `Warp's Gemini was not listed under Google: ${groups.map((group) => group.textContent).join(" | ")}`);
    googleGroup!.querySelector<HTMLInputElement>("input")!.click();
    await waitFor(() => [...document.querySelectorAll(".session-row")].length === 1, "Selecting Google's Gemini did not narrow to the Warp session");
    assert(!row(), "Selecting Google's Gemini kept the Antigravity session");
    assert(Boolean(document.querySelector(".agent-filter__provider-marks i[style*='--color-provider-google']")), "The filter summary did not use the Google colour");
    click(".agent-filter__menu-head button");
    await waitFor(() => Boolean(row()), "Clearing the filter did not bring the Antigravity session back");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    row()!.querySelector<HTMLElement>('[aria-label="Open session details"]')!.click();
    const detail = () => document.querySelector<HTMLElement>(".session-detail--antigravity");
    await waitFor(() => detail()?.textContent?.includes("Add a retry to the fixture loader") === true, "The detail panel did not show the prompt");
    const text = detail()!.textContent!;
    assert(text.includes("Added the retry and a test for it."), "The detail panel did not show the reply");
    assert(!/not imported/i.test(text), "The detail panel still said content is not imported");
    for (const label of ["MODEL CALLS", "REASONING TOKENS", "TOOL CALLS", "FILES TOUCHED", "PATCH SUMMARY", "WORKSPACE", "RECORDED BY"]) {
      assert(text.includes(label), `The detail summary did not show ${label}`);
    }
    const toolsRail = detail()!.querySelector<HTMLElement>('[aria-label^="Expand Tools"]');
    assert(toolsRail?.getAttribute("aria-label") === "Expand Tools, 5 calls across 3 tool types", `The collapsed Tools column was wrong: ${toolsRail?.getAttribute("aria-label")}`);
    toolsRail!.click();
    await waitFor(() => Boolean(detail()!.querySelector(".tool-list")), "The Tools column did not expand");
    const tools = [...detail()!.querySelectorAll(".tool-list li")].map((item) => item.textContent);
    assert(tools.join("|") === "read_file×3|edit_file×1|write_file×1", `The tools column was wrong: ${tools.join("|")}`);
    assert(detail()!.querySelectorAll(".file-list li").length === 2, "The files column did not list both files");
    assert(Boolean(detail()!.querySelector('[aria-label="Open actions for /fixture/gemini-project/src/loader.ts"]')), "A listed file offered no open actions");
    assert(!detail()!.querySelector('[aria-label="Open Prompt source actions"]'), "The detail panel offered to open a transcript");
    assert(!detail()!.querySelector('[aria-label="Open Output source actions"]'), "The detail panel offered to open a transcript");
    for (const cell of detail()!.querySelectorAll<HTMLElement>(".session-detail__summary > div")) {
      assert(cell.scrollWidth <= cell.clientWidth + 1, `A summary cell overflows: ${cell.textContent}`);
    }
  } finally {
    appRoot.unmount();
    window.fetch = originalFetch;
  }
});

await test("an Antigravity detail whose database cannot be read keeps its metadata and says why", async () => {
  const data = dashboardFixture();
  const originalFetch = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    input === "/api/sessions/antigravity-fixture-conversation/detail"
      ? Response.json({ available: false, prompts: [], outputs: [], tools: [], files: [], additions: 0, deletions: 0, eventsRead: 0 })
      : originalFetch(input, init)) as typeof window.fetch;
  const fixtureRoot = createRoot(rootElement);
  try {
    fixtureRoot.render(<Sessions
      sessions={[antigravitySessionFixture()]}
      rateCard={data.rateCard}
      unpricedModels={[]}
      showCache={true}
      onEdit={() => {}}
      quotaHistory={data.quotas.history}
      collectedAt={data.collectedAt}
    />);
    await waitFor(() => Boolean(document.querySelector('[aria-label="Open session details"]')), "The Antigravity session did not render");
    click('[aria-label="Open session details"]');
    const detail = () => document.querySelector<HTMLElement>(".session-detail--antigravity");
    await waitFor(() => detail()?.textContent?.includes("database could not be read right now") === true, "The detail panel did not say the database could not be read");
    const text = detail()!.textContent!;
    assert(text.includes("MODEL CALLS") && text.includes("12"), "The unavailable detail dropped the model call count");
    assert(text.includes("gemini-project"), "The unavailable detail dropped the workspace");
    // The Tools column starts collapsed: its rail says the database was not read, never "0 calls".
    const toolsRail = detail()!.querySelector<HTMLElement>('[aria-label^="Expand Tools"]');
    assert(toolsRail?.getAttribute("aria-label") === "Expand Tools, Not read", `The collapsed Tools rail did not say it was not read: ${toolsRail?.getAttribute("aria-label")}`);
    assert(!toolsRail.textContent?.includes("0 calls"), "The collapsed Tools rail showed zero calls for an unread database");
  } finally {
    fixtureRoot.unmount();
    window.fetch = originalFetch;
  }
});

await test("Projects pins daily details and keeps the scrollable diff trail with recorded effort", async () => {
  const originalFetch = window.fetch;
  let detailReads = 0;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (/^\/api\/sessions\/antigravity-fixture-conversation(?:-\d+)?\/detail$/.test(String(input))) {
      detailReads++;
      return Response.json({
        ...antigravityDetailResponse(),
        files: [{ path: "/fixture/gemini-project/src/loader.ts", status: "modified", additions: 4, deletions: 1 }],
        additions: 4, deletions: 1,
        effort: {
          coverageState: "complete", quality: "ok", dominant: "high", dominantBasis: "tokens", mixed: false,
          levels: [{ effort: "high", observations: 12, tokens: 64_900, tokenShare: 1 }], reconciliationDeltaTokens: 0,
          observedObservations: 12, unknownObservations: 0, observationCoverage: 1, eligibleTokens: 64_900, attributedTokens: 64_900, unknownTokens: 0, tokenCoverage: 1,
        },
      });
    }
    if (String(input).startsWith("/api/dashboard")) {
      // The shared fixture lists no projects; this one holds the Antigravity session's directory.
      const response = await originalFetch(input, init);
      if (!response.ok) return response;
      const data = await response.json() as DashboardData;
      const session = data.sessions.find((entry) => entry.sessionId === "antigravity-fixture-conversation")!;
      const { sessionId: _id, agent: _agent, period: _period, cwd: _cwd, pathTags: _tags, annotation: _note, metadata: _meta, antigravity: _stats, activityIntervals: _intervals, source: _source, ...totals } = session;
      for (let i = 1; i < 10; i++) data.sessions.push({ ...session, sessionId: `${session.sessionId}-${i}` });
      data.projectActivity = [{
        date: data.daily[0]!.period, projectId: session.cwd!, projectName: "gemini-project", provider: "antigravity",
        tokens: session.totalTokens, cost: session.totalCost, sessions: 10,
        models: [{ model: session.modelsUsed[0], tokens: session.totalTokens, cost: session.totalCost }],
      }];
      data.projects = [{
        name: "/fixture/gemini-project", tokens: session.totalTokens, cost: session.totalCost, sessions: 10, models: session.modelsUsed,
        trend: [{ ...totals, date: data.daily[0]!.period }],
      }];
      return Response.json(data);
    }
    return originalFetch(input, init);
  }) as typeof window.fetch;
  const appRoot = createRoot(rootElement);
  try {
    appRoot.render(<App />);
    await waitFor(() => Boolean(document.querySelector('aside nav button[aria-label="Projects"]')), "App did not load");
    click('aside nav button[aria-label="Projects"]');
    const projectRow = () => [...document.querySelectorAll<HTMLButtonElement>("button.project-row")].find((row) => row.textContent?.includes("gemini-project"));
    await waitFor(() => Boolean(projectRow()), "The Antigravity project did not appear");
    projectRow()!.click();
    const entry = () => [...document.querySelectorAll<HTMLElement>(".project-session-list li")].find((item) => item.querySelector(".agent-pill.antigravity"));
    await waitFor(() => Boolean(entry()), "The Antigravity session was not listed in the diff trail");
    await waitFor(() => entry()!.querySelector(".effort-badge")?.textContent === "High", `The diff trail did not show the recorded effort: "${entry()?.querySelector(".effort-badge")?.textContent}"`);
    const trail = document.querySelector<HTMLOListElement>(".project-session-list")!;
    await waitFor(() => trail.dataset.remainder === "more", "The diff trail did not indicate more sessions");
    assert(trail.children.length === 10 && trail.scrollHeight > trail.clientHeight && trail.clientHeight <= 320,
      "Project sessions should be contained in a short, scrollable list");
    assert(getComputedStyle(trail).overscrollBehaviorY === "contain", "Scrolling the diff trail could scroll the page");
    trail.scrollTop = trail.scrollHeight;
    await waitFor(() => trail.dataset.remainder === "end", "The last session remained faded");
    const chart = document.querySelector<HTMLElement>(".project-viz--daily .day-chart")!;
    const surface = chart.querySelector<SVGSVGElement>('[role="slider"]')!;
    assert(surface.getBoundingClientRect().height < 350, "Project graph grew to match the model list");
    surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    await waitFor(() => !!chart.querySelector(".activity-pin"), "Single project day did not pin");
    assert(chart.querySelector(".activity-detail table")?.textContent?.includes("gemini-4-neon"), "Provider model detail missing");
    assert(chart.querySelector(".activity-total")?.textContent?.includes("10 runs"), "Missing selected project run count");
    surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor(() => !chart.querySelector(".activity-pin"), "Project selection did not clear");
    assert(detailReads > 0, "The diff trail did not read the session's detail");
    assert(entry()!.textContent!.includes("1 file"), `The diff trail did not count the session's file: "${entry()!.textContent}"`);
    assert(entry()!.textContent!.includes("loader.ts"), "The diff trail did not name the session's file");
  } finally {
    appRoot.unmount();
    window.fetch = originalFetch;
  }
});

/** A frame of its own width, so the stylesheet's media queries see a real narrow viewport. */
function frameRoot(width: number) {
  const frame = document.createElement("iframe");
  frame.style.cssText = `width:${width}px;height:900px;border:0`;
  document.body.append(frame);
  const doc = frame.contentDocument!;
  for (const node of document.querySelectorAll('style, link[rel="stylesheet"]')) doc.head.append(node.cloneNode(true));
  const container = doc.createElement("div");
  doc.body.append(container);
  return { doc, root: createRoot(container), remove: () => frame.remove() };
}

await test("A pinned quota window protects an open rules draft and recovers after native closure", async () => {
  const preference = "usage-observatory:quick-overview-dense";
  const originalDensity = localStorage.getItem(preference);
  localStorage.setItem(preference, "bogus");
  const original = Object.getOwnPropertyDescriptor(window, "documentPictureInPicture");
  const originalOpen = window.open;
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const child = frame.contentWindow!;
  const app = createRoot(rootElement);
  const detach = ".quick-overview__detach";
  let rejectPin = false;
  Object.defineProperty(window, "documentPictureInPicture", {
    configurable: true, value: { requestWindow: async () => {
      if (rejectPin) throw new DOMException("Not allowed", "NotAllowedError");
      return child;
    } },
  });
  try {
    app.render(<App />);
    await waitFor(() => !!document.querySelector(".quick-overview-button"), "Dashboard missing");
    click(".quick-overview-button");
    await waitFor(() => !!document.querySelector(detach), "Quick quota missing");
    assert(!document.querySelector("[data-dense]"), "Malformed preference enabled dense mode");
    click(".quick-overview__density");
    await waitFor(() => localStorage.getItem(preference) === "true", "Density was not saved");
    click(detach);
    await waitFor(() => !!child.document.querySelector(detach), "No popout");
    await waitFor(() => child.document.activeElement?.tagName === "BUTTON", "No initial keyboard focus");
    document.documentElement.style.setProperty("--quota-test", "live");
    await waitFor(() => child.document.documentElement.style.getPropertyValue("--quota-test") === "live",
      "Theme did not sync");
    let focused = false;
    child.focus = () => { focused = true; };
    click(".quick-overview-button");
    assert(focused, "Quota shortcut did not focus the existing window");
    click('button[data-tooltip="Path rules"]');
    await waitFor(() => !!document.querySelector(".rules-modal input"), "No rules modal");
    enter(".rules-modal input", "draft");
    const dock = child.document.querySelector<HTMLButtonElement>(detach)!;
    assert(dock.disabled && dock.title.includes("dialog"), "Dock must explain why it is unavailable");
    dock.click();
    assert(document.querySelector<HTMLInputElement>(".rules-modal input")?.value === "draft", "Lost draft");
    assert(!document.querySelector(".quick-overview-backdrop"), "Overlapping focus traps");
    click(".rules-modal .modal-close");
    await waitFor(() => !dock.disabled && !document.body.style.overflow, "Dock did not reactivate");
    child.dispatchEvent(new Event("pagehide"));
    await waitFor(() => !child.document.querySelector(detach), "Window close did not release the portal");
    rejectPin = true;
    click(".quick-overview-button");
    await waitFor(() => !!document.querySelector(detach), "Cannot reopen after native closure");
    assert(!!document.querySelector("[data-dense]"), "Reopening lost density");
    click(detach);
    await waitFor(() => document.querySelector(detach)?.getAttribute("aria-label") === "Pop out", "No fallback after denied PiP");
    window.open = () => child;
    click(detach);
    await waitFor(() => !!child.document.querySelector(detach), "Regular popout did not open");
    child.document.querySelector<HTMLButtonElement>(".quick-overview__density")!.click();
    await waitFor(() => !child.document.querySelector("[data-dense]"), "Standard layout missing");
    frame.style.width = "430px";
    click(".appearance-button");
    const popupDock = child.document.querySelector<HTMLButtonElement>(detach)!;
    await waitFor(() => popupDock.disabled && !!document.querySelector(".appearance-modal"), "Appearance left Dock active");
    assert(popupDock.getAttribute("aria-description")?.includes("dialog"), "Missing accessible Dock explanation");
    assert(popupDock.scrollWidth <= popupDock.clientWidth, "Blocked Dock label overflows the narrow toolbar");
    click(".appearance-modal .modal-close");
    await waitFor(() => !popupDock.disabled, "Dock did not reactivate after closing Appearance");
    popupDock.click();
    await waitFor(() => !!document.querySelector(".quick-overview-backdrop"), "Could not dock fallback");
    click(detach);
    await waitFor(() => !!child.document.querySelector(detach), "Second popup missing");
    child.document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor(() => !child.document.querySelector(detach), "Escape left the popup open");
  } finally {
    app.unmount();
    document.documentElement.style.removeProperty("--quota-test");
    if (originalDensity === null) localStorage.removeItem(preference);
    else localStorage.setItem(preference, originalDensity);
    frame.remove();
    window.open = originalOpen;
    if (original) Object.defineProperty(window, "documentPictureInPicture", original);
    else Reflect.deleteProperty(window, "documentPictureInPicture");
  }
});

await test("Quick quota can pin, refresh, dock and recover from a blocked popout", async () => {
  // A real second document with a stub for the user-activation-only browser API.
  const preference = "usage-observatory:quick-overview-dense";
  const originalDensity = localStorage.getItem(preference);
  localStorage.removeItem(preference);
  const frame = document.createElement("iframe");
  frame.style.cssText = "width:640px;height:400px;border:0";
  document.body.append(frame);
  const child = frame.contentWindow!;
  const doc = child.document;
  const original = Object.getOwnPropertyDescriptor(window, "documentPictureInPicture");
  const originalOpen = window.open;
  const fixture = createRoot(rootElement);
  let refreshes = 0;
  let closed = false;
  child.resizeBy = (dx = 0, dy = 0) => {
    frame.style.width = (child.innerWidth + dx) + "px";
    frame.style.height = (child.innerHeight + dy) + "px";
  };
  child.close = () => { closed = true; };
  Object.defineProperty(window, "documentPictureInPicture", {
    configurable: true, value: { requestWindow: async () => child },
  });
  const detach = ".quick-overview__detach";
  const quotas = quickQuotaFixture();
  Object.assign(quotas.usage!.providers.find(p => p.provider === "antigravity")!,
    { status: "stale", dataAgeMs: 1_080_000, error: "HTTP 503" });
  const render = (mode: "gauges" | "grid", dense = false) => fixture.render(
    <QuickOverviewModal quotas={quotas} mode={mode} dense={dense}
      onDenseChange={value => render(mode, value)} onModeChange={value => render(value, dense)}
      onRefresh={() => refreshes++} onClose={() => fixture.render(null)} />,
  );
  try {
    render("gauges");
    await waitFor(() => !!document.querySelector(detach), "Quick quota missing");
    click(detach);
    await waitFor(() => !!doc.querySelector(".quick-overview-window") && !document.body.style.overflow,
      "Popout did not release the dashboard");
    assert(!document.querySelector(".quick-overview-backdrop"), "Dashboard is still covered");
    assert(doc.querySelectorAll(".quota-arc").length === 4 && !doc.querySelector(".modal-resize-handle"),
      "Popout must show four gauges and use native resizing");
    const body = doc.querySelector<HTMLElement>(".quick-overview__body")!;
    assert(body.scrollWidth === body.clientWidth && body.clientWidth > 0, "Popout overflow");
    const footer = doc.querySelector(".quick-overview__footer")!.getBoundingClientRect();
    for (const card of doc.querySelectorAll(".quick-overview__provider")) {
      assert(card.getBoundingClientRect().bottom <= footer.top, "A provider is clipped below the popout footer");
    }
    doc.querySelector<HTMLButtonElement>(".quick-overview__actions button")!.click();
    assert(refreshes === 1, "Refresh did not reach dashboard");
    doc.querySelector<HTMLButtonElement>(".quick-overview__density")!.click();
    await waitFor(() => !!doc.querySelector("[data-dense]"), "No dense gauges");
    assert(doc.querySelectorAll(".quota-arc").length === 4 && doc.querySelectorAll(".quick-balance").length === 7,
      "Dense gauges lost a provider or window");
    assert(!doc.querySelector(".quick-overview__footer") && child.innerHeight < 200, "Pinned gauges did not compact");
    assert(body.scrollHeight === body.clientHeight && body.scrollWidth === body.clientWidth, "Dense gauges overflow");
    frame.style.width = "900px";
    const fit = doc.querySelector<HTMLButtonElement>(".quick-overview__fit")!;
    assert(fit.offsetWidth > 0, "Fit hidden in a short, wide popout");
    fit.click();
    assert(child.innerWidth < 600, "Fit did not tighten the width");
    doc.querySelector<HTMLButtonElement>("[aria-label='Model limits']")!.click();
    await waitFor(() => doc.querySelectorAll(".quick-overview__models .quick-overview__row").length === 3,
      "Dense layout lost model limits");
    const models = doc.querySelector(".quick-overview__models")!;
    assert(models.querySelector(".quota-notice") && models.textContent?.includes("stale · 18m"),
      "Stale model limits lost their age or warning");
    doc.querySelector<HTMLButtonElement>(".quick-overview__mode button:last-child")!.click();
    await waitFor(() => !!doc.querySelector(".quick-overview-modal--grid"), "Popout mode did not change");
    const grid = doc.querySelector<HTMLElement>(".quick-overview__body")!;
    assert(!doc.querySelector(".quota-arc") && grid.querySelectorAll(".quick-balance strong").length === 7,
      "Dense grid did not switch back to all primary balances");
    assert(child.innerHeight < 150 && grid.clientHeight === grid.scrollHeight && grid.clientWidth === grid.scrollWidth,
      "Dense grid did not fit");
    doc.querySelector<HTMLButtonElement>(detach)!.click();
    await waitFor(() => closed && !!document.querySelector(".quick-overview-modal--grid"),
      "Dock did not return the grid and close the popout");
    assert(!!document.querySelector("[data-dense]"), "Dock lost density");
    const grip = document.querySelector<HTMLElement>(".quick-overview-modal .modal-resize-handle")!;
    const last = document.querySelector<HTMLElement>(".quick-overview__provider.warp")!;
    assert(grip.offsetTop >= last.offsetTop + last.offsetHeight, "Resize grip covers a quota card");
    click(".quick-overview__density");
    await waitFor(() => !!document.querySelector(".quick-overview__footer"), "Could not restore regular mode");
    Object.defineProperty(window, "documentPictureInPicture", { configurable: true, value: undefined });
    window.open = () => null;
    render("grid");
    await waitFor(() => document.querySelector(detach)?.textContent === "Pop out", "No regular window fallback");
    click(detach);
    await waitFor(() => !!document.querySelector(".quick-overview__error"), "No popup blocker feedback");
    assert(!!document.querySelector(".quick-overview-modal--grid"), "Blocked popup lost the modal");
  } finally {
    fixture.unmount();
    frame.remove();
    window.open = originalOpen;
    if (originalDensity === null) localStorage.removeItem(preference);
    else localStorage.setItem(preference, originalDensity);
    if (original) Object.defineProperty(window, "documentPictureInPicture", original);
    else Reflect.deleteProperty(window, "documentPictureInPicture");
  }
});

await test("Quick quota overview uses split arcs and reflows its provider table with the dialog", async () => {
  const { doc, root: fixtureRoot, remove } = frameRoot(1440);
  const quotas = quickQuotaFixture();
  try {
    for (const [width, columns] of [[1200, 4], [960, 3], [720, 2], [350, 1]] as const) {
      for (const mode of ["gauges", "grid"] as const) {
        fixtureRoot.render(<QuickOverviewModal quotas={quotas} mode={mode} showSeconds
          size={{ width, height: 660 }} onModeChange={() => {}} onClose={() => {}} />);
        await waitFor(() => doc.querySelector<HTMLElement>(".quick-overview-modal--" + mode)?.offsetWidth === width,
          "Dialog did not resize");
        const body = doc.querySelector<HTMLElement>(".quick-overview__body")!;
        const providers = [...body.querySelectorAll<HTMLElement>(".quick-overview__provider")];
        // Layout offsets exclude the modal's opening scale transform.
        const [first, , third, warp] = providers;
        const count = providers.filter(el => el.offsetTop === first.offsetTop).length;
        assert(count === (mode === "gauges" && columns === 3 ? 2 : columns), `Wrong ${mode} layout at ${width}`);
        if (mode === "grid" && columns === 3) {
          const rowWidth = third.offsetLeft + third.offsetWidth - first.offsetLeft;
          assert(warp.offsetLeft === first.offsetLeft && Math.abs(warp.offsetWidth - rowWidth) <= 1
            && warp.offsetTop >= first.offsetTop + first.offsetHeight, "Warp must span row two");
        }
        assert(body.scrollWidth === body.clientWidth && !body.querySelector("canvas"), "Unexpected overflow or scene");
        assert(body.querySelectorAll(".quota-arc").length === (mode === "gauges" ? 4 : 0), "Wrong provider gauge count");
        assert(body.querySelectorAll(".quick-overview__models .quick-overview__row").length === 3, "Lost model limits");
        assert(body.querySelectorAll(".quick-overview__reset").length === 10, "Lost window reset times");
      }
    }
  } finally {
    fixtureRoot.unmount();
    remove();
  }
});

await test("The Agent popover keeps its labels where the top bar hides its own", async () => {
  const { doc, root: fixtureRoot, remove } = frameRoot(1280);
  const noop = () => {};
  try {
    fixtureRoot.render(<div className="global-controls">
      <AgentFilter selection={[]} onChange={noop} groups={[{
        label: "claude", parent: { label: "claude", state: "unchecked", onToggle: noop },
        options: [{ value: "model:claude-example", label: "claude-example", checked: false, onToggle: noop }],
      }]} />
      <label><span>Path</span><select /></label>
    </div>);
    await waitFor(() => !!doc.querySelector(".agent-filter__button"), "No Agent control");
    doc.querySelector<HTMLButtonElement>(".agent-filter__button")!.click();
    await waitFor(() => doc.querySelectorAll(".agent-filter__group label").length === 2, "No Agent popover");
    for (const label of doc.querySelectorAll<HTMLElement>(".agent-filter__group label > span")) {
      assert(label.offsetWidth > 20, `"${label.textContent}" is hidden`);
    }
    assert(doc.querySelector<HTMLElement>(".global-controls > label > span")!.offsetWidth === 1, "Path label takes top bar space");
  } finally {
    fixtureRoot.unmount();
    remove();
  }
});

await test("The quota strip follows a drag around the page edges, turns, and returns where it was left", async () => {
  const key = "usage-observatory:quota-strip-edge";
  const original = localStorage.getItem(key);
  localStorage.removeItem(key);
  const { doc, root: fixtureRoot, remove } = frameRoot(1280);
  const render = (mode: "gauges" | "grid" = "grid") => fixtureRoot.render(<div className="app-shell">
    <QuickOverviewStrip quotas={quickQuotaFixture()} mode={mode} onExpand={() => {}} onClose={() => {}} />
  </div>);
  const edge = () => doc.querySelector<HTMLElement>(".quota-rail")?.dataset.edge;
  const box = () => doc.querySelector(".quota-strip")!.getBoundingClientRect();
  const send = (type: string, clientX: number, clientY: number) => doc.querySelector(".quota-strip__grip")!
    .dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, pointerType: "mouse", clientX, clientY }));
  try {
    render();
    await waitFor(() => doc.querySelectorAll(".quota-strip__window").length === 7, "The strip lost a provider window");
    assert(edge() === "top" && box().top === 72 && box().width > box().height * 8, "Not a flat strip under the top bar");
    // The browser accepts a capture only from a real pointer.
    doc.querySelector<HTMLElement>(".quota-strip")!.setPointerCapture = () => {};
    const grip = doc.querySelector(".quota-strip__grip")!.getBoundingClientRect();
    send("pointerdown", grip.x + 12, grip.y + 12);
    send("pointermove", 1270, 300);
    await waitFor(() => edge() === "right" && box().right === 1280 && Math.abs(box().top - 300) < 40,
      "The strip did not follow the pointer to the right edge");
    assert(box().height > box().width * 3, "The strip did not turn upright");
    assert(localStorage.getItem(key) === null, "Saved a place before the drop");
    send("pointerup", 1270, 300);
    await waitFor(() => !!localStorage.getItem(key)?.includes("right"), "The drop was not saved");
    const dropped = box().top;
    fixtureRoot.render(null);
    await waitFor(() => !edge(), "The strip did not close");
    render();
    await waitFor(() => edge() === "right" && Math.abs(box().top - dropped) < 1, "The strip did not return to its place");
    assert(!doc.querySelector(".quota-arc"), "The grid strip draws gauges");
    render("gauges");
    await waitFor(() => doc.querySelectorAll(".quota-arc").length === 4, "The strip did not switch to gauges");
    assert(doc.querySelectorAll(".quota-strip__window").length === 7 && !doc.querySelector(".quota-strip__window strong"),
      "A gauge repeats its balance or lost a window");
  } finally {
    fixtureRoot.unmount();
    remove();
    if (original === null) localStorage.removeItem(key);
    else localStorage.setItem(key, original);
  }
});

await test("daily effort links a pinned day to both tables and recomputes across controls", async () => {
  const { doc, root: fixtureRoot, remove } = frameRoot(390);
  const original = window.fetch;
  const status = { phase: "ready", enabled: true, indexVersion: 1 };
  const summary = {
    observedObservations: 6, unknownObservations: 0, observationCoverage: 1, eligibleTokens: 4000,
    attributedTokens: 4000, unknownTokens: 0, tokenCoverage: 1, reconciliationDeltaTokens: 0, coverageState: "complete",
  };
  const days = ["2026-03-11", "2026-03-12"].map((key, i) => ({
    key, coverage: summary, warpTokens: 0, suppressed: false,
    buckets: [{ family: "gpt-6.3-astra", effort: "high", kind: "interactive", tokens: i ? 3000 : 1000,
      observations: i ? 4 : 2, outputTokens: i ? 90 : 10, reasoningOutputTokens: i ? 20 : 0, reasoningReportedEvents: 1 }],
  }));
  window.fetch = (async (input, init) => {
    if (input === "/api/effort/status") return Response.json(status);
    if (String(input).startsWith("/api/effort/combo-days?")) {
      return Response.json({ status, coverageState: "complete", total: summary, rows: days });
    }
    if (String(input).startsWith("/api/effort?")) {
      return Response.json({ status, total: summary, rows: days.map(({ key, buckets }) => ({ key, summary: { ...summary, levels: buckets } })) });
    }
    return original(input, init);
  }) as typeof window.fetch;
  const activity = days.map(({ key, buckets }, i) => ({
    date: key, provider: "codex" as const, projectId: i ? "/fixture/second" : "/fixture/first", projectName: "Fixture",
    tokens: buckets[0].tokens, cost: 0, sessions: 1, models: [],
  }));
  try {
    fixtureRoot.render(<EffortByDay scope={{}} providerLabel="Codex" hasActivity
      contextSource={{ kind: "project", activity }} timeZone="UTC" emptyText="No activity" />);
    const total = () => doc.querySelector(".activity-total strong")?.textContent;
    const context = () => doc.querySelector(".day-chart__context tbody")?.textContent;
    const control = (text: string) => [...doc.querySelectorAll("button")].find((node) => node.textContent === text)!;
    await waitFor(() => total() === `${(4000).toLocaleString()} tokens`, "Missing aggregate effort totals");
    assert(doc.querySelector(".day-chart__effort td:last-child")?.textContent === "20%", "Reasoning share was not weighted by output");
    const surface = doc.querySelector<SVGSVGElement>(".activity-plot svg")!;
    const bounds = surface.getBoundingClientRect();
    const first = { bubbles: true, clientX: bounds.left + 65, pointerType: "mouse" };
    surface.dispatchEvent(new PointerEvent("pointermove", first));
    await waitFor(() => !!context()?.includes("first") && !context()?.includes("second"), "Hover did not scope session context");
    surface.dispatchEvent(new MouseEvent("click", first));
    await waitFor(() => !!doc.querySelector(".activity-pin"), "Day was not pinned");
    surface.dispatchEvent(new PointerEvent("pointermove", { ...first, clientX: bounds.right - 50 }));
    assert(!doc.querySelector(".chart-tooltip"), "A floating effort tooltip appeared");
    assert(doc.querySelector(".day-chart__effort td:last-child")?.textContent === "0%", "Reported zero reasoning was lost");
    assert([...doc.querySelectorAll(".activity-detail__scroll")].every((el) => el.scrollWidth <= el.clientWidth + 1), "Narrow combination table overflowed");
    control("Observations").click();
    await waitFor(() => total() === "2 observations", "Changing basis lost the pinned date");
    control("Effort only").click();
    await waitFor(() => total() === "2 observations" && !doc.querySelector(".combo-pill"), "Changing breakdown lost the pinned date");
    assert([...doc.querySelectorAll(".activity-detail__scroll")].every((el) => el.scrollWidth <= el.clientWidth + 1), "Narrow tables overflowed");
    control("Show all days").click();
    await waitFor(() => total() === "6 observations" && !!context()?.includes("second"), "Whole-period details were not restored");
  } finally {
    fixtureRoot.unmount();
    remove();
    window.fetch = original;
  }
});

await test("calendar drafts survive a refresh, apply once, and return to rolling presets", async () => {
  const { doc, root: fixtureRoot, remove } = frameRoot(375);
  const changes: string[] = [];
  const render = (last: string) => fixtureRoot.render(
    <TimeRangeControl value="7" customRange={null} availableRange={null}
      resolvedRange={{ from: "2026-02-22", to: last }}
      onChange={(range, dates) => changes.push(dates ? [range, dates.from, dates.to].join("/") : range)} />,
  );
  const button = (text: string) => [...doc.querySelectorAll("button")].find((b) => b.textContent === text)!;
  try {
    render("2026-02-28");
    await waitFor(() => Boolean(doc.querySelector(".time-range-custom")), "Missing custom dates");
    doc.querySelector<HTMLButtonElement>(".time-range-custom")!.click();
    await waitFor(() => Boolean(button("Day")), "Missing calendar choices");
    button("Day").click();
    await waitFor(() => doc.querySelectorAll("input").length === 1, "Day requires one date");
    const input = doc.querySelector("input")!;
    Object.getOwnPropertyDescriptor(doc.defaultView!.HTMLInputElement.prototype, "value")!.set!.call(input, "2024-02-12");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await waitFor(() => doc.querySelector(".date-range-preview")?.textContent?.includes("2024") === true, "Historical day preview missing");
    render("2026-03-01");
    button("Month").click();
    await waitFor(() => button("Month").getAttribute("aria-pressed") === "true", "Month not selected");
    assert(input.value === "2024-02-12" && !changes.length, "A background update replaced the draft or changed filters");
    button("Apply range").click();
    await waitFor(() => !doc.querySelector(".date-range-popover"), "Apply did not close the picker");
    doc.querySelector<HTMLButtonElement>(".time-range-custom")!.click();
    await waitFor(() => Boolean(button("7d")), "Rolling periods missing");
    button("7d").click();
    assert(changes.join(",") === "custom/2024-02-01/2024-02-29,7", "Inclusive month or returning to presets failed");
  } finally {
    fixtureRoot.unmount();
    remove();
  }
});

await test("quota info fades out beside its trigger without jumping to the viewport origin", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const fixtureRoot = createRoot(host);
  try {
    const quotas = antigravityQuotaFixture();
    const snapshot = quotas.usage!.providers[0].snapshot!;
    assert(snapshot.kind === "window", "Expected window quotas");
    snapshot.fiveHour!.usedPercent = 99.4;
    snapshot.weekly!.usedPercent = 99.9;
    fixtureRoot.render(<QuotaDials quotas={quotas} timeZone="UTC" />);
    const selector = ".quota-glance__provider.antigravity .chart-tooltip__info";
    await waitFor(() => !!host.querySelector(selector), "Missing quota info trigger");
    for (const info of [...host.querySelectorAll(selector)].slice(0, 2)) {
      const tip = document.getElementById(info.getAttribute("aria-describedby")!)!;
      assert(tip.textContent?.includes("<1% · >99% used"), "Near-limit usage rounded to exhaustion");
      assert(!tip.textContent?.match(/[01]% left/), "Popover repeated a contradictory remaining percentage");
    }
    const trigger = host.querySelector<HTMLButtonElement>(selector)!;
    const popover = document.getElementById(trigger.getAttribute("aria-describedby")!)!.parentElement!;
    trigger.scrollIntoView({ block: "center", behavior: "instant" });
    const visible = () => popover.classList.contains("is-visible");
    trigger.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    await waitFor(visible, "Hover did not show quota info");
    const checkDismissal = async (dismiss: () => void) => {
      const { left, top } = popover.style;
      assert(parseFloat(left) > 0 && parseFloat(top) > 0, "Popover opened at the origin");
      dismiss();
      await waitFor(() => !visible(), "Popover did not dismiss");
      assert(popover.style.left === left && popover.style.top === top, "Popover moved while fading out");
      assert(getComputedStyle(popover).pointerEvents === "none", "Closing popover still intercepted the pointer");
      await waitFor(() => getComputedStyle(popover).visibility === "hidden", "Popover stayed visible after dismissal");
    };
    await checkDismissal(() => trigger.dispatchEvent(new PointerEvent("pointerout", { bubbles: true })));
    trigger.focus({ preventScroll: true });
    await waitFor(visible, "Keyboard focus did not reopen quota info");
    await checkDismissal(() => popover.querySelector<HTMLButtonElement>(".chart-tooltip__context-close")!.click());
  } finally {
    fixtureRoot.unmount();
    host.remove();
  }
});

await test("the Antigravity quota card reads at desktop and narrow widths, and is absent when not reported", async () => {
  for (const width of [1280, 375]) {
    localStorage.removeItem("usage-observatory:quota-details-open");
    const { doc, root: fixtureRoot, remove } = frameRoot(width);
    try {
      fixtureRoot.render(<QuotaDials quotas={antigravityQuotaFixture()} timeZone="UTC" />);
      const glance = () => doc.querySelector(".quota-glance__provider.antigravity");
      await waitFor(() => Boolean(glance()), `The Antigravity glance did not render at ${width}px`);
      const tier = glance()!.querySelector<HTMLElement>("dt .quota-card__plan");
      assert(tier?.textContent === "Google AI Pro" && tier.offsetWidth > 0,
        `The subscription tier was missing before opening details at ${width}px`);
      assert(tier.getBoundingClientRect().right <= glance()!.getBoundingClientRect().right + 1,
        `The subscription tier overflowed the card at ${width}px`);
      const names = [...glance()!.querySelectorAll(".quota-glance__bucket > b")].map((node) => node.textContent);
      assert(names.join(",") === "5h,Weekly,Partner w,Partner 5h,Argon w", `Unexpected glance windows at ${width}px: ${names.join(",")}`);
      // The Gemini subscription is a peer of Anthropic's and OpenAI's: third, before Warp.
      const providers = [...doc.querySelectorAll(".quota-glance__provider")].map((node) => [...node.classList].find((name) => name !== "quota-glance__provider"));
      assert(providers.join(",") === "anthropic,codex,antigravity,warp", `Unexpected glance order at ${width}px: ${providers.join(",")}`);
      const panel = doc.querySelector(".quota-panel")!.getBoundingClientRect();
      for (const bucket of glance()!.querySelectorAll(".quota-glance__bucket")) {
        assert(bucket.getBoundingClientRect().right <= panel.right + 1, `An Antigravity glance window overflows its panel at ${width}px`);
      }
      doc.querySelector<HTMLElement>(".quota-details-toggle")!.click();
      const card = () => doc.querySelector<HTMLElement>(".quota-card.antigravity");
      await waitFor(() => Boolean(doc.querySelector(".quota-grid:not(.is-collapsed)")) && Boolean(card()), `The Antigravity card did not open at ${width}px`);
      const cards = [...doc.querySelectorAll(".quota-card")].map((node) => ["anthropic", "codex", "antigravity", "warp"].find((name) => node.classList.contains(name)));
      assert(cards.join(",") === "anthropic,codex,antigravity,warp", `Unexpected card order at ${width}px: ${cards.join(",")}`);
      const text = card()!.textContent ?? "";
      assert(text.includes("Google AI Pro") && text.includes("Limits: Gemini 4 Argon") && text.includes("Limits: partner models"), `The Antigravity card is missing its plan or scopes at ${width}px`);
      const dials = [...card()!.querySelectorAll<SVGSVGElement>(".quota-window-dial")];
      assert(dials.length === names.length && dials.every((dial) => dial.getBoundingClientRect().height > 55),
        `A quota window lost its dial at ${width}px`);
      const history = card()!.querySelector<HTMLDetailsElement>(".reach-pattern__log")!;
      history.querySelector("summary")!.click();
      assert(history.open && history.querySelectorAll("time").length === 1 && !!history.querySelector(".reach-pattern__tiers"),
        "The reach log lost its timestamp or tier breakdown");
      assert(card()!.scrollWidth <= card()!.clientWidth + 1, `Open reach log overflowed at ${width}px`);
      for (const copy of card()!.querySelectorAll<HTMLElement>(".quota-bucket__copy")) {
        assert(copy.scrollWidth <= copy.clientWidth + 1, `A window's text overflows the Antigravity card at ${width}px: ${copy.querySelector("b")?.textContent}`);
      }
    } finally {
      fixtureRoot.unmount();
      remove();
    }
  }
  const { doc, root: fixtureRoot, remove } = frameRoot(1280);
  try {
    fixtureRoot.render(<QuotaDials quotas={antigravityQuotaFixture(false)} timeZone="UTC" />);
    await waitFor(() => Boolean(doc.querySelector(".quota-glance")), "The quota strip did not render");
    assert(!doc.querySelector(".antigravity"), "An Antigravity card appeared without a report");
  } finally {
    fixtureRoot.unmount();
    remove();
    localStorage.removeItem("usage-observatory:quota-details-open");
  }
});

await test("provider and project rankings follow the same selection and stack on a phone", async () => {
  for (const width of [1280, 950, 390]) {
    const { doc, root: fixtureRoot, remove } = frameRoot(width);
    try {
      const rows = antigravityDailyRows().slice(0, 2).map((day, i) => ({
        ...day, agents: [
          { ...day.agents![0], totalTokens: i ? 80 : 10 },
          { ...day.agents![0], agent: "codex", totalTokens: i ? 20 : 40 },
        ],
      }));
      const projectActivity = rows.map((day, i) => ({
        date: day.period, provider: i ? "antigravity" as const : "codex" as const,
        projectId: String(i), projectName: i ? "Beta" : "Alpha", tokens: i ? 80 : 30,
        tokenTypes: { inputTokens: 10, outputTokens: 5, cacheReadTokens: i ? 60 : 10, cacheCreationTokens: 5 },
        cost: 0, sessions: 1, models: [],
      }));
      fixtureRoot.render(
        <div className="panel">
          <ProviderTimeline rows={rows} projectActivity={projectActivity} activeProvider={null}
            quotaHistory={undefined} timeZone="UTC" emptyText="No usage" />
        </div>,
      );
      const leading = (selector: string) => doc.querySelector(".activity-providers li " + selector)?.textContent;
      const project = () => doc.querySelector(".activity-projects tbody th")?.textContent;
      await waitFor(() => project() === "Beta", "Missing project ranking");
      assert(leading("span") === "Antigravity" && leading("b") === "90" && leading("small") === "60%", "Provider totals must include usage without a project");
      const left = doc.querySelector(".activity-providers")!.getBoundingClientRect();
      const right = doc.querySelector(".activity-projects")!.getBoundingClientRect();
      assert(width >= 950 ? left.right <= right.left && left.top === right.top : left.bottom <= right.top,
        "Unexpected ranking layout at " + width);
      const expand = () => doc.querySelector<HTMLButtonElement>(".activity-project-row button")!;
      expand().click();
      await waitFor(() => doc.querySelectorAll(".activity-project-type").length === 4, "Missing project token types");
      const projectSplit = () => [...doc.querySelectorAll(".activity-project-type td:first-of-type")].map((td) => td.textContent).join();
      assert(projectSplit() === "10,5,60,5", "Project token types came from the whole chart");
      assert(doc.documentElement.scrollWidth <= width + 1, "Expanded project row overflowed");
      expand().click();
      await waitFor(() => !doc.querySelector(".activity-project-type"), "Project breakdown did not collapse");
      const picker = doc.querySelector<HTMLSelectElement>(".activity-detail select")!;
      picker.value = rows[0].period;
      picker.dispatchEvent(new Event("change", { bubbles: true }));
      await waitFor(() => project() === "Alpha" && leading("span") === "Codex", "The rankings did not change together");
      assert(leading("b") === "40" && leading("small") === "80%", "Selected-day provider share incorrect");
      expand().click();
      await waitFor(() => projectSplit() === "10,5,10,5", "Project split did not follow the pinned date");
      assert(doc.documentElement.scrollWidth <= width + 1, "Rankings overflowed the viewport");
    } finally {
      fixtureRoot.unmount();
      remove();
    }
  }
});

await test("quota markers and selected days reveal their event cards without scrolling the page", async () => {
  const now = Date.parse("2026-12-12T14:00:00Z");
  const rows = antigravityDailyRows(now);
  const reachedAt = rows.map((row) => Date.parse(`${row.period}T12:00:00Z`));
  const history = antigravityQuotaHistory(now);
  history.windows = (["antigravity", "codex"] as const).map((provider) => ({
    provider, window: "fiveHour", reachedAt, reachedCount: reachedAt.length, lastReachedAt: reachedAt.at(-1)!,
  }));
  for (const width of [800, 390]) {
    const { doc, root: fixtureRoot, remove } = frameRoot(width);
    try {
      fixtureRoot.render(
        <div className="panel" style={{ marginTop: 350 }}>
          <ProviderTimeline rows={rows} projectActivity={[]} activeProvider={null}
            quotaHistory={history} timeZone="UTC" emptyText="No activity" headroomOverlay />
        </div>,
      );
      await waitFor(() => doc.querySelectorAll(".activity-events button").length === 8, "Missing event cards");
      const list = doc.querySelector<HTMLElement>(".activity-events")!;
      const cards = [...list.querySelectorAll("button")];
      const markers = [...doc.querySelectorAll(".activity-plot [data-event] circle")];
      const inView = (button: HTMLButtonElement) => {
        const card = button.getBoundingClientRect();
        const strip = list.getBoundingClientRect();
        return card.left >= strip.left - 1 && card.right <= strip.left + list.clientWidth + 1 &&
          card.top >= strip.top - 1 && card.bottom <= strip.top + list.clientHeight + 1;
      };
      assert(!inView(cards[7]), "Fixture did not place the last card outside the visible list");
      const pageTop = doc.defaultView!.scrollY;
      // Two markers share each date. Move between providers on the last day, then back to the start.
      for (const index of [7, 6, 0]) {
        markers[index].dispatchEvent(new MouseEvent("click", { bubbles: true }));
        const card = cards[index];
        await waitFor(() => card.getAttribute("aria-pressed") === "true" && inView(card),
          `Quota marker ${index + 1} did not reveal its card at ${width}px`);
        assert(list.querySelectorAll('[aria-pressed="true"]').length === 1, "Multiple cards stayed highlighted");
        const active = doc.defaultView!.getComputedStyle(card);
        const idle = doc.defaultView!.getComputedStyle(cards[1]);
        assert(active.borderColor !== idle.borderColor && active.backgroundColor !== idle.backgroundColor,
          "Selected card did not receive its active border and background");
        assert(doc.defaultView!.scrollY === pageTop, "Selecting a quota marker scrolled the page");
        assert(doc.querySelector('.activity-tools [aria-pressed="true"]')?.textContent === "All agents",
          "Selecting a quota marker changed the headroom filter");
      }
      // Selecting the column itself outlines and reveals every event of that day.
      const outlined = () => cards.flatMap((card, i) => card.getAttribute("aria-current") === "true" ? [i] : []).join();
      const border = (card: Element) => doc.defaultView!.getComputedStyle(card).borderColor;
      const idleBorder = border(cards[4]);
      const clickColumn = (marker: number) => {
        const badge = markers[marker].getBoundingClientRect();
        doc.querySelector(".activity-plot svg")!.dispatchEvent(new MouseEvent("click",
          { bubbles: true, clientX: badge.left + badge.width / 2 }));
      };
      clickColumn(6);
      await waitFor(() => outlined() === "6,7" && inView(cards[6]) && inView(cards[7]),
        `Selecting a day did not reveal its event cards at ${width}px`);
      assert(!list.querySelector('[aria-pressed="true"]'), "Selecting a day picked one of its events");
      assert(border(cards[6]) !== idleBorder && border(cards[7]) !== idleBorder && border(cards[0]) === idleBorder,
        "Only the selected day's cards should have a highlighted border");
      assert(doc.defaultView!.scrollY === pageTop, "Selecting a day scrolled the page");
      clickColumn(6);
      await waitFor(() => outlined() === "" && border(cards[6]) === idleBorder, "Deselecting a day left its cards outlined");
    } finally {
      fixtureRoot.unmount();
      remove();
    }
  }
});

await test("provider bars share a floor and quiet days retain quota events on small screens", async () => {
  const { doc, root: fixtureRoot, remove } = frameRoot(390);
  try {
    const now = Date.parse("2026-12-12T14:00:00Z");
    const days = antigravityDailyRows(now);
    const rows = [days[0], days[3]].map((row) => ({
      ...row, agents: [...row.agents!, { ...row.agents![0], agent: "codex" }],
    }));
    fixtureRoot.render(
      <div className="panel">
        <ProviderTimeline rows={rows} projectActivity={[]} activeProvider={null}
          quotaHistory={antigravityQuotaHistory(now)} timeZone="UTC" emptyText="No activity" headroomOverlay />
      </div>,
    );
    const bars = () => [...doc.querySelectorAll<SVGRectElement>(".activity-plot rect[data-provider]")];
    await waitFor(() => bars().length === 4, "Expected two provider bars on each active day");
    const [first, second] = bars();
    assert(first.x.baseVal.value !== second.x.baseVal.value, "Provider bars overlap");
    const floor = (bar: SVGRectElement) => bar.y.baseVal.value + bar.height.baseVal.value;
    assert(bars().every((bar) => Math.abs(floor(bar) - floor(first)) < 0.01), "Provider bars do not start at the same zero");
    const event = doc.querySelector<HTMLButtonElement>(".activity-events button");
    assert(event, "An event on a day without activity disappeared");
    event.click();
    await waitFor(() => doc.querySelector(".activity-detail strong")?.textContent === "0 tokens", "Quiet day showed a different day's tokens");
    const byAgent = [...doc.querySelectorAll<HTMLButtonElement>(".activity-toolbar button")].find((b) => b.textContent === "By agent")!;
    byAgent.click();
    await waitFor(() => doc.querySelectorAll(".activity-plot [data-panel]").length === 2 && !!doc.querySelector('[data-panel="codex"]'), "Agents did not get separate rows");
    const [a, , b] = bars();
    assert(a.height.baseVal.value === b.height.baseVal.value, "Equal usage should have equal height across agent rows");
    assert(doc.documentElement.scrollWidth <= 391, "The chart widened the mobile viewport");
  } finally {
    fixtureRoot.unmount();
    remove();
    localStorage.removeItem(activityDisplayStorageKey);
  }
});

await test("refreshing a shorter timeline clears stale hover and keeps quota-only providers and quiet edges", async () => {
  const { doc, root: fixtureRoot, remove } = frameRoot(1000);
  const now = Date.parse("2026-07-12T14:00:00Z");
  const days = antigravityDailyRows(now).map(day => ({
    ...day, agent: "codex", agents: day.agents!.map(row => ({ ...row, agent: "codex" })),
  }));
  const show = (rows: typeof days, bounded = false, codexOnly = false) => fixtureRoot.render(
    <ProviderTimeline rows={rows} projectActivity={[]} activeProvider={codexOnly ? "codex" : null}
      dateRange={bounded ? { from: days[0].period, to: days[3].period } : null}
      quotaHistory={antigravityQuotaHistory(now)} timeZone="UTC" emptyText="No activity" headroomOverlay />,
  );
  try {
    show(days);
    const plot = () => doc.querySelector<SVGSVGElement>(".activity-plot svg");
    await waitFor(() => plot()?.getAttribute("aria-valuemax") === "4", "Missing days");
    const edge = plot()!.getBoundingClientRect().right - 2;
    plot()!.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: edge, pointerType: "mouse" }));
    await waitFor(() => plot()?.getAttribute("aria-valuenow") === "4", "Last day did not preview");
    // With observations still present, All time keeps their days after usage shrinks.
    show(days.slice(0, 2));
    await waitFor(() => doc.querySelectorAll("rect[data-provider]").length === 2, "Usage did not update");
    assert(plot()?.getAttribute("aria-valuemax") === "4", "All time dropped trailing quota readings");
    // Now both the activity and the quota history have shrunk.
    fixtureRoot.render(<ProviderTimeline rows={days.slice(0, 2)} projectActivity={[]} activeProvider={null}
      quotaHistory={undefined} timeZone="UTC" emptyText="No activity" headroomOverlay />);
    await waitFor(() => plot()?.getAttribute("aria-valuemax") === "2", "Shorter series did not render");
    assert(plot()?.getAttribute("aria-valuenow") === "0", "Removed day stayed active");
    const lines = () => doc.querySelectorAll('g[data-window][data-provider="antigravity"]').length;
    for (const rows of [days.slice(0, 2), days.slice(-1), []]) {
      show(rows, true);
      await waitFor(() => doc.querySelectorAll('rect[data-provider]').length === rows.length &&
        plot()?.getAttribute("aria-valuemax") === "4", "Selected period lost its quiet days");
      assert(lines() === 2 && !!doc.querySelector("[data-event]"), "A quota-only provider disappeared");
    }
    show(days, true, true);
    await waitFor(() => lines() === 0 && !doc.querySelector("[data-event]"), "Filtered provider retained quotas");
  } finally {
    fixtureRoot.unmount();
    remove();
  }
});

await test("hiding cache preserves cache-only costs in the graph and pinned provider detail", async () => {
  const { doc, root: fixtureRoot, remove } = frameRoot(1000);
  const day = antigravityDailyRows()[0];
  const base = { ...day.agents![0], modelBreakdowns: [], outputTokens: 0 };
  const cache = { ...base, agent: "claude", inputTokens: 0, cacheReadTokens: 1_000_000, totalTokens: 1_000_000, totalCost: 0.30 };
  const codex = { ...base, agent: "codex", inputTokens: 100_000, cacheReadTokens: 0, totalTokens: 100_000, totalCost: 0.20 };
  localStorage.setItem(activityDisplayStorageKey, JSON.stringify({ cost: true }));
  try {
    for (const agents of [[cache, codex], [cache]]) {
      const inputTokens = agents.length === 2 ? 100_000 : 0;
      const totalCost = agents.length === 2 ? 0.50 : 0.30;
      const row = withoutCacheMetricRow({ ...cache, agents, inputTokens, totalTokens: inputTokens + 1_000_000, totalCost });
      fixtureRoot.render(<ProviderTimeline rows={[row]} projectActivity={[]} activeProvider={null}
        quotaHistory={undefined} timeZone="UTC" emptyText="No activity" />);
      const amount = "$" + totalCost.toFixed(2);
      await waitFor(() => doc.querySelector(".activity-reading b")?.textContent === amount, "Lost cache costs in chart");
      doc.querySelector(".activity-plot svg")!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
      await waitFor(() => doc.querySelector(".activity-models .tooltip-columns:nth-child(2)")?.textContent?.includes(amount) === true,
        "Lost cache costs in pinned provider detail");
      assert(doc.querySelector(".activity-total strong")?.textContent === inputTokens.toLocaleString() + " tokens", "Hidden tokens were counted");
    }
  } finally {
    fixtureRoot.unmount();
    remove();
    localStorage.removeItem(activityDisplayStorageKey);
  }
});

await test("a headroom line with readings on one day shows as a dot", async () => {
  localStorage.removeItem("usage-observatory:headroom-lines");
  const { doc, root: fixtureRoot, remove } = frameRoot(1280);
  try {
    const history = antigravityQuotaHistory();
    const series = history.series ?? [];
    const lastDay = Math.max(...series.map((point) => point.capturedAt));
    const oneDay = { ...history, series: series.filter((point) => lastDay - point.capturedAt < 12 * 3_600_000) };
    fixtureRoot.render(
      <ChartPinProvider>
        <div className="panel">
          <ProviderTimeline
            rows={antigravityDailyRows()}
            projectActivity={[]}
            activeProvider={null}
            quotaHistory={oneDay}
            timeZone="UTC"
            emptyText="No activity"
            headroomOverlay
          />
        </div>
      </ChartPinProvider>,
    );
    await waitFor(
      () => Boolean(doc.querySelector('.activity-plot [data-window="headroom"][data-provider="antigravity"] circle')),
      "The single-day Antigravity weekly headroom was not drawn as a dot",
    );
  } finally {
    fixtureRoot.unmount();
    remove();
    localStorage.removeItem("usage-observatory:headroom-lines");
  }
});

await test("Antigravity draws weekly and five-hour headroom lines and reach markers on the activity chart", async () => {
  localStorage.removeItem(activityDisplayStorageKey);
  localStorage.removeItem("usage-observatory:headroom-lines");
  const { doc, root: fixtureRoot, remove } = frameRoot(1280);
  try {
    fixtureRoot.render(
      <ChartPinProvider>
        <div className="panel">
          <ProviderTimeline
            rows={antigravityDailyRows()}
            projectActivity={[]}
            activeProvider={null}
            quotaHistory={antigravityQuotaHistory()}
            timeZone="UTC"
            emptyText="No activity"
            headroomOverlay
          />
        </div>
      </ChartPinProvider>,
    );
    const button = (label: string) => [...doc.querySelectorAll<HTMLButtonElement>(".activity-graph button")]
      .find((el) => el.textContent === label)!;
    const line = (key: string) => doc.querySelector(`.activity-plot [data-window="${key}"][data-provider="antigravity"] path`);
    await waitFor(() => Boolean(line("headroom")), "Weekly line did not render");
    assert(Boolean(doc.querySelector('[data-panel="headroom"]')), "The default plot did not separate headroom from usage");
    assert(!line("headroom")!.hasAttribute("stroke-dasharray"), "Weekly line should be solid");
    assert(line("fiveHourHeadroom")?.getAttribute("stroke-dasharray") === "2 5", "Five-hour line should be dotted");
    button("5h daily low").click();
    await waitFor(() => !line("fiveHourHeadroom"), "Five-hour line did not switch off");
    button("5h daily low").click();
    await waitFor(() => Boolean(line("fiveHourHeadroom")), "Five-hour line did not switch on");
    const saved = JSON.parse(localStorage.getItem("usage-observatory:headroom-lines") ?? "null");
    assert(saved?.shown?.includes("fiveHourHeadroomAntigravity") && saved?.known?.includes("headroomAntigravity"), "Headroom choice was not saved");
    assert([...doc.querySelectorAll(".activity-plot text")].some((tick) => tick.textContent === "100%"), "Missing headroom axis");
    const eventButton = doc.querySelector<HTMLButtonElement>(".activity-events button")!;
    const detail = () => doc.querySelector(".activity-detail strong")?.textContent;
    const wholePeriod = detail();
    assert(wholePeriod === (649000).toLocaleString() + " tokens", "Incorrect overall total");
    assert(doc.querySelector(".activity-total")?.textContent === wholePeriod + " (649K)", "Compact summary missing");
    const split = () => [...doc.querySelectorAll(".activity-detail > .activity-token-types dd")]
      .map((dd) => dd.firstChild?.textContent);
    assert(split().join("/") === [40000, 9000, 600000, 0].map((n) => n.toLocaleString()).join("/"), "Period type totals incorrect");
    eventButton.click();
    await waitFor(() => eventButton.getAttribute("aria-pressed") === "true" && detail() !== wholePeriod, "Event did not focus the day");
    eventButton.click();
    await waitFor(() => eventButton.getAttribute("aria-pressed") === "false" && detail() === wholePeriod, "Clicking the same event did not restore all days");
    const surface = doc.querySelector<SVGSVGElement>(".activity-plot svg")!;
    const box = surface.getBoundingClientRect();
    const hover = { bubbles: true, clientX: box.right - 65, clientY: box.top + box.height / 2 };
    surface.dispatchEvent(new PointerEvent("pointermove", hover));
    await waitFor(() => detail() === (259600).toLocaleString() + " tokens", "Hover did not update the inline token total");
    const reading = doc.querySelector(".activity-reading")!.textContent!;
    assert(reading.includes("Week at close 60%") && reading.includes("5h low 72%"), "Inline headroom values incorrect");
    assert(!doc.querySelector(".provider-tooltip,.pinnable-chart-tooltip"), "The activity graph opened a floating window");
    surface.dispatchEvent(new MouseEvent("click", hover));
    surface.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
    await waitFor(() => Boolean(doc.querySelector(".activity-models")), "A selected point lost its inline model details");
    assert(!!doc.querySelector(".activity-pin") && doc.querySelector(".activity-scope span")?.textContent === "Pinned", "Missing pin at chart or tables");
    surface.dispatchEvent(new PointerEvent("pointermove", { ...hover, clientX: box.left + 65 }));
    await settle(80);
    assert(detail() === (259600).toLocaleString() + " tokens", "Moving the pointer changed pinned details");
    assert(split().join("/") === [16000, 3600, 240000, 0].map((n) => n.toLocaleString()).join("/"), "Pinned type totals incorrect");
    doc.querySelector<HTMLElement>(".activity-provider-row")!.click();
    assert(!!doc.querySelector(".activity-providers details[open] dd"), "Provider split did not open");
    surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor(() => detail() === wholePeriod, "Escape did not clear the selection");
    assert(!doc.querySelector(".activity-pin,.activity-scope span"), "Pin remained after returning to the whole period");
    assert(doc.querySelector(".activity-plot [data-event] text")?.textContent === "1", "Quota event was not numbered");
    button("Quota events").click();
    await waitFor(() => !doc.querySelector(".activity-events,.activity-plot [data-event]"), "Event controls and guides got out of sync");
    button("Overlay").click();
    await waitFor(() => Boolean(doc.querySelector('[data-panel="usage"] [data-window]')), "Overlay did not place the lines on the bar chart");
    button("By agent").click();
    await waitFor(() => Boolean(doc.querySelector('[data-panel="antigravity"] [data-window]')), "Missing agent chart");
    button("Cost").click();
    await waitFor(() => doc.querySelector(".activity-reading b")?.textContent?.startsWith("$") === true, "Cost measure did not update");
    assert(detail() === wholePeriod, "Cost mode lost the token counts");
  } finally {
    fixtureRoot.unmount();
    remove();
    localStorage.removeItem(activityDisplayStorageKey);
    localStorage.removeItem("usage-observatory:headroom-lines");
  }
});

await test("Appearance shows Antigravity in Google Blue and the Google label in Google Green, both adjustable", async () => {
  localStorage.removeItem("usage-observatory:provider-colors");
  const appRoot = createRoot(rootElement);
  const property = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim().toLowerCase();
  try {
    appRoot.render(<App />);
    await waitFor(() => Boolean(document.querySelector(".appearance-button")), "App did not load");
    click(".appearance-button");
    const input = (label: string) => document.querySelector<HTMLInputElement>(`.appearance-modal input[aria-label="${label} color"]`);
    await waitFor(() => Boolean(input("Antigravity")) && Boolean(input("Google")), "The Antigravity and Google colour controls did not render");
    assert(input("Antigravity")!.value === "#4285f4", `Antigravity did not default to Google Blue: ${input("Antigravity")!.value}`);
    assert(input("Google")!.value === "#34a853", `Google did not default to Google Green: ${input("Google")!.value}`);
    assert(property("--color-provider-antigravity") === "#4285f4" && property("--color-provider-google") === "#34a853", "The runtime provider colours did not match their defaults");
    enter('.appearance-modal input[aria-label="Google color"]', "#fbbc05");
    enter('.appearance-modal input[aria-label="Antigravity color"]', "#1a73e8");
    await waitFor(() => property("--color-provider-google") === "#fbbc05", "Changing the Google colour did not reach the page");
    await waitFor(() => property("--color-provider-antigravity") === "#1a73e8", "Changing the Antigravity colour did not reach the page");
    const saved = JSON.parse(localStorage.getItem("usage-observatory:provider-colors") ?? "{}");
    assert(saved.google === "#fbbc05" && saved.antigravity === "#1a73e8", "The adjusted Google colours were not saved");
    enter('.appearance-modal input[aria-label="Google color"]', "#34a853");
    enter('.appearance-modal input[aria-label="Antigravity color"]', "#4285f4");
    await waitFor(() => property("--color-provider-google") === "#34a853", "The Google colour did not return to its default");
  } finally {
    appRoot.unmount();
    localStorage.removeItem("usage-observatory:provider-colors");
    document.documentElement.style.removeProperty("--color-provider-google");
    document.documentElement.style.removeProperty("--color-provider-antigravity");
  }
});

// Exercise the real hook with controlled network failures and retry timers. Other browser timers
// keep running normally, and no quota request from these fixtures reaches the server.
async function quotaRetryFixture(run: (fixture: {
  requests: string[][];
  timers: Map<number, { callback: () => void; delay: number }>;
  request: (ids: string[]) => Promise<void>;
  renderVersion: (version: string) => void;
  retry: () => Promise<number>;
}) => Promise<void>) {
  const originalFetch = window.fetch;
  const originalTimeout = window.setTimeout;
  const originalClearTimeout = window.clearTimeout;
  const timers = new Map<number, { callback: () => void; delay: number }>();
  const requests: string[][] = [];
  let timerId = -1;
  let hook: ReturnType<typeof useSessionQuotaContexts> | undefined;
  const fixtureRoot = createRoot(rootElement);
  const flush = () => new Promise<void>((resolve) => originalTimeout(resolve, 0));
  function Harness({ version }: { version: string }) {
    hook = useSessionQuotaContexts(useCallback(() => version, [version]));
    return null;
  }
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (input !== "/api/session-quota-contexts") return originalFetch(input, init);
    requests.push((JSON.parse(String(init?.body)) as { sessionIds: string[] }).sessionIds);
    return new Response("{}", { status: 503 });
  }) as typeof window.fetch;
  window.setTimeout = ((handler: TimerHandler, delay?: number, ...args: unknown[]) => {
    if (typeof handler === "function" && quotaRetryDelaysMs.includes(delay ?? -1)) {
      const id = timerId--;
      timers.set(id, { callback: () => handler(...args), delay: delay! });
      return id;
    }
    return originalTimeout(handler, delay, ...args);
  }) as typeof window.setTimeout;
  window.clearTimeout = ((id?: number) => {
    if (id !== undefined && timers.delete(id)) return;
    originalClearTimeout(id);
  }) as typeof window.clearTimeout;
  const renderVersion = (version: string) => fixtureRoot.render(<Harness version={version} />);
  try {
    renderVersion("v1");
    await waitFor(() => Boolean(hook), "Quota retry hook did not mount");
    await run({
      requests, timers, renderVersion,
      request: async (ids) => { hook!.request(ids); await flush(); },
      retry: async () => {
        const entry = timers.entries().next().value;
        assert(entry, "Expected a scheduled quota retry");
        const [id, timer] = entry;
        timers.delete(id);
        timer.callback();
        await flush();
        return timer.delay;
      },
    });
  } finally {
    fixtureRoot.unmount();
    window.fetch = originalFetch;
    window.setTimeout = originalTimeout;
    window.clearTimeout = originalClearTimeout;
  }
}

await test("a new quota reading version receives a fresh retry budget", async () => {
  await quotaRetryFixture(async ({ request, retry, requests, timers, renderVersion }) => {
    await request(["old"]);
    for (const delay of quotaRetryDelaysMs) assert(await retry() === delay, "Quota retry used the wrong delay");
    assert(requests.length === 4 && timers.size === 0, "Quota retry budget was not exhausted");
    renderVersion("v2");
    await waitFor(() => requests.length === 5, "Changed quota reading was not requested");
    for (const delay of quotaRetryDelaysMs) assert(await retry() === delay, "New version did not reset its retry budget");
    assert(Number(requests.length) === 8 && Number(timers.size) === 0, "New version exceeded its retry budget");
  });
});
await test("an exhausted quota session does not consume another session's retries", async () => {
  await quotaRetryFixture(async ({ request, retry, requests, timers }) => {
    await request(["old"]);
    for (const delay of quotaRetryDelaysMs) assert(await retry() === delay, "Quota retry used the wrong delay");
    await request(["old", "new"]);
    for (const delay of quotaRetryDelaysMs) {
      assert(await retry() === delay, "New session did not receive its retry budget");
      assert(JSON.stringify(requests.at(-1)) === '["new"]', "Exhausted session joined the new session's retries");
    }
    assert(timers.size === 0, "Quota session exceeded its retry budget");
  });
});
// In-app update UI against mocked `/api/update/*` sequences. Nothing reaches a real launcher.
const baseCheck: UpdateCheck = {
  id: "11111111-1111-4111-8111-111111111111", checkedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(),
  branch: "main", upstream: "origin/main", remoteDisplay: "git@github.com:owner/repo.git", head: "a".repeat(40), target: "b".repeat(40),
  relationship: "behind", state: "eligible", reason: null, eligible: true, dirty: false, ahead: 0, behind: 2, blockers: [], paths: [],
  currentVersion: "1.0.0", targetVersion: "1.1.0", incomingCommits: [{ sha: "b".repeat(40), subject: "feat: fixture change" }],
  dependenciesChanged: false, migrationsChanged: false, launcherChanged: false, protocolCompatible: true,
};
const baseJob: UpdateJob = {
  id: "22222222-2222-4222-8222-222222222222", checkId: baseCheck.id, from: "a".repeat(40), target: "b".repeat(40), phase: "installing",
  gitState: "target", installComplete: false, buildComplete: false, startupAttempted: false, launcherRestartRequired: false,
  startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), retryable: false,
};
const baseStatus: UpdateStatus = {
  managed: true, mode: "prod", canApply: true, blockingReason: null, running: { commit: "a".repeat(40), version: "1.0.0", bootId: "boot", startedAt: null },
  check: null, job: null, schemaAhead: false, backupPath: null, autoCheckDue: false, launcherRestartRequired: false,
};
type Step = UpdateStatus | "offline";
function updateFixture(options: { statuses: Step[]; check?: Partial<UpdateCheck>; applyStatus?: number; storage?: Map<string, string> }) {
  const calls: string[] = [];
  let index = 0;
  const reloads: number[] = [];
  // Pass the same map to a second fixture to model the page after its reload.
  const storage = options.storage ?? new Map<string, string>();
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    calls.push(`${init?.method ?? "GET"} ${path}`);
    if (path === "/api/update/status") {
      const step = options.statuses[Math.min(index++, options.statuses.length - 1)];
      if (step === "offline") throw new TypeError("Failed to fetch");
      return Response.json(step);
    }
    if (path === "/api/update/check") return Response.json({ ...baseCheck, ...options.check });
    if (path === "/api/update/apply") return Response.json({ job: baseJob }, { status: options.applyStatus ?? 202 });
    if (path === "/api/update/retry") return Response.json({ job: { ...baseJob, phase: "building" } }, { status: 202 });
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  const fixtureRoot = createRoot(rootElement);
  function Harness() {
    const update = useUpdate({ fetch: fetcher, reload: () => reloads.push(Date.now()), storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => void storage.set(key, value) }, appCommit: "a".repeat(40), hostname: "127.0.0.1" });
    return <aside><UpdateControl update={update} /></aside>;
  }
  fixtureRoot.render(<Harness />);
  return { calls, reloads, storage, unmount: () => fixtureRoot.unmount() };
}
const buttonText = () => document.querySelector(".update-button")?.textContent ?? "";
const detailsText = () => document.querySelector("#update-details")?.textContent ?? "";

await test("update: check, one apply click, reconnect, and a single reload", async () => {
  const active = { ...baseStatus, job: baseJob };
  const done = { ...baseStatus, job: { ...baseJob, phase: "complete" as const } };
  const fixture = updateFixture({ statuses: [baseStatus, baseStatus, active, "offline", active, done, done] });
  try {
    await waitFor(() => buttonText() === "Check for updates", "Idle label missing");
    click(".update-button");
    await waitFor(() => buttonText() === "Update and restart", "Eligible check did not offer the update");
    assert(detailsText().includes("feat: fixture change"), "Incoming commits missing from details");
    click(".update-button");
    await waitFor(() => fixture.calls.includes("POST /api/update/apply"), "Apply was not requested");
    await waitFor(() => detailsText().includes("Restarting — reconnecting"), "A lost connection during the restart was not shown as reconnecting");
    await waitFor(() => fixture.reloads.length === 1, "Completed update did not reload");
  } finally { fixture.unmount(); }
  // The reloaded page sees the same completed job again and must not reload a second time.
  const reloaded = updateFixture({ statuses: [active, done], storage: fixture.storage });
  try {
    const statusReads = () => reloaded.calls.filter((call) => call === "GET /api/update/status").length;
    await waitFor(() => statusReads() >= 2, "The reloaded page did not read the completed job");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert(reloaded.reloads.length === 0, "Completed update reloaded more than once");
  } finally { reloaded.unmount(); }
});

await test("update: one button; focus shows information without a check, and Escape closes it", async () => {
  const fixture = updateFixture({ statuses: [baseStatus] });
  try {
    await waitFor(() => buttonText() === "Check for updates", "Idle label missing");
    assert(document.querySelectorAll(".update-control > button").length === 1, "The control has more than one button");
    document.querySelector<HTMLButtonElement>(".update-button")!.focus();
    await waitFor(() => detailsText().includes("Running v1.0.0"), "Focus did not show the information panel");
    assert(!fixture.calls.includes("POST /api/update/check"), "Showing information started a check");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor(() => !document.querySelector("#update-details"), "Escape did not close the panel");
  } finally { fixture.unmount(); }
});

await test("update: a finished update is named only while its version is running", async () => {
  const job = { ...baseJob, phase: "complete" as const };
  const open = async (status: UpdateStatus) => {
    const fixture = updateFixture({ statuses: [status] });
    try {
      await waitFor(() => buttonText() === "Check for updates", "Idle label missing");
      document.querySelector<HTMLButtonElement>(".update-button")!.focus();
      await waitFor(() => detailsText().includes("Running v1.0.0"), "Focus did not show the information panel");
      return detailsText();
    } finally { fixture.unmount(); }
  };
  const current = { ...baseStatus, job: { ...job, target: "a".repeat(40) } };
  assert((await open(current)).includes("Updated to aaaaaaa."), "The update that installed the running version was not named");
  const older = await open({ ...baseStatus, job });
  assert(!older.includes("Updated to"), "An older update was shown as the running version");
  assert(older.includes("Not checked yet"), "The panel did not offer a check in place of the older update");
  const restart = await open({ ...baseStatus, job, launcherRestartRequired: true });
  assert(!restart.includes("Updated to") && restart.includes("Restart the app once"), "The launcher restart note was lost");
});

await test("update: a due background check makes Update the only click", async () => {
  const fixture = updateFixture({ statuses: [{ ...baseStatus, autoCheckDue: true }, baseStatus] });
  try {
    await waitFor(() => buttonText() === "Update and restart", "Background check did not run");
    assert(!document.querySelector("#update-details"), "Background check opened the details panel");
  } finally { fixture.unmount(); }
});

const stateTexts: Array<[Partial<UpdateCheck>, string]> = [
  [{ state: "up-to-date", relationship: "equal", eligible: false }, "Up to date"],
  [{ state: "ahead", relationship: "ahead", ahead: 2, eligible: false }, "2 commits ahead"],
  [{ state: "diverged", relationship: "diverged", eligible: false }, "have diverged"],
  [{ state: "dirty", eligible: false, dirty: true, paths: ["src/App.tsx"] }, "src/App.tsx"],
  [{ state: "collision", eligible: false, paths: ["dist/x.js"] }, "would overwrite"],
  [{ state: "git-busy", eligible: false, paths: ["MERGE_HEAD"] }, "Git operation is in progress"],
  [{ state: "unsupported", reason: "unsupported/not-main", branch: "feature", eligible: false }, "Switch to main yourself"],
  [{ state: "failed", reason: "failed/auth", eligible: false }, "could not authenticate"],
  [{ state: "incompatible", eligible: false }, "newer launcher"],
];
await test("update: every check state shows a specific reason", async () => {
  for (const [check, text] of stateTexts) {
    const fixture = updateFixture({ statuses: [baseStatus], check });
    try {
      await waitFor(() => buttonText() === "Check for updates", "Idle label missing");
      click(".update-button");
      await waitFor(() => detailsText().includes(text), `${check.state} did not show "${text}"`);
      assert(buttonText() === "Check for updates", `${check.state} offered an update`);
    } finally { fixture.unmount(); }
  }
});

await test("update: dev and remote-restricted servers show manual guidance instead of apply", async () => {
  for (const [status, text] of [[{ ...baseStatus, managed: false, mode: "dev" as const, canApply: false, blockingReason: "dev" as const }, "git pull --ff-only"], [{ ...baseStatus, canApply: false, blockingReason: "remote-restricted" as const }, "only from this computer"]] as const) {
    const fixture = updateFixture({ statuses: [status] });
    try {
      await waitFor(() => buttonText() === "Check for updates", "Idle label missing");
      click(".update-button");
      await waitFor(() => detailsText().includes(text), `Missing guidance: ${text}`);
      assert(buttonText() === "Check for updates", "A non-applicable server offered the update");
    } finally { fixture.unmount(); }
  }
});

await test("update: a failed job shows its Git state, log, backup, and Retry", async () => {
  const failed = { ...baseStatus, job: { ...baseJob, phase: "failed" as const, failedPhase: "installing" as const, retryable: true, backupPath: "/tmp/pre-update.db", failure: { code: "install-failed", message: "install exited with 1", logTail: ["error: lockfile mismatch"] } } };
  const fixture = updateFixture({ statuses: [failed, failed, { ...baseStatus, job: { ...baseJob, phase: "complete" } }] });
  try {
    await waitFor(() => Boolean(document.querySelector(".update-button")), "Control missing");
    document.querySelector<HTMLButtonElement>(".update-button")!.focus();
    await waitFor(() => detailsText().includes("lockfile mismatch"), "Log tail missing");
    assert(detailsText().includes("at the new version") && detailsText().includes("/tmp/pre-update.db"), "Git state or backup missing");
    const retry = [...document.querySelectorAll<HTMLButtonElement>("#update-details button")].find((button) => button.textContent === "Retry");
    assert(retry, "Retry missing");
    retry.click();
    await waitFor(() => fixture.calls.includes("POST /api/update/retry"), "Retry was not requested");
  } finally { fixture.unmount(); }
});

await test("update: the open panel dims the app except the update control and the status card", async () => {
  const appRoot = createRoot(rootElement);
  try {
    appRoot.render(<App />);
    await waitFor(() => Boolean(document.querySelector("aside .update-button")), "Sidebar update control missing");
    document.querySelector<HTMLButtonElement>("aside .update-button")!.focus();
    await waitFor(() => Boolean(document.querySelector(".app-shell.update-focus")), "The overlay did not appear");
    const blurred = (selector: string) => getComputedStyle(document.querySelector(selector)!).filter.includes("blur");
    await waitFor(() => blurred("aside nav"), "Navigation was not blurred");
    assert(!blurred("aside .update-control") && !blurred("aside .side-status"), "The update control or status card was blurred");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor(() => !document.querySelector(".app-shell.update-focus"), "Escape did not remove the overlay");
  } finally { appRoot.unmount(); }
});

const activeService: BackgroundServiceStatus = {
  state: "active", message: null, pid: 1, atLogin: false, restartOnCrash: false, canChange: true, crashOptionRestarts: true, restarting: false, restartError: null,
};
/** Opens the dialog from the sidebar of the real app. `reply` answers `/api/service`. */
async function withServiceDialog(reply: (method: string, body: unknown) => Response, run: (posts: unknown[]) => Promise<void>) {
  const originalFetch = window.fetch;
  const posts: unknown[] = [];
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== "/api/service") return originalFetch(input, init);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (init?.method === "POST") posts.push(body);
    return reply(init?.method ?? "GET", body);
  }) as typeof fetch;
  const appRoot = createRoot(rootElement);
  try {
    appRoot.render(<App />);
    await waitFor(() => Boolean(document.querySelector('aside button[aria-label="Background service"]')), "Sidebar button missing");
    click('aside button[aria-label="Background service"]');
    await waitFor(() => Boolean(document.querySelector(".service-modal")), "Dialog did not open");
    await run(posts);
  } finally {
    appRoot.unmount();
    window.fetch = originalFetch;
  }
}
const serviceText = () => document.querySelector(".service-modal")?.textContent ?? "";
const serviceSwitch = (name: string) => [...document.querySelectorAll<HTMLButtonElement>(".service-modal [role=switch]")]
  .find((node) => document.getElementById(node.getAttribute("aria-labelledby")!)?.textContent === name);
const switchedOn = (name: string) => serviceSwitch(name)?.getAttribute("aria-checked") === "true";

await test("background service: a switch saves at once, and a restart is followed until the app is back", async () => {
  let current = activeService;
  let reads = 0;
  await withServiceDialog((method, body) => {
    if (method === "POST") {
      const change = body as Partial<BackgroundServiceStatus>;
      if ("restartOnCrash" in change) {
        reads = 0;
        const answer = Response.json({ ...current, restarting: true }, { status: 202 });
        current = { ...current, ...change, pid: 2 };
        return answer;
      }
      current = { ...current, ...change };
    } else if (current.pid === 2 && ++reads === 1) throw new TypeError("Failed to fetch");
    return Response.json(current);
  }, async (posts) => {
    await waitFor(() => Boolean(serviceSwitch("Start at login")), "Switches missing");
    assert(!switchedOn("Start at login") && !switchedOn("Restart after a crash"), "An option looked on before it was");
    // The dialog takes the focus one frame after it opens.
    await waitFor(() => Boolean(document.activeElement?.closest(".service-modal")), "The dialog did not take the focus");
    serviceSwitch("Start at login")!.focus();
    serviceSwitch("Start at login")!.click();
    await waitFor(() => switchedOn("Start at login"), "Start at login did not turn on");
    assert(document.activeElement === serviceSwitch("Start at login"), "The switch lost the focus");
    serviceSwitch("Restart after a crash")!.click();
    await waitFor(() => serviceText().includes("Restarting the app"), "The restart was not shown");
    serviceSwitch("Start at login")!.click();
    await waitFor(() => switchedOn("Restart after a crash"), "The option was not on after the restart");
    assert(!serviceText().includes("Restarting the app") && !document.querySelector(".service-modal [role=alert]"), "The restart did not end cleanly");
    assert(JSON.stringify(posts) === '[{"atLogin":true},{"restartOnCrash":true}]', `Unexpected requests: ${JSON.stringify(posts)}`);
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await waitFor(() => !document.querySelector(".service-modal"), "Escape did not close the dialog");
  });
});

await test("background service: a refused change shows its reason and leaves the switch alone", async () => {
  await withServiceDialog((method) => method === "POST" ? Response.json({ error: "job-active", message: "An update is running." }, { status: 409 }) : Response.json(activeService), async () => {
    await waitFor(() => Boolean(serviceSwitch("Start at login")), "Switches missing");
    serviceSwitch("Start at login")!.click();
    await waitFor(() => serviceText().includes("An update is running."), "The reason was not shown");
    assert(!switchedOn("Start at login"), "A refused change looked applied");
  });
});

await test("background service: an app that cannot change it says why, without usable switches", async () => {
  for (const [status, text] of [
    [{ ...activeService, state: "inactive" as const }, "bun run service start"],
    [{ ...activeService, state: "inactive" as const, message: "belongs to another checkout: /other" }, "/other"],
    [{ ...activeService, state: "unsupported" as const }, "needs macOS"],
    [{ ...activeService, state: "failed" as const, message: "launchctl failed" }, "launchctl failed"],
    [{ ...activeService, canChange: false }, "only from the computer"],
  ] as const) {
    await withServiceDialog(() => Response.json(status), async (posts) => {
      await waitFor(() => serviceText().includes(text), `Missing explanation: ${text}`);
      serviceSwitch("Start at login")?.click();
      assert(posts.length === 0, "A read-only dialog sent a change");
    });
  }
});

await test("update: recovery is visible when the dashboard request fails", async () => {
  const originalFetch = window.fetch;
  const failed = { ...baseStatus, job: { ...baseJob, phase: "failed" as const, failedPhase: "verifying" as const, retryable: true, failure: { code: "startup-failed", message: "The new server exited with 3", logTail: [] } } };
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => String(input) === "/api/update/status" ? Response.json(failed) : originalFetch(input, init)) as typeof fetch;
  await state("offline");
  const appRoot = createRoot(rootElement);
  try {
    appRoot.render(<App />);
    await waitFor(() => Boolean(document.querySelector(".error-state")), "Offline screen missing");
    await waitFor(() => document.querySelector(".error-state")?.textContent?.includes("The new server exited with 3") === true, "Update recovery missing from the offline screen");
  } finally {
    appRoot.unmount();
    window.fetch = originalFetch;
    await state("healthy");
  }
});

await test("insights retry a failed read when the index advances again", async () => {
  const originalFetch = window.fetch;
  const probe = createRoot(rootElement);
  const { rateCard, unpricedModels, collectedAt } = dashboardFixture();
  let requests = 0;
  window.fetch = (async (_input: RequestInfo | URL) => {
    requests++;
    return requests === 2 ? new Response(null, { status: 503 })
      : Response.json({ facets: { indexKey: requests === 1 ? "10-ready" : "12-ready" } });
  }) as typeof window.fetch;
  function Comparison({ version }: { version: number }) {
    const result = useInsights({
      days: "7", dateRange: null, providers: [], modelFamilies: [], pathTag: "", showCache: true,
      rateCard, unpricedModels, collectedAt, indexKey: version + "-ready",
    }, { outliers: "all", finding: "all", effort: "all", findingPage: 1, policy: "capture" });
    return <span>{result.error ?? result.insights?.facets.indexKey}</span>;
  }
  try {
    probe.render(<Comparison version={10} />);
    await waitFor(() => rootElement.textContent === "10-ready", "Missing initial insights");
    probe.render(<Comparison version={11} />);
    await waitFor(() => rootElement.textContent === "Insights are unavailable", "Failed read did not settle");
    probe.render(<Comparison version={12} />);
    await waitFor(() => rootElement.textContent === "12-ready", "Index change did not recover insights");
    assert(requests === 3, "Retry repeated for the same version");
  } finally {
    probe.unmount();
    window.fetch = originalFetch;
  }
});

await test("starting points follow new rates, and describe their own filters while others load", async () => {
  const originalFetch = window.fetch;
  const probe = createRoot(rootElement);
  const data = dashboardFixture() as DashboardData;
  let requests = 0;
  let release!: () => void;
  window.fetch = (async (_input: RequestInfo | URL) => {
    requests++;
    if (requests === 3) await new Promise<void>((resolve) => { release = resolve; });
    return Response.json({ indexed: true });
  }) as typeof window.fetch;
  function Probe({ rateCard = data.rateCard, agent }: { rateCard?: DashboardData["rateCard"]; agent?: string }) {
    const filters = { dateRange: null, providers: agent ? [agent] : [], modelFamilies: [], pathTag: agent ? "work" : "all", showCache: true };
    const { report, updating, agents, pathTag } = useExploration(filters, { ...data, rateCard }, { disabled: false }, true);
    return <span>{report ? [updating ? "loading" : "loaded", agents, pathTag].join(" ") : ""}</span>;
  }
  try {
    probe.render(<Probe />);
    await waitFor(() => rootElement.textContent === "loaded false all", "Missing the first report");
    probe.render(<Probe rateCard={{ ...data.rateCard }} />);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert(requests === 1, "The same rates were read again");
    const rateCard = { ...data.rateCard, models: { ...data.rateCard.models, "late-model": null } };
    probe.render(<Probe rateCard={rateCard} />);
    await waitFor(() => requests === 2, "New rates for the same snapshot were ignored");
    probe.render(<Probe rateCard={rateCard} agent="codex" />);
    await waitFor(() => requests === 3 && rootElement.textContent === "loading false all", "The kept report took the next filters' notes");
    release();
    await waitFor(() => rootElement.textContent === "loaded true work", "The next report did not load");
  } finally {
    probe.unmount();
    window.fetch = originalFetch;
  }
});

await test("Antigravity cache guides stay tied to contributors when Show cache changes", async () => {
  const previousUrl = location.href;
  const appRoot = createRoot(rootElement);
  await state("cache-guides");
  history.replaceState({}, "", "?view=sources&topic=review&range=all&cache=0");
  try {
    appRoot.render(<App />);
    const guide = (id: string, rule: string) => document.querySelector(`.finding__open[href*="session=${id}"]`)
      ?.closest(".finding-group")?.querySelector(`[data-rule="${rule}"] .agent-follow-up a`)?.getAttribute("href");
    const expected = [
      ["cache-guide-0", "cold-cache", geminiGuides["cold-cache"]],
      ["cache-guide-1", "cold-cache", practiceGuides.antigravity["cold-cache"]],
      ["cache-guide-1", "model-switch", practiceGuides.antigravity["model-switch"]],
    ] as const;
    for (const scope of ["cache excluded", "cache included"]) {
      await waitFor(() => Boolean(document.querySelector('.data-facets[aria-busy="false"]')?.textContent?.includes(scope)
        && expected.every(([id, rule]) => guide(id, rule))), "Missing Antigravity findings with " + scope);
      for (const [id, rule, url] of expected) {
        assert(guide(id, rule) === url, `Wrong ${rule} guide for ${id} with ${scope}`);
      }
      if (scope === "cache excluded") click(".cache-control input");
    }
  } finally {
    appRoot.unmount();
    history.replaceState({}, "", previousUrl);
    await state("healthy");
  }
});

await test("disabled insights clear open quota details before the status poll", async () => {
  const originalFetch = window.fetch;
  const previousUrl = location.href;
  const appRoot = createRoot(rootElement);
  let holdStatus = false;
  await state("efficiency");
  history.replaceState({}, "", "?view=sources&topic=models&range=7");
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (holdStatus && (input === "/api/effort/status" || String(input).startsWith("/api/exploration"))) return new Response(null, { status: 503 });
    if (input === "/api/dashboard") return Response.json({ ...await (await originalFetch(input)).json(), daily: [] });
    return originalFetch(input, init);
  }) as typeof window.fetch;
  try {
    appRoot.render(<App />);
    await waitFor(() => Boolean(document.querySelector(".agent-effort") && document.querySelector(".effort-board tbody tr")),
      "Missing effort evidence before disabling");
    const explored = () => document.querySelectorAll('[data-topic="time"] [data-panel]').length;
    click(topicLink("time"));
    await waitFor(() => explored() > 0, "Missing starting points before disabling");
    click(topicLink("review"));
    await waitFor(() => Boolean(document.querySelector(".pattern-examples summary")), "Missing examples");
    assert(document.querySelector(".pattern .overline")?.textContent?.includes("Last 7 days"), "Lost preset without daily totals");
    click(".pattern-examples summary");
    const measured = () => document.querySelector(".pattern-examples")?.textContent?.includes("observed account change") === true;
    await waitFor(measured, "No quota evidence before disabling");
    click(".pattern .agent-follow-up summary");
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    try {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => {} } });
      click(".pattern .agent-follow-up button");
      await waitFor(() => document.querySelector(".pattern")?.textContent?.includes("Prompt copied.") === true, "Missing copy confirmation");
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
    holdStatus = true;
    // Simulate another tab disabling indexing while this tab still has the old status.
    const response = await originalFetch("/api/effort/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: false }),
    });
    assert(response.ok, "Could not disable indexing");
    click(".rule-chips button:not(.active):enabled");
    await waitFor(() => Boolean(document.querySelector(".pattern")) &&
      !document.querySelector(".pattern")?.textContent?.includes("Try a checkpoint") &&
      document.querySelector(".finding-results")?.getAttribute("aria-busy") === "false", "No neutral comparison after disabling");
    assert(!measured() && !document.querySelector(".pattern-examples details[open]"), "Old quota evidence survived");
    assert(!document.querySelector(".pattern")?.textContent?.includes("Prompt copied."), "Copy feedback survived a topic change");
    assert(document.querySelector(".pattern .agent-follow-up a")?.getAttribute("href") === practiceGuides.anthropic.input, "Old checkpoint guide survived");
    click(topicLink("models"));
    await waitFor(() => Boolean(document.querySelector('[data-panel="agent-effort"]')?.textContent?.includes("Enable transcript-derived effort indexing")), "Wrong disabled state");
    assert(!document.querySelector(".agent-effort, .effort-board tbody tr"), "Old effort evidence survived");
    click(topicLink("review"));
    await waitFor(() => Boolean(document.querySelector('a[href*="#effort-analysis"]')), "Missing link to model × effort");
    click('a[href*="#effort-analysis"]');
    await waitFor(() => document.activeElement?.id === "effort-analysis" && !location.hash, "The link does not reach the disabled panel");
    click(topicLink("sources"));
    await waitFor(() => Boolean(document.querySelector(".source-list")), "Sources did not open");
    assert(!document.querySelector(".effort-index-actions") && document.body.textContent?.includes("Waiting for the latest privacy settings."),
      "Old indexing controls survived a cross-tab change");
    const failed = () => Boolean(document.querySelector('[data-topic="time"] .exploration [role=alert]'));
    click(topicLink("time"));
    await waitFor(failed, "The failed read is not shown");
    assert(explored() === 0, "Projects and sessions from the index survived disabling");
    const enabled = await originalFetch("/api/effort/settings", {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: true }),
    });
    assert(enabled.ok, "Could not enable indexing");
    click(topicLink("review"));
    await waitFor(() => Boolean(document.querySelector(".rule-chips button:not(.active):enabled")), "No rule to choose");
    click(".rule-chips button:not(.active):enabled");
    await waitFor(() => document.querySelector(".finding-results")?.getAttribute("aria-busy") === "false" && !document.body.textContent?.includes("Effort indexing is off"), "Indexing did not come back");
    click(topicLink("time"));
    await waitFor(failed, "The failed read is not shown after enabling");
    assert(explored() === 0, "What indexing had supplied before came back without a new read");
  } finally {
    appRoot.unmount();
    history.replaceState({}, "", previousUrl);
    window.fetch = originalFetch;
    await state("efficiency");
  }
});

await test("efficiency signal opens a focused comparison and preserves filters", async () => {
  const originalFetch = window.fetch;
  const previousUrl = location.href;
  const appRoot = createRoot(rootElement);
  await state("efficiency");
  await state("efficiency"); // Reloading the fixture must not insert duplicate sessions.
  let holdFilter: Promise<void> | undefined;
  let releaseFilter!: () => void;
  let overviewRequests = 0;
  let failStatus = false;
  let failEvidence = false;
  let quotaRequests = 0;
  let failQuota = false;
  let inspectionOnly = false;
  let advanceSnapshot = false;
  let pollRevalidating = false;
  history.replaceState({}, "", "?range=7&cache=0");
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (failStatus && input === "/api/effort/status") return new Response(null, { status: 503 });
    if (failEvidence && /^\/api\/effort(\?|\/combos|\/sessions)/.test(String(input))) return new Response(null, { status: 503 });
    if (input === "/api/session-quota-contexts") {
      quotaRequests++;
      if (failQuota) return new Response(null, { status: 503 });
    }
    if (advanceSnapshot && input === "/api/dashboard") {
      const snapshot = await (await originalFetch(input)).json();
      // A newer dashboard can arrive before the corresponding finding measurements.
      for (const session of snapshot.sessions as Session[]) {
        if (session.sessionId.startsWith("review-")) {
          session.cacheReadTokens = 80_000;
          session.totalTokens += 80_000;
          session.modelBreakdowns[0].cacheReadTokens = 80_000;
        }
      }
      return Response.json({ ...snapshot, collectedAt: new Date(Date.parse(snapshot.collectedAt) + 60_000).toISOString() });
    }
    if (holdFilter && String(input).startsWith("/api/insights?")) {
      if (advanceSnapshot) pollRevalidating = true;
      await holdFilter;
    }
    const response = await originalFetch(input, init);
    if (String(input).startsWith("/api/insights?") && !location.search.includes("view=")) {
      overviewRequests++;
      const body = await response.clone().json();
      inspectionOnly = body.efficiency.recurring.patterns[0]?.input?.checkpoint === false;
    }
    return response;
  }) as typeof window.fetch;
  try {
    appRoot.render(<App />);
    await waitFor(() => Boolean(document.querySelector(".top-finding-panel a")), "No experiment");
    const panel = document.querySelector(".top-finding-panel")!;
    assert(panel.textContent?.includes("4 of 10 sessions used at least 50,000 input tokens"), "Wrong checkpoint count");
    assert(panel.textContent?.includes("assistant usage events each,"), "Missing space after the event unit on Overview");
    const compare = panel.querySelector("a")!;
    compare.focus();
    assert(document.activeElement === compare && compare.tabIndex === 0, "Compare sessions is not keyboard reachable");
    const target = compare.hash;
    assert(/^#pattern-[a-f0-9]{16}$/.test(target), "Invalid comparison id");
    assert(overviewRequests === 1, "Initial status caused a duplicate insights request");
    failStatus = true;
    click(".top-finding-panel a");
    await waitFor(() => document.activeElement?.matches(target) === true, "Comparison did not receive focus");
    assert(location.hash === target, "Missing pattern anchor");
    const url = location.href;
    history.replaceState({}, "", url.split("#")[0]);
    window.dispatchEvent(new PopStateEvent("popstate"));
    document.querySelector<HTMLAnchorElement>(".pattern-actions a")!.focus();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    history.replaceState({}, "", url);
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() => document.activeElement?.matches(target) === true, "Hash round trip did not restore focus");
    assert(document.querySelectorAll(".pattern-examples > div").length === 2, "Missing example");
    const link = document.querySelector<HTMLAnchorElement>(".pattern-actions a")!;
    assert(link.search.includes("range=7") && link.search.includes("cache=0"), "Session link dropped global filters");
    assert(document.querySelectorAll(".pattern-examples .session-verdict").length === 2, "Missing verdict controls");
    const comparison = document.querySelector<HTMLElement>(target)!;
    assert(comparison.querySelector(".overline")?.textContent === panel.querySelector(".panel-heading p")?.textContent, "Date or group changed on navigation");
    assert(comparison.textContent?.includes("assistant usage events each,"), "Missing space after the event unit in Data");
    const guide = comparison.querySelector<HTMLAnchorElement>(".agent-follow-up a")!;
    assert(guide.href === practiceGuides.anthropic.checkpoint && guide.referrerPolicy === "no-referrer", "Missing private practice link");
    click(".pattern .agent-follow-up summary");
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    let copied = "";
    try {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
        writeText: async (text: string) => { copied = text; },
      } });
      click(".pattern .agent-follow-up button");
      await waitFor(() => comparison.textContent?.includes("Prompt copied.") === true, "No copy feedback");
      assert(copied === comparison.querySelector(".agent-follow-up p")?.textContent &&
        copied.includes("first working result") && !copied.includes("comparison"), "Copied more than the fixed prompt");
      const include = ".pattern .agent-follow-up input";
      click(include);
      await waitFor(() => comparison.querySelector(".agent-follow-up p")?.textContent?.includes("High input ·") === true,
        "No investigation preview");
      assert(!comparison.textContent?.includes("Prompt copied."), "Old copy status for the new prompt");
      click(".pattern .agent-follow-up button");
      await waitFor(() => comparison.textContent?.includes("Prompt copied.") === true, "No investigation copy feedback");
      assert(copied === comparison.querySelector(".agent-follow-up p")?.textContent, "Copied evidence differed from preview");
      const urls = copied.split("\n").filter(line => line.startsWith(location.origin));
      // The suite runs on its own HTML page. Copied links must instead open the app root.
      const examples = Array.from(comparison.querySelectorAll<HTMLAnchorElement>(".pattern-actions a"), a => a.origin + "/" + a.search);
      assert(urls.length === 2 && urls.every((url, i) => url === examples[i]), "Wrong session links or filters");
      assert(copied.includes("Claude") && copied.includes("75,000 input tokens") &&
        copied.includes("12 assistant usage events") && !copied.includes("/fixture/"), "Incorrect investigation details");
      click(".pattern .agent-follow-up summary");
      await waitFor(() => !document.querySelector<HTMLInputElement>(include)?.checked, "Sharing choice persisted after closing");
      click(".pattern .agent-follow-up summary");
      assert(!comparison.querySelector(".agent-follow-up p")?.textContent?.includes("session="), "Reopening exposed links");
      click(include);
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
      click(".pattern .agent-follow-up button");
      await waitFor(() => comparison.textContent?.includes("copy it manually") === true, "Missing manual copy fallback");
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
    comparison.style.width = "310px";
    assert(comparison.scrollWidth <= comparison.clientWidth + 1, "Comparison overflowed at narrow width");
    assert(getComputedStyle(comparison.querySelector(".pattern-examples")!).gridTemplateColumns.split(" ").length === 1, "Examples did not stack");
    comparison.style.removeProperty("width");
    const rating = ".pattern-examples .session-verdict button:first-child";
    const pressed = () => document.querySelector(rating)?.getAttribute("aria-pressed");
    click(rating);
    await waitFor(() => pressed() === "true", "Saved rating did not refresh");
    const saved = async () => {
      const data = await (await fetch("/api/dashboard")).json();
      return data.sessions.filter((row: Session) => row.annotation.verdict && row.sessionId.startsWith("comparison-"));
    };
    assert((await saved()).length === 1, "Rating was not persisted");
    click(rating);
    await waitFor(() => pressed() === "false", "Rating did not clear");
    assert((await saved()).length === 0, "Cleared rating persisted");
    const before = quotaRequests;
    click(".pattern-examples summary");
    await waitFor(() => quotaRequests > before, "Quota panel did not request account context");
    await waitFor(() => document.querySelector(".pattern-examples")?.textContent?.includes("observed account change") === true, "Missing measured quota");
    assert(document.querySelector(".pattern-examples")?.textContent?.includes("2 other local Claude sessions overlapped (up to 1 at once)"), "Distinct overlap was confused with concurrency");
    click(".pattern-examples > div:nth-child(2) summary");
    await waitFor(() => document.querySelector(".pattern-examples")?.textContent?.includes("No reliable movement") === true, "Missing quota fallback");
    const open = document.querySelector(".pattern-examples details[open]");
    const investigation = ".finding .agent-follow-up";
    click(investigation + " summary");
    click(investigation + " input");
    const preview = () => document.querySelector(investigation + " p")?.textContent;
    await waitFor(() => Boolean(preview()?.includes("Cache reads 0 · Cache writes 60,000")), "Missing original session counts");
    const originalPrompt = preview();
    // Keep a real background poll's insights request pending while checking the old DOM.
    link.focus();
    advanceSnapshot = true;
    holdFilter = new Promise(resolve => { releaseFilter = resolve; });
    try {
      triggerBackgroundPoll();
      await waitFor(() => pollRevalidating, "Background poll did not revalidate comparisons");
      assert(comparison.isConnected && open?.matches("details[open]") && open.isConnected, "Background poll closed quota details");
      assert(document.activeElement === link, "Background poll lost comparison focus");
      assert(preview() === originalPrompt, "Pending refresh combined counts from different snapshots");
    } finally {
      advanceSnapshot = false;
      releaseFilter();
      holdFilter = undefined;
    }
    const checkRefresh = async (control: string, panel: string, inReview = true) => {
      holdFilter = new Promise(resolve => { releaseFilter = resolve; });
      click(control);
      try {
        await waitFor(() => document.querySelector(panel)?.getAttribute("aria-busy") === "true", "No refresh cue for " + panel);
        assert(Boolean(document.querySelector(".data-updating[role=status]")), "Missing refresh message");
        assert(!inReview || comparison.isConnected && open?.isConnected, "Refresh unmounted the comparison");
      } finally {
        releaseFilter();
        holdFilter = undefined;
      }
      await waitFor(() => document.querySelector(panel)?.getAttribute("aria-busy") === "false", "Refresh did not finish");
    };
    await checkRefresh(".rule-chips button:not(.active):enabled", ".finding-results");
    await checkRefresh(".rule-chips button:first-child", ".finding-results");
    await checkRefresh(".finding-pagination button:last-child", ".finding-results");
    await waitFor(() => document.querySelector(".finding-pagination small")?.textContent?.includes("page 2") === true, "Paging did not finish");
    assert(comparison.isConnected && open?.isConnected, "Paging remounted the comparison and lost open quota details");
    const openExampleAndReturn = async (selector = ".pattern-actions a") => {
      const href = document.querySelector<HTMLAnchorElement>(selector)!.href;
      const id = new URL(href).searchParams.get("session");
      assert(Boolean(id), "Missing session ID");
      click(selector);
      await waitFor(() => location.search.includes("view=sessions") &&
        document.querySelector(".session-detail")?.textContent?.includes(`Check the date filter for ${id}.`) === true,
        `Missing prompt for ${id}`);
      assert(document.querySelector(".session-detail")?.textContent?.includes(`The range check passed for ${id}.`), "Missing reply");
      history.back();
      await waitFor(() => document.activeElement?.matches(target) === true, "Back lost the comparison");
    };
    await openExampleAndReturn();
    assert(document.querySelector(".finding-pagination small")?.textContent?.includes("page 2"), "Back reset the review page");
    await openExampleAndReturn(".pattern-examples > div:nth-child(2) .pattern-actions a");
    await openExampleAndReturn(".finding__open");
    const visit = async (topic: string, check: () => Promise<void>) => {
      click(topicLink(topic));
      await waitFor(() => Boolean(document.querySelector(`[data-topic="${topic}"]`)), `${topic} did not open`);
      await check();
      history.back();
      await waitFor(() => document.activeElement?.matches(target) === true, `Back from ${topic} lost the comparison`);
    };
    await visit("models", async () => waitFor(() =>
      Boolean(document.querySelector('[data-panel="cache"]')?.textContent?.includes("includes cache reads even when hidden")), "Missing cache composition scope"));
    const chosenPolicy = () => document.querySelector(".allowance-policy .active")?.textContent;
    let policy: string | null | undefined;
    await visit("allowance", async () => {
      await waitFor(() => Boolean(document.querySelector(".profile-card")), "Allowance did not load");
      await checkRefresh('.allowance-policy button[aria-pressed="false"]', ".profile-grid", false);
      policy = chosenPolicy();
    });
    assert(document.querySelector(".finding-pagination small")?.textContent?.includes("page 2"), "Another topic reset the review page");
    failQuota = true;
    click(".pattern-examples summary");
    await waitFor(() => document.querySelector(".pattern-examples")?.textContent?.includes("No reliable movement") === true, "Failed quota request kept loading");
    const selector = () => document.querySelector<HTMLSelectElement>(".data-facets select")!;
    holdFilter = new Promise(resolve => { releaseFilter = resolve; });
    selector().focus();
    selector().value = "value:high";
    selector().dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor(() => Boolean(document.querySelector('.data-facets[aria-busy="true"]')), "Filter did not enter loading state");
    assert(!document.querySelector(".data-facets__lead b, .finding-summary, .measure-grid, .pattern"), "Stale data shown during filter change");
    releaseFilter();
    holdFilter = undefined;
    await waitFor(() => document.querySelector(".patterns")?.textContent?.includes("current session type") === true, "Effort filter did not apply");
    assert(Boolean(document.querySelector(".pattern")), "The high-effort comparison was lost");
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    assert(document.activeElement === selector(), "Comparison took focus away from the effort control");
    await openExampleAndReturn();
    assert(selector().value === "value:high", "Back reset the effort filter");
    click('aside nav button[aria-label="Overview"]');
    await waitFor(() => Boolean(document.querySelector(".top-finding-panel a")), "Overview inherited the effort filter");
    click('aside nav button[aria-label="Data"]');
    await waitFor(() => Boolean(document.querySelector('[data-topic="time"]')), "Data did not open on its first topic");
    click(topicLink("review"));
    await waitFor(() => selector()?.value === "value:high", "Normal Data navigation reset the effort filter");
    click('aside nav button[aria-label="Overview"]');
    await waitFor(() => Boolean(document.querySelector(".top-finding-panel a")), "Missing comparison on return");
    click(".top-finding-panel a");
    await waitFor(() => document.activeElement?.matches(target) === true, "Reopening did not focus the comparison");
    assert(selector().value === "all" && document.querySelector(".finding-pagination small")?.textContent?.includes("page 1"), "Compare did not reset review filters");
    await visit("allowance", async () => assert(chosenPolicy() === policy, "Compare reset the allowance policy"));
    selector().value = "value:high";
    selector().dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor(() => Boolean(document.querySelector(".patterns")?.textContent?.includes("current session type")), "Effort selection lost");
    failStatus = false;
    const indexToggle = ".effort-index-actions button:first-child";
    // The index controls stand with the other sources; the filter they affect is on the review.
    const setIndexing = async (next: "Enable" | "Disable", then: "review" | "time" | "models" = "review") => {
      click(topicLink("sources"));
      await waitFor(() => Boolean(document.querySelector(indexToggle)?.textContent?.includes(`${next} indexing`)), `Index cannot be set to ${next}`);
      click(indexToggle);
      await waitFor(() => Boolean(document.querySelector(indexToggle)?.textContent?.includes(`${next === "Enable" ? "Disable" : "Enable"} indexing`)), "Index toggle did not settle");
      click(topicLink(then));
    };
    await setIndexing("Disable");
    await waitFor(() => Boolean(document.querySelector("#patterns button")) && selector().disabled, "Disabled index left an active effort filter");
    assert(selector().value === "value:high", "Disabled effort lost its active selection");
    assert(!document.querySelector(".pattern"), "Unfiltered evidence appeared under the selected effort");
    await setIndexing("Enable");
    await waitFor(() => !selector().disabled && Boolean(document.querySelector(".pattern")), "Could not re-enable indexing with an effort selected");
    assert(selector().value === "value:high", "Re-enabling indexing cleared the selection");
    await setIndexing("Disable");
    await waitFor(() => Boolean(document.querySelector("#patterns button")) && selector().disabled, "Could not disable indexing again");
    click("#patterns button");
    await waitFor(() => selector().value === "all" && Boolean(document.querySelector(".pattern")), "Clearing effort did not restore comparisons");
    // Time does not read insights: the last answer, from before indexing came back, must not hold its panels.
    holdFilter = new Promise(resolve => { releaseFilter = resolve; });
    try {
      await setIndexing("Enable", "time");
      await waitFor(() => Boolean(document.querySelector('[data-topic="time"] .exploration')) &&
        !document.querySelector('[data-topic="time"]')?.textContent?.includes("Reading your usage history"), "Old insights kept Time from loading");
    } finally {
      releaseFilter();
      holdFilter = undefined;
    }
    click(topicLink("review"));
    await waitFor(() => Boolean(document.querySelector(".pattern")?.textContent?.includes("Try a checkpoint")), "Activity did not return");
    const evidence = () => document.querySelectorAll(".effort-board tbody tr, .agent-effort").length;
    click(topicLink("models"));
    await waitFor(() => evidence() > 1, "Missing effort evidence before deleting");
    // Even with a stale status poll and delayed insights, delete must remove activity immediately.
    failStatus = true;
    holdFilter = new Promise(resolve => { releaseFilter = resolve; });
    const confirm = window.confirm;
    try {
      window.confirm = () => true;
      click(topicLink("sources"));
      await waitFor(() => Boolean(document.querySelector(".effort-index-actions .danger:enabled")), "Nothing to delete");
      click(".effort-index-actions .danger");
      click(topicLink("review"));
      await waitFor(() => Boolean(document.querySelector('.data-facets[aria-busy="true"]')) && selector().disabled, "Delete did not invalidate insights");
      assert(!document.querySelector(".pattern"), "Stale checkpoint remained after deletion");
      assert(selector().options.length === 1, "Stale effort options remained after deletion");
    } finally {
      window.confirm = confirm;
      releaseFilter();
      holdFilter = undefined;
    }
    await waitFor(() => selector().disabled && Boolean(document.querySelector(".pattern")), "Delete lost neutral comparison");
    assert(!document.querySelector(".pattern")?.textContent?.includes("Try a checkpoint"), "Deleted events survived");
    failStatus = false;
    // The first read after indexing comes back can fail. What was deleted must not stand in for it.
    failEvidence = true;
    await setIndexing("Enable", "models");
    await waitFor(() => Boolean(document.querySelector("#effort-analysis.measure-panel")), "Models & cost did not open");
    assert(evidence() === 0, "Deleted evidence came back");
    failEvidence = false;
    await setIndexing("Disable");
    history.replaceState({}, "", "?view=sources&range=3" + target);
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() => Boolean(document.querySelector(".patterns [role=status]")), "Stale pattern did not fall back");
    assert(!document.querySelector(".pattern"), "Old evidence survived a range change");
    history.replaceState({}, "", "?range=7");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() => inspectionOnly && Boolean(document.querySelector(".recent-panel")), "No inspection-only response on Overview");
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    assert(!document.querySelector(".top-finding-panel"), "Overview offered an experiment without a checkpoint");
  } finally {
    appRoot.unmount();
    history.replaceState({}, "", previousUrl);
    window.fetch = originalFetch;
  }
});

status.textContent = `${result.passed.length} passed; ${result.failed.length} failed. ${result.failed.join("; ")}`;
document.title = result.failed.length ? "Browser regressions failed" : "Browser regressions passed";
await fetch("/__browser-test/result", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(result) });
