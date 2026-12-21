import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { githubRepository, github } from "./index";

test("extracts only github.com owner/repo from common Git origins", () => {
  for (const prefix of [
    "https://github.com/",
    "https://user:password@github.com/",
    "git@github.com:",
    "ssh://git@github.com:22/",
  ])
    expect(githubRepository(prefix + "org/my.repo.git")).toBe("org/my.repo");
  for (const remote of [
    "https://github.com.evil/a/b",
    "https://github.com/a/../",
    "git@elsewhere:a/b",
    "https://github.com/a/b/issues",
    "https://github.com/org/.git",
  ])
    expect(githubRepository(remote)).toBeNull();
});
test("rejects unsafe paths, mutations and missing origins before any network call", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "wcb-origin-"));
  try {
    Bun.spawnSync(["git", "init", "-q"], { cwd });
    await expect(github(cwd)).rejects.toThrow("No Git origin");
    Bun.spawnSync(["git", "remote", "add", "origin", "git@github.com:example/demo.git"], { cwd });
    const client = await github(cwd);
    expect(client.repository).toBe("example/demo");
    for (const path of ["../user", "/user", "issues?bad", "a/%2e%2e", "a\\b"])
      expect(() => client.get(path)).toThrow("Invalid GitHub");
    await expect(client.query("query A {viewer {login}} mutation B {}", {})).rejects.toThrow(
      "read-only",
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
