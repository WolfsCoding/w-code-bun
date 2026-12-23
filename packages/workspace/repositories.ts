import { existsSync, lstatSync, readdirSync, readFileSync, type Dirent } from "node:fs";
import { join } from "node:path";
import type { Repository } from "../protocol/repository";
import { gitStatus } from "./git";
import { git, same } from "./worktrees";

const LIMIT = 100;

/** Whether `folder` is a repository of its own, not another repository's linked worktree. */
function isRepository(folder: string) {
  const path = join(folder, ".git");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat?.isDirectory()) return existsSync(join(path, "HEAD"));
  if (!stat?.isFile() || stat.size > 4096) return false;
  // A submodule's file leads to `.git/modules/<name>`.
  const link = /^gitdir: (.+?)[\\/]*\s*$/.exec(readFileSync(path, "utf8"))?.[1];
  return !!link && !/[\\/]worktrees[\\/][^\\/]+$/.test(link);
}

/**
 * The repositories inside a project's folder, by relative path: one level down, and one more in
 * folders that are not repositories themselves. Links are never followed.
 */
export function findRepositories(root: string, ignored: readonly string[]) {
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
      if (isRepository(full)) found.push(path);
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

/**
 * The repositories of a checkout with their state, its own folder first as "". Empty when there
 * are none inside it.
 */
export async function repositories(root: string, ignored: readonly string[]): Promise<Repository[]> {
  const found = findRepositories(root, ignored);
  if (!found.length) return [];
  const result: (Repository | undefined)[] = [];
  const queue = [...["", ...found].entries()];
  async function inspect() {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [index, path] = next;
      const folder = path ? join(root, path) : root;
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
