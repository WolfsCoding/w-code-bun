import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { replyFile } from "./replyFile";

const base = await realpath(await mkdtemp(join(tmpdir(), "wcb-reply-")));
const root = join(base, "project");
await mkdir(join(root, "src"), { recursive: true });
await mkdir(join(base, "notes"));
afterAll(() => rm(base, { recursive: true, force: true }));
await Bun.write(join(root, "src/a b.ts"), "");
await Bun.write(join(base, "notes/plan.md"), "");

test("tells a file in the project from one outside", () => {
  const known = { file: join(root, "src/a b.ts"), path: "src/a b.ts" };
  expect(replyFile(root, "src/a b.ts", false)).toEqual(known);
  expect(replyFile(root, pathToFileURL(known.file).href, false)).toEqual(known);
  const outside = { file: join(base, "notes/plan.md"), path: undefined };
  expect(replyFile(root, outside.file, true)).toEqual(outside);
  expect(replyFile(root, "../notes/plan.md", true)).toEqual(outside);
});

test("keeps a custom frontend in the project", () => {
  expect(() => replyFile(root, "../notes/plan.md", false)).toThrow("not in the project");
});

test("refuses folders, links and what is not there", async () => {
  await symlink(join(base, "notes"), join(base, "link"), "junction");
  for (const path of ["../notes", "../link", "../notes/none.md", "a\0b", "", 5])
    expect(() => replyFile(root, path, true)).toThrow();
});

test.if(process.platform === "win32")("never reaches for a server or a device", () => {
  for (const path of [
    "\\\\127.0.0.1\\share\\a.md",
    "//127.0.0.1/share/a.md",
    "\\\\?\\UNC\\127.0.0.1\\share\\a.md",
    "\\\\.\\pipe\\a",
    "file://127.0.0.1/share/a.md",
  ])
    expect(() => replyFile(root, path, true)).toThrow("Network paths are not opened.");
  expect(() => replyFile(root, join(base, "notes/plan.md:stream"), true)).toThrow();
});
