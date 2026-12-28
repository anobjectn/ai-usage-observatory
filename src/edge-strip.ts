/** Where the quota strip sits. The offset is a share of the free space along the edge, from its
 * left or top end, so the strip keeps its place when the window or the sidebar changes size. */
export type StripEdge = "top" | "right" | "bottom" | "left";
export type StripPlacement = { edge: StripEdge; offset: number };

type Box = Pick<DOMRect, "left" | "top" | "right" | "bottom" | "width" | "height">;

export const defaultStripPlacement: StripPlacement = { edge: "top", offset: 0.5 };

const edges: StripEdge[] = ["top", "right", "bottom", "left"];
/** How much closer another edge must be before a drag leaves the current one. */
const edgeHoldPx = 48;
const keyboardStep = 0.05;

const clampShare = (value: number) => Math.min(1, Math.max(0, value));

export function isHorizontalEdge(edge: StripEdge) {
  return edge === "top" || edge === "bottom";
}

export function normalizeStripPlacement(raw: unknown): StripPlacement {
  if (typeof raw !== "object" || raw === null) return defaultStripPlacement;
  const { edge, offset } = raw as Record<string, unknown>;
  if (!edges.includes(edge as StripEdge) || typeof offset !== "number" || !Number.isFinite(offset)) {
    return defaultStripPlacement;
  }
  return { edge: edge as StripEdge, offset: clampShare(offset) };
}

/** The edge nearest the pointer. Near a corner the current edge wins, so the strip does not flip
 * back and forth. */
export function nearestEdge(area: Box, x: number, y: number, current: StripEdge): StripEdge {
  const distance = {
    top: y - area.top,
    right: area.right - x,
    bottom: area.bottom - y,
    left: x - area.left,
  };
  const closest = edges.reduce((best, edge) => (distance[edge] < distance[best] ? edge : best));
  return distance[closest] + edgeHoldPx < distance[current] ? closest : current;
}

/** The offset that keeps the pointer over the point it grabbed; `grab` is that point as a share of
 * the strip's length. */
export function offsetAlongEdge(edge: StripEdge, area: Box, strip: Box, x: number, y: number, grab: number) {
  const horizontal = isHorizontalEdge(edge);
  const length = horizontal ? strip.width : strip.height;
  const free = (horizontal ? area.width : area.height) - length;
  if (free <= 0) return 0;
  return clampShare(((horizontal ? x - area.left : y - area.top) - grab * length) / free);
}

/** Arrow keys slide the strip along its edge and around the corner at either end. The keys that
 * point across it move it to that edge. */
export function stepStripPlacement({ edge, offset }: StripPlacement, key: string): StripPlacement | null {
  const horizontal = isHorizontalEdge(edge);
  const [back, forward] = horizontal ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  if (key === back || key === forward) {
    const end = key === back ? 0 : 1;
    if (offset !== end) {
      // Rounded, so repeated steps land exactly on the ends.
      const next = offset + (key === back ? -keyboardStep : keyboardStep);
      return { edge, offset: clampShare(Math.round(next * 1000) / 1000) };
    }
    const corner = edge === "top" || edge === "left" ? 0 : 1;
    if (horizontal) return { edge: end ? "right" : "left", offset: corner };
    return { edge: end ? "bottom" : "top", offset: corner };
  }
  const across = { ArrowUp: "top", ArrowDown: "bottom", ArrowLeft: "left", ArrowRight: "right" } as const;
  return key in across ? { edge: across[key as keyof typeof across], offset } : null;
}
