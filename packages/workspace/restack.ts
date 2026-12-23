import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "./git";

export type StackRebase = (stack: {
  base: string;
  /** From the bottom up, each with the commit that the user saw. */
  layers: { number: number; head: string; sha: string }[];
  /** The last commit of the merged pull request right below them. */
  merged?: string;
}) => Promise<void>;

const settings = {
  // A key can ask for a password, and nobody would see that here.
  "commit.gpgSign": "false",
  "core.hooksPath": "/dev/null",
  "core.autocrlf": "false",
  "core.longpaths": "true",
  // Large files stay the pointers they are in Git.
  "filter.lfs.process": "",
  "filter.lfs.smudge": "",
  "filter.lfs.clean": "",
  "filter.lfs.required": "false",
};

/**
 * Rebases the branches of a stack on origin, each onto the one below it. It works in a clone of its
 * own, so the checkout and its branches stay as they are. A branch that got other commits since
 * the user saw it is not overwritten. Adapted from T3 Code's githubStackRebase.ts.
 */
export async function restack(
  root: string,
  { base, layers, merged }: Parameters<StackRebase>[0],
): Promise<void> {
  const url = (await git(root, ["remote", "get-url", "--push", "origin"])).trim();
  const dir = await mkdtemp(join(tmpdir(), "wcb-restack-"));
  const run = (...args: string[]) => git(dir, args).then((out) => out.trim());
  let done = 0;
  try {
    await run("init", "--quiet");
    for (const [key, value] of Object.entries(settings)) await run("config", key, value);
    // The checkout can have an author of its own.
    for (const key of ["user.name", "user.email"]) {
      const value = (await git(root, ["config", "--get", key], undefined, true)).trim();
      if (value) await run("config", key, value);
    }
    await run("remote", "add", "origin", url);
    const tracked = (branch: string) => `+refs/heads/${branch}:refs/remotes/origin/${branch}`;
    await run(
      "fetch",
      "--quiet",
      "--no-tags",
      "origin",
      ...[base, ...layers.map((l) => l.head)].map(tracked),
    );
    let before = "refs/remotes/origin/" + base;
    let onto = before;
    for (const { number, head, sha } of layers) {
      if (!done)
        // A squash leaves the commits of the merged pull request out of the base.
        before =
          merged && (await run("merge-base", merged, sha).catch(() => "")) === merged
            ? merged
            : await run("merge-base", before, sha);
      await run("checkout", "--quiet", "--detach", sha);
      try {
        await run("rebase", "--quiet", "--onto", onto, before);
      } catch (error) {
        if (!(await run("ls-files", "--unmerged"))) throw error;
        throw Error(
          `#${number} conflicts with what is below it. Rebase its branch by hand and push it, then try again.`,
        );
      }
      const rebased = await run("rev-parse", "HEAD");
      const ref = "refs/heads/" + head;
      if (rebased !== sha)
        await run(
          "push",
          "--quiet",
          "--no-follow-tags",
          `--force-with-lease=${ref}:${sha}`,
          "origin",
          `${rebased}:${ref}`,
        );
      before = sha;
      onto = rebased;
      done++;
    }
  } catch (error) {
    // Git can repeat the remote's address, which may hold a password.
    const reason = (error as Error).message.replace(/\/\/[^/@\s]*@/g, "//");
    const kept = layers.slice(0, done).map((layer) => "#" + layer.number);
    throw Error(
      /stale info/.test(reason)
        ? `Someone pushed to ${layers[done].head} in the meantime. Refresh and try again.`
        : reason + (kept.length ? ` Already rebased: ${kept.join(", ")}.` : ""),
    );
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}
