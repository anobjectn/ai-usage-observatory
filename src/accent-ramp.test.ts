import { describe, expect, test } from "bun:test";
import { accentRamp, hexToOklch } from "./accent-ramp";
import { defaultFavoriteAccents } from "./app/preferences";

const hueDistance = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

describe("accent ramp", () => {
  test("each level is equally bright in every accent", () => {
    for (const accent of [...defaultFavoriteAccents, "#0000ff", "#1c2f6b", "#ffffff", "#000000"]) {
      const lightness = accentRamp(accent).map((color) => hexToOklch(color).lightness);
      [0.36, 0.48, 0.6, 0.72, 0.84].forEach((level, index) => expect(lightness[index]).toBeCloseTo(level, 2));
    }
  });

  test("the ramp keeps the accent's hue", () => {
    for (const accent of defaultFavoriteAccents) {
      for (const color of accentRamp(accent)) {
        expect(hueDistance(hexToOklch(color).hue, hexToOklch(accent).hue)).toBeLessThan(0.05);
      }
    }
  });

  test("an accent without a hue gives grays", () => {
    for (const accent of ["#000000", "#808080", "#ffffff"]) {
      for (const color of accentRamp(accent)) {
        expect(new Set(color.slice(1).match(/../g)).size).toBe(1);
      }
    }
  });
});
