// Adapted from T3 Code's WorkspaceEntries.browse, ManagedProjectFolders and
// SourceControlRepositoryService.
import { existsSync, mkdirSync, statSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, rmdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { FolderListing } from "@w-code/contracts";
import { projectFolderName } from "@w-code/contracts/project";
import { attempt, io, refused, workspaceMethod } from "@w-code/workspace/effects";
import * as Git from "@w-code/workspace/git";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";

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
export const browseFoldersEffect = Effect.fn("ProjectFolders.browse")(function* (path: unknown) {
  const parent = yield* attempt("project.path", () => fullPath(path));
  const entries = yield* Effect.result(
    io("project.list", () => readdir(parent, { withFileTypes: true })),
  );
  if (Result.isFailure(entries)) {
    const { code } = entries.failure.cause as NodeJS.ErrnoException;
    // A folder that cannot be listed can still hold one that can be opened.
    return code === "EACCES" || code === "EPERM" ? { parent, folders: [] } : null;
  }
  const folders = entries.success.filter(
    (entry) => entry.isDirectory() || (entry.isSymbolicLink() && isFolder(join(parent, entry.name))),
  );
  const { compare } = new Intl.Collator(undefined, { numeric: true });
  return { parent, folders: folders.map((entry) => entry.name).sort(compare) };
});
export const browseFolders: (path: unknown) => Promise<FolderListing | null> =
  workspaceMethod(browseFoldersEffect);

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
const claimFolder = Effect.fn("ProjectFolders.claim")(function* (parent: string, name: string) {
  yield* io("project.parent", () => mkdir(parent, { recursive: true }));
  for (let n = 1; n <= 100; n++) {
    const folder = join(parent, n === 1 ? name : name + "-" + n);
    const result = yield* Effect.result(io("project.claim", () => mkdir(folder)));
    if (Result.isSuccess(result)) return folder;
    if ((result.failure.cause as NodeJS.ErrnoException).code !== "EEXIST") return yield* result.failure;
  }
  return yield* refused("project.claim", `Every folder name for "${name}" is taken.`);
});

/** Starts a Git repository in `root`, on the branch the user's Git prefers. Commits nothing. */
export const initRepositoryEffect = Effect.fn("ProjectFolders.init")(function* (root: string) {
  const git = yield* Git.Git;
  const branch = yield* git
    .run(root, ["config", "--get", "init.defaultBranch"])
    .pipe(Effect.orElseSucceed(() => ""));
  yield* git.run(root, ["init", "--quiet", "--initial-branch=" + (branch.trim() || "main")]);
});

/** Starts a Git repository in a new folder under `parent`, with a README, an icon and a first commit. */
export const createRepositoryEffect = Effect.fn("ProjectFolders.create")(function* (
  parent: string,
  name: string,
) {
  const git = yield* Git.Git;
  const root = yield* Effect.acquireUseRelease(
    claimFolder(parent, projectFolderName(name)),
    (root) =>
      Effect.gen(function* () {
        yield* initRepositoryEffect(root);
        // Let each write settle before rolling back its directory on interruption.
        yield* Effect.uninterruptible(
          io("project.readme", () =>
            Bun.write(
              join(root, "README.md"),
              `<img src="assets/icon.svg" width="64" height="64" alt="">\n\n# ${name}\n`,
            ),
          ),
        );
        yield* Effect.uninterruptible(
          io("project.icon", () => Bun.write(join(root, "assets/icon.svg"), iconSvg(name))),
        );
        // Force the names so a global ignore file cannot drop them.
        yield* git.run(root, ["add", "--force", "--", "README.md", "assets/icon.svg"]);
        return root;
      }),
    (root, exit) =>
      Exit.isFailure(exit)
        ? io("project.rollback", () => rm(root, { recursive: true, force: true }))
        : Effect.void,
  );
  // Once staged, the project belongs to the user even if committing fails.
  const commit = yield* Effect.result(
    git.run(root, ["commit", "--quiet", "--message", "Initial commit"]),
  );
  if (Result.isFailure(commit)) {
    const reason = commit.failure.message;
    return {
      root,
      commitError: /identity unknown|tell me who you are|no (name|email) was given/i.test(reason)
        ? "Git has no name or email on this computer. Set user.name and user.email, then commit."
        : (reason.split("\n").findLast((line) => line.trim()) ?? reason),
    };
  }
  return { root };
});

// A .git directory alone doesn't prove ownership. Another clone can win the same destination.
const directoryId = (path: string) =>
  io("project.identity", () => lstat(path, { bigint: true })).pipe(
    Effect.map((info) => (info.isDirectory() ? `${info.dev}:${info.ino}:${info.birthtimeNs}` : null)),
    Effect.catchIf(
      ({ cause }) => (cause as NodeJS.ErrnoException).code === "ENOENT",
      () => Effect.succeed(undefined),
    ),
  );

const cloneStage = Effect.fn("ProjectFolders.cloneStage")(function* (parent: string) {
  const path = yield* io("project.stage", () => mkdtemp(join(parent, ".wcb-clone-")));
  const id = yield* directoryId(path);
  if (!id) return yield* refused("project.stage", "The clone folder is no longer available.");
  return { path, id };
});

const publishClone = Effect.fn("ProjectFolders.publishClone")(function* (
  stage: { path: string; id: string },
  requested: string,
  folder: string,
  original: string | undefined,
) {
  if ((yield* directoryId(stage.path)) !== stage.id)
    return yield* refused("project.stage", "The clone folder is no longer available.");
  if (
    (original && (yield* io("project.destination", () => realpath(requested))) !== folder) ||
    (yield* directoryId(folder)) !== original
  )
    return yield* refused("project.destination", "Destination path changed while cloning.");
  // POSIX rename can replace an empty directory. Windows needs it removed first.
  // Non-recursive rmdir refuses even a single file added since the initial check.
  const removeEmpty = process.platform === "win32" && !!original;
  if (removeEmpty) yield* io("project.empty", () => rmdir(folder));
  yield* io("project.publish", () => rename(stage.path, folder)).pipe(
    Effect.onError(() =>
      removeEmpty ? Effect.ignore(io("project.restore", () => mkdir(folder))) : Effect.void,
    ),
  );
}, Effect.uninterruptible);

/** Clones `url` into a new or empty folder and returns its path. */
export const cloneRepositoryEffect = Effect.fn("ProjectFolders.clone")(function* (
  url: unknown,
  destination: unknown,
) {
  if (typeof url !== "string" || !url.trim())
    return yield* refused("project.url", "Enter a repository path or clone URL.");
  const folder = yield* attempt("project.path", () => fullPath(destination));
  // Keep the user's link or junction intact and stage on the target's filesystem.
  const target = existsSync(folder) ? yield* io("project.destination", () => realpath(folder)) : folder;
  const original = yield* directoryId(target);
  if (original === null)
    return yield* refused(
      "project.destination",
      "Destination path already exists and is not a directory.",
    );
  if (original) {
    const entries = yield* io("project.destination", () => readdir(target)).pipe(
      Effect.catch(() =>
        refused("project.destination", "Destination path already exists and is not a directory."),
      ),
    );
    if (entries.length)
      return yield* refused("project.destination", "Destination path already exists and is not empty.");
  }
  const parent = dirname(folder);
  if (!existsSync(parent)) yield* io("project.parent", () => mkdir(parent, { recursive: true }));
  const git = yield* Git.Git;
  yield* Effect.acquireUseRelease(
    cloneStage(dirname(target)),
    (stage) =>
      Effect.gen(function* () {
        yield* git.run(parent, ["clone", "--quiet", "--", url.trim(), stage.path]).pipe(
          // Git can repeat the address, which may hold a password.
          Effect.catch(({ message }) =>
            refused("project.clone", "Clone failed. " + message.replace(/\/\/[^/@\s]*@/g, "//")),
          ),
        );
        yield* publishClone(stage, folder, target, original);
      }),
    // The Git finalizer has reaped the process before this outer release runs.
    (stage, exit) =>
      Effect.gen(function* () {
        if (Exit.isSuccess(exit) || (yield* directoryId(stage.path)) !== stage.id) return;
        yield* io("project.rollback", () =>
          rm(stage.path, { recursive: true, force: true, maxRetries: 5 }),
        );
      }),
  );
  return folder;
});

export const initRepository = Git.gitMethod(initRepositoryEffect);
export const createRepository = Git.gitMethod(createRepositoryEffect);
export const cloneRepository = Git.gitMethod(cloneRepositoryEffect);
