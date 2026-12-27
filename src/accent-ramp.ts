/** Lightness of the five usage levels in OKLCH. It is the same for every accent, because it is
 * what a reader compares: only hue and chroma come from the user's color. */
const levelLightness = [0.36, 0.48, 0.6, 0.72, 0.84];

const toLinear = (value: number) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const toGamma = (value: number) => value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;

/** `#rrggbb` as OKLCH, with the hue in radians. */
export function hexToOklch(hex: string) {
  const [r, g, b] = [1, 3, 5].map((index) => toLinear(parseInt(hex.slice(index, index + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bAxis = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return {
    lightness: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    chroma: Math.hypot(a, bAxis),
    hue: Math.atan2(bAxis, a),
  };
}

function oklchToLinearRgb(lightness: number, chroma: number, hue: number) {
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const displayable = (rgb: number[]) => rgb.every((value) => value >= -0.0001 && value <= 1.0001);

/** The accent's hue at each usage level. Chroma drops only where a screen cannot show it at that
 * lightness; clipping the channels instead would shift both the hue and the lightness. */
export function accentRamp(accent: string) {
  const { chroma, hue } = hexToOklch(accent);
  return levelLightness.map((lightness) => {
    let low = 0;
    let high = chroma;
    if (displayable(oklchToLinearRgb(lightness, chroma, hue))) low = chroma;
    else for (let step = 0; step < 18; step++) {
      const middle = (low + high) / 2;
      if (displayable(oklchToLinearRgb(lightness, middle, hue))) low = middle;
      else high = middle;
    }
    return "#" + oklchToLinearRgb(lightness, low, hue)
      .map((value) => Math.round(toGamma(Math.min(1, Math.max(0, value))) * 255).toString(16).padStart(2, "0"))
      .join("");
  });
}
