import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fastForwardDefault } from "./worktrees";

test("automatic pull only fast-forwards a clean, idle, tracking default branch", async () => {
  const root = await mkdtemp(join(tmpdir(), "auto-pull-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/.test(key)));
  const git = (...args: string[]) => {
    const run = Bun.spawnSync(
      [
        "git",
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: root, env },
    );
    if (run.exitCode !== 0) throw Error(run.stderr.toString());
    return run.stdout.toString().trim();
  };
  const pull = () => fastForwardDefault(root, () => false);
  try {
    git("init", "-b", "main");
    git("remote", "add", "origin", "https://example.invalid/team/repo");
    git("commit", "--allow-empty", "-m", "Start");
    const head = git("rev-parse", "HEAD");
    git("switch", "-c", "feature");
    git("commit", "--allow-empty", "-m", "Update");
    const remote = git("rev-parse", "HEAD");
    git("update-ref", "refs/remotes/origin/main", remote);
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    git("switch", "-c", "other", head);
    git("branch", "--set-upstream-to", "origin/main");
    expect(await pull()).toBeFalse();
    git("switch", "main");
    expect(await pull()).toBeFalse();
    git("branch", "--set-upstream-to", "origin/main");
    await Bun.write(join(root, "local"), "untracked");
    expect(await pull()).toBeFalse();
    await rm(join(root, "local"));
    expect(await fastForwardDefault(root, () => true)).toBeFalse();
    expect(git("rev-parse", "HEAD")).toBe(head);
    expect(await pull()).toBeTrue();
    expect(git("rev-parse", "HEAD")).toBe(remote);
    expect(await pull()).toBeFalse();
    git("commit", "--allow-empty", "-m", "Local work");
    expect(await pull()).toBeFalse();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
