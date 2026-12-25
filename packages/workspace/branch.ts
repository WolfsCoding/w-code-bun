import { readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

/**
 * The branch `root` has checked out, or nothing outside a repository and on a detached HEAD. It is
 * read from Git's files, since a Git process for every thread of a sidebar is too slow.
 */
export async function checkedOutBranch(root: string) {
  for (let folder = root; ; folder = dirname(folder)) {
    const path = join(folder, ".git");
    const entry = await stat(path).catch(() => undefined);
    if (!entry) {
      if (dirname(folder) === folder) return;
      continue;
    }
    // A worktree and a submodule have a file here that names their folder.
    const link = entry.isDirectory()
      ? path
      : /^gitdir: (.+?)\s*$/.exec(await readFile(path, "utf8").catch(() => ""))?.[1];
    if (!link) return;
    const head = await readFile(join(resolve(folder, link), "HEAD"), "utf8").catch(() => "");
    return /^ref: refs\/heads\/(.+?)\s*$/.exec(head)?.[1];
  }
}
