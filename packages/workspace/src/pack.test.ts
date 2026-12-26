import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { commitsOf, newestKnown, packCheckout, unpackCheckout, unpackCheckoutEffect } from "./pack";
import * as Worktrees from "./worktrees";

setDefaultTimeout(30_000);

// Two clones of one repository stand for two machines.
let folder = "";
let here = "";
let there = "";
function git(root: string, ...args: string[]) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: join(folder, "none"), GIT_CONFIG_NOSYSTEM: "1" };
  const result = Bun.spawnSync(
    ["git", "-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args],
    { cwd: root, env },
  );
  if (!result.success) throw Error(result.stderr.toString());
  return result.stdout.toString().replace(/\r?\n$/, "");
}
const write = (root: string, path: string, text: string) => Bun.write(join(root, path), text);
const read = (root: string, path: string) => Bun.file(join(root, path)).text();
const state = (root: string) => git(root, "status", "--porcelain", "--untracked-files=all");
/** Everything a move must not change in a repository it reads or adds to. */
const fixed = (root: string) => [state(root), git(root, "for-each-ref"), git(root, "rev-parse", "HEAD")];

beforeEach(async () => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), "wcb-pack-test-")));
  here = join(folder, "here");
  there = join(folder, "there");
  mkdirSync(here);
  git(here, "init", "-q", "-b", "main");
  git(here, "config", "core.autocrlf", "false");
  await write(here, "a.txt", "one\n");
  await write(here, "b.txt", "one\n");
  await write(here, "gone.txt", "one\n");
  await write(here, ".gitignore", "build/\n");
  git(here, "add", ".");
  git(here, "commit", "-qm", "first");
  git(folder, "-c", "core.autocrlf=false", "clone", "-q", here, there);
  git(there, "config", "core.autocrlf", "false");
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

async function move() {
  const commits = (await commitsOf(here))!;
  const known = await newestKnown(there, commits);
  const packed = await packCheckout(here, commits[known]);
  return { ...packed, ...(await unpackCheckout(there, packed)), packed };
}

test("unpushed commits, staged and unstaged changes and new files arrive as they were", async () => {
  git(here, "switch", "-qc", "feature/tags");
  await write(here, "a.txt", "two\n");
  git(here, "commit", "-qam", "second");
  await write(here, "a.txt", "staged\n");
  git(here, "add", "a.txt");
  await write(here, "a.txt", "staged, then changed\n");
  await write(here, "b.txt", "changed\n");
  await unlink(join(here, "gone.txt"));
  await write(here, "new folder/größe.txt", "new\n");
  await write(here, "build/out.js", "ignored\n");
  const before = fixed(here);
  const hostBefore = [state(there), git(there, "rev-parse", "main")];

  const moved = await move();
  expect(moved.branch).toBe("feature/tags");
  expect(state(moved.root)).toBe(state(here));
  expect(git(moved.root, "diff")).toBe(git(here, "diff"));
  expect(git(moved.root, "diff", "--cached")).toBe(git(here, "diff", "--cached"));
  expect(git(moved.root, "rev-parse", "HEAD")).toBe(git(here, "rev-parse", "HEAD"));
  expect(git(moved.root, "log", "--format=%s", "-1")).toBe("second");
  expect(await read(moved.root, "new folder/größe.txt")).toBe("new\n");
  expect(existsSync(join(moved.root, "build"))).toBe(false);
  expect(existsSync(join(moved.root, "gone.txt"))).toBe(false);
  expect(moved.left).toEqual([]);
  expect(fixed(here)).toEqual(before);
  expect([state(there), git(there, "rev-parse", "main")]).toEqual(hostBefore);
});

test("a tag with the name of the branch does not rename the branch on the way", async () => {
  git(here, "switch", "-qc", "release");
  git(here, "tag", "release");
  expect((await move()).branch).toBe("release");
});

test("files that look secret stay behind, whether new, changed or staged", async () => {
  await write(here, "config/.env", "TOKEN=committed\n");
  git(here, "add", "-f", ".");
  git(here, "commit", "-qm", "env");
  await write(here, "config/.env", "TOKEN=hunter2-changed\n");
  await write(here, "server.pem", "hunter2-new\n");
  await write(here, "id_rsa", "hunter2-staged\n");
  git(here, "add", "id_rsa");
  await write(here, "a.txt", "fine\n");
  const moved = await move();
  expect(moved.left.sort()).toEqual(["config/.env", "id_rsa", "server.pem"]);
  expect(await read(moved.root, "a.txt")).toBe("fine\n");
  expect(await read(moved.root, "config/.env")).toBe("TOKEN=committed\n");
  expect(existsSync(join(moved.root, "server.pem")) || existsSync(join(moved.root, "id_rsa"))).toBe(
    false,
  );
  // Not even as an object nobody refers to.
  const objects = git(
    there,
    "cat-file",
    "--batch-all-objects",
    "--batch-check=%(objecttype) %(objectname)",
  );
  for (const row of objects.split(/\r?\n/).filter((row) => row.startsWith("blob")))
    expect(git(there, "cat-file", "blob", row.split(" ")[1])).not.toContain("hunter2");
});

test("a branch that is there keeps its commits, and the work gets a name of its own", async () => {
  await write(there, "a.txt", "theirs\n");
  git(there, "-c", "user.name=B", "commit", "-qam", "theirs");
  const theirs = git(there, "rev-parse", "main");
  await write(here, "b.txt", "mine\n");
  const first = await move();
  expect(first.branch).toBe("main-moved");
  await write(here, "b.txt", "mine again\n");
  expect((await move()).branch).toBe("main-moved-2");
  expect(git(there, "rev-parse", "main")).toBe(theirs);
  // A folder of branches is in the way of a branch with its name.
  git(there, "branch", "feature/one");
  git(here, "switch", "-qc", "feature");
  expect((await move()).branch).toBe("feature-moved");
  git(here, "switch", "-q", "--detach");
  expect((await move()).branch).toStartWith("moved-");
});

