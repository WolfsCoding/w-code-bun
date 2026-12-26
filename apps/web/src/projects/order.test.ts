import { expect, test } from "bun:test";
import type { Project, Thread } from "@w-code/contracts";
import { createThread } from "../app/state";
import { groupId, groupKeys, groupProjects, placeGroup, sortProjects } from "./order";

const project = (id: string, pinned?: true): Project => ({ id, root: "/" + id, name: id, pinned });
const thread = (project: string, extra: Partial<Thread>): Thread => ({
  ...createThread("codex", { project }),
  ...extra,
});
const ids = (projects: readonly Project[]) => projects.map(({ id }) => id);

test("orders projects by the user's last message, by their newest thread or by hand", () => {
  const list = [project("a"), project("b"), project("c", true), project("d"), project("e")];
  const threads = [
    // An agent that still works does not move its project.
    thread("a", {
      createdAt: 10,
      updated: 99,
      messages: [
        { role: "user", text: "Go", createdAt: 11 },
        { role: "assistant", text: "Done", createdAt: 99 },
      ],
    }),
    thread("b", { createdAt: 5, messages: [{ role: "user", text: "Go", createdAt: 50 }] }),
    thread("c", { createdAt: 1 }),
    thread("d", { createdAt: 70, archivedAt: 80 }),
  ];
  expect(ids(sortProjects(list, threads, "updated_at"))).toEqual(["c", "b", "a", "d", "e"]);
  expect(ids(sortProjects(list, threads, "created_at"))).toEqual(["c", "a", "b", "d", "e"]);
  expect(ids(sortProjects(list, threads, "manual", ["e", "c", "a"]))).toEqual(["c", "e", "a", "b", "d"]);
});

test("a project's own rule goes before the setting for all projects", () => {
  const address = "github.com/x/y";
  const remotes = {
    a: { address, path: "" },
    b: { address, path: "web" },
    c: { address, path: "web" },
    d: { address, path: "" },
  };
  const projectGroupingRules = { a: "separate", b: "repository", c: "repository_path" } as const;
  const keys = (projectGrouping: boolean) =>
    groupKeys(remotes, { projectGrouping, projectGroupingRules });
  expect(keys(true)).toEqual({ b: address, c: address + "::web", d: address });
  expect(keys(false)).toEqual({ b: address, c: address + "::web" });
});

test("groups the folders of one repository where the first of them is, named after the first added", () => {
  const added = [project("a"), project("b"), project("c"), project("d")];
  const sorted = [added[2], added[3], added[0], added[1]];
  const remotes = { a: "github.com/x/y", c: "github.com/x/y", d: "github.com/x/z" };
  const groups = groupProjects(sorted, added, remotes);
  expect(groups.map(ids)).toEqual([["a", "c"], ["d"], ["b"]]);
  expect(groupId(groups[0].toReversed())).toBe("a");
  expect(groupProjects(sorted, added, {}).map(ids)).toEqual([["c"], ["d"], ["a"], ["b"]]);
  expect(placeGroup(groups, 0, 2)).toEqual(["d", "a", "c", "b"]);
  expect(placeGroup(groups, 2, 0)).toEqual(["b", "a", "c", "d"]);
  expect(placeGroup(groups, 0, 3)).toEqual(["d", "b", "a", "c"]);
});
