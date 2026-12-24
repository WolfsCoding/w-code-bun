import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkedOutBranch } from "./branch";
import { git } from "./worktrees";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "wcb-branch-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

test("names the branch of a repository, a folder in it, a worktree and no detached HEAD", async () => {
  const root = join(folder, "orbit");
  const inner = join(root, "src", "deep");
  const tree = join(folder, "tree");
  await mkdir(inner, { recursive: true });
  await git(root, "init", "-q", "-b", "main");
  expect(await checkedOutBranch(root)).toBe("main");
  expect(await checkedOutBranch(inner)).toBe("main");
  await git(
    root,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "Start",
  );
  await git(root, "worktree", "add", "-q", "-b", "fix/search", tree);
  expect(await checkedOutBranch(tree)).toBe("fix/search");
  await git(tree, "checkout", "-q", "--detach");
  expect(await checkedOutBranch(tree)).toBeUndefined();
});
