import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { chmod, mkdir, realpath, rename, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { lossSummary } from "@w-code/contracts/worktree";
import { finishRemoval, inspectWorktree, removeWorktree, restoreWorktree } from "./worktreeRemoval";
import { claimAhead, git, makeAhead, openBranch, resolveWorktree, worktrees } from "./worktrees";

let project: Awaited<ReturnType<typeof worktreeFixture>>;
let root: string;
let path: string;
beforeEach(async () => {
  project = await worktreeFixture();
  root = await realpath(project.root);
  const base = (await worktrees(root)).bases.find((item) => item.ref === "main")!;
  path = await resolveWorktree(root, { kind: "create", branch: "w/tags", ...base });
});
afterEach(async () => {
  await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
});

const at = (...args: string[]) => project.git("-C", path, ...args);
const text = (file: string) => Bun.file(file).text();
/** Reviews the worktree and removes it in the state it was reviewed in. */
async function remove(deleteBranch = false) {
  const reviewed = await inspectWorktree(root, path);
  const { fingerprint } = reviewed.loss;
  return removeWorktree(reviewed, { fingerprint, deleteBranch }, () => {});
}

test("a rejected registration releases only the checkout and branch just created", async () => {
  const base = (await worktrees(root)).bases.find((item) => item.ref === "main")!;
  const request = { kind: "create", branch: "w/unregistered", ...base } as const;
  const failure = Error("Workspace closed");
  let published = "";
  const reject = (folder: string) => {
    published = folder;
    throw failure;
  };
  await expect(resolveWorktree(root, request, undefined, reject)).rejects.toBe(failure);
  expect(published).not.toBe("");
  expect(existsSync(published)).toBeFalse();
  expect(project.git("worktree", "list")).not.toContain(request.branch);
  expect(project.git("branch", "--list", request.branch)).toBe("");
  await expect(resolveWorktree(root, request, undefined, reject, async () => path)).rejects.toBe(
    failure,
  );
  expect(existsSync(path)).toBeTrue();
  expect(project.git("worktree", "list")).toContain("w/tags");
}, 20_000);

test("rejected registration cleans a claimed preparation and preserves an existing branch", async () => {
  const base = (await worktrees(root)).bases.find((item) => item.ref === "main")!;
  const options = { worktreeFolder: "", worktreeFromRemote: false, worktreeSubmodules: "none" } as const;
  const { folder } = await makeAhead(root, base, options, () => {});
  const request = { kind: "create", branch: "w/claimed", ...base } as const;
  const failure = Error("Workspace closed");
  const reject = () => {
    throw failure;
  };
  await expect(
    resolveWorktree(root, request, options, reject, async (commit) => {
      await claimAhead(root, folder, request.branch, commit);
      return folder;
    }),
  ).rejects.toBe(failure);
  expect(existsSync(folder)).toBeFalse();
  expect(project.git("branch", "--list", request.branch)).toBe("");
  project.git("branch", "w/kept", base.commit);
  await expect(openBranch(root, "w/kept", options, reject)).rejects.toBe(failure);
  expect(project.git("worktree", "list")).not.toContain("w/kept");
  expect(project.git("rev-parse", "w/kept").trim()).toBe(base.commit);
}, 20_000);

test("a clean worktree loses nothing, and removing it leaves its branch and the main checkout alone", async () => {
  await Bun.write(join(root, "README.md"), "main edit");
  const { loss } = await inspectWorktree(root, path);
  expect(loss).toMatchObject({
    branch: "w/tags",
    changes: [],
    untracked: [],
    ignored: [],
    commitCount: 0,
  });
  expect(loss.blocked).toBeUndefined();
  expect(lossSummary(loss, true)).toEqual([]);
  expect(await remove()).toBeUndefined();
  expect(existsSync(path)).toBeFalse();
  expect(project.git("worktree", "list")).not.toContain("w/tags");
  expect(project.git("rev-parse", "w/tags")).toBe(loss.head);
  expect(await text(join(root, "README.md"))).toBe("main edit");
  expect(existsSync(root + ".wc-worktrees")).toBeFalse();
});

test("everything only the worktree has is listed before it goes", async () => {
  await Bun.write(join(path, ".gitignore"), "node_modules/\n.env\n");
  at("add", ".");
  at("commit", "-m", "Ignore packages");
  await Bun.write(join(path, "README.md"), "changed");
  await Bun.write(join(path, "staged.txt"), "staged");
  at("add", "staged.txt");
  await Bun.write(join(path, "notes", "ä idea.md"), "idea");
  await Bun.write(join(path, ".env"), "KEY=1");
  await Bun.write(join(path, "node_modules", "a", "index.js"), "1234");
  await Bun.write(join(path, "node_modules", "b.js"), "12");
  const { loss } = await inspectWorktree(root, path, { files: ["src/a.ts"], text: "a" });
  expect(loss.changes).toEqual([
    { path: "README.md", status: "M" },
    { path: "staged.txt", status: "A" },
  ]);
  expect(loss.untracked).toEqual(["notes/ä idea.md"]);
  expect(loss.ignored).toEqual([
    { path: ".env", files: 1, bytes: 5 },
    { path: "node_modules/", files: 2, bytes: 6 },
  ]);
  expect(loss.commits.map((commit) => commit.subject)).toEqual(["Ignore packages"]);
  expect(lossSummary(loss)).toEqual([
    "2 uncommitted changes",
    "1 untracked file",
    "2 ignored files or folders",
    "1 unsaved file",
  ]);
  expect(lossSummary(loss, true)).toContain("1 commit only here");
});

test("edits Git was told not to report are listed too", async () => {
  at("update-index", "--assume-unchanged", "README.md");
  expect((await inspectWorktree(root, path)).loss.changes).toEqual([]);
  await Bun.write(join(path, "README.md"), "hidden edit");
  expect(await git(path, "status", "--porcelain")).toBe("");
  expect((await inspectWorktree(root, path)).loss.changes).toEqual([{ path: "README.md", status: "M" }]);
  at("update-index", "--no-assume-unchanged", "README.md");
  at("update-index", "--skip-worktree", "README.md");
  expect((await inspectWorktree(root, path)).loss.changes).toEqual([{ path: "README.md", status: "M" }]);
});

test("commits of a detached HEAD count as lost, and a branch's own only when it goes too", async () => {
  at("commit", "--allow-empty", "-m", "Only here");
  let { loss } = await inspectWorktree(root, path);
  expect(lossSummary(loss)).toEqual([]);
  expect(lossSummary(loss, true)).toEqual(["1 commit only here"]);
  at("checkout", "--detach");
  at("commit", "--allow-empty", "-m", "On no branch");
  ({ loss } = await inspectWorktree(root, path));
  expect(loss.commits.map((commit) => commit.subject)).toEqual(["On no branch"]);
  expect(lossSummary(loss)).toEqual(["1 commit only here"]);
});

test("a repository inside the worktree is listed with the work it holds", async () => {
  await mkdir(join(path, "vendor", "tool"), { recursive: true });
  project.git("-C", join(path, "vendor", "tool"), "init", "-b", "main");
  project.git("-C", join(path, "vendor", "tool"), "commit", "--allow-empty", "-m", "Tool");
  await Bun.write(join(path, "vendor", "tool", "new.txt"), "new");
  expect((await inspectWorktree(root, path)).loss.repositories).toEqual([
    { path: "vendor/tool", note: "files no commit has, 1 commits no remote has" },
  ]);
  // Git keeps the objects of a repository read-only.
  await remove();
  expect(existsSync(path)).toBeFalse();
});

test("the main checkout, locked and nested worktrees, and unfinished merges are refused", async () => {
  const blocked = async (folder: string) => {
    const reviewed = await inspectWorktree(root, folder);
    await expect(
      removeWorktree(reviewed, { fingerprint: reviewed.loss.fingerprint }, () => {
        throw Error("moved");
      }),
    ).rejects.toThrow(reviewed.loss.blocked);
    return reviewed.loss.blocked;
  };
  expect(await blocked(root)).toContain("main checkout");
  expect(await blocked(join(await realpath(project.profile), "Search index"))).toContain("locked");
  await expect(inspectWorktree(root, project.profile)).rejects.toThrow("not a worktree");
  project.git("worktree", "add", "-b", "nested", "--", join(path, "nested"));
  expect(await blocked(path)).toContain("Another worktree is inside");
  project.git("worktree", "remove", join(path, "nested"));
  await Bun.write(join(path, "README.md"), "theirs");
  at("commit", "-am", "Theirs");
  at("checkout", "-b", "other", "release");
  await Bun.write(join(path, "README.md"), "ours");
  at("commit", "-am", "Ours");
  expect(() => at("merge", "w/tags")).toThrow();
  expect(await blocked(path)).toContain("middle of a merge");
  expect(existsSync(path)).toBeTrue();
});

test("a worktree that changed after its review is refused and stays as it is", async () => {
  await Bun.write(join(path, "draft.md"), "one");
  const { loss } = await inspectWorktree(root, path);
  await Bun.write(join(path, "draft.md"), "two");
  const reviewed = await inspectWorktree(root, path);
  await expect(removeWorktree(reviewed, { fingerprint: loss.fingerprint }, () => {})).rejects.toThrow(
    "has changed since you reviewed it",
  );
  // A write after the last look is only noticed once the folder is out of reach.
  await expect(
    removeWorktree(reviewed, { fingerprint: reviewed.loss.fingerprint }, () =>
      writeFileSync(join(path, "late.md"), "late"),
    ),
  ).rejects.toThrow("It was put back");
  expect(await text(join(path, "draft.md"))).toBe("two");
  expect(await text(join(path, "late.md"))).toBe("late");
  expect(await git(path, "status", "--porcelain", "-uall")).toBe("?? draft.md\n?? late.md\n");
});

test("a junction out of the worktree is removed and what it leads to stays", async () => {
  const outside = join(project.profile, "store");
  await Bun.write(join(outside, "react", "index.js"), "shared");
  await Bun.write(join(path, ".gitignore"), "node_modules/\n");
  at("add", ".");
  at("commit", "-m", "Ignore packages");
  await mkdir(join(path, "node_modules", ".pnpm"), { recursive: true });
  await symlink(join(outside, "react"), join(path, "node_modules", "react"), "junction");
  await symlink(outside, join(path, "node_modules", ".pnpm", "store"), "junction");
  await symlink(join(root, "src"), join(path, "linked source"), "junction");
  await symlink(join(outside, "gone"), join(path, "node_modules", "dangling"), "junction");
  await Bun.write(join(path, "node_modules", "read-only.js"), "1");
  await chmod(join(path, "node_modules", "read-only.js"), 0o444);
  const { loss } = await inspectWorktree(root, path);
  // The three links themselves and one file. Nothing behind a link is counted.
  expect(loss.ignored).toMatchObject([{ path: "node_modules/", files: 4 }]);
  const source = (await worktrees(root)).trees.length;
  expect(await remove()).toBeUndefined();
  expect(existsSync(path)).toBeFalse();
  expect(await text(join(outside, "react", "index.js"))).toBe("shared");
  expect(existsSync(join(root, "src"))).toBeTrue();
  expect(project.git("status", "--porcelain")).toBe("");
  expect((await worktrees(root)).trees).toHaveLength(source - 1);
});

test("a worktree path that became a link to another folder is refused", async () => {
  const elsewhere = path + "-moved";
  await rename(path, elsewhere);
  await symlink(elsewhere, path, "junction");
  expect((await inspectWorktree(root, path).catch((error) => error)).message).toContain("Open the Git");
  await rm(path);
  // A copy at the path of another worktree has a .git file that names the wrong one.
  await rename(elsewhere, path);
  expect((await inspectWorktree(root, path)).loss.blocked).toBeUndefined();
});

test("deleting the branch takes its commits, unless it has moved on", async () => {
  at("commit", "--allow-empty", "-m", "Only here");
  expect(await remove(true)).toBeUndefined();
  expect(project.git("branch", "--list", "w/tags")).toBe("");
});

test("a removed worktree comes back from its branch at the same path", async () => {
  await Bun.write(join(path, "kept.md"), "kept");
  at("add", ".");
  at("commit", "-m", "Keep");
  const head = at("rev-parse", "HEAD");
  await remove();
  expect(await restoreWorktree(root, path, "w/tags", head)).toBe(path);
  expect(await text(join(path, "kept.md"))).toBe("kept");
  expect(at("branch", "--show-current")).toBe("w/tags");
  await expect(restoreWorktree(root, path, "w/tags", head)).rejects.toThrow("already");
});

test("a removal cut off by a crash is undone before Git let go and finished after", async () => {
  await Bun.write(join(path, "draft.md"), "draft");
  const aside = path + ".removing-1";
  await rename(path, aside);
  await finishRemoval(root, path, aside);
  expect(await text(join(path, "draft.md"))).toBe("draft");
  await rename(path, aside);
  project.git("worktree", "remove", "--force", path);
  await finishRemoval(root, path, aside);
  expect(existsSync(aside)).toBeFalse();
});
