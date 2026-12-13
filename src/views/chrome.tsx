import { CalendarDays, Check, ChevronDown, Minus, Orbit } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { DashboardData } from "../types";
import type { AgentEntry, AgentSelection, BranchState } from "../agent-filter";
import {
  calendarPeriod,
  dateRangeLabel,
  metricRangeLabel,
  rangeLength,
  validDateRange,
  type CalendarPeriod,
  type DateRange,
  type MetricRange,
} from "../time-range";

export function PageTitle({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow: string;
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <header className="page-title">
      <div>
        <span className="overline">{eyebrow}</span>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {actions}
    </header>
  );
}

export function Segmented({
  value,
  onChange,
  options,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  label?: string;
}) {
  return (
    <div className="segmented" aria-label={label}>
      {options.map((option) => (
        <button
          type="button"
          key={option.value}
          className={value === option.value ? "active" : ""}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const timeOptions = [
  { value: "1", short: "1d" },
  { value: "3", short: "3d" },
  { value: "7", short: "7d" },
  { value: "14", short: "14d" },
  { value: "30", short: "30d" },
  { value: "120", short: "120d" },
  { value: "all", short: "All" },
] satisfies Array<{ value: MetricRange; short: string }>;

export function TimeRangeControl({
  value,
  customRange,
  availableRange,
  resolvedRange,
  onChange,
  label = "Dashboard time span",
}: {
  value: MetricRange;
  customRange: DateRange | null;
  availableRange: DateRange | null;
  resolvedRange: DateRange | null;
  onChange: (value: MetricRange, customRange?: DateRange) => void;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const popover = useRef<HTMLDivElement | null>(null);
  const [period, setPeriod] = useState<CalendarPeriod | "range">("range");
  const [draft, setDraft] = useState<DateRange>(() =>
    customRange ?? resolvedRange ?? availableRange ?? { from: "", to: "" },
  );
  const root = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const presets = useRef<HTMLDivElement | null>(null);
  const bounds = value === "custom" ? customRange : resolvedRange ?? availableRange;
  const dates = bounds ? dateRangeLabel(bounds) : metricRangeLabel(value, customRange);
  const summary = value === "custom" ? "Custom dates" : metricRangeLabel(value, customRange);
  const selection = period === "range" ? draft : calendarPeriod(draft.from, period);
  const valid = validDateRange(selection);
  const days = valid ? rangeLength(selection) : 0;
  const duration = period === "week" ? "Mon–Sun" : days === 1 ? "1 day" : `${days} days`;

  // Overview can be scrolled near the foot of the viewport. Open toward the
  // larger space when the menu would extend below the fold.
  useLayoutEffect(() => {
    if (!open || !popover.current || !trigger.current) return;
    const menu = popover.current;
    const doc = menu.ownerDocument;
    const rect = trigger.current.getBoundingClientRect();
    const above = rect.top - (doc.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0);
    const below = doc.documentElement.clientHeight - rect.bottom;
    menu.dataset.above = String(below < menu.offsetHeight + 8 && above > below);
  }, [open]);

  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) window.setTimeout(() => trigger.current?.focus(), 0);
  };

  useEffect(() => {
    if (!open) return;
    const owner = root.current!.ownerDocument;
    const current = presets.current?.querySelector<HTMLButtonElement>("button.active")
      ?? presets.current?.querySelector("button");
    current?.focus({ preventScroll: true });
    const onPointerDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close(true);
    };
    owner.addEventListener("mousedown", onPointerDown);
    owner.addEventListener("keydown", onKeyDown);
    return () => {
      owner.removeEventListener("mousedown", onPointerDown);
      owner.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="time-range-control" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="time-range-custom"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${label}, ${summary}, ${dates}`}
        title={`${summary} · ${dates}`}
        onClick={() => {
          if (!open) {
            setPeriod("range");
            setDraft(bounds ?? { from: "", to: "" });
          }
          setOpen(!open);
        }}
      >
        <CalendarDays aria-hidden="true" />
        <span>{dates}</span>
        <span className="time-range-short">{value === "custom" ? "Custom" : summary}</span>
        <ChevronDown aria-hidden="true" />
      </button>
      {open && (
        <div className="date-range-popover" ref={popover} role="dialog" aria-label={label}>
          <div className="date-range-popover__head">
            <b>Recent activity</b>
            <div className="segmented time-range-segmented" role="group" aria-label="Rolling periods" ref={presets}>
              {timeOptions.map((option) => (
                <button
                  type="button"
                  key={option.value}
                  className={value === option.value ? "active" : ""}
                  aria-pressed={value === option.value}
                  title={metricRangeLabel(option.value, null)}
                  onClick={() => {
                    onChange(option.value);
                    close(true);
                  }}
                >
                  {option.short}
                </button>
              ))}
            </div>
            <b>Calendar dates</b>
            <Segmented
              label="Calendar period"
              options={[
                { value: "range", label: "Range" },
                { value: "day", label: "Day" },
                { value: "week", label: "Week" },
                { value: "month", label: "Month" },
              ]}
              value={period}
              onChange={(next) => {
                if (next === "range" && valid) setDraft(selection);
                setPeriod(next as CalendarPeriod | "range");
              }}
            />
          </div>
          <div className="date-range-fields">
            <label>
              <span>{period === "range" ? "From" : period === "day" ? "Date" : `Date in ${period}`}</span>
              <input
                type="date"
                value={draft.from}
                onChange={(event) => setDraft((current) => ({ ...current, from: event.target.value }))}
              />
            </label>
            {period === "range" && <label>
              <span>To</span>
              <input
                type="date"
                value={draft.to}
                onChange={(event) => setDraft((current) => ({ ...current, to: event.target.value }))}
              />
            </label>}
          </div>
          <small className={valid ? "date-range-preview" : "date-range-error"} aria-live="polite">
            {valid ? `${dateRangeLabel(selection)} · ${duration}`
              : period === "range" ? "Choose a valid start date on or before the end date." : "Choose a valid date."}
          </small>
          <div className="date-range-actions">
            <button type="button" onClick={() => close(true)}>Cancel</button>
            <button
              type="button"
              className="primary-button"
              disabled={!valid}
              onClick={() => {
                if (!valid) return;
                onChange("custom", selection);
                close(true);
              }}
            >
              Apply range
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** A parent agent row and the model families nested beneath it. `parent` is absent for the
 * trailing group of families whose vendor could not be read from the name. */
export type AgentFilterGroup = {
  label: string;
  summaryColor?: string;
  note?: string;
  parent?: { label: string; state: BranchState; onToggle: () => void };
  options: Array<{ value: AgentEntry; label: string; checked: boolean; onToggle: () => void }>;
};

/** A checkbox that can also render the "some, but not all" state. `indeterminate` is a DOM
 * property with no HTML attribute, so it has to be assigned through a ref. */
function TriCheckbox({
  state,
  onToggle,
  label,
}: {
  state: BranchState;
  onToggle: () => void;
  label: string;
}) {
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (input.current) input.current.indeterminate = state === "indeterminate";
  }, [state]);
  return (
    <>
      <input
        ref={input}
        type="checkbox"
        checked={state === "checked"}
        aria-checked={state === "indeterminate" ? "mixed" : state === "checked"}
        onChange={onToggle}
      />
      <i aria-hidden="true" data-state={state}>
        {state === "checked" ? <Check /> : state === "indeterminate" ? <Minus /> : null}
      </i>
      <span>{label}</span>
    </>
  );
}

/** The one Agent control. Coarse agents and model families are checkable in the same popover
 * because they answer the same question at two grains; keeping them in separate selects made the
 * two look like independent filters that could disagree.
 *
 * Checking an agent means every model under it. Unchecking one of those children leaves the rest
 * checked and drops the agent to the mixed state, so "all of Claude except Fable" is expressible
 * without a second control. */
export function AgentFilter({
  selection,
  onChange,
  groups,
}: {
  selection: AgentSelection;
  onChange: (next: AgentSelection) => void;
  groups: AgentFilterGroup[];
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // An empty selection is "All agents" rather than "nothing", so the summary never reads as a
  // filter that hides everything. A single entry names itself; anything else is counted, because
  // a checked agent and a lone model both occupy one slot but read very differently.
  const labelFor = (entry: AgentEntry) => {
    for (const group of groups) {
      const option = group.options.find((candidate) => candidate.value === entry);
      if (option) return option.label;
      if (group.parent && entry === `agent:${group.label}`) return group.parent.label;
    }
    return null;
  };
  const modelCount = groups.reduce(
    (sum, group) =>
      sum + group.options.filter((option) => option.checked).length,
    0,
  );
  const summary = selection.length === 0
    ? "All agents"
    : selection.length === 1
      ? labelFor(selection[0]) ?? "1 selected"
      : `${modelCount} selected`;
  const summaryColors = [
    ...new Set(
      groups
        .filter(
          (group) =>
            group.summaryColor &&
            (selection.length === 0 ||
              group.options.some((option) => option.checked)),
        )
        .map((group) => group.summaryColor!),
    ),
  ];

  return (
    <div className="agent-filter" ref={root}>
      <button
        type="button"
        className="agent-filter__button"
        aria-label={`Agent filter: ${summary}`}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen(!open)}
      >
        {summaryColors.length > 0 && (
          <span className="agent-filter__provider-marks" aria-hidden="true">
            {summaryColors.map((color) => (
              <i key={color} style={{ background: color }} />
            ))}
          </span>
        )}
        <span>{summary}</span>
        <ChevronDown />
      </button>
      {open && (
        <div className="agent-filter__menu" role="group" aria-label="Agent and model filter">
          <div className="agent-filter__menu-head">
            <span>{selection.length === 0 ? "No filter — showing all" : summary}</span>
            <button type="button" onClick={() => onChange([])} disabled={selection.length === 0}>
              Clear
            </button>
          </div>
          <div className="agent-filter__list">
            {groups.map((group) => (
              <div className="agent-filter__group" key={group.label}>
                {group.parent ? (
                  <label className="agent-filter__parent">
                    <TriCheckbox
                      state={group.parent.state}
                      onToggle={group.parent.onToggle}
                      label={group.parent.label}
                    />
                  </label>
                ) : (
                  <>
                    <span className="overline">{group.label}</span>
                    {group.note && (
                      <small className="agent-filter__group-note">
                        {group.note}
                      </small>
                    )}
                  </>
                )}
                {group.options.map((option) => (
                  <label key={option.value} className={group.parent ? "agent-filter__child" : undefined}>
                    <TriCheckbox
                      state={option.checked ? "checked" : "unchecked"}
                      onToggle={option.onToggle}
                      label={option.label}
                    />
                  </label>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function Empty({ text }: { text: string }) {
  return (
    <div className="empty">
      <Orbit />
      <p>{text}</p>
    </div>
  );
}

function GitHubMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.2.8-.5v-2.2c-3.3.7-4-1.4-4-1.4-.5-1.4-1.3-1.7-1.3-1.7-1.1-.7.1-.7.1-.7 1.2.1 1.9 1.3 1.9 1.3 1.1 1.9 2.8 1.4 3.5 1.1.1-.8.4-1.4.8-1.7-2.7-.3-5.6-1.4-5.6-6.1 0-1.4.5-2.5 1.3-3.4-.1-.3-.6-1.6.1-3.3 0 0 1.1-.4 3.6 1.3a12.4 12.4 0 0 1 6.5 0c2.5-1.7 3.6-1.3 3.6-1.3.7 1.7.3 3 .1 3.3.8.9 1.3 2 1.3 3.4 0 4.7-2.9 5.8-5.6 6.1.4.4.8 1.1.8 2.2v3.2c0 .3.2.6.8.5A12 12 0 0 0 12 .3Z"
      />
    </svg>
  );
}

export function InformationSources({ data }: { data: DashboardData }) {
  return (
    <footer className="information-sources" aria-label="Information sources">
      <div>
        <span className="overline">INFORMATION SOURCES</span>
        <p>Local analytics, metadata, and optional provider allowance data.</p>
      </div>
      <ul>
        <li>
          <a
            href="https://github.com/ccusage/ccusage"
            target="_blank"
            rel="noreferrer"
          >
            ccusage
          </a>
          <span>
            v{data.ccusageVersion} by ryoppippi · MIT · local usage analytics
            and published-rate price estimates · {data.timeZone} calendar
          </span>
        </li>
        <li>
          <b>Local agent records</b>
          <span>
            Local session records supply project and activity metadata, including effort and
            step timing for Antigravity. The app loads prompt and reply samples from Claude
            Code, Codex, Antigravity, and Warp when session details are requested.
          </span>
        </li>
        <li>
          <a
            href="https://github.com/anobjectn/quota-service"
            target="_blank"
            rel="noreferrer"
          >
            quota-service
          </a>
          <span>
            {data.quotas.sourceState === "disabled"
              ? "Optional provider allowance collection is off"
              : data.quotas.sourceState === "history_only"
                ? "Read-only local allowance history; live quota-service is unreachable"
                : data.quotas.sourceState === "degraded"
                  ? "quota-service responded, but one or more live endpoints failed"
                  : data.quotas.available
                    ? "Provider-reported allowance data"
                    : "Configured provider allowance service is unavailable; no quota estimate is substituted"}
          </span>
        </li>
      </ul>
      <a
        className="information-sources__repository"
        href="https://github.com/anobjectn/ai-usage-observatory"
        target="_blank"
        rel="noreferrer"
      >
        <GitHubMark />
        <span>AI Usage Observatory</span>
      </a>
    </footer>
  );
}
