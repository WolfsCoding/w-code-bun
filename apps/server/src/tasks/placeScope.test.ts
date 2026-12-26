import { expect, test } from "bun:test";
import { Effect, Fiber, Layer } from "effect";
import { Worktrees } from "@w-code/workspace/worktrees";
import { preparePlace } from "./runPlace";

test("interruption during creation removes the worktree only after it exists", async () => {
  const opening = Promise.withResolvers<void>();
  const made = Promise.withResolvers<string>();
  const dropped: string[] = [];
  const layer = Layer.succeed(Worktrees, {
    ...Worktrees.live,
    catalog: () => Effect.succeed({ trees: [], bases: [{ ref: "main", commit: "a" }] }),
    dropWorktree: (_, root) =>
      Effect.sync(() => {
        dropped.push(root);
      }),
  });
  const work = preparePlace(
    { id: "p", name: "Test", root: "project" },
    { task: "Test", day: "2026-07-01" },
    new AbortController().signal,
    {
      open() {
        opening.resolve();
        return made.promise;
      },
      prefix: () => "",
      actions: () => [],
    },
  );
  const fiber = Effect.runFork(Effect.provide(work, layer));
  await opening.promise;
  const stopped = Effect.runPromise(Fiber.interrupt(fiber));
  expect(dropped).toEqual([]);
  made.resolve("new-tree");
  await stopped;
  expect(dropped).toEqual(["new-tree"]);
});
