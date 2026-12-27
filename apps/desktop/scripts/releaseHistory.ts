import type { Release } from "@w-code/update/release";

// Carry forward only the signed history from the same GitHub release channel.
export function releaseHistory(
  version: string,
  previous?: Pick<Release, "version" | "revision" | "changes">,
  cwd = import.meta.dir,
) {
  function git(...args: string[]) {
    const run = Bun.spawnSync(["git", ...args], { cwd });
    if (run.exitCode !== 0) throw Error(run.stderr.toString() || "Could not read release history.");
    return run.stdout.toString().trimEnd();
  }
  if (previous && Bun.semver.order(version, previous.version) <= 0)
    throw Error("The new release must be newer than the published channel version.");
  const revision = git("rev-parse", "HEAD");
  const base = previous?.revision;
  if (base) {
    if (!/^[a-f0-9]{40,64}$/.test(base)) throw Error("Invalid previous revision.");
    git("merge-base", "--is-ancestor", base, revision);
  }
  // With no baseline, avoid publishing the entire private repository's commit history.
  const range = base ? [base + ".." + revision] : ["-1", revision];
  const log = git("log", "--format=%H%x09%s", ...range);
  const commits = log
    ? log.split("\n").map((line) => {
        const [hash, ...subject] = line.split("\t");
        return { hash, subject: subject.join(" ") };
      })
    : [];
  return {
    revision,
    changes: [{ version, releasedAt: new Date().toISOString(), commits }, ...(previous?.changes ?? [])],
  };
}
