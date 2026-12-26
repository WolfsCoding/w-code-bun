import { chmod, lstat, readdir, realpath, rmdir, unlink } from "node:fs/promises";
import { join, relative } from "node:path";

/** `shared` when the file has another name elsewhere, so deleting this one frees nothing. */
export type TreeFile = { path: string; bytes: number; modified: number; shared: boolean };
export type Tree = {
  files: TreeFile[];
  /** Folders below the root that hold a `.git`. */
  repositories: string[];
  /** Changes with every name, size and time in the tree. */
  digest: string;
};

/**
 * Lists everything under `root` without following a link. A folder that leads somewhere else
 * without being a plain link, such as a mounted volume, stops it.
 */
export async function readTree(root: string): Promise<Tree> {
  const tree: Tree = { files: [], repositories: [], digest: "" };
  const lines: string[] = [];
  await each([""], async (folder) => {
    const names = await readdir(join(root, folder));
    if (folder && names.some((name) => name.toLowerCase() === ".git")) tree.repositories.push(folder);
    const folders: string[] = [];
    for (const name of names) {
      const path = folder ? folder + "/" + name : name;
      const full = join(root, path);
      const stat = await lstat(full, { bigint: true });
      if (stat.isDirectory()) {
        await insist(full);
        folders.push(path);
      } else {
        const [bytes, modified] = [Number(stat.size), Number(stat.mtimeMs)];
        tree.files.push({ path, bytes, modified, shared: stat.nlink > 1n });
        lines.push([path, stat.size, stat.mtimeNs, stat.isSymbolicLink()].join("\0"));
      }
    }
    // An empty folder can matter to whoever made it, so its name counts too.
    lines.push(folder + "/");
    return folders;
  });
  tree.digest = new Bun.CryptoHasher("sha256").update(lines.sort().join("\n")).digest("hex");
  return tree;
}

/** Deletes `root`. Links and junctions are unlinked, and what they point at is never touched. */
export async function deleteTree(root: string) {
  const emptied = [root];
  await insist(root);
  await each([root], async (folder) => {
    const folders: string[] = [];
    for (const name of await readdir(folder)) {
      const path = join(folder, name);
      const stat = await lstat(path);
      if (stat.isDirectory()) {
        await insist(path);
        folders.push(path);
        emptied.push(path);
      } else
        await unlink(path).catch(async (error) => {
          // Windows keeps read-only files, such as the objects of a repository.
          if (stat.isSymbolicLink()) throw error;
          await chmod(path, 0o666);
          await unlink(path);
        });
    }
    return folders;
  });
  // The deepest folder is the longest path of its branch.
  for (const folder of emptied.sort((a, b) => b.length - a.length)) await rmdir(folder);
}

/** Node reports a junction as a link, but a mounted volume as a plain folder. */
async function insist(folder: string) {
  if (relative(await realpath(folder), folder) !== "")
    throw Error(`${folder} leads somewhere else. Nothing was deleted from there.`);
}

/** Runs `visit` on every item and on the items it returns, a few at a time. */
async function each(items: string[], visit: (item: string) => Promise<string[]>) {
  const queue = [...items];
  let running = 0;
  await new Promise<void>((resolve, reject) => {
    let failed = false;
    function next() {
      if (failed) return;
      if (!queue.length && !running) return resolve();
      while (running < 16 && queue.length) {
        running++;
        visit(queue.pop()!).then(
          (found) => {
            queue.push(...found);
            running--;
            next();
          },
          (error) => {
            failed = true;
            reject(error);
          },
        );
      }
    }
    next();
  });
}
