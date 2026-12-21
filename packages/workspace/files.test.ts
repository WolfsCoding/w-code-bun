import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { listFiles } from "./explorer";
import { Workspace } from "./index";

let sandbox: string, root: string, ws: Workspace;
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "files-"));
  root = join(sandbox, "repo");
  mkdirSync(root);
  ws = new Workspace(root);
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

test("file listing applies the Explorer ignore rules and uses forward slashes", async () => {
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
  await ws.save(".gitignore", "*.local.ts\ncache/\n", null);
  await ws.save("README.md", "", null);
  await ws.save("src/utils/strings.ts", "", null);
  await ws.save("src/config.local.ts", "", null);
  await ws.save("cache/a.txt", "", null);
  await ws.save("node_modules/pad/index.js", "", null);
  await ws.save("dist/out.js", "", null);
  await ws.save("docs/[x]/notes.md", "", null);
  expect((await ws.files()).paths.sort()).toEqual([
    ".gitignore",
    "README.md",
    "docs/[x]/notes.md",
    "src/utils/strings.ts",
  ]);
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
