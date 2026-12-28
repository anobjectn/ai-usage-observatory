import type { ReactNode } from "react";
import { CalendarDays, Database, FolderGit2, Gauge, ScanSearch, Boxes } from "lucide-react";
import { dataHref, dataTopics, type DataTopic, type OpenTopic } from "../../app/preferences";
import { dateRangeLabel, rangeLength, type DateRange } from "../../time-range";

export const count = (value: number, one: string, many = `${one}s`) => `${value.toLocaleString()} ${value === 1 ? one : many}`;
export const plainClick = (event: React.MouseEvent) => !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);

const topicIcons: Record<DataTopic, typeof Gauge> = {
  time: CalendarDays, work: FolderGit2, models: Boxes, review: ScanSearch, allowance: Gauge, sources: Database,
};

export function TopicLink({ topic, anchor, onOpenTopic, children, ...rest }: {
  topic: DataTopic; anchor?: string; onOpenTopic: OpenTopic; children: ReactNode; className?: string; "aria-current"?: "page";
}) {
  return (
    <a {...rest} href={dataHref(topic, anchor)} onClick={(event) => { if (plainClick(event)) { event.preventDefault(); onOpenTopic(topic, anchor); } }}>{children}</a>
  );
}

export function TopicNav({ topic, onOpenTopic }: { topic: DataTopic; onOpenTopic: OpenTopic }) {
  return (
    <nav className="data-topics" aria-label="Data topics">
      {dataTopics.map(({ id, label }) => {
        const Icon = topicIcons[id];
        return (
          <TopicLink key={id} topic={id} onOpenTopic={onOpenTopic} aria-current={id === topic ? "page" : undefined}>
            <Icon aria-hidden="true" /> {label}
          </TopicLink>
        );
      })}
    </nav>
  );
}

export function TopicHead({ children, controls }: { children: ReactNode; controls?: ReactNode }) {
  return <header className="data-topic__head"><p>{children}</p>{controls}</header>;
}

/** Panels that cover the same dates. The dates always stand in this heading, never in a panel. */
export function DateBand({ title, dates, note, children }: { title: string; dates: ReactNode; note: ReactNode; children: ReactNode }) {
  return (
    <section className="date-band">
      <header>
        <h2>{title}</h2>
        <b>{dates}</b>
        <p>{note}</p>
      </header>
      {children}
    </section>
  );
}

export const rangeText = (range: DateRange | null) => range ? `${dateRangeLabel(range)} · ${count(rangeLength(range), "day")}` : "No usage yet";

const countedBy = {
  usage: "Usage counts on the day it happened.",
  sessions: "A session counts whole, on its last active day.",
};

/** `selection` names the date filter where no collected day gives it dates. */
export function SelectedDates({ range, selection, counts, children }: { range: DateRange | null; selection?: string; counts: keyof typeof countedBy; children: ReactNode }) {
  return <DateBand title="Selected dates" dates={!range && selection || rangeText(range)} note={`Set by the date filter. ${countedBy[counts]}`}>{children}</DateBand>;
}

export function AllHistory({ range, note = "The date filter does not change this.", children }: { range: DateRange | null; note?: string; children: ReactNode }) {
  return <DateBand title="All history" dates={range ? rangeText(range) : "All time"} note={note}>{children}</DateBand>;
}

/** A flat measurement panel. Graded cards look different, so a grade is never mistaken for a reading. */
export function Panel({ name, icon, overline, title, wide = false, controls, children, ...rest }: {
  name: string; icon: ReactNode; overline: string; title: ReactNode; wide?: boolean; controls?: ReactNode; children: ReactNode;
  id?: string; tabIndex?: number; ref?: React.Ref<HTMLElement>;
}) {
  return (
    <article {...rest} className={`measure-panel${wide ? " measure-panel--wide" : ""}`} data-panel={name}>
      <header>{icon}<div><span className="overline">{overline}</span><h3>{title}</h3></div>{controls}</header>
      {children}
    </article>
  );
}
