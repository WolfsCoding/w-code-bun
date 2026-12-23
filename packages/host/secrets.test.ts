import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { secretFiles } from "./secrets";

let profile: string;
beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), "wcb-test-"));
});
afterEach(() => rmSync(profile, { recursive: true, force: true }));

test("a secret gets a file of its own, which a start after 24 hours deletes", () => {
  const dir = join(profile, "secrets");
  const first = secretFiles(dir);
  const old = first.save(" old value\n");
  const recent = first.save("new value");
  first.close();
  expect(old).not.toBe(recent);
  expect(dirname(old)).toBe(dir);
  expect(readFileSync(old, "utf8")).toBe("old value");
  if (process.platform !== "win32") expect(statSync(old).mode & 0o777).toBe(0o600);

  const other = join(dir, "notes.txt");
  writeFileSync(other, "not a secret file");
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
  utimesSync(old, hoursAgo(25), hoursAgo(25));
  utimesSync(other, hoursAgo(25), hoursAgo(25));
  utimesSync(recent, hoursAgo(23), hoursAgo(23));
  const next = secretFiles(dir);
  next.close();
  expect([old, recent, other].map((path) => existsSync(path))).toEqual([false, true, true]);
  expect(next.values()).toEqual(["new value"]);
});

test("an empty or huge value is refused and leaves nothing behind", () => {
  const dir = join(profile, "secrets");
  const files = secretFiles(dir);
  for (const value of ["", "  \n", undefined, 1, "x".repeat(65537)])
    expect(() => files.save(value)).toThrow("Enter a secret of up to 64 KB.");
  files.close();
  expect(existsSync(dir)).toBeFalse();
});
