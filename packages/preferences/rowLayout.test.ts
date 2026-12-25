import { expect, test } from "bun:test";
import {
  completeRowLayout,
  defaultRowLayout,
  moveRowItem,
  shownRowLines,
  validRowLayout,
} from "./rowLayout";

test("accepts a layout that places each item once and keeps the title", () => {
  expect(validRowLayout(defaultRowLayout)).toBeTrue();
  const with_ = (patch: object) => validRowLayout({ ...defaultRowLayout, ...patch });
  expect(with_({ hidden: ["branch", "title"], middle: [] })).toBeFalse();
  expect(with_({ middle: ["title", "time"] })).toBeFalse();
  expect(with_({ middle: [] })).toBeFalse();
  expect(with_({ hidden: ["nonsense"] })).toBeFalse();
  expect(with_({ hidden: undefined })).toBeFalse();
  expect(with_({ extra: [] })).toBeFalse();
  expect(with_({ middle: ["title", ...Array(7).fill("spacer")] })).toBeFalse();
  expect(validRowLayout(null)).toBeFalse();
});

test("puts items a saved layout does not know on their default line", () => {
  const saved = { top: ["title" as const, "time" as const], middle: [], bottom: [], hidden: [] };
  const layout = completeRowLayout(saved);
  expect(layout.top).toEqual(["title", "time", "projectIcon", "projectName"]);
  expect(layout.hidden).toEqual(["branch"]);
  expect(validRowLayout(layout)).toBeTrue();
  expect(completeRowLayout(defaultRowLayout)).toEqual(defaultRowLayout);
});

test("moves an item within its line, to another line and out of sight", () => {
  const top = (from: number, to: number) =>
    moveRowItem(defaultRowLayout, { line: "top", index: from }, { line: "top", index: to }).top;
  expect(top(0, 2)).toEqual(["projectName", "projectIcon", "spacer", "time"]);
  expect(top(3, 0)).toEqual(["time", "projectIcon", "projectName", "spacer"]);
  expect(top(1, 1)).toEqual(defaultRowLayout.top);
  const shown = moveRowItem(
    defaultRowLayout,
    { line: "hidden", index: 0 },
    { line: "middle", index: 1 },
  );
  expect([shown.middle, shown.hidden]).toEqual([["title", "branch"], []]);
  const hide = (line: "top" | "middle", index: number) =>
    moveRowItem(defaultRowLayout, { line, index }, { line: "hidden", index: 0 });
  expect(hide("middle", 0)).toBe(defaultRowLayout);
  const spaceless = hide("top", 2);
  expect([spaceless.top, spaceless.hidden]).toEqual([
    ["projectIcon", "projectName", "time"],
    ["branch"],
  ]);
});

test("folds a line that has nothing to show and keeps the provider", () => {
  const layout = {
    ...defaultRowLayout,
    bottom: ["spacer" as const, "pullRequest" as const, "agent" as const],
  };
  const lines = (pull: boolean) =>
    shownRowLines(layout, (item) => item !== "pullRequest" || pull).map(({ items }) => items);
  expect(lines(true)).toEqual([layout.top, ["title"], layout.bottom]);
  expect(lines(false)).toEqual([layout.top, ["title", "agent"]]);
});
