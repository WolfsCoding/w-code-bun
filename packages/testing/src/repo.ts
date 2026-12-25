import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../../..");
/** A file or folder of this repository, whatever folder the script was started in. */
export const repoPath = (path: string) => resolve(root, path);
