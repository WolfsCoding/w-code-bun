import { parseColor, toHex } from "../../../packages/themes/color";

/** Hue in degrees, saturation and brightness from 0 to 1. */
export type Hsv = { h: number; s: number; v: number };

export const unit = (value: number) => Math.min(1, Math.max(0, value));

export function toHsv(hex: string): Hsv {
  const color = parseColor(hex)!;
  const [r, g, b] = [color.r / 255, color.g / 255, color.b / 255];
  const v = Math.max(r, g, b);
  const range = v - Math.min(r, g, b);
  if (!range) return { h: 0, s: 0, v };
  const sector = v === r ? (g - b) / range : v === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return { h: (sector * 60 + 360) % 360, s: range / v, v };
}

export function fromHsv({ h, s, v }: Hsv) {
  const channel = (offset: number) => {
    const k = (offset + h / 60) % 6;
    return (v - v * s * unit(Math.min(k, 4 - k))) * 255;
  };
  return toHex({ r: channel(5), g: channel(3), b: channel(1), a: 1 });
}

/** The solid color a person typed, with or without its "#". */
export function readHex(text: string) {
  const color = parseColor(text) ?? parseColor("#" + text.trim());
  return color ? toHex({ ...color, a: 1 }) : undefined;
}

/** Moves the thumb of the saturation and brightness square. Other keys leave it alone. */
export function moveThumb(color: Hsv, key: string, far: boolean): Hsv | undefined {
  const step = far ? 0.1 : 0.02;
  switch (key) {
    case "ArrowLeft":
      return { ...color, s: unit(color.s - step) };
    case "ArrowRight":
      return { ...color, s: unit(color.s + step) };
    case "ArrowDown":
      return { ...color, v: unit(color.v - step) };
    case "ArrowUp":
      return { ...color, v: unit(color.v + step) };
  }
}
