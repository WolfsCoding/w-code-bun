import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Thread } from "@w-code/contracts";
import { projectFolderName } from "@w-code/contracts/project";
import { ensureFolder } from "./newProject";

const ownName = /^\d{4}-\d\d-\d\d-[a-z0-9-]+$/;

/** The folders of the threads without a project, one each inside `scratch`. */
export const scratchFolders = (scratch: string) => ({
  /** Makes the folder of a thread, named after `title`. */
  create({ id, title }: Pick<Thread, "id" | "title">) {
    const day = new Date().toLocaleDateString("sv");
    const name = projectFolderName(title.slice(0, 200)).slice(0, 40).replace(/-+$/, "");
    const base = join(scratch, `${day}-${name}-${projectFolderName(id).slice(0, 8)}`);
    let folder = base;
    for (let n = 2; existsSync(folder); n++) folder = base + "-" + n;
    return ensureFolder(folder);
  },
  /** Whether `root` is such a folder. One that was deleted is not made again. */
  has: (root: string) =>
    dirname(root) === scratch &&
    ownName.test(basename(root)) &&
    !!statSync(root, { throwIfNoEntry: false })?.isDirectory(),
});
