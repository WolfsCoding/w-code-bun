import { expect, test } from "bun:test";
import { fromHsv, moveThumb, readHex, toHsv } from "./color";

test("known colors convert to hue, saturation and brightness", () => {
  expect(toHsv("#ff0000")).toEqual({ h: 0, s: 1, v: 1 });
  expect(toHsv("#00ff00")).toEqual({ h: 120, s: 1, v: 1 });
  expect(toHsv("#0000ff")).toEqual({ h: 240, s: 1, v: 1 });
  expect(toHsv("#ff00ff")).toEqual({ h: 300, s: 1, v: 1 });
  expect(toHsv("#000000")).toEqual({ h: 0, s: 0, v: 0 });
  expect(toHsv("#ffffff")).toEqual({ h: 0, s: 0, v: 1 });
  expect(fromHsv({ h: 360, s: 1, v: 1 })).toBe("#ff0000");
  expect(fromHsv({ h: 210, s: 0.5, v: 0.8 })).toBe("#6699cc");
});

test("a color survives the trip there and back", () => {
  for (let i = 0; i <= 0xffffff; i += 65521) {
    const hex = "#" + i.toString(16).padStart(6, "0");
    expect(fromHsv(toHsv(hex))).toBe(hex);
  }
});

test("typed colors need no # and lose their transparency", () => {
  expect(readHex("#3574CC")).toBe("#3574cc");
  expect(readHex(" 3574cc ")).toBe("#3574cc");
  expect(readHex("abc")).toBe("#aabbcc");
  expect(readHex("#3574cc80")).toBe("#3574cc");
  for (const text of ["", "#", "#35", "#3574c", "blue-ish"]) expect(readHex(text)).toBeUndefined();
});

test("arrows move the thumb, farther with Shift, and stop at the edges", () => {
  const color = { h: 200, s: 0.5, v: 0.95 };
  expect(moveThumb(color, "ArrowRight", false)).toEqual({ ...color, s: 0.52 });
  expect(moveThumb(color, "ArrowLeft", true)).toEqual({ ...color, s: 0.4 });
  expect(moveThumb(color, "ArrowDown", true)!.v).toBeCloseTo(0.85);
  expect(moveThumb(color, "ArrowUp", true)).toEqual({ ...color, v: 1 });
  expect(moveThumb({ ...color, s: 0.01 }, "ArrowLeft", false)!.s).toBe(0);
  expect(moveThumb(color, "Tab", false)).toBeUndefined();
});
