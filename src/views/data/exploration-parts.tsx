import type { ReactNode } from "react";
import { modelEntry, type AgentEntry } from "../../agent-filter";
import { formatCompact, formatMoney } from "../../app/format";
import { selectionHref, sessionHref, type OpenSelection, type Selection } from "../../app/preferences";
import type { ExplorationMetric, ExplorationPart } from "../../types";
import { plainClick } from "./layout";

export type Openers = { onOpen: OpenSelection; onOpenSession: (sessionId: string) => void };

/** What rounds to no cents is still not free. */
export const money = (value: number) => value > 0 && value < 0.01 ? "<$0.01" : formatMoney(value);
export const amount = (value: number, metric: ExplorationMetric) =>
  metric === "tokens" ? formatCompact(value) : value >= 1000 ? `$${formatCompact(value)}` : money(value);
/** For what is listed because it was active: a cost of zero means no price, or a cost that was not matched. */
export const activeAmount = (value: number, metric: ExplorationMetric) => metric === "cost" && value === 0 ? "cost unknown" : amount(value, metric);
/** Why a figure is empty although there was activity. */
export const unmeasured = (metric: ExplorationMetric) =>
  metric === "cost" ? "None of this usage has a known cost." : "None of this usage has tokens outside the cache, which is hidden.";
export const share = (part: number, whole: number) => {
  const percent = whole > 0 ? part / whole * 100 : 0;
  return percent > 0 && percent < 1 ? "<1%" : percent > 99 && percent < 100 ? ">99%" : `${Math.round(percent)}%`;
};
/** The Agent filter entry behind a model key. Only Antigravity's Gemini has one of its own. */
export const entryOf = (key: string) => key.startsWith("antigravity:") ? key as AgentEntry : modelEntry(key);

/** With an Agent filter: what a model link opens is wider. */
export const everyAgent = "A model opens for every agent that ran it.";

export function SelectionLink({ to, onOpen, children }: { to: Selection; onOpen: OpenSelection; children: ReactNode }) {
  return (
    <a href={selectionHref(to)} onClick={(event) => { if (plainClick(event)) { event.preventDefault(); onOpen(to); } }}>{children}</a>
  );
}

export function SessionLink({ id, onOpenSession, children }: { id: string; onOpenSession: (id: string) => void; children: ReactNode }) {
  return (
    <a href={sessionHref(id)} onClick={(event) => { if (plainClick(event)) { event.preventDefault(); onOpenSession(id); } }}>{children}</a>
  );
}

/** Parts of a whole as labelled bars. One hue: the label names the part, the bar only sizes it. */
export function RankedParts({ parts, whole, metric, nameOf, note }: {
  parts: ExplorationPart[];
  whole: number;
  metric: ExplorationMetric;
  nameOf: (part: ExplorationPart) => ReactNode;
  note?: ReactNode;
}) {
  return (
    <>
      <ol className="ranked-parts">
        {parts.map((part) => (
          <li key={part.key}>
            <span className="ranked-parts__name">{nameOf(part)}{part.detail && <small>{part.detail}</small>}</span>
            <span className="ranked-parts__value"><b>{share(part.value, whole)}</b> {amount(part.value, metric)}</span>
            <i style={{ width: `${whole > 0 ? Math.min(100, part.value / whole * 100) : 0}%` }} />
          </li>
        ))}
      </ol>
      {note && <p className="exploration-note">{note}</p>}
    </>
  );
}
