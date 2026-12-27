import { test, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseHistory } from "./releaseHistory";

test("release history keeps distinct Git ranges newest first", () => {
  const cwd = mkdtempSync(join(tmpdir(), "wcode-history-"));
  function git(...args: string[]) {
    const run = Bun.spawnSync(
      [
        "git",
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd },
    );
    if (run.exitCode) throw Error(run.stderr.toString());
  }
  const commit = (subject: string) => git("commit", "--allow-empty", "-m", subject);
  try {
    git("init");
    commit("Pre-release work");
    commit("Baseline");
    const first = { version: "1.0.0", ...releaseHistory("1.0.0", undefined, cwd) };
    commit("One");
    commit("Two");
    const second = { version: "1.1.0", ...releaseHistory("1.1.0", first, cwd) };
    commit("Three");
    const third = releaseHistory("1.2.0", second, cwd);
    expect(third.changes.map((row) => [row.version, row.commits.map((c) => c.subject)])).toEqual([
      ["1.2.0", ["Three"]],
      ["1.1.0", ["Two", "One"]],
      ["1.0.0", ["Baseline"]],
    ]);
    expect(() => releaseHistory("1.1.0", second, cwd)).toThrow("newer");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