test("interrupting after worktree creation removes its branch and checkout", async () => {
  const packed = await packCheckout(here, git(here, "rev-parse", "HEAD"));
  const before = [fixed(there), git(there, "worktree", "list")];
  const abort = new AbortController();
  const trees = Worktrees.Worktrees.live;
  let created: string | undefined;
  const interrupted = await Effect.runPromiseExit(
    unpackCheckoutEffect(there, packed).pipe(
      Effect.provideService(Worktrees.Worktrees, {
        ...trees,
        addWorktree: (...args) =>
          trees.addWorktree(...args).pipe(
            Effect.tap((path) =>
              Effect.sync(() => {
                created = path;
                abort.abort();
              }),
            ),
          ),
      }),
    ),
    { signal: abort.signal },
  );
  expect(Exit.hasInterrupts(interrupted)).toBeTrue();
  expect(created).toBeDefined();
  expect(existsSync(created!)).toBeFalse();
  expect([fixed(there), git(there, "worktree", "list")]).toEqual(before);
});

test("hooks of the receiving repository do not run", async () => {
  for (const hook of ["post-checkout", "reference-transaction", "post-index-change"]) {
    await write(
      there,
      ".git/hooks/" + hook,
      `#!/bin/sh\necho ran >> "${folder.replaceAll("\\", "/")}/hook"\n`,
    );
    Bun.spawnSync(["chmod", "+x", join(there, ".git/hooks", hook)]);
  }
  await write(here, "a.txt", "changed\n");
  await move();
  expect(existsSync(join(folder, "hook"))).toBe(false);
});

test("a pack that is broken, incomplete or leads into .git changes nothing", async () => {
  await write(here, "a.txt", "changed\n");
  const have = git(here, "rev-parse", "HEAD");
  const before = [fixed(there), git(there, "worktree", "list")];
  const { packed } = await move().then(async (moved) => {
    git(there, "worktree", "remove", "--force", moved.root);
    git(there, "branch", "-D", moved.branch);
    return moved;
  });
  const cut = { ...packed, pack: packed.pack.slice(0, -30) };
  await expect(unpackCheckout(there, cut)).rejects.toThrow();
  for (const work of ["--upload-pack=x", "HEAD", "f".repeat(40)])
    await expect(unpackCheckout(there, { ...packed, work })).rejects.toThrow();

  const blob = git(here, "hash-object", "-w", "a.txt");
  const tree = (rows: string) =>
    Bun.spawnSync(["git", "mktree"], { cwd: here, stdin: Buffer.from(rows) })
      .stdout.toString()
      .trim();
  for (const evil of [
    tree(`040000 tree ${tree(`100755 blob ${blob}\tpost-checkout\n`)}\t.git\n`),
    tree(`040000 tree ${tree(`100755 blob ${blob}\tconfig\n`)}\tGIT~1\n`),
    tree(`040000 tree ${tree(`100755 blob ${blob}\tescaped.txt\n`)}\t..\n`),
  ]) {
    const staged = git(here, "commit-tree", evil, "-p", have, "-m", "x");
    const work = git(here, "commit-tree", evil, "-p", staged, "-m", "x");
    const pack = new Uint8Array(
      Bun.spawnSync(["git", "pack-objects", "--revs", "--stdout", "-q"], {
        cwd: here,
        stdin: Buffer.from(`${work}\n^${have}\n`),
      }).stdout,
    );
    await expect(unpackCheckout(there, { branch: "evil", work, pack })).rejects.toThrow();
  }
  expect([fixed(there), git(there, "worktree", "list")]).toEqual(before);
});

test("says what is wrong with a checkout that cannot move", async () => {
  const plain = join(folder, "plain");
  mkdirSync(plain);
  expect(await commitsOf(plain)).toBeUndefined();
  git(plain, "init", "-q");
  await expect(commitsOf(plain)).rejects.toThrow("Commit something first");
  mkdirSync(join(here, "sub"));
  await expect(commitsOf(join(here, "sub"))).rejects.toThrow("repository root");
  await write(plain, "x", "x");
  git(plain, "add", ".");
  git(plain, "commit", "-qm", "unrelated");
  expect(await newestKnown(plain, (await commitsOf(here))!)).toBe(-1);
  expect(await newestKnown(here, ["--batch-all-objects"])).toBe(-1);

  git(here, "switch", "-qc", "other");
  await write(here, "a.txt", "other\n");
  git(here, "commit", "-qam", "other");
  git(here, "switch", "-q", "main");
  await write(here, "a.txt", "main\n");
  git(here, "commit", "-qam", "main");
  expect(() => git(here, "merge", "other")).toThrow();
  await expect(packCheckout(here, git(here, "rev-parse", "HEAD"))).rejects.toThrow("merge conflicts");
  git(here, "merge", "--abort");
  await Bun.write(join(here, "big.bin"), crypto.getRandomValues(new Uint8Array(65536)));
  const block = crypto.getRandomValues(new Uint8Array(65536));
  const big = new Uint8Array(22 * 1024 * 1024);
  for (let i = 0; i < big.length; i += block.length) big.set(crypto.getRandomValues(block), i);
  await Bun.write(join(here, "big.bin"), big);
  await expect(packCheckout(here, git(here, "rev-parse", "HEAD"))).rejects.toThrow("20 MB");
});
