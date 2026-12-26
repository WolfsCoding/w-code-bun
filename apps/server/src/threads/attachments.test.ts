import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileName } from "@w-code/contracts/attachments";
import { attachmentFiles } from "./attachments";

let profile: string;
let saved: string[];
let files: ReturnType<typeof attachmentFiles>;
beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), "wcb-test-"));
  saved = [];
  files = attachmentFiles(join(profile, "attachments"), () => saved);
});
afterEach(() => {
  files.close();
  rmSync(profile, { recursive: true, force: true });
});
const bytes = (text: string) => new TextEncoder().encode(text).buffer as ArrayBuffer;
const write = (upload: string, name: string, offset: number, text: string) =>
  files.write(new URLSearchParams({ upload, name, offset: String(offset) }), bytes(text));

test("a file arrives in parts, and a part that does not follow the last one is refused", async () => {
  const upload = crypto.randomUUID();
  const path = await write(upload, "report.pdf", 0, "first ");
  expect(await write(upload, "report.pdf", 6, "second")).toBe(path);
  expect(readFileSync(path, "utf8")).toBe("first second");
  await expect(write(upload, "report.pdf", 6, "again")).rejects.toThrow("interrupted");
  await expect(write(upload, "report.pdf", 0, "over")).rejects.toThrow();
  expect(readFileSync(path, "utf8")).toBe("first second");
  await expect(write("../" + upload, "a.txt", 0, "x")).rejects.toThrow("Invalid attachment");
});

test("only one concurrent retry can append at a given offset", async () => {
  const upload = crypto.randomUUID();
  const path = await write(upload, "part", 0, "A");
  const results = await Promise.allSettled([
    write(upload, "part", 1, "B"),
    write(upload, "part", 1, "B"),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(String(results.find((result) => result.status === "rejected")?.reason)).toContain(
    "interrupted",
  );
  await write(upload, "part", 2, "C");
  expect(readFileSync(path, "utf8")).toBe("ABC");
});

test("a copy lies in the profile whatever its name says", async () => {
  const path = await write(crypto.randomUUID(), "../../start: me?.txt", 0, "x");
  expect(basename(path)).toBe("start_ me_.txt");
  expect(dirname(dirname(path))).toBe(join(profile, "attachments"));
  expect(["", "..", "CON.txt", "nul", ".env", "a. "].map(fileName)).toEqual([
    "_",
    "_",
    "_CON.txt",
    "_nul",
    "_.env",
    "a",
  ]);
  expect(fileName("x".repeat(300) + ".tar")).toBe("x".repeat(80) + ".tar");
});

test("old copies that nothing saved names are deleted", async () => {
  const kept = await write(crypto.randomUUID(), "kept.bin", 0, "x");
  const unused = await write(crypto.randomUUID(), "unused.bin", 0, "x");
  const other = join(profile, "attachments", "readme.txt");
  writeFileSync(other, "Not a copy");
  saved = [JSON.stringify({ draft: "", attachments: [{ name: "kept.bin", file: kept }] })];
  files.sweep();
  expect(existsSync(unused)).toBeTrue();
  files.sweep(Date.now() + 25 * 60 * 60 * 1000);
  expect([kept, unused, other].map((path) => existsSync(path))).toEqual([true, false, true]);
});

test("only a copy can be opened, and a deleted one says so", async () => {
  const upload = crypto.randomUUID();
  const path = await write(upload, "a.txt", 0, "x");
  expect(files.find(path)).toBe(path);
  const outside = join(profile, "secret.txt");
  writeFileSync(outside, "secret");
  const linked = join(profile, "attachments", crypto.randomUUID());
  mkdirSync(join(profile, "elsewhere"));
  writeFileSync(join(profile, "elsewhere", "secret.txt"), "secret");
  symlinkSync(join(profile, "elsewhere"), linked, "junction");
  for (const other of [
    outside,
    join(dirname(path), "..", "..", "secret.txt"),
    join(linked, "secret.txt"),
    dirname(path),
    undefined,
  ])
    expect(() => files.find(other)).toThrow("Invalid attachment");
  rmSync(path);
  expect(() => files.find(path)).toThrow("This file is gone");
});

test("a turn takes no image from elsewhere on the computer", async () => {
  const copy = await write(crypto.randomUUID(), "a.png", 0, "x");
  files.check(["data:image/png;base64,SGk=", copy]);
  files.check(undefined);
  for (const path of [
    join(profile, "a.png"),
    join(profile, "attachments", "..", "a.png"),
    join(profile, "attachments-2", "a.png"),
  ])
    expect(() => files.check([path])).toThrow("Invalid image");
});
