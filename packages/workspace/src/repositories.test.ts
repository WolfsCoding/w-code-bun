import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findRepositories, projectFolders, repositories } from "./repositories";

let folder: string, root: string;
function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const config = ["user.name=Test", "user.email=test@example.invalid", "commit.gpgSign=false"];
  config.push("core.hooksPath=/dev/null", "protocol.file.allow=always");
  const p = Bun.spawnSync(["git", ...config.flatMap((item) => ["-c", item]), ...args], { cwd, env });
  if (p.exitCode) throw Error(p.stderr.toString());
}
function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
function repository(path: string) {
  mkdirSync(path, { recursive: true });
  git(path, "init", "-b", "main");
  write(join(path, "a.txt"), "one\n");
  git(path, "add", ".");
  git(path, "commit", "-m", "One");
}
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "wcb-repositories-")));
  root = join(folder, "shop");
  mkdirSync(root);
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

test("finds repositories one level down, and one more in plain folders", () => {
  for (const path of ["web", "api", "packages/core", "packages/deep/er", "node_modules/dep"])
    repository(join(root, path));
  repository(join(root, "web/inner"));
  write(join(root, "docs/readme.md"), "Docs\n");
  expect(findRepositories(root, [])).toEqual(["api", "packages/core", "web"]);
  expect(findRepositories(root, ["web", "packages"])).toEqual(["api"]);
});

test("names the folders of a project and suggests those of its workspace file", () => {
  for (const path of ["shop/api", "library", "tools"]) repository(join(folder, path));
  mkdirSync(join(folder, "notes"));
  const workspace = {
    folders: [
      { path: "." },
      { path: "api" },
      { path: "../library" },
      { path: "../tools", name: "Tools" },
    ],
  };
  write(join(root, "broken.code-workspace"), "{");
  write(join(root, "shop.code-workspace"), "// Shop\n" + JSON.stringify(workspace));
  const tracked = [
    join(folder, "library"),
    join(folder, "notes"),
    join(folder, "gone"),
    join(root, "api"),
  ];
  expect(projectFolders(root, tracked, [])).toEqual({
    folders: [
      { path: join(root, "api"), name: "api", state: "git", found: true },
      { path: join(folder, "library"), name: "library", state: "git" },
      { path: join(folder, "notes"), name: "notes", state: "plain" },
      { path: join(folder, "gone"), name: "gone", state: "missing" },
    ],
    suggested: [{ path: join(folder, "tools"), name: "Tools" }],
  });
});

test("never follows a link or junction out of the project", () => {
  repository(join(folder, "private"));
  repository(join(folder, "more/secret"));
  repository(join(root, "api"));
  symlinkSync(join(folder, "private"), join(root, "linked"), "junction");
  symlinkSync(join(folder, "more"), join(root, "group"), "junction");
  expect(findRepositories(root, [])).toEqual(["api"]);
});

test("leaves out linked worktrees and keeps submodules", () => {
  repository(join(folder, "library"));
  repository(root);
  git(root, "submodule", "add", join(folder, "library"), "library");
  git(root, "commit", "-m", "Add library");
  git(root, "worktree", "add", "-b", "other", join(root, "other"));
  expect(findRepositories(root, [])).toEqual(["library"]);
  const tree = join(folder, "tree");
  git(root, "worktree", "add", "-b", "tree", tree);
  git(tree, "submodule", "update", "--init");
  expect(findRepositories(tree, [])).toEqual(["library"]);
});

test("reads each repository's state, the project's own first", async () => {
  repository(root);
  repository(join(root, "api"));
  write(join(root, "api/b.txt"), "new\n");
  write(join(root, "api/a.txt"), "two\n");
  const [own, api, ...rest] = await repositories(root, []);
  expect(own).toMatchObject({ path: "", root, branch: "main" });
  expect(api).toEqual({ path: "api", root: join(root, "api"), branch: "main", changes: 2 });
  expect(rest).toEqual([]);
});

test("a plain project folder is no repository, and a broken one never stands for its parent", async () => {
  repository(join(root, "api"));
  expect((await repositories(root, [])).map((item) => item.path)).toEqual(["api"]);
  write(join(root, "api/broken/.git/HEAD"), "ref: refs/heads/main\n");
  const [api, broken] = await repositories(join(root, "api"), []);
  expect(api.branch).toBe("main");
  expect(broken).toMatchObject({
    path: "broken",
    branch: "",
    problem: "Git cannot use this repository.",
  });
});
