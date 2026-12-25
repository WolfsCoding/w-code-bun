import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserWindow } from "electrobun/main/browser-window";

export type Frame = { x: number; y: number; width: number; height: number };
/** `frame` is the place of the window while it is not maximized. */
type Placement = { frame: Frame; maximized: boolean };

export const defaultSize = { width: 1500, height: 900 };
const smallest = { width: 400, height: 360 };
// Windows counts an invisible border as part of a window, so one at the edge reaches past it.
const border = 8;

function overlap(a: Frame, b: Frame) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}
function displayOf(frame: Frame, displays: Frame[]) {
  const [first] = displays
    .map((display) => ({ display, area: overlap(frame, display) }))
    .filter(({ area }) => area)
    .sort((a, b) => b.area - a.area);
  return first?.display;
}
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/**
 * The frame moved and shrunk as little as it takes to be on the display that shows `at`.
 * Nothing when no display does. Adapted from normalBoundsOnWindowDisplay in T3 Code.
 */
export function fit(frame: Frame, displays: Frame[], at = frame): Frame | undefined {
  const display = displayOf(at, displays);
  if (!display) return;
  if (
    frame.x >= display.x - border &&
    frame.y >= display.y - border &&
    frame.x + frame.width <= display.x + display.width + border &&
    frame.y + frame.height <= display.y + display.height + border
  )
    return frame;
  const from = displayOf(frame, displays) ?? display;
  const width = Math.min(frame.width, display.width);
  const height = Math.min(frame.height, display.height);
  return {
    x: clamp(display.x + frame.x - from.x, display.x, display.x + display.width - width),
    y: clamp(display.y + frame.y - from.y, display.y, display.y + display.height - height),
    width,
    height,
  };
}

function read(file: string): Placement | undefined {
  try {
    const { frame, maximized } = JSON.parse(readFileSync(file, "utf8"));
    const { x, y, width, height } = frame;
    if (![x, y, width, height].every(Number.isInteger)) return;
    if (width < smallest.width || height < smallest.height) return;
    return { frame: { x, y, width, height }, maximized: maximized === true };
  } catch {}
}

/** Opens the main window where it was closed. `displays` are the screens connected right now. */
export function windowPlacement(profile: string, displays: () => Frame[]) {
  const file = join(profile, "window.json");
  let last = read(file);
  let current: BrowserWindow | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function save() {
    clearTimeout(timer);
    try {
      writeFileSync(file, JSON.stringify(last));
    } catch (error) {
      console.error("The place of the window was not saved.", error);
    }
  }
  return {
    open(create: (frame: Partial<Frame> & typeof defaultSize) => BrowserWindow) {
      const frame = last && fit(last.frame, displays());
      const win = create(frame ?? defaultSize);
      current = win;
      last = { frame: frame ?? win.getFrame(), maximized: !!last?.maximized };
      if (last.maximized) win.maximize();
      const changed = () => {
        if (current !== win || !win.ptr || win.isMinimized() || win.isFullScreen()) return;
        const at = win.getFrame();
        const maximized = win.isMaximized();
        last = { frame: maximized ? (fit(last!.frame, displays(), at) ?? last!.frame) : at, maximized };
        clearTimeout(timer);
        timer = setTimeout(save, 500);
      };
      win.on("resize", changed);
      win.on("move", changed);
      win.on("close", () => {
        if (current !== win) return;
        current = undefined;
        save();
      });
      return win;
    },
  };
}
