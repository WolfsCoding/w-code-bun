import { existsSync, lstatSync, readdirSync, readFileSync, statSync, type Dirent } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { ProjectFolder, ProjectFolders } from "@w-code/contracts/project";
import type { Repository } from "@w-code/contracts/repository";
import { gitStatus } from "./git";
import { git, same } from "./worktrees";

const LIMIT = 100;

/** Whether `folder` is a repository of its own. A linked worktree of another one counts if asked. */
function isRepository(folder: string, linked: boolean) {
  const path = join(folder, ".git");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isDirectory()) return existsSync(join(path, "HEAD"));
  if (!stat?.isFile() || stat.size > 4096) return false;
  // A submodule's file leads to `.git/modules/<name>`.
  const link = /^gitdir: (.+?)[\\/]*\s*$/.exec(readFileSync(path, "utf8"))?.[1];
  return !!link && (linked || !/[\\/]worktrees[\\/][^\\/]+$/.test(link));
}

/**
 * The repositories inside a project's folder, by relative path: one level down, and one more in
 * folders that are not repositories themselves. Links are never followed. In a worktree, `linked`
 * finds the worktrees of other repositories that were added to it.
 */
export function findRepositories(root: string, ignored: readonly string[], linked = false) {
  const found: string[] = [];
  function look(folder: string, deeper: boolean) {
    let entries: Dirent[];
    try {
      entries = readdirSync(join(root, folder), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name === ".git" || entry.name === "node_modules") continue;
      const path = folder ? folder + "/" + entry.name : entry.name;
      const full = join(root, path);
      if (found.length >= LIMIT || ignored.some((other) => same(join(root, other), full))) continue;
      if (isRepository(full, linked)) found.push(path);
      else if (deeper) look(path, false);
    }
  }
  look("", true);
  return found;
}

/** Git walks up past a broken `.git` and would answer, and stage, for the repository around it. */
export async function requireRepository(folder: string) {
  const top = await git(folder, "rev-parse", "--show-toplevel");
  if (!same(top.replace(/\r?\n$/, ""), folder)) throw Error("Git cannot use this repository.");
}

const isFolder = (path: string) => !!statSync(path, { throwIfNoEntry: false })?.isDirectory();

/** The folders that the first readable `.code-workspace` file in `root` lists. */
function workspaceFolders(root: string) {
  let files: string[] = [];
  try {
    files = readdirSync(root).filter((name) => name.endsWith(".code-workspace"));
  } catch {
    // The folder is missing.
  }
  for (const file of files.sort()) {
    try {
      const path = join(root, file);
      if (!lstatSync(path).isFile()) continue;
      const { folders } = Bun.JSONC.parse(readFileSync(path, "utf8")) as { folders: unknown[] };
      return folders.flatMap((item) => {
        const { path, name } = (item ?? {}) as Record<string, unknown>;
        if (typeof path !== "string" || !path) return [];
        const full = resolve(root, path);
        return [{ path: full, name: (typeof name === "string" && name.trim()) || basename(full) }];
      });
    } catch {
      // A broken file does not hide a good one after it.
    }
  }
  return [];
}

/** What belongs to a project: the repositories in its folder, then the folders the user added. */
export function projectFolders(
  root: string,
  tracked: readonly string[],
  ignored: readonly string[],
): ProjectFolders {
  const found = findRepositories(root, ignored).map((path) => join(root, path));
  const added = tracked.filter((path) => !found.some((other) => same(other, path)));
  const folders: ProjectFolder[] = [
    ...found.map((path) => ({ path, name: basename(path), state: "git", found: true }) as const),
    ...added.map((path) => ({
      path,
      name: basename(path) || path,
      state: !isFolder(path)
        ? ("missing" as const)
        : isRepository(path, true)
          ? ("git" as const)
          : ("plain" as const),
    })),
  ];
  const suggested = workspaceFolders(root).filter(
    ({ path }) =>
      !same(path, root) && isFolder(path) && !folders.some((folder) => same(folder.path, path)),
  );
  return { folders, suggested };
}

/**
 * The repositories of a checkout with their state, its own folder first as "". The ones in
 * `tracked` folders come last, by their full paths. Empty when there are none besides its own.
 */
export async function repositories(
  root: string,
  ignored: readonly string[],
  linked = false,
  tracked: readonly string[] = [],
): Promise<Repository[]> {
  const found = findRepositories(root, ignored, linked);
  const outside = tracked.filter(
    (path) => isRepository(path, true) && !found.some((other) => same(join(root, other), path)),
  );
  if (!found.length && !outside.length) return [];
  const result: (Repository | undefined)[] = [];
  const queue = [...["", ...found, ...outside].entries()];
  async function inspect() {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [index, path] = next;
      const folder = path ? resolve(root, path) : root;
      try {
        if (path) await requireRepository(folder);
        const { branch, changes, checkout } = await gitStatus(folder, (file) => join(folder, file));
        if (checkout) result[index] = { path, root: folder, branch, changes: changes.length };
      } catch (error) {
        if (path)
          result[index] = {
            path,
            root: folder,
            branch: "",
            changes: 0,
            problem: (error as Error).message,
          };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, inspect));
  return result.filter((item) => item !== undefined);
}
