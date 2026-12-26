import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from ".";
import { publishState } from "./publish";

let folder: string, root: string, origin: string, ws: Workspace;
function gitIn(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const p = Bun.spawnSync(["git", ...args], { cwd, env });
  if (p.exitCode) throw Error(p.stderr.toString());
  return p.stdout.toString().trim();
}
const git = (...args: string[]) => gitIn(root, ...args);
const head = () => git("rev-parse", "HEAD");
const checkout = async () => (await ws.git()).checkout!;
function commit(name: string, ...message: string[]) {
  writeFileSync(join(root, name), name + "\n");
  git("add", ".");
  git("commit", ...message.flatMap((text) => ["-m", text]));
}
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "wcb-publish-"));
  origin = join(folder, "origin.git");
  root = join(folder, "work");
  gitIn(folder, "init", "--bare", "-b", "main", origin);
  gitIn(folder, "init", "-b", "main", root);
  for (const [key, value] of Object.entries({
    "user.name": "Test",
    "user.email": "test@example.invalid",
    "commit.gpgSign": "false",
    "core.hooksPath": "/dev/null",
  }))
    git("config", key, value);
  ws = new Workspace(root);
  commit("base", "Base");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

test("a push publishes only the checked out branch and tracks it", async () => {
  await expect(ws.push(head())).rejects.toThrow("remote named origin");
  git("remote", "add", "origin", origin);
  git("branch", "other");
  git("tag", "v1");
  expect((await checkout()).upstream).toBeUndefined();
  await ws.push(head());
  expect(gitIn(origin, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/main");
  expect(await checkout()).toMatchObject({ upstream: "origin/main", ahead: 0 });
  commit("next", "Next");
  expect((await checkout()).ahead).toBe(1);
  await expect(ws.push("stale")).rejects.toThrow("The branch changed");
  expect((await checkout()).ahead).toBe(1);
});

test("a tag with the name of the branch does not stop a push", async () => {
  git("remote", "add", "origin", origin);
  git("tag", "main");
  await ws.push(head());
  expect(gitIn(origin, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/main");
});

test("a push that is stopped keeps the commits and can be repeated", async () => {
  git("remote", "add", "origin", origin);
  writeFileSync(join(origin, "hold"), "");
  writeFileSync(
    join(origin, "hooks/pre-receive"),
    "#!/bin/sh\ntouch started\nwhile [ -f hold ]; do sleep 0.1; done\n",
    { mode: 0o755 },
  );
  expect(ws.cancelPush()).toBe(false);
  const started = Promise.withResolvers<void>();
  const watcher = watch(origin, (_, name) => name === "started" && started.resolve());
  const push = ws.push(head()).then(
    () => "pushed",
    (error: Error) => error.message,
  );
  await started.promise;
  watcher.close();
  expect(ws.cancelPush()).toBe(true);
  expect(await push).toBe("The push was stopped.");
  rmSync(join(origin, "hold"));
  expect(gitIn(origin, "for-each-ref")).toBe("");
  await ws.push(head());
  expect(gitIn(origin, "rev-parse", "main")).toBe(head());
});

test("the state of origin names its default branch and what the checkout adds to it", async () => {
  expect(await publishState(root)).toEqual({ origin: false, beyond: 0 });
  git("remote", "add", "origin", origin);
  expect(await publishState(root)).toEqual({ origin: true, beyond: 0 });
  await ws.push(head());
  git("switch", "-c", "feature");
  commit("feature", "Feature");
  expect(await publishState(root)).toEqual({ origin: true, main: "main", beyond: 1 });
});

test("the index state follows staged content and not the files on disk", async () => {
  const index = async () => (await checkout()).index;
  writeFileSync(join(root, "base"), "one\n");
  git("add", "base");
  const staged = await checkout();
  writeFileSync(join(root, "base"), "two\n");
  expect((await checkout()).revision).not.toBe(staged.revision);
  expect(await index()).toBe(staged.index);
  git("add", "base");
  expect(await index()).not.toBe(staged.index);
});

test("a branch that tracks another one is published under its own name", async () => {
  git("remote", "add", "origin", origin);
  await ws.push(head());
  const main = head();
  git("switch", "-c", "feature", "--track", "origin/main");
  commit("feature", "Feature");
  await ws.push(head());
  expect(gitIn(origin, "rev-parse", "main")).toBe(main);
  expect(gitIn(origin, "rev-parse", "feature")).toBe(head());
  expect((await checkout()).upstream).toBe("origin/feature");
});

test("work on main moves to a new branch and keeps uncommitted files", async () => {
  git("remote", "add", "origin", origin);
  await ws.push(head());
  const main = head();
  commit("feature", "Feature");
  writeFileSync(join(root, "loose"), "uncommitted");
  for (const name of ["", "-f", "a b", "a..b", "@{-1}"])
    await expect(ws.push(head(), name)).rejects.toThrow("valid branch name");
  await expect(ws.push(head(), "base/../main")).rejects.toThrow();
  expect((await ws.git()).branch).toBe("main");
  await ws.push(head(), "feature/x");
  expect((await ws.git()).branch).toBe("feature/x");
  expect((await checkout()).unstaged.map((file) => file.path)).toEqual(["loose"]);
  expect(gitIn(origin, "rev-parse", "main")).toBe(main);
  expect(gitIn(origin, "rev-parse", "feature/x")).toBe(head());
  git("switch", "main");
  await expect(ws.push(head(), "feature/x")).rejects.toThrow("already has a branch");
});

test("a push never overwrites commits of origin", async () => {
  git("remote", "add", "origin", origin);
  commit("theirs", "Theirs");
  await ws.push(head());
  const theirs = head();
  git("reset", "--hard", "HEAD~1");
  commit("ours", "Ours");
  await expect(ws.push(head())).rejects.toThrow("Pull them, then push again");
  expect(gitIn(origin, "rev-parse", "main")).toBe(theirs);
});

test("the changes of a branch come with the template and without what may be secret", async () => {
  git("remote", "add", "origin", origin);
  mkdirSync(join(root, ".github"));
  writeFileSync(join(root, ".github/PULL_REQUEST_TEMPLATE.md"), "## Why\n");
  commit("old", "Old");
  commit(".env", "Secrets");
  await ws.push(head());
  git("switch", "-c", "feature");
  git("mv", "old", "new");
  git("mv", ".env", "settings");
  commit("id_rsa", "Move things");
  writeFileSync(join(root, "loose"), "uncommitted\n");
  const changes = await ws.branchChanges("main", 10_000);
  expect(changes).toMatchObject({
    branch: "feature",
    commits: [{ subject: "Move things", body: "" }],
    files: ["R old -> new"],
    skipped: ["id_rsa", "settings"],
    template: "## Why\n",
  });
  expect(changes.patch).toContain("rename from old");
  expect(changes.patch).not.toMatch(/id_rsa|\.env|loose/);
  // Paths are relative to the repository, also when a folder inside it is open.
  rmSync(join(root, "loose"));
  mkdirSync(join(root, "docs"));
  commit("docs/a", "Document it");
  const inner = await new Workspace(join(root, "docs")).branchChanges("main", 10_000);
  expect(inner.files).toEqual(["A docs/a", "R old -> new"]);
  expect(inner.patch).toContain("+docs/a");
  expect(inner.template).toBe("## Why\n");
});

test("a comparison lists the commits the base lacks, oldest first", async () => {
  git("remote", "add", "origin", origin);
  await ws.push(head());
  await expect(ws.comparison("missing")).rejects.toThrow("Choose a branch of origin");
  git("switch", "-c", "feature");
  expect((await ws.comparison("main")).commits).toEqual([]);
  commit("one", "Add one", "Line A\n\nLine B");
  commit("two", "Add two");
  expect(await ws.remoteBranches()).toEqual(["main"]);
  expect(await ws.comparison("main")).toEqual({
    branch: "feature",
    head: head(),
    commits: [
      { subject: "Add one", body: "Line A\n\nLine B" },
      { subject: "Add two", body: "" },
    ],
    files: 2,
    additions: 2,
    deletions: 0,
  });
});
