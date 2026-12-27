import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { preferenceStore } from "@w-code/server/system/preferences";
import { searchSettings } from "@w-code/web/settings/catalog";
import { defaults, resolvePreferences } from ".";

test("custom cleanup snapshots device rules until the project inherits again", () => {
  using db = new Database(":memory:");
  const store = preferenceStore(db, (root) => root);
  const read = () => resolvePreferences(store.read("orbit"));
  store.update("device", { worktreeAfterDays: 3650, worktreeOnDelete: true });
  store.update("project", { worktreeCleanup: "custom", worktreeSettledAfterDays: 0 }, "orbit");
  store.update("device", { worktreeAfterDays: 1, worktreeOnDelete: false });
  expect(read()).toMatchObject({
    worktreeAfterDays: 3650,
    worktreeOnDelete: true,
    worktreeSettledAfterDays: 0,
  });
  store.update("project", { worktreeCleanup: "off" }, "orbit");
  expect(store.read("orbit").project).toEqual({ worktreeCleanup: "off" });
  store.update("project", { worktreeCleanup: "custom" }, "orbit");
  expect(read().worktreeAfterDays).toBe(0);
  store.update("project", { worktreeCleanup: null }, "orbit");
  expect(read()).toMatchObject({
    worktreeAfterDays: 1,
    worktreeOnDelete: false,
    worktreeSettledAfterDays: -1,
  });
  expect(store.read("orbit").project).toEqual({});
  expect(() => store.update("device", { worktreeAfterDays: 3651 })).toThrow();
  expect(() => store.update("device", { worktreeSettledAfterDays: -2 })).toThrow();
  expect(() => store.update("project", { worktreeOnDelete: true }, "orbit")).toThrow();
});

test("old profiles keep ignored files and disabled ages never mean immediate cleanup", () => {
  using db = new Database(":memory:");
  const store = preferenceStore(db, (root) => root);
  const seed = (scope: string, values: object) =>
    db.run("INSERT OR REPLACE INTO preferences VALUES (?,?)", [scope, JSON.stringify(values)]);
  seed("device", { worktreeCleanup: true, worktreeCleanupSettledDays: 0 });
  seed(JSON.stringify(["project", "orbit"]), { worktreeCleanupDays: 12 });
  expect(resolvePreferences(store.read("orbit"))).toMatchObject({
    worktreeKeepWhen: "any-local-files",
    worktreeCleanup: "custom",
    worktreeAfterDays: 12,
    worktreeSettledAfterDays: -1,
    worktreeOnMerge: true,
  });
  store.update("device", { fontSize: 14 });
  expect(store.read().device).not.toHaveProperty("worktreeCleanupSettledDays");
  seed("device", { worktreeCleanup: false, worktreeCleanupDays: 5 });
  seed(JSON.stringify(["project", "orbit"]), { worktreeCleanup: true });
  expect(resolvePreferences(store.read("orbit"))).toMatchObject({
    worktreeCleanup: "custom",
    worktreeAfterDays: 5,
    worktreeKeepWhen: "any-local-files",
  });
  expect(resolvePreferences(store.read())).toMatchObject({
    worktreeAfterDays: 0,
    worktreeSettledAfterDays: -1,
    worktreeOnMerge: false,
  });
});

test("worktree search respects the active scope, mode and advanced rows", () => {
  const context = { desktop: false, mac: false, preferences: defaults };
  const hits = (query: string, project = false) =>
    searchSettings(query, {
      ...context,
      scope: project ? "project" : "device",
    })
      .filter((item) => item.page === "Worktrees")
      .map((item) => item.id);
  expect(hits("worktree location", true)).toEqual([]);
  expect(hits("worktree location")).toContain("worktreeFolder");
  expect(hits("ignored files")).toContain("worktreeKeepWhen");
  expect(hits("delete settled", true)).toEqual([]);
  expect(hits("automatic worktree cleanup", true)).toContain("worktreeCleanup");
  expect(hits("branch prefix")).toContain("branchPrefix");
});
