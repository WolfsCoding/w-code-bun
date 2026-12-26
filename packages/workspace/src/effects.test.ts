import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Deferred, Effect, Fiber, Result } from "effect";
import { Git, Workspace, WorkspaceFiles } from ".";
import { searchEffect } from "./search";

test("interrupting or failing a Git operation releases only its checkout permit", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const git = yield* Git;
      const started = yield* Deferred.make<void>();
      const holder = yield* Effect.forkScoped(
        git.exclusive(
          import.meta.dir,
          Effect.andThen(Deferred.succeed(started, undefined), Effect.never),
        ),
      );
      yield* Deferred.await(started);
      const conflict = yield* Effect.result(
        git.exclusive(import.meta.dir, Effect.succeed("unexpected")),
      );
      expect(Result.isFailure(conflict) && conflict.failure.operation).toBe("git.lock");
      yield* Fiber.interrupt(holder);
      const failed = yield* Effect.result(git.exclusive(import.meta.dir, Effect.fail("rejected")));
      expect(Result.isFailure(failed) && failed.failure).toBe("rejected");
      expect(yield* git.exclusive(import.meta.dir, Effect.succeed("ready"))).toBe("ready");
    }).pipe(Effect.scoped, Effect.provide(Git.layer)),
  );
});

test("a failed stage closes and removes its file and preserves the original error", async () => {
  const root = mkdtempSync(join(tmpdir(), "wcb-effect-"));
  const file = join(root, "notes.txt");
  const failure = Error("journal full");
  try {
    writeFileSync(file, "old");
    await Effect.runPromise(
      Effect.gen(function* () {
        const files = yield* WorkspaceFiles;
        const { version } = yield* files.read("notes.txt");
        const save = files.save(
          "notes.txt",
          "new",
          version,
          undefined,
          () => {
            throw failure;
          },
          "after",
        );
        expect(readdirSync(root)).toEqual(["notes.txt"]);
        const result = yield* Effect.result(save);
        expect(Result.isFailure(result) && result.failure.cause).toBe(failure);
        expect(readdirSync(root)).toEqual(["notes.txt"]);
        expect(readFileSync(file, "utf8")).toBe("old");
        yield* files.save("notes.txt", "new", version);
      }).pipe(Effect.provide(WorkspaceFiles.layer(root))),
    );
    expect(readFileSync(file, "utf8")).toBe("new");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("independent handles to one checkout reject concurrent mutations and leave other checkouts free", async () => {
  const a = mkdtempSync(join(tmpdir(), "wcb-checkout-a-"));
  const b = mkdtempSync(join(tmpdir(), "wcb-checkout-b-"));
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    const git: Git["Service"] = {
      ...Git.live,
      run: (root, args) =>
        Effect.gen(function* () {
          if (args[0] === "branch") {
            entered.resolve();
            yield* Effect.promise(() => release.promise);
            return "main";
          }
          if (args[0] === "rev-parse") return "abc";
          if (args[0] === "remote") return "origin";
          return "";
        }),
    };
    const first = new Workspace(a, git);
    const second = new Workspace(join(a, "."), git);
    const other = new Workspace(b, git);
    const pushing = first.push("abc");
    await entered.promise;
    await expect(second.push("abc")).rejects.toThrow("A Git action is already running.");
    await expect(second.branchAction({ kind: "create", name: "topic" })).rejects.toThrow(
      "already running",
    );
    await expect(other.branchAction({ kind: "create", name: "topic" })).rejects.toThrow(
      "Open the repository root",
    );
    release.resolve();
    await pushing;
    await second.push("abc");
    expect(await second.recentSubjects()).toEqual([]);
  } finally {
    release.resolve();
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

test("interrupting a search finalizes each outstanding read", async () => {
  const started = Promise.withResolvers<void>();
  let reading = 0;
  const search = searchEffect(
    {
      list: () =>
        Effect.succeed(
          Array.from({ length: 40 }, (_, i) => ({
            name: String(i),
            path: String(i),
            directory: false,
          })),
        ),
      read: () =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            if (++reading === 32) started.resolve();
          }),
          () => Effect.never,
          () =>
            Effect.sync(() => {
              reading--;
            }),
        ),
    },
    import.meta.dir,
    { query: "needle", useIgnore: false },
  );
  const fiber = Effect.runFork(search);
  await started.promise;
  expect(reading).toBe(32);
  await Effect.runPromise(Fiber.interrupt(fiber));
  expect(reading).toBe(0);
});
