import { join } from "node:path";
import { fixture } from "./fixture";

export async function worktreeFixture() {
  const project = await fixture();
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  function git(...args: string[]) {
    const result = Bun.spawnSync(
      [
        "git",
        "-c",
        "user.name=Orbit",
        "-c",
        "user.email=orbit@example.invalid",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.autocrlf=false",
        ...args,
      ],
      { cwd: project.root, env },
    );
    if (result.exitCode) throw Error(result.stderr.toString());
    return result.stdout.toString().trim();
  }
  git("init", "-b", "main");
  await Bun.write(
    join(project.root, "README.md"),
    "# Orbit\n\nLocal project search and organization.\n",
  );
  git("add", ".");
  git("commit", "-m", "Orbit");
  git("branch", "release");
  git("commit", "--allow-empty", "-m", "Development");
  git("worktree", "add", "-b", "feature/activity-feed", "--", join(project.profile, "Activity feed"));
  git("worktree", "add", "-b", "fix/search-index", "--", join(project.profile, "Search index"));
  git("worktree", "lock", join(project.profile, "Search index"));
  return { ...project, git };
}
