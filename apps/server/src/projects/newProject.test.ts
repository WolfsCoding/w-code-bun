import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, rename, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";
import { io, refused } from "@w-code/workspace/effects";
import * as Git from "@w-code/workspace/git";
import { browseFolders, cloneRepositoryEffect, createRepositoryEffect } from "./newProject";

let parent: string;
beforeEach(async () => {
  parent = await mkdtemp(join(tmpdir(), "wcb-new-project-"));
});
afterEach(() => rm(parent, { recursive: true, force: true }));

const fakeGit = (run: Git.Git["Service"]["run"]) => Git.Git.of({ ...Git.Git.live, run });

test("interrupting setup removes only the newly claimed folder", async () => {
  await mkdir(join(parent, "tools"));
  await Effect.runPromise(
    Effect.gen(function* () {
      const staged = yield* Deferred.make<void>();
      const git = fakeGit((_, [command]) =>
        command === "add"
          ? Effect.andThen(Deferred.succeed(staged, undefined), Effect.never)
          : Effect.succeed(""),
      );
      const create = createRepositoryEffect(parent, "Tools").pipe(Effect.provideService(Git.Git, git));
      const fiber = yield* Effect.forkScoped(create);
      yield* Deferred.await(staged);
      expect(existsSync(join(parent, "tools-2", "README.md"))).toBeTrue();
      yield* Fiber.interrupt(fiber);
    }).pipe(Effect.scoped),
  );
  expect(await readdir(parent)).toEqual(["tools"]);
  expect(await readdir(join(parent, "tools"))).toEqual([]);
});

test("a failed add rolls back, while a failed commit leaves both files for the user", async () => {
  const calls: string[][] = [];
  const { root, commitError } = await Effect.runPromise(
    Effect.gen(function* () {
      const git = fakeGit((_, args) => {
        calls.push(args);
        if (args[0] === "config") return Effect.succeed("trunk\n");
        if (args[0] === "add" && calls.length === 3) return refused("git.exit", "add failed");
        if (args[0] === "commit") return refused("git.exit", "Author identity unknown");
        return Effect.succeed("");
      });
      const create = createRepositoryEffect(parent, "My Tools").pipe(
        Effect.provideService(Git.Git, git),
      );
      expect(calls).toEqual([]);
      const failed = yield* Effect.result(create);
      expect(Result.isFailure(failed) && failed.failure.message).toBe("add failed");
      return yield* create;
    }),
  );
  expect(root).toBe(join(parent, "my-tools"));
  expect(calls[1]).toEqual(["init", "--quiet", "--initial-branch=trunk"]);
  expect(commitError).toContain("Set user.name and user.email");
  expect(await Bun.file(join(root, "README.md")).text()).toContain("# My Tools");
  expect(await Bun.file(join(root, "assets/icon.svg")).text()).toContain(">MT</text>");
});

test("clone checks the destination before Git and redacts credentials on failure", async () => {
  const url = "https://alice:secret@example.invalid/repo";
  await mkdir(join(parent, "pkg10"));
  await mkdir(join(parent, "pkg2"));
  expect(await browseFolders(parent)).toEqual({ parent, folders: ["pkg2", "pkg10"] });
  let attempts = 0;
  await Effect.runPromise(
    Effect.gen(function* () {
      const git = fakeGit((cwd, args) => {
        attempts++;
        expect(args.slice(0, -1)).toEqual(["clone", "--quiet", "--", url]);
        const stage = resolve(cwd, args.at(-1)!);
        return io("test.partial", () => Bun.write(join(stage, ".git/HEAD"), "partial")).pipe(
          Effect.andThen(refused("git.exit", "could not clone " + url)),
        );
      });
      const clone = (path: string) =>
        Effect.result(cloneRepositoryEffect(url, path).pipe(Effect.provideService(Git.Git, git)));
      const occupied = yield* clone(parent);
      expect(Result.isFailure(occupied) && occupied.failure.message).toContain("not empty");
      const failed = yield* clone(join(parent, "pkg2"));
      expect(Result.isFailure(failed) && failed.failure.message).toBe(
        "Clone failed. could not clone https://example.invalid/repo",
      );
      expect(attempts).toBe(1);
    }),
  );
  expect(await readdir(join(parent, "pkg2"))).toEqual([]);
  expect((await readdir(parent)).sort()).toEqual(["pkg10", "pkg2"]);
});

