import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { preferenceStore } from "@w-code/server/system/preferences";
import { searchSettings } from "@w-code/web/settings/catalog";
import { defaults, resolvePreferences, detailIds, type PreferencePatch } from ".";
import {
  completeRowLayout,
  defaultRowLayout,
  moveRowItem,
  shownRowLines,
  validRowLayout,
} from "./rowLayout";

test("appearance settings persist on this device and reject invalid card layouts", () => {
  using db = new Database(":memory:");
  const prefs = preferenceStore(db, (root) => root);
  const threadDetails = { order: detailIds.toReversed(), hidden: ["branch", "scripts"] as const };
  prefs.update("device", {
    htmlPreviewWidth: "wide",
    mathRenderingEnabled: true,
    environmentIdentificationMode: "nightly-artwork",
    threadDetails: { ...threadDetails, hidden: [...threadDetails.hidden] },
  });
  const other = resolvePreferences(prefs.read("B"));
  expect(other).toMatchObject({
    htmlPreviewWidth: "wide",
    mathRenderingEnabled: true,
    environmentIdentificationMode: "nightly-artwork",
    threadDetails,
  });
  for (const patch of [
    { htmlPreviewWidth: "invalid" },
    { mathRenderingEnabled: "no" },
    { environmentIdentificationMode: "test" },
    { threadDetails: { order: [], hidden: [] } },
    { threadDetails: { order: detailIds, hidden: ["fake"] } },
    { threadDetails: { order: detailIds.with(0, detailIds[1]), hidden: [] } },
  ]) {
    expect(() => prefs.update("device", patch as PreferencePatch)).toThrow();
  }
  expect(() => prefs.update("project", { htmlPreviewWidth: "full" }, "B")).toThrow();
});

test("search can reveal separate fonts, advanced controls and the details editor", () => {
  const context = { desktop: false, mac: false, preferences: defaults };
  for (const [text, id] of [
    ["Terminal font", "terminalFont"],
    ["Prompt font", "promptFont"],
    ["latex", "mathRenderingEnabled"],
    ["HTML preview width", "htmlPreviewWidth"],
    ["Thread details", "threadDetails"],
    ["Sidebar thread rows", "sidebarRowLayout"],
    ["Environment identification", "environmentIdentificationMode"],
  ]) {
    expect(searchSettings(text, context)).toContainEqual(
      expect.objectContaining({ id, page: "Appearance" }),
    );
  }
});

test("row display options survive dragging and keep empty lines at a fixed height", () => {
  const layout = completeRowLayout({
    ...defaultRowLayout,
    fixed: true,
    wrapTitle: true,
    compactBranch: true,
  });
  const moved = moveRowItem(layout, { line: "hidden", index: 0 }, { line: "bottom", index: 0 });
  expect(validRowLayout(moved)).toBe(true);
  expect(moved.compactBranch).toBe(true);
  expect(moved.wrapTitle).toBe(true);
  expect(validRowLayout({ ...moved, fixed: 1 })).toBe(false);
  expect(shownRowLines(moved, () => false)).toHaveLength(3);
  expect(shownRowLines({ ...moved, fixed: false }, () => false)).toHaveLength(2);
});

test("word wrap is inherited in diffs unless overridden", () => {
  expect(resolvePreferences({ device: { wordWrap: false }, project: {} }).wrapDiff).toBe(false);
  expect(resolvePreferences({ device: { wordWrap: true, wrapDiff: false }, project: {} }).wrapDiff).toBe(
    false,
  );
});
