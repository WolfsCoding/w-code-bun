import { Effect } from "effect";
import { refused } from "@w-code/workspace/effects";
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import {
  Worktrees,
  makeAhead,
  resolveWorktree,
  worktreeStart,
  type WorktreeOptions,
} from "@w-code/workspace/worktrees";
import { worktreesAhead, WorktreesAhead } from "./worktreeAhead";

setDefaultTimeout(20_000);
const options: WorktreeOptions = {
  worktreeFolder: "",
  worktreeFromRemote: false,
  worktreeSubmodules: "none",
};
let project: Awaited<ReturnType<typeof worktreeFixture>>;
let root: string;
let db: Database;
let timers: (() => void)[];
const clock = {
  after(_ms: number, run: () => void) {
    timers.push(run);
    return () => void (timers = timers.filter((item) => item !== run));
  },
};
let ahead: ReturnType<typeof worktreesAhead>;
beforeEach(async () => {
  project = await worktreeFixture();
  root = await realpath(project.root);
  db = new Database(":memory:");
  timers = [];
  ahead = worktreesAhead(db, clock);
});
afterEach(async () => {
  await ahead.cleaned();
  await ahead.close();
  db.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
});

const planned = () =>
  db
    .query<{ root: string }, []>("SELECT root FROM aheadWorktrees")
    .all()
    .map((row) => row.root);
const listed = () => project.git("worktree", "list", "--porcelain").split("\n");
async function send(branch: string, ref = "main") {
  const base = (await worktreeStart(root))!.bases.find((item) => item.ref === ref)!;
  let used = false;
  const folder = await resolveWorktree(
    root,
    { kind: "create", branch, ...base },
    options,
    undefined,
    async (commit) => {
      const found = await ahead.take(root, base, options, branch, commit);
      used = !!found;
      return found;
    },
  );
  return { folder, used };
}

test("a message gets the worktree that was made while it was written", async () => {
  const before = (await worktreeStart(root))!.trees.length;
  await ahead.prepare(root, "main", options);
  await ahead.prepare(root, "main", options);
  expect(timers).toHaveLength(1);
  const { folder, used } = await send("w/tags");
  expect(used).toBeTrue();
  expect(Bun.spawnSync(["git", "status", "--porcelain", "-b"], { cwd: folder }).stdout.toString()).toBe(
    "## w/tags\n",
  );
  expect(project.git("rev-parse", "w/tags")).toBe(project.git("rev-parse", "main"));
  expect(planned()).toEqual([]);
  expect(timers).toEqual([]);
  expect((await worktreeStart(root))!.trees).toHaveLength(before + 1);
  expect((await send("w/more")).used).toBeFalse();
});

test("one that is not sent is hidden and then deleted", async () => {
  const before = await worktreeStart(root);
  await ahead.prepare(root, "main", options);
  await ahead.prepare(root, "release", options);
  expect(timers).toHaveLength(1);
  timers[0]();
  await ahead.cleaned();
  expect(await readdir(root + ".wc-worktrees")).toEqual([]);
  expect(planned()).toEqual([]);
  expect(await worktreeStart(root)).toEqual(before);
  expect(listed().filter((line) => line.startsWith("worktree "))).toHaveLength(before!.trees.length);
});

test("a branch that moved on is not started from its old commit", async () => {
  await ahead.prepare(root, "main", options);
  project.git("commit", "--allow-empty", "-m", "Later");
  const { folder, used } = await send("w/tags");
  expect(used).toBeFalse();
  expect(Bun.spawnSync(["git", "log", "-1", "--format=%s"], { cwd: folder }).stdout.toString()).toBe(
    "Later\n",
  );
});

test("the next start deletes what a closed host left, but nothing a thread works in", async () => {
  const claimed = join(await realpath(project.profile), "Activity feed");
  const { trees, bases } = (await worktreeStart(root))!;
  const base = bases.find((item) => item.ref === "main")!;
  const { folder } = await makeAhead(root, base, options, () => {});
  expect(existsSync(join(folder, "README.md"))).toBeTrue();
  expect((await worktreeStart(root))!.trees).toEqual(trees);
  for (const path of [folder, claimed]) db.run("INSERT INTO aheadWorktrees VALUES(?,?)", [path, root]);
  await ahead.close();
  ahead = worktreesAhead(db, clock);
  await ahead.cleaned();
  expect(existsSync(folder)).toBeFalse();
  expect(existsSync(claimed)).toBeTrue();
  expect(planned()).toEqual([]);
});

test("close joins publication and cleanup of an interrupted preparation", async () => {
  await ahead.close();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const order: string[] = [];
  ahead = worktreesAhead(db, clock, {
    ...Worktrees.live,
    branchCommit: () => Effect.succeed("commit"),
    makeAhead: (_home, _base, _options, planned) =>
      Effect.gen(function* () {
        const folder = join(project.profile, "planned");
        planned(folder);
        entered.resolve();
        yield* Effect.uninterruptible(
          Effect.promise(async () => {
            await release.promise;
            order.push("added");
          }),
        );
        return { folder, commit: "commit" };
      }),
    dropAhead: () =>
      Effect.sync(() => {
        order.push("dropped");
      }),
  });
  await ahead.prepare(root, "main", options);
  await entered.promise;
  const closed = ahead.close();
  expect(ahead.close()).toBe(closed);
  const done = closed.then(() => order.push("closed"));
  await Promise.resolve();
  release.resolve();
  await done;
  expect(timers).toEqual([]);
  expect(order).toEqual(["added", "dropped", "closed"]);
});

test("failed preparation releases only its planned checkout and keeps failed cleanup for restart", async () => {
  const dropped: string[] = [];
  const folder = join(project.profile, "planned");
  const trees: Worktrees["Service"] = {
    ...Worktrees.live,
    branchCommit: () => Effect.succeed("commit"),
    makeAhead: (_home, _base, _options, planned) =>
      Effect.gen(function* () {
        planned(folder);
        return yield* refused("worktree.add", "checkout failed");
      }),
    dropAhead: (_home, planned) =>
      Effect.gen(function* () {
        dropped.push(planned);
        return yield* refused("worktree.drop", "folder busy");
      }),
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* WorktreesAhead;
      yield* service.prepare(root, "main", options);
      const taken = yield* service.take(
        root,
        { ref: "main", commit: "commit" },
        options,
        "topic",
        "commit",
      );
      expect(taken).toBeUndefined();
      yield* service.cleaned;
      expect(dropped).toEqual([folder]);
      expect(planned()).toEqual([folder]);
      yield* service.prepare(root, "next", options);
      expect(timers.length).toBe(1);
    }).pipe(Effect.provide(WorktreesAhead.layer(db, clock)), Effect.provideService(Worktrees, trees)),
  );
  expect(timers).toEqual([]);
});
