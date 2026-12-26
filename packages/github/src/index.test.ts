import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { githubRepository, github, refusal } from ".";

test("a refused write shows GitHub's own reason, and a failed connection or sign-in ours", () => {
  const reason = (answer: unknown, problem = "gh: Validation Failed (HTTP 422)") =>
    refusal(typeof answer === "string" ? answer : JSON.stringify(answer), problem).message;
  expect(reason({ data: null, errors: [{ message: "Pull request is in clean status" }] })).toBe(
    "Pull request is in clean status",
  );
  const twice = { message: "A pull request already exists for kim:search." };
  expect(reason({ message: "Validation Failed", errors: [twice, twice] })).toBe(twice.message);
  expect(
    reason({ message: "Unprocessable Entity", errors: ["Can not approve your own pull request"] }),
  ).toBe("Can not approve your own pull request");
  expect(reason("", "gh: Pull Request is not mergeable (HTTP 405)")).toBe(
    "Pull Request is not mergeable",
  );
  expect(reason({ message: "Validation Failed" })).toContain("GitHub rejected the request");
  expect(reason({ message: "Bad credentials" }, "gh: Bad credentials (HTTP 401)")).toContain(
    "gh auth login",
  );
  expect(reason("", "error connecting to api.github.com")).toContain("Check your connection");
});

test("extracts only github.com owner/repo from common Git origins", () => {
  for (const prefix of [
    "https://github.com/",
    "https://user:password@github.com/",
    "git@github.com:",
    "ssh://git@github.com:22/",
    "ssh://git@ssh.github.com:443/",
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
    await expect(client.mutate("query A {viewer {login}}", {})).rejects.toThrow("Only GitHub mutations");
    for (const part of ["", ".", ".."])
      await expect(client.write("DELETE", ["issues", 1, "labels", part], {})).rejects.toThrow(
        "Invalid GitHub",
      );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
