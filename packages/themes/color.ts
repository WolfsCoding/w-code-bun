// Color math adapted from T3 Code apps/web/src/themePalette.ts and vscodeThemeImport.ts.
export type Rgb = { r: number; g: number; b: number; a: number };
export type Oklch = { l: number; c: number; h: number };

const clamp = (value: number, max = 1) => Math.min(max, Math.max(0, value));
const toLinear = (value: number) =>
  value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const fromLinear = (value: number) =>
  value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;

function linearRgb({ l, c, h }: Oklch) {
  const angle = (h * Math.PI) / 180;
  const a = c * Math.cos(angle);
  const b = c * Math.sin(angle);
  const x = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const y = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const z = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
    -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
    -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
  ];
}

export function fromOklch(color: Oklch, a = 1): Rgb {
  const fits = (c: number) => linearRgb({ ...color, c }).every((v) => v >= -0.0001 && v <= 1.0001);
  let { c } = color;
  if (!fits(c)) {
    let low = 0;
    for (let step = 0; step < 20; step++) {
      const middle = (low + c) / 2;
      if (fits(middle)) low = middle;
      else c = middle;
    }
    c = low;
  }
  const [r, g, b] = linearRgb({ ...color, c }).map((v) => Math.round(clamp(fromLinear(v)) * 255));
  return { r, g, b, a };
}

export function toOklch(color: Rgb): Oklch {
  const [r, g, b] = [color.r, color.g, color.b].map((v) => toLinear(v / 255));
  const x = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const y = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const z = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const p = 1.9779984951 * x - 2.428592205 * y + 0.4505937099 * z;
  const q = 0.0259040371 * x + 0.7827717662 * y - 0.808675766 * z;
  return {
    l: 0.2104542553 * x + 0.793617785 * y - 0.0040720468 * z,
    c: Math.hypot(p, q),
    h: (Math.atan2(q, p) * 180) / Math.PI,
  };
}

function hsl(h: number, s: number, l: number, a: number): Rgb {
  const channel = (n: number) => {
    const k = (((n + h / 30) % 12) + 12) % 12;
    return Math.round((l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
  };
  return { r: channel(0), g: channel(8), b: channel(4), a };
}

export function parseColor(value: unknown): Rgb | null {
  if (typeof value !== "string") return null;
  const input = value.trim().toLowerCase();
  const digits = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/.exec(input)?.[1];
  if (digits) {
    const full = digits.length < 6 ? digits.replace(/./g, "$&$&") : digits;
    const [r, g, b, a = 255] = full.match(/../g)!.map((pair) => parseInt(pair, 16));
    return { r, g, b, a: a / 255 };
  }
  const call = /^(rgba?|hsla?|oklch|oklab|color)\(([^()]+)\)$/.exec(input);
  if (!call) return null;
  const parts = call[2].split(/[\s,/]+/).filter(Boolean);
  const space = call[1] === "color" ? parts.shift() : "";
  if (parts.length < 3 || parts.length > 4) return null;
  // Percentages resolve against each channel's own range.
  const read = (index: number, range = 1, scale = 1) => {
    const part = parts[index];
    if (part === undefined) return 1;
    if (part === "none") return 0;
    if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?(%|deg)?$/.test(part)) return NaN;
    return part.endsWith("%") ? (parseFloat(part) / 100) * range : parseFloat(part) / scale;
  };
  const a = clamp(read(3));
  let color: Rgb | null = null;
  switch (call[1]) {
    case "rgb":
    case "rgba":
      color = { r: read(0, 255), g: read(1, 255), b: read(2, 255), a };
      break;
    case "hsl":
    case "hsla":
      color = hsl(read(0), clamp(read(1, 1, 100)), clamp(read(2, 1, 100)), a);
      break;
    case "oklch":
      color = fromOklch({ l: clamp(read(0)), c: Math.max(0, read(1, 0.4)), h: read(2) }, a);
      break;
    case "oklab": {
      const [p, q] = [read(1, 0.4), read(2, 0.4)];
      const h = (Math.atan2(q, p) * 180) / Math.PI;
      color = fromOklch({ l: clamp(read(0)), c: Math.hypot(p, q), h }, a);
      break;
    }
    case "color": {
      const [r, g, b] = [read(0), read(1), read(2)];
      if (space === "srgb") color = { r: r * 255, g: g * 255, b: b * 255, a };
      else if (space === "display-p3") {
        const [x, y, z] = [r, g, b].map(toLinear);
        const [red, green, blue] = [
          1.2249401762805 * x - 0.2249401762805 * y,
          -0.042056961239 * x + 1.042056961239 * y,
          -0.0196375547643 * x - 0.0786360655012 * y + 1.0982736202656 * z,
        ].map((v) => clamp(fromLinear(v)) * 255);
        color = { r: red, g: green, b: blue, a };
      }
    }
  }
  return color && Object.values(color).every(Number.isFinite) ? color : null;
}

const pair = (value: number) => Math.round(clamp(value, 255)).toString(16).padStart(2, "0");
export const toHex = ({ r, g, b, a }: Rgb) =>
  "#" + pair(r) + pair(g) + pair(b) + (a < 1 ? pair(a * 255) : "");

export function mix(base: Rgb, over: Rgb, amount: number): Rgb {
  const channel = (key: "r" | "g" | "b") => base[key] + (over[key] - base[key]) * amount;
  return { r: channel("r"), g: channel("g"), b: channel("b"), a: 1 };
}
export const flatten = (color: Rgb, base: Rgb) => mix(base, color, color.a);

export function luminance({ r, g, b }: Rgb) {
  return 0.2126 * toLinear(r / 255) + 0.7152 * toLinear(g / 255) + 0.0722 * toLinear(b / 255);
}
export function contrast(first: Rgb, second: Rgb) {
  const [a, b] = [luminance(first), luminance(second)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
// Black and white text have equal contrast at this luminance.
export const isDark = (color: Rgb) => luminance(color) < 0.179;

const white: Rgb = { r: 255, g: 255, b: 255, a: 1 };
const black: Rgb = { r: 0, g: 0, b: 0, a: 1 };
export const textOn = (background: Rgb) => (isDark(background) ? white : black);

// Moves only the lightness, so a dim color keeps its hue instead of turning black or white.
export function readable(color: Rgb, background: Rgb, minimum: number): Rgb {
  if (contrast(color, background) >= minimum) return color;
  const base = toOklch(color);
  const target = isDark(background) ? 1 : 0;
  let [near, far] = [base.l, target];
  for (let step = 0; step < 14; step++) {
    const l = (near + far) / 2;
    if (contrast(fromOklch({ ...base, l }), background) >= minimum) far = l;
    else near = l;
  }
  return fromOklch({ ...base, l: far });
}
// Fades text toward its background and stops at the wanted contrast.
export function muted(text: Rgb, background: Rgb, minimum: number): Rgb {
  let [low, high] = [0, 1];
  for (let step = 0; step < 12; step++) {
    const amount = (low + high) / 2;
    if (contrast(mix(text, background, amount), background) >= minimum) low = amount;
    else high = amount;
  }
  return mix(text, background, low);
}
