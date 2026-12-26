import { Effect, Layer } from "effect";
import { ForgeCommand } from "@w-code/forges/command";
import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { githubRepository, github, refusal, findRepositoryEffect, publishRepositoryEffect } from ".";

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

test("a failed publish checks the origin without repeating a partial write", async () => {
  const calls: string[] = [];
  const cli = Layer.succeed(ForgeCommand, {
    which: (name) => name,
    run: ({ executable, args }) => {
      calls.push([executable, ...args].join(" "));
      return Effect.succeed(
        executable === "git"
          ? { out: "git@github.com:example/demo.git", code: 0, error: "", signal: null }
          : { out: "", code: 1, error: "push failed", signal: null },
      );
    },
  });
  await expect(
    Effect.runPromise(publishRepositoryEffect(".", "example/demo").pipe(Effect.provide(cli))),
  ).rejects.toMatchObject({
    _tag: "GitHubError",
    message: "Created example/demo and added it as origin, but the push did not finish. Push again.",
  });
  expect(calls).toEqual([
    "gh repo create github.com/example/demo --private --source=. --remote=origin --push",
    "git remote get-url origin",
  ]);
});

test("repository lookup tolerates an unavailable protocol preference", async () => {
  const cli = Layer.succeed(ForgeCommand, {
    which: (name) => name,
    run: ({ args }) =>
      Effect.succeed({
        out: JSON.stringify({
          full_name: "example/demo",
          html_url: "page",
          clone_url: "https",
          ssh_url: "ssh",
        }),
        code: args[0] === "api" ? 0 : 1,
        error: "",
        signal: null,
      }),
  });
  expect(
    await Effect.runPromise(findRepositoryEffect("example/demo").pipe(Effect.provide(cli))),
  ).toEqual({ name: "example/demo", url: "page", clone: "https" });
});
