import { expect, test } from "bun:test";
import { closedFile, nextClosed, rememberClosed, reopenFile, type ClosedTab } from "./closedTabs";
import { updateGroups, type HostTabs } from "./groups";

const view = { start: 4, end: 9, top: 120, left: 0 };
const thread: HostTabs & { id: string } = {
  id: "t",
  tabs: ["a.ts", "b.md"],
  active: "b.md",
  activeGroup: "left",
  editorGroups: [
    { id: "left", tabs: ["a.ts", "b.md"], active: "b.md", pinned: [], views: { "b.md": view } },
    { id: "right", tabs: ["b.md"], active: "b.md", pinned: [], views: {}, rendered: ["b.md"] },
  ],
};
const close = (path: string, id: string) => ({
  ...thread,
  ...updateGroups(thread, { type: "close", path, id }),
});
const page = (url: string, thread = "t"): ClosedTab => ({ thread, url });

test("a file comes back where it was read", () => {
  const tab = closedFile(thread, "b.md", "left");
  const after = close("b.md", "left");
  const next = nextClosed(rememberClosed(undefined, tab), [after]);
  expect(next).toEqual({ tab, closed: [] });
  const { editorGroups, active, activeGroup } = reopenFile(after, tab);
  expect([active, activeGroup]).toEqual(["b.md", "left"]);
  expect(editorGroups![0].views["b.md"]).toEqual(view);
});

test("a file whose group is gone comes back in the active group, unless it is open there", () => {
  const tab = closedFile(thread, "b.md", "right");
  const split = close("b.md", "right");
  expect(split.editorGroups).toHaveLength(1);
  expect(nextClosed([tab], [split])).toEqual({ closed: [] });
  const empty = { ...split, ...updateGroups(split, { type: "close", path: "b.md", id: "left" }) };
  const { editorGroups } = reopenFile(empty, tab);
  expect(editorGroups).toHaveLength(1);
  expect(editorGroups![0]).toMatchObject({ id: "left", active: "b.md", rendered: ["b.md"] });
});

test("tabs of a thread that is gone or archived wait, and the next one comes back", () => {
  const closed = [
    page("https://gone.test", "gone"),
    page("https://old.test", "old"),
    page("https://a.test"),
  ];
  const threads = [thread, { ...thread, id: "old", archivedAt: 1 }];
  expect(nextClosed(closed, threads)).toEqual({ tab: closed[2], closed: closed.slice(0, 2) });
});

test("closing a file again keeps it once, and the list stays short", () => {
  const file = closedFile(thread, "a.ts", "left");
  const twice = rememberClosed([page("https://a.test"), { ...file, view }], file);
  expect(twice).toEqual([file, page("https://a.test")]);
  const many = Array.from({ length: 30 }, (_, i) => page("https://a.test/" + i));
  const kept = many.reduce<ClosedTab[]>(rememberClosed, []);
  expect(kept).toHaveLength(20);
  expect(kept[0]).toEqual(many[29]);
});
