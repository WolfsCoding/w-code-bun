// Adapted from T3 Code's WorkspaceEntries.browse, ManagedProjectFolders and
// SourceControlRepositoryService.
import { existsSync, mkdirSync, statSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { FolderListing } from "@w-code/contracts";
import { projectFolderName } from "@w-code/contracts/project";
import { git } from "@w-code/workspace/git";

/** An absolute path, or one below the home folder that starts with `~/`. */
export function fullPath(path: unknown) {
  if (typeof path !== "string") throw Error("Enter the full path of a folder.");
  const full = path.trim().replace(/^~(?=$|[\\/])/, () => homedir());
  if (!isAbsolute(full)) throw Error("Enter the full path of a folder.");
  return resolve(full);
}

function isFolder(path: string) {
  try {
    return statSync(path).isDirectory();
  } catch {
    // The link is broken or leads somewhere this user cannot read.
    return false;
  }
}

/** The folders in `path`, or null when it is not a folder. */
export async function browseFolders(path: unknown): Promise<FolderListing | null> {
  const parent = fullPath(path);
  let entries;
  try {
    entries = await readdir(parent, { withFileTypes: true });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // A folder that cannot be listed can still hold one that can be opened.
    return code === "EACCES" || code === "EPERM" ? { parent, folders: [] } : null;
  }
  const folders = entries.filter(
    (entry) => entry.isDirectory() || (entry.isSymbolicLink() && isFolder(join(parent, entry.name))),
  );
  const { compare } = new Intl.Collator(undefined, { numeric: true });
  return { parent, folders: folders.map((entry) => entry.name).sort(compare) };
}

/** The full path of a folder to add. It is created when it does not exist yet. */
export function ensureFolder(path: unknown) {
  const folder = fullPath(path);
  // A recursive mkdir on a Windows drive fails with EPERM although the drive exists.
  if (!existsSync(folder)) mkdirSync(folder, { recursive: true });
  return folder;
}

const backgrounds = [
  "#dc2626",
  "#d97706",
  "#16a34a",
  "#0d9488",
  "#0284c7",
  "#4f46e5",
  "#9333ea",
  "#db2777",
];
const escapeXml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function iconSvg(name: string) {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const initials =
    words
      .slice(0, 2)
      .map((word) => Array.from(word)[0])
      .join("")
      .toUpperCase() || Array.from(name)[0];
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="14" fill="${backgrounds[hash % backgrounds.length]}"/>
  <text x="32" y="32" dy="0.35em" text-anchor="middle" font-family="ui-sans-serif, system-ui, sans-serif" font-size="${initials.length > 1 ? 26 : 32}" font-weight="600" fill="#ffffff">${escapeXml(initials)}</text>
</svg>
`;
}

// A plain mkdir claims the name, so an existing folder is never written to.
async function claimFolder(parent: string, name: string) {
  await mkdir(parent, { recursive: true });
  for (let attempt = 1; attempt <= 100; attempt++) {
    const folder = join(parent, attempt === 1 ? name : name + "-" + attempt);
    try {
      await mkdir(folder);
      return folder;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw Error(`Every folder name for "${name}" is taken.`);
}

/** Starts a Git repository in `root`, on the branch the user's Git prefers. Commits nothing. */
export async function initRepository(root: string) {
  const branch = (await git(root, ["config", "--get", "init.defaultBranch"]).catch(() => "")).trim();
  await git(root, ["init", "--quiet", "--initial-branch=" + (branch || "main")]);
}

/** Starts a Git repository in a new folder under `parent`, with a README, an icon and a first commit. */
export async function createRepository(parent: string, name: string) {
  const root = await claimFolder(parent, projectFolderName(name));
  try {
    await initRepository(root);
    await Bun.write(
      join(root, "README.md"),
      `<img src="assets/icon.svg" width="64" height="64" alt="">\n\n# ${name}\n`,
    );
    await Bun.write(join(root, "assets/icon.svg"), iconSvg(name));
    // Force the names so a global ignore file cannot drop them.
    await git(root, ["add", "--force", "--", "README.md", "assets/icon.svg"]);
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  try {
    await git(root, ["commit", "--quiet", "--message", "Initial commit"]);
  } catch (error) {
    const reason = (error as Error).message;
    return {
      root,
      commitError: /identity unknown|tell me who you are|no (name|email) was given/i.test(reason)
        ? "Git has no name or email on this computer. Set user.name and user.email, then commit."
        : (reason.split("\n").findLast((line) => line.trim()) ?? reason),
    };
  }
  return { root };
}

/** Clones `url` into a new or empty folder and returns its path. */
export async function cloneRepository(url: unknown, destination: unknown) {
  if (typeof url !== "string" || !url.trim()) throw Error("Enter a repository path or clone URL.");
  const folder = fullPath(destination);
  if (existsSync(folder)) {
    const entries = await readdir(folder).catch(() => {
      throw Error("Destination path already exists and is not a directory.");
    });
    if (entries.length) throw Error("Destination path already exists and is not empty.");
  }
  const parent = dirname(folder);
  if (!existsSync(parent)) await mkdir(parent, { recursive: true });
  try {
    await git(parent, ["clone", "--quiet", "--", url.trim(), basename(folder)]);
  } catch (error) {
    // Git can repeat the address, which may hold a password.
    const reason = (error as Error).message.replace(/\/\/[^/@\s]*@/g, "//");
    throw Error("Clone failed. " + reason);
  }
  return folder;
}
