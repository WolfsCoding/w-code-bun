import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
type Git = (root: string, ...args: string[]) => Promise<string>;

/** One head per repository. Never copy a user's working directory, index or ignored files. */
export async function cloneCheckout(cache: string, repo: string, folder: string, git: Git) {
  const head = (await git(folder, "rev-parse", "--verify", "HEAD")).trim();
  if (!/^[\da-f]{40,64}$/.test(head)) throw Error("Unknown commit");
  const key = createHash("sha256").update(repo).digest("hex");
  await mkdir(cache, { recursive: true, mode: 0o700 });
  if (!(await lstat(cache)).isDirectory()) throw Error("Invalid checkout cache");
  const home = join(cache, key);
  await mkdir(home, { recursive: true, mode: 0o700 });
  if (!(await lstat(home)).isDirectory()) throw Error("Invalid checkout cache");
  const source = join(home, head);
  await git(folder, "read-tree", head);
  if (!(await lstat(source).catch(() => undefined))) {
    const temp = await mkdtemp(join(home, "build-"));
    try {
      await git(folder, "checkout-index", "--all", "--prefix=" + temp + "/");
      await rename(temp, source);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
    for (const old of await readdir(home)) {
      if (old !== head && /^[\da-f]{40,64}$/.test(old))
        await rm(join(home, old), { recursive: true, force: true });
    }
  }
  if (
    !(await lstat(source)).isDirectory() ||
    (await readdir(source)).some((name) => name.toLowerCase() === ".git")
  )
    throw Error("Invalid checkout cache");
  // macOS cp -c requests clonefile. -P preserves symbolic links without following them.
  await execute("/bin/cp", ["-cRp", source + "/.", folder], { timeout: 120000 });
  if ((await git(folder, "status", "--porcelain", "--untracked-files=all", "--ignored")).trim())
    throw Error("Cached checkout differs from HEAD");
}
