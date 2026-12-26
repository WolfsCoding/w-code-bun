import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { WorktreeRemovalService } from "@w-code/workspace/worktreeRemoval";
import { projectStore } from "./projects";
import { worktreeCleanup } from "./worktreeCleanup";

test("close joins cleanup recovery finalizers before the profile is released", async () => {
  const db = new Database(":memory:");
  const store = projectStore(db);
  const deps = {
    find: store.find,
    open: store.open,
    state: store.read,
    preferences: () => ({ device: {}, project: {} }),
    busy: () => undefined,
    restoreRepositories: async () => [],
    release: () => {},
  };
  const initial = worktreeCleanup(db, deps);
  initial.record(import.meta.dir, "project", "branch", "head");
  await initial.close();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const order: string[] = [];
  const service = worktreeCleanup(db, deps, {
    ...WorktreeRemovalService.live,
    sweep: () =>
      Effect.acquireUseRelease(
        Effect.sync(() => entered.resolve()),
        () => Effect.never,
        () =>
          Effect.promise(async () => {
            await release.promise;
            order.push("released");
          }),
      ),
  });
  await entered.promise;
  const closed = service.close();
  expect(service.close()).toBe(closed);
  const done = closed.then(() => order.push("closed"));
  await Promise.resolve();
  release.resolve();
  await done;
  db.close();
  expect(order).toEqual(["released", "closed"]);
});
