import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync, renameSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { listFiles } from "./explorer";
import { Workspace } from ".";

let sandbox: string, root: string, ws: Workspace;
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "files-"));
  root = join(sandbox, "repo");
  mkdirSync(root);
  ws = new Workspace(root);
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

test("checkpoint reads check every leaf and check shared parents again for the next batch", async () => {
  await ws.save("src/a", "a", null);
  await ws.save("src/b", "b", null);
  const paths = ["src/a", "src/b", "src", "src/../b", "src/.git/config"];
  const statuses = async () => (await ws.readCheckpointBatch(paths)).map((r) => r.status);
  expect(await statuses()).toEqual(["fulfilled", "fulfilled", "rejected", "rejected", "rejected"]);
  const moved = join(sandbox, "moved");
  renameSync(join(root, "src"), moved);
  symlinkSync(moved, join(root, "src"), process.platform === "win32" ? "junction" : "dir");
  expect(await statuses()).toEqual(paths.map(() => "rejected"));
});

test("one ignore walk handles negations, nested rules and split records, then reloads rules", async () => {
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
  const rules = await ws.save(".gitignore", "*.log\n!keep.log\n\\!secret\n", null);
  await ws.save("!secret", "", null);
  await ws.save("src/.gitignore", "hide.ts\n", null);
  await ws.save("src/hide.ts", "", null);
  await ws.save("src/keep.log", "", null);
  await ws.save("src/other.log", "", null);
  const paths = (await ws.files()).paths;
  expect(paths.sort()).toEqual([".gitignore", "src/.gitignore", "src/keep.log"]);
  await ws.save(".gitignore", "", rules.version);
  expect((await ws.files()).paths).toContain("src/other.log");

  const many = Array.from({ length: 4500 }, (_, i) => {
    const name = `résumé with spaces ${i}.ts`;
    return { name, path: name, directory: false };
  });
  expect((await listFiles(root, async () => many)).paths).toEqual(many.map((file) => file.path));
});

test("file listing applies Git's ignore rules and uses forward slashes", async () => {
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
  await ws.save(".gitignore", "*.local.ts\ncache/\n", null);
  await ws.save("README.md", "", null);
  await ws.save("src/utils/strings.ts", "", null);
  await ws.save("src/config.local.ts", "", null);
  await ws.save("cache/a.txt", "", null);
  await ws.save("node_modules/pad/index.js", "", null);
  await ws.save("docs/[x]/notes.md", "", null);
  expect((await ws.files()).paths.sort()).toEqual([
    ".gitignore",
    "README.md",
    "docs/[x]/notes.md",
    "src/utils/strings.ts",
  ]);
});

test("file listing hides W Code's default excludes, not build folders the Explorer dims", async () => {
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
  await ws.save(".gitignore", "dist/\n", null);
  for (const folder of ["build", "coverage", "dist", "out", "target"])
    await ws.save("app/" + folder + "/kept.ts", "", null);
  for (const path of [
    "node_modules/a.js",
    "bower_components/a.js",
    ".svn/a",
    "Thumbs.db",
    "x.code-search",
  ])
    await ws.save("app/" + path, "", null);
  expect((await ws.files()).paths.sort()).toEqual([
    ".gitignore",
    "app/build/kept.ts",
    "app/coverage/kept.ts",
    "app/out/kept.ts",
    "app/target/kept.ts",
  ]);
  const dimmed = (await ws.explore("app")).filter((e) => e.ignored).map((e) => e.name);
  expect(dimmed).toEqual(["build", "coverage", "dist", "node_modules", "out", "target"]);
  expect((await ws.findPaths("kept")).entries).toBeEmpty();
});

test("file listing keeps every ignore rule when the project holds a submodule or nested repository", async () => {
  const run = (cwd: string, ...args: string[]) => {
    const config = ["user.name=Demo", "user.email=demo@example.invalid", "commit.gpgSign=false"];
    const all = [...config, "protocol.file.allow=always"].flatMap((c) => ["-c", c]);
    const result = Bun.spawnSync(["git", ...all, ...args], { cwd });
    if (result.exitCode) throw Error(result.stderr.toString());
  };
  const source = join(sandbox, "source");
  mkdirSync(source);
  const library = new Workspace(source);
  await library.save(".gitignore", "secret.txt\n", null);
  await library.save("kept.ts", "", null);
  run(source, "init", "-q");
  run(source, "add", ".");
  run(source, "commit", "-qm", "Initial");
  run(root, "init", "-q");
  run(root, "submodule", "add", "-q", source, "sub");
  await ws.save("forced.md", "", null);
  run(root, "add", "forced.md");
  await ws.save(".gitignore", "*.log\nforced.md\n", null);
  await ws.save("other/b.log", "", null);
  await ws.save("other/ok.ts", "", null);
  await ws.save("sub/secret.txt", "", null);
  await ws.save("sub/x.log", "", null);
  await ws.save("plain/.gitignore", "hidden.ts\n", null);
  await ws.save("plain/deep/hidden.ts", "", null);
  await ws.save("plain/deep/z.ts", "", null);
  run(join(root, "plain"), "init", "-q");
  expect((await ws.files()).paths.sort()).toEqual([
    ".gitignore",
    ".gitmodules",
    "other/ok.ts",
    "plain/.gitignore",
    "plain/deep/z.ts",
    "sub/.gitignore",
    "sub/kept.ts",
  ]);
});

test("file listing fails instead of showing ignored files when Git cannot check them", async () => {
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
  await ws.save("a.ts", "", null);
  writeFileSync(join(root, ".git/config"), "[broken");
  await expect(ws.files()).rejects.toThrow("bad config");
});

test("file listing stops at the cap and reports truncation", async () => {
  for (let i = 0; i < 4; i++) writeFileSync(join(root, "item" + i), "");
  const list = (path: string) => ws.list(path);
  expect(await listFiles(root, list, 4)).toEqual({
    paths: ["item0", "item1", "item2", "item3"],
    truncated: false,
  });
  const capped = await listFiles(root, list, 3);
  expect(capped.paths).toHaveLength(3);
  expect(capped.truncated).toBeTrue();
  expect((await ws.files()).truncated).toBeFalse();
});
