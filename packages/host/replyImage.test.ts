import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { replyImage } from "./replyImage";

const base = await realpath(await mkdtemp(join(tmpdir(), "wcb-image-")));
const root = join(base, "project");
await mkdir(join(root, "shots"), { recursive: true });
afterAll(() => rm(base, { recursive: true, force: true }));
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
await Bun.write(join(root, "shots/a b.png"), png);
await Bun.write(join(base, "outside.png"), png);
await Bun.write(
  join(root, "logo.svg"),
  '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>',
);
await Bun.write(join(root, ".env.png"), "SECRET=1");

test("reads an image in the project, next to it and by file URL", async () => {
  const url = "data:image/png;base64," + png.toString("base64");
  expect(await replyImage(root, "shots/a b.png", false)).toBe(url);
  expect(await replyImage(root, join(base, "outside.png"), true)).toBe(url);
  expect(await replyImage(root, pathToFileURL(join(root, "shots/a b.png")).href, true)).toBe(url);
  expect(await replyImage(root, "logo.svg", true)).toStartWith("data:image/svg+xml;base64,");
});

test("goes by what a file holds, not by its name", () => {
  expect(replyImage(root, ".env.png", true)).rejects.toThrow("not an image");
});

test("keeps a custom frontend in the project, links followed", async () => {
  expect(replyImage(root, "../outside.png", false)).rejects.toThrow("not in the project");
  expect(replyImage(root, join(base, "outside.png"), false)).rejects.toThrow("not in the project");
  await symlink(base, join(root, "link"), "junction");
  expect(replyImage(root, "link/outside.png", false)).rejects.toThrow("not in the project");
});

test.if(process.platform === "win32")("never reaches for a server", () => {
  for (const path of [
    "\\\\127.0.0.1\\share\\a.png",
    "//127.0.0.1/share/a.png",
    "/\\127.0.0.1\\share\\a.png",
    "\\\\?\\UNC\\127.0.0.1\\share\\a.png",
    "file://127.0.0.1/share/a.png",
  ])
    expect(replyImage(root, path, true)).rejects.toThrow("Network paths are not opened.");
});

test("refuses a large file", async () => {
  await Bun.write(join(root, "large.png"), Buffer.concat([png, Buffer.alloc(10 * 1024 * 1024)]));
  expect(replyImage(root, "large.png", true)).rejects.toThrow("larger than 10 MB");
});
