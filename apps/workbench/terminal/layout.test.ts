import { expect, test } from "bun:test";
import type { TerminalLayout, TerminalState } from "../../../packages/protocol/terminal";
import { layoutOf, restoreDrawers } from "./layout";

const tab = (id: string, number = 1) => ({
  id,
  number,
  profile: "PowerShell" as const,
  cwd: "C:\\orbit",
});
const session = (id: string, thread = "a") => {
  const { number: _, ...rest } = tab(id);
  return { ...rest, thread, viewed: false };
};
const layout: TerminalLayout = {
  panes: [
    { id: "left", selected: "one", weight: 1.5, tabs: [tab("one")] },
    { id: "right", selected: "two", weight: 0.5, tabs: [tab("two", 2), tab("three", 3)] },
  ],
  active: "two",
  open: true,
  stacked: false,
};
const restored = (state: TerminalState, threads = ["a"]) =>
  Object.fromEntries(
    [...restoreDrawers(state, new Set(threads))].map(([id, drawer]) => [id, layoutOf(drawer)]),
  );

test("a page that loads again gets its panes back", () => {
  const sessions = [session("one"), session("two"), session("three")];
  expect(restored({ sessions, layouts: { a: layout } })).toEqual({ a: layout });
});
test("a tab whose shell is gone is dropped, with its pane when it was the last", () => {
  const { a } = restored({ sessions: [session("three")], layouts: { a: layout } });
  expect(a.panes).toEqual([{ ...layout.panes[1], selected: "three", tabs: [tab("three", 3)] }]);
  expect(a.active).toBe("three");
  expect(restored({ sessions: [], layouts: { a: layout } })).toEqual({});
});
test("a shell no arrangement names still gets a tab, unless its thread is gone", () => {
  const state = {
    sessions: [session("one"), session("late"), session("gone", "b")],
    layouts: { a: layout },
  };
  expect(restored(state).a.panes).toEqual([{ ...layout.panes[0], tabs: [tab("one"), tab("late", 2)] }]);
  const { a } = restored({ sessions: [session("one"), session("late")], layouts: {} });
  expect(a.panes).toEqual([
    { id: "one", selected: "one", weight: 1, tabs: [tab("one"), tab("late", 2)] },
  ]);
  expect(a.open).toBeTrue();
});
test("an arrangement another frontend broke loses no shell", () => {
  const broken = { panes: [layout.panes[0], null] } as unknown as TerminalLayout;
  expect(restored({ sessions: [session("one")], layouts: { a: broken } }).a.panes[0].tabs).toEqual([
    tab("one"),
  ]);
});
