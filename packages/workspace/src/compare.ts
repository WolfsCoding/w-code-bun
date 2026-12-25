import { existsSync } from "node:fs";
import { join } from "node:path";
import type { BranchComparison, Commit, GitEntry, GitRange } from "@w-code/contracts";
import { git } from "./git";

const names = (text: string) => text.split("\0").filter(Boolean);
const objectId = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
// Paths are relative to the open folder, which can be inside its repository.
const diffArgs = [
  "diff",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--relative",
  "--find-renames",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];

const resolve = async (root: string, ref: string) =>
  (
    await git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", ref + "^{commit}"]).catch(
      () => "",
    )
  ).trim();

const untracked = async (root: string, path = ".") =>
  names(await git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", path]));

async function changedFiles(root: string, { base, head }: GitRange): Promise<GitEntry[]> {
  const [listed, added] = await Promise.all([
    git(root, [...diffArgs, "--name-status", "-z", base, ...(head ? [head] : []), "--"]),
    head ? [] : untracked(root),
  ]);
  const files = new Map<string, GitEntry>();
  const fields = listed.split("\0");
  for (let i = 0; i + 1 < fields.length;) {
    const status = fields[i++][0];
    const from = status === "R" || status === "C" ? fields[i++] : undefined;
    const path = fields[i++];
    files.set(path, { path, status, from });
  }
  for (const path of added) files.set(path, { path, status: "?" });
  return [...files.values()]
    .map((file) => ({
      ...file,
      ...(!existsSync(join(root, file.path)) && { deleted: true }),
      ...(file.path.includes("\uFFFD") && { unavailable: "Unsupported filename" }),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** The branch a checkout most likely started from: the default of its remote, or a local main. */
export async function defaultBase(root: string) {
  const remote = await git(root, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]).catch(
    () => "",
  );
  for (const ref of [
    remote.trim(),
    "refs/remotes/origin/main",
    "refs/remotes/origin/master",
    "refs/heads/main",
    "refs/heads/master",
  ])
    if (ref && (await resolve(root, ref))) return ref;
}

/** Everything the checkout adds to a branch since they parted, uncommitted and new files included. */
export async function compareBranch(root: string, ref?: string | null): Promise<BranchComparison> {
  if (ref != null && !/^refs\/(heads|remotes|tags)\//.test(ref)) throw Error("Choose a branch.");
  const against = ref ?? (await defaultBase(root));
  if (!against) return { files: [] };
  const target = await resolve(root, against);
  if (!target) throw Error("This branch is gone. Choose another one.");
  if (!(await resolve(root, "HEAD"))) throw Error("No commits yet.");
  const base = (await git(root, ["merge-base", target, "HEAD"]).catch(() => "")).trim();
  if (!base) throw Error("This branch shares no history with the checkout.");
  return { ref: against, range: { base }, files: await changedFiles(root, { base }) };
}

/** The latest 100 commits of the checkout. */
export async function commits(root: string): Promise<Commit[]> {
  if (!(await resolve(root, "HEAD"))) return [];
  const log = await git(root, [
    "log",
    "-z",
    "-n",
    "100",
    "--no-show-signature",
    "--encoding=UTF-8",
    "--format=%H%x1f%h%x1f%an%x1f%ct%x1f%s",
    "HEAD",
    "--",
  ]);
  return names(log).map((entry) => {
    const [id, short, author, time, ...subject] = entry.split("\x1f");
    return { id, short, author, time: Number(time) * 1000, subject: subject.join(" ") };
  });
}

/** What a commit changed, a merge against its first parent. */
export async function commitFiles(root: string, id: string) {
  if (typeof id !== "string" || !objectId.test(id)) throw Error("Choose a commit.");
  const base =
    (await resolve(root, id + "^1")) ||
    // The first commit adds to nothing.
    (await git(root, ["hash-object", "-t", "tree", "--stdin"], "")).trim();
  const range = { base, head: id };
  return { range, files: await changedFiles(root, range) };
}

export async function rangeDiff(root: string, { base, head }: GitRange, path: string, from?: string) {
  if (!objectId.test(base) || (head !== undefined && !objectId.test(head)))
    throw Error("Invalid comparison");
  if (!head && (await untracked(root, path)).includes(path))
    return git(
      root,
      ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-index", "--", "/dev/null", path],
      undefined,
      true,
    );
  return git(root, [
    ...diffArgs,
    "--unified=3",
    base,
    ...(head ? [head] : []),
    "--",
    ...(from ? [from] : []),
    path,
  ]);
}
