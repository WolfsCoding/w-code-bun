import { expect, test } from "bun:test";
import { fit } from "./placement";

const main = { x: 0, y: 0, width: 1920, height: 1080 };
const right = { x: 1920, y: 0, width: 2560, height: 1440 };
const left = { x: -1280, y: 200, width: 1280, height: 720 };
const frame = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });

test("a window on a connected screen keeps its place", () => {
  for (const at of [
    frame(100, 80, 1500, 900),
    frame(2500, 300, 1200, 1000),
    frame(-1200, 250, 900, 600),
  ])
    expect(fit(at, [main, right, left])).toEqual(at);
  // Snapped to the left half, with the invisible border.
  expect(fit(frame(-7, 0, 974, 1087), [main])).toEqual(frame(-7, 0, 974, 1087));
});

test("a window of a screen that is gone gets no place", () => {
  expect(fit(frame(2500, 300, 1200, 1000), [main])).toBeUndefined();
  expect(fit(frame(-32000, -32000, 160, 28), [main, right])).toBeUndefined();
  expect(fit(frame(0, 0, 900, 600), [])).toBeUndefined();
});

test("a window that reaches past its screen is pulled in", () => {
  expect(fit(frame(1500, 900, 1000, 700), [main])).toEqual(frame(920, 380, 1000, 700));
  expect(fit(frame(200, -300, 1000, 700), [main])).toEqual(frame(200, 0, 1000, 700));
  // The screen has a lower resolution now.
  expect(fit(frame(100, 80, 2400, 1300), [main])).toEqual(frame(0, 0, 1920, 1080));
});

test("the place of a maximized window follows it to another screen", () => {
  const maximized = frame(1912, -8, 2576, 1456);
  expect(fit(frame(100, 80, 1500, 900), [main, right], maximized)).toEqual(frame(2020, 80, 1500, 900));
  expect(fit(frame(2500, 300, 1200, 1000), [main, right], maximized)).toEqual(
    frame(2500, 300, 1200, 1000),
  );
});