test("interrupting a clone waits for Git to stop and removes only its private output", async () => {
  const destination = join(parent, "copy");
  let stopped = false;
  await Effect.runPromise(
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const git = fakeGit((cwd, args) => {
        const stage = resolve(cwd, args.at(-1)!);
        return Effect.gen(function* () {
          yield* io("test.partial", () => Bun.write(join(stage, ".git/HEAD"), "partial"));
          yield* Deferred.succeed(started, undefined);
          return yield* Effect.never;
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              stopped = existsSync(join(stage, ".git/HEAD"));
            }),
          ),
        );
      });
      const fiber = yield* Effect.forkScoped(
        cloneRepositoryEffect("local", destination).pipe(Effect.provideService(Git.Git, git)),
      );
      yield* Deferred.await(started);
      yield* io("test.other", () => Bun.write(join(destination, ".git/HEAD"), "someone else"));
      yield* Fiber.interrupt(fiber);
    }).pipe(Effect.scoped),
  );
  expect(stopped).toBeTrue();
  expect(await readdir(parent)).toEqual(["copy"]);
  expect(await Bun.file(join(destination, ".git/HEAD")).text()).toBe("someone else");
});

test("a replacement of the staging folder is never discarded", async () => {
  const destination = join(parent, "copy");
  const git = fakeGit((cwd, args) =>
    Effect.gen(function* () {
      const stage = resolve(cwd, args.at(-1)!);
      yield* io("test.move", () => rename(stage, join(parent, "moved")));
      yield* io("test.other", () => Bun.write(join(stage, "notes.txt"), "mine"));
      return yield* refused("git.exit", "failed");
    }),
  );
  await expect(
    Effect.runPromise(
      cloneRepositoryEffect("local", destination).pipe(Effect.provideService(Git.Git, git)),
    ),
  ).rejects.toThrow("Clone failed.");
  const stage = (await readdir(parent)).find((name) => name !== "moved")!;
  expect(await Bun.file(join(parent, stage, "notes.txt")).text()).toBe("mine");
  expect(existsSync(destination)).toBeFalse();
});

test("a completed clone publishes into an empty destination and preserves files added while cloning", async () => {
  const destination = join(parent, "copy");
  await mkdir(destination);
  const clone = (race: boolean) =>
    Effect.runPromise(
      cloneRepositoryEffect("local", destination).pipe(
        Effect.provideService(
          Git.Git,
          fakeGit((cwd, args) =>
            Effect.gen(function* () {
              yield* io("test.clone", () => Bun.write(resolve(cwd, args.at(-1)!, "notes.txt"), "clone"));
              if (race) yield* io("test.other", () => Bun.write(join(destination, "notes.txt"), "mine"));
              return "";
            }),
          ),
        ),
      ),
    );
  await expect(clone(true)).rejects.toThrow();
  expect(await Bun.file(join(destination, "notes.txt")).text()).toBe("mine");
  await rm(join(destination, "notes.txt"));
  expect(await clone(false)).toBe(destination);
  expect(await Bun.file(join(destination, "notes.txt")).text()).toBe("clone");
  expect(await readdir(parent)).toEqual(["copy"]);
});

test("publishing to an empty linked folder keeps the link and returns the selected path", async () => {
  const target = join(parent, "other", "empty");
  const selected = join(parent, "link");
  await mkdir(target, { recursive: true });
  await symlink(target, selected, process.platform === "win32" ? "junction" : "dir");
  const git = fakeGit((cwd, args) =>
    io("test.clone", () => Bun.write(resolve(cwd, args.at(-1)!, "notes.txt"), "clone")).pipe(
      Effect.as(""),
    ),
  );
  const result = await Effect.runPromise(
    cloneRepositoryEffect("local", selected).pipe(Effect.provideService(Git.Git, git)),
  );
  expect(result).toBe(selected);
  expect((await lstat(selected)).isSymbolicLink()).toBeTrue();
  expect(await Bun.file(join(target, "notes.txt")).text()).toBe("clone");
});
