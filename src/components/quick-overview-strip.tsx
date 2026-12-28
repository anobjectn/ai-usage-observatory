import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";
import { Clock3, GripVertical, Maximize2, X } from "lucide-react";
import type { DashboardData } from "../types";
import { quickOverviewCards, type QuotaBucket } from "../app/analytics";
import { savedStripPlacement, saveStripPlacement, type QuickOverviewMode } from "../app/preferences";
import { defaultStripPlacement, isHorizontalEdge, nearestEdge, offsetAlongEdge, stepStripPlacement, type StripPlacement } from "../edge-strip";
import { primaryWindows, quickHeadroomState, quickWindowReading, shortWindowLabel, SplitArc } from "./quota-cards";
import { PieGlyph } from "./pie-glyph";

/** Countdowns show minutes at their finest, so the strip does not need the overview's 1 s clock. */
const clockIntervalMs = 10_000;

/** A gauge already shows the balance, so its windows add only their name and reset. */
function StripWindow({ bucket, now, gauge }: { bucket: QuotaBucket; now: number; gauge: boolean }) {
  const { left, value, status, countdown, label } = quickWindowReading(bucket, now);
  const tone = quickHeadroomState(left)?.tone;
  return (
    <span className="quota-strip__window" title={label} data-tone={tone}>
      <span className="sr-only">{label}</span>
      <span aria-hidden>{shortWindowLabel(bucket)}</span>
      {!gauge && left !== null && <PieGlyph share={left / 100} className={`quick-overview__headroom-dot ${tone}`} />}
      {!gauge && <strong aria-hidden>{value}</strong>}
      <small aria-hidden>{left === null ? status : countdown}</small>
    </span>
  );
}

/** The overview's smallest form: a strip that holds its place on an edge of the page while the
 * dashboard scrolls. A drag slides it along the nearest edge, and it turns vertical on the sides. */
export function QuickOverviewStrip({ quotas, mode, onExpand, onClose }: {
  quotas: DashboardData["quotas"];
  /** The overview's own layout choice. */
  mode: QuickOverviewMode;
  onExpand: () => void;
  onClose: () => void;
}) {
  const [placement, setPlacement] = useState(savedStripPlacement);
  const [dragging, setDragging] = useState(false);
  const [now, setNow] = useState(Date.now);
  const rail = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLElement>(null);
  const drag = useRef<{ pointer: number; grab: number; from: StripPlacement } | null>(null);
  const horizontal = isHorizontalEdge(placement.edge);

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), clockIntervalMs);
    return () => clearInterval(interval);
  }, []);
  useEffect(() => {
    if (!dragging && placement !== defaultStripPlacement) saveStripPlacement(placement);
  }, [dragging, placement]);

  const release = (cancelled = false) => {
    if (cancelled && drag.current) setPlacement(drag.current.from);
    drag.current = null;
    setDragging(false);
  };
  useEffect(() => {
    if (!dragging) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") release(true);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [dragging]);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    const target = event.target as Element;
    // A mouse can take the strip anywhere. Touch needs the grip: elsewhere it scrolls a long strip.
    const held = target.closest(".quota-strip__grip")
      || (event.pointerType === "mouse" && !target.closest("button"));
    if (event.button !== 0 || !held) return;
    const box = event.currentTarget.getBoundingClientRect();
    drag.current = {
      pointer: event.pointerId,
      grab: horizontal ? (event.clientX - box.left) / box.width : (event.clientY - box.top) / box.height,
      from: placement,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const held = drag.current;
    if (!held || held.pointer !== event.pointerId || !rail.current || !strip.current) return;
    const { clientX: x, clientY: y } = event;
    const edge = nearestEdge(rail.current.getBoundingClientRect(), x, y, placement.edge);
    // Changing edge can turn the strip, so lay it out there before measuring it.
    if (edge !== placement.edge) flushSync(() => setPlacement({ edge, offset: placement.offset }));
    const offset = offsetAlongEdge(
      edge, rail.current.getBoundingClientRect(), strip.current.getBoundingClientRect(), x, y, held.grab,
    );
    setPlacement({ edge, offset });
  };

  const cards = quickOverviewCards(quotas);
  return (
    <div
      ref={rail}
      className="quota-rail"
      data-edge={placement.edge}
      style={{ "--strip-offset": placement.offset } as CSSProperties}
    >
      <section
        ref={strip}
        className="quota-strip"
        aria-label="Quota strip"
        data-mode={mode}
        data-dragging={dragging || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => release()}
        onPointerCancel={() => release(true)}
      >
        <button
          type="button"
          className="quota-strip__grip"
          aria-label="Move quota strip"
          aria-description="Use the arrow keys to slide it along its edge or move it to another edge."
          title="Drag along any edge, or use the arrow keys"
          onKeyDown={(event) => {
            const next = stepStripPlacement(placement, event.key);
            if (!next) return;
            event.preventDefault();
            setPlacement(next);
          }}
        >
          <GripVertical />
        </button>
        {cards.length === 0 ? <p>No quota reported</p> : (
          <ul>
            {cards.map((card) => (
              <li key={card.provider} className={`quota-strip__provider ${card.provider}`}>
                <b title={card.providerLabel}><span>{card.providerLabel}</span></b>
                {card.state !== "ok" && (
                  <i role="img" aria-label={card.stateLabel}
                    title={[card.stateLabel, card.notice?.headline].filter(Boolean).join(" · ")}>
                    <Clock3 />
                  </i>
                )}
                {mode === "gauges" && (
                  <span className="quota-strip__gauge"
                    title={primaryWindows(card).map((bucket) => quickWindowReading(bucket, now).label).join("\n")}>
                    <SplitArc card={card} compact mini />
                  </span>
                )}
                <span className="quota-strip__windows">
                  {primaryWindows(card).map((bucket) => (
                    <StripWindow key={bucket.id} bucket={bucket} now={now} gauge={mode === "gauges"} />
                  ))}
                </span>
              </li>
            ))}
          </ul>
        )}
        <div className="quota-strip__actions">
          <button type="button" onClick={onExpand} aria-label="Open full quota overview" title="Open full overview">
            <Maximize2 />
          </button>
          <button type="button" onClick={onClose} aria-label="Close quota strip" title="Close quota strip">
            <X />
          </button>
        </div>
      </section>
    </div>
  );
}
