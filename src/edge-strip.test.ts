import { expect, test } from "bun:test";
import {
  defaultStripPlacement,
  nearestEdge,
  normalizeStripPlacement,
  offsetAlongEdge,
  stepStripPlacement,
  type StripPlacement,
} from "./edge-strip";

const box = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height });
const page = box(200, 100, 1000, 800);

test("a drag docks to the nearest edge and holds the current one near a corner", () => {
  expect(nearestEdge(page, 700, 120, "bottom")).toBe("top");
  expect(nearestEdge(page, 1190, 500, "bottom")).toBe("right");
  expect(nearestEdge(page, 210, 500, "top")).toBe("left");
  expect(nearestEdge(page, 700, 950, "left")).toBe("bottom");
  // 10 px from the left and 30 px from the top: too close to call, so it stays.
  expect(nearestEdge(page, 210, 130, "top")).toBe("top");
  expect(nearestEdge(page, 210, 170, "top")).toBe("left");
});

test("the offset keeps the grabbed point under the pointer and stays on the edge", () => {
  const flat = box(200, 868, 600, 32);
  expect(offsetAlongEdge("bottom", page, flat, 700, 880, 0.5)).toBe(0.5);
  expect(offsetAlongEdge("bottom", page, flat, 0, 880, 0)).toBe(0);
  expect(offsetAlongEdge("bottom", page, flat, 5000, 880, 0)).toBe(1);
  expect(offsetAlongEdge("right", page, box(1108, 100, 92, 400), 1190, 300, 0)).toBe(0.5);
  // A strip as long as its edge has nowhere to slide.
  expect(offsetAlongEdge("top", page, box(200, 100, 1000, 32), 700, 110, 0.5)).toBe(0);
});

test("arrow keys slide the strip, turn it at the corners and send it across", () => {
  const press = (from: StripPlacement, ...keys: string[]) =>
    keys.reduce((place, key) => stepStripPlacement(place, key) ?? place, from);
  expect(press({ edge: "top", offset: 0.5 }, "ArrowRight")).toEqual({ edge: "top", offset: 0.55 });
  expect(press({ edge: "top", offset: 0.02 }, "ArrowLeft", "ArrowLeft")).toEqual({ edge: "left", offset: 0 });
  // Around each remaining corner, then straight across.
  expect(press({ edge: "top", offset: 1 }, "ArrowRight")).toEqual({ edge: "right", offset: 0 });
  expect(press({ edge: "right", offset: 1 }, "ArrowDown")).toEqual({ edge: "bottom", offset: 1 });
  expect(press({ edge: "bottom", offset: 0 }, "ArrowLeft")).toEqual({ edge: "left", offset: 1 });
  expect(press({ edge: "left", offset: 0 }, "ArrowUp")).toEqual({ edge: "top", offset: 0 });
  expect(press({ edge: "bottom", offset: 0.3 }, "ArrowUp")).toEqual({ edge: "top", offset: 0.3 });
  expect(press({ edge: "left", offset: 0.3 }, "ArrowRight")).toEqual({ edge: "right", offset: 0.3 });
  expect(stepStripPlacement({ edge: "left", offset: 0.3 }, "Enter")).toBeNull();
});

test("a saved placement is restored, clamped or replaced by the default", () => {
  expect(normalizeStripPlacement({ edge: "left", offset: 0.25 })).toEqual({ edge: "left", offset: 0.25 });
  expect(normalizeStripPlacement({ edge: "top", offset: 7 })).toEqual({ edge: "top", offset: 1 });
  for (const bad of [null, "left", {}, { edge: "middle", offset: 0 }, { edge: "top", offset: "0" }, { edge: "top", offset: NaN }]) {
    expect(normalizeStripPlacement(bad)).toEqual(defaultStripPlacement);
  }
});
