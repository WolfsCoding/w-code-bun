import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopProcess } from "@w-code/agents/process";
import type { GitAction, GitEntry, GitScope, Repo } from "@w-code/contracts";
import { gitProgram } from "./gitProgram";
import { hunkId, isolatedHunk, selectedPatch, textHunks } from "./git-hunks";
import { looksSecret } from "./secrets";

function gitEnvironment(network: boolean) {
  // A host launched by Git must never inherit a different index or working tree.
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^GIT_/i.test(key) || (network && /^GIT_SSH/i.test(key)),
    ),
  );
}

async function gitBytes(
  root: string,
  args: string[],
  input?: string,
  allowDifferences = false,
  signal?: AbortSignal,
  /** A copy of the repository's index, which this call may update. */
  ownIndex?: string,
) {
  signal?.throwIfAborted();
  const push = args[0] === "push";
  const download = args[0] === "clone" || args[0] === "fetch";
  const proc = Bun.spawn(
    [
      gitProgram(),
      ...(ownIndex ? [] : ["--no-optional-locks"]),
      ...(args[0] === "check-ignore" ? [] : ["--literal-pathspecs"]),
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.untrackedCache=" + (ownIndex ? "keep" : "false"),
      ...args,
    ],
    {
      cwd: root,
      env: {
        ...gitEnvironment(push || download),
        LC_ALL: "C",
        GIT_TERMINAL_PROMPT: "0",
        ...(ownIndex && { GIT_INDEX_FILE: ownIndex }),
        ...(args[0] === "cat-file" ? { GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" } : {}),
      },
      stdin: input === undefined ? "ignore" : Buffer.from(input),
      stdout: "pipe",
      stderr: "pipe",
      // Stopping a switch or merge halfway would leave files of both branches.
      timeout: download
        ? 1_800_000
        : push || ["switch", "merge", "checkout", "rebase"].includes(args[0])
          ? 120_000
          : args[0] === "commit" || ownIndex
            ? 60_000
            : 10_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  const stop = () => stopProcess(proc);
  signal?.addEventListener("abort", stop, { once: true });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).bytes(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]).finally(() => signal?.removeEventListener("abort", stop));
  if (code === 0 || (code === 1 && allowDifferences)) return out;
  if (args[0] === "status" && code === 128 && err.includes("not a git repository"))
    return new Uint8Array();
  throw new Error(err.trim() || "Git command failed");
}

export async function git(
  root: string,
  args: string[],
  input?: string,
  allowDifferences = false,
  signal?: AbortSignal,
  ownIndex?: string,
) {
  return new TextDecoder().decode(await gitBytes(root, args, input, allowDifferences, signal, ownIndex));
}

export async function ignoredPaths(root: string) {
  const paths = await git(root, [
    "ls-files",
    "-z",
    "--others",
    "--ignored",
    "--exclude-standard",
    "--directory",
    "--",
    ".",
  ]);
  return new Set(paths.split("\0"));
}
export async function checkIgnoredPaths(root: string, paths: string[], ...flags: "--no-index"[]) {
  if (!paths.length) return new Set<string>();
  const args = ["check-ignore", ...flags, "--stdin", "-z"];
  const result = await git(root, args, paths.join("\0") + "\0", true);
  return new Set(result.split("\0"));
}

/** One check-ignore process per walk. --non-matching gives one four-field record
 * per path, so a level can finish without closing stdin or probing ignored folders. */
export function ignoreWalk(root: string) {
  const proc = Bun.spawn(
    [
      gitProgram(),
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "check-ignore",
      "--no-index",
      "--stdin",
      "-z",
      "--verbose",
      "--non-matching",
    ],
    {
      cwd: root,
      env: { ...gitEnvironment(false), LC_ALL: "C", GIT_FLUSH: "1", GIT_TERMINAL_PROMPT: "0" },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 10_000,
    },
  );
  const errors = new Response(proc.stderr).text().catch(() => "");
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let outside = false;
  return {
    async check(paths: string[]) {
      const ignored = new Set<string>();
      if (outside || !paths.length) return ignored;
      try {
        proc.stdin.write(paths.join("\0") + "\0");
        // Drain stdout while Git is still reading a large batch.
        const flushed = Promise.resolve(proc.stdin.flush()).catch(() => proc.kill());
        let fields = 0;
        let partial = "";
        let matched = false;
        while (fields < paths.length * 4) {
          const { value, done } = await reader.read();
          if (done) throw Error("Git stopped checking ignore rules");
          const parts = (partial + decoder.decode(value, { stream: true })).split("\0");
          partial = parts.pop()!;
          for (const part of parts) {
            if (fields % 4 === 2) matched = !!part && !part.startsWith("!");
            if (fields % 4 === 3 && matched) ignored.add(part);
            fields++;
          }
        }
        await flushed;
        return ignored;
      } catch (error) {
        proc.kill();
        const message = (await errors).trim();
        if (message.includes("not a git repository")) {
          outside = true;
          return new Set<string>();
        }
        throw message ? Error(message) : error;
      }
    },
    async close() {
      await proc.stdin.end();
      await proc.exited;
    },
  };
}
/** The Explorer already checks ignore rules. Read the index without checking
 * every tracked file a second time. Include parents of force-added files. */
export async function trackedPaths(root: string) {
  const files = await git(root, ["ls-files", "-z", "--cached", "--", "."]).catch((error: Error) => {
    if (error.message.includes("not a git repository")) return "";
    // The full index can exceed the output limit. Ask for the smaller subset then.
    return git(root, ["ls-files", "-z", "--cached", "--ignored", "--exclude-standard"]);
  });
  const found = new Set<string>();
  for (let path of files.split("\0"))
    for (; path && !found.has(path); path = path.slice(0, Math.max(0, path.lastIndexOf("/"))))
      found.add(path);
  return found;
}

const statusArgs = [
  "status",
  "--porcelain=v2",
  "--branch",
  "-z",
  "--renames",
  "--untracked-files=all",
  "--",
];
const fieldsBeforePath: Record<string, number> = { "?": 1, "1": 8, "2": 9, u: 10 };
const diffArgs = [
  ...["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-relative"],
  "--submodule=short",
];
// Keep previews applicable even if the user's Git defaults omit path prefixes or context.
export const patchArgs = [...diffArgs, "--src-prefix=a/", "--dst-prefix=b/", "--unified=3"];
type Validate = (path: string) => string;

const SLOW_STATUS = 200;
const slowRoots = new Set<string>();

/**
 * A status that keeps what Git finds out. After files got new times, such as by a switch of
 * branches, Git reads each one again on every call until its index has the new times. Git works on
 * a copy, so its lock never gets in the way of a command of the user or an agent.
 */
export async function savingStatus(root: string) {
  const find = ["rev-parse", "--path-format=absolute", "--git-path", "index"];
  const index = (await git(root, find)).trimEnd();
  const folder = await mkdtemp(join(tmpdir(), "w-code-index-"));
  try {
    const copy = join(folder, "index");
    const before = lstatSync(index);
    const bytes = await readFile(index);
    // Saving would drop the file monitor the user set up, which W Code leaves out.
    if (bytes.includes("FSMN")) return await git(root, [...statusArgs, "."]);
    await writeFile(copy, bytes);
    keepTime(copy, before);
    const raw = await git(root, [...statusArgs, "."], undefined, false, undefined, copy);
    const refreshed = await readFile(copy);
    if (!refreshed.equals(bytes)) replaceIndex(index, before, refreshed, lstatSync(copy));
    return raw;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
/** Git reads a file again when it is not older than the index, so a copy must never look newer. */
const keepTime = (path: string, { mtimeMs }: Stats) =>
  utimesSync(path, Math.floor(mtimeMs) / 1000, Math.floor(mtimeMs) / 1000);
/** Changes the index the way Git does, unless Git changed it since or is about to. */
function replaceIndex(index: string, before: Stats, bytes: Uint8Array, written: Stats) {
  const lock = index + ".lock";
  let file: number;
  try {
    file = openSync(lock, "wx", before.mode);
  } catch {
    return;
  }
  try {
    try {
      writeFileSync(file, bytes);
    } finally {
      closeSync(file);
    }
    keepTime(lock, written);
    const { ino, size, mtimeMs } = lstatSync(index);
    if (ino !== before.ino || size !== before.size || mtimeMs !== before.mtimeMs)
      throw Error("The index changed");
    renameSync(lock, index);
  } catch {
    // The status is right without it, and the next slow one tries again.
    rmSync(lock, { force: true });
  }
}

async function rawStatus(root: string) {
  const start = performance.now();
  try {
    if (!slowRoots.has(root)) return await git(root, [...statusArgs, "."]);
    return await savingStatus(root).catch(() => git(root, [...statusArgs, "."]));
  } finally {
    if (performance.now() - start > SLOW_STATUS) slowRoots.add(root);
    else slowRoots.delete(root);
  }
}

export async function gitStatus(root: string, validate: Validate): Promise<Repo> {
  const raw = await rawStatus(root);
  const repo: Repo = { branch: "", changes: [] };
  if (!raw) return repo;
  if (!raw.endsWith("\0")) throw Error("Incomplete Git status");
  const records = raw.split("\0");
  const prefix = !existsSync(join(root, ".git"))
    ? (await git(root, ["rev-parse", "--show-prefix"])).replace(/\r?\n$/, "")
    : "";
  const checkout: NonNullable<Repo["checkout"]> = {
    staged: [],
    unstaged: [],
    revision: "",
    head: "",
    ahead: 0,
    behind: 0,
  };
  repo.checkout = checkout;
  if (prefix) checkout.readOnly = "Open the repository root to stage or commit changes.";
  // The porcelain record includes index blob IDs but not the contents of a modified working file.
  const revision = new Bun.CryptoHasher("sha256").update(raw);
  const staged = new Bun.CryptoHasher("sha256");
  for (let i = 0; i < records.length; i++) {
    const row = records[i];
    if (row.startsWith("# branch.head ")) repo.branch = row.slice(14);
    if (row.startsWith("# branch.oid ") && !row.endsWith("(initial)")) checkout.head = row.slice(13);
    if (row.startsWith("# branch.upstream ")) checkout.upstream = row.slice(18);
    const tracking = /^# branch\.ab \+(\d+) -(\d+)$/.exec(row);
    if (tracking) {
      checkout.ahead = Number(tracking[1]);
      checkout.behind = Number(tracking[2]);
    }
    const kind = row[0];
    const fields = fieldsBeforePath[kind];
    if (!fields) continue;
    const name = row.split(" ").slice(fields).join(" ");
    const source = kind === "2" ? records[++i] : undefined;
    if (!name.startsWith(prefix)) continue;
    const path = name.slice(prefix.length);
    const index = kind === "?" ? "." : row[2];
    const work = kind === "?" ? "?" : row[3];
    repo.changes.push({ path, status: kind === "?" ? "??" : row.slice(2, 4).replaceAll(".", "") });
    const entry: GitEntry = { path, status: "" };
    if (kind === "u") checkout.readOnly = "Resolve conflicts in Git before staging or committing.";
    try {
      if (path.includes("\uFFFD") || source?.includes("\uFFFD")) throw Error("Unsupported filename");
      const stat = lstatSync(validate(path), { bigint: true, throwIfNoEntry: false });
      if (source) {
        if (!source.startsWith(prefix)) throw Error("Rename outside the workspace");
        validate(source.slice(prefix.length));
      }
      if (!stat) entry.deleted = true;
      if (work !== ".")
        revision.update(
          stat
            ? [stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size, stat.mode].join("/") + "\0"
            : "deleted\0",
        );
    } catch (error) {
      entry.unavailable = (error as Error).message;
    }
    if (index !== ".") {
      checkout.staged.push({ ...entry, status: index, from: source?.slice(prefix.length) });
      // The mode and blob ID in the index, without anything about the file on disk.
      const [, , , , mode, , , blob] = row.split(" ");
      staged.update([index, mode, blob, source, name].join(" ") + "\0");
    }
    if (work !== ".")
      checkout.unstaged.push({
        ...entry,
        status: work,
        from: index === "." ? source?.slice(prefix.length) : undefined,
      });
  }
  checkout.revision = revision.digest("hex");
  checkout.index = staged.digest("hex");
  for (const files of [checkout.staged, checkout.unstaged])
    files.sort((a, b) => a.path.localeCompare(b.path));
  return repo;
}

const MAX_COUNTED_FILES = 2000;
const MAX_COUNTED_BYTES = 1024 * 1024;
async function linesOf(file: string) {
  const { size } = lstatSync(file);
  if (!size || size > MAX_COUNTED_BYTES) return 0;
  const bytes = await Bun.file(file).bytes();
  if (bytes.includes(0)) return 0;
  let lines = bytes.at(-1) === 10 ? 0 : 1;
  for (const byte of bytes) if (byte === 10) lines++;
  return lines;
}

/** The lines that differ from the last commit. Absent before the first one, or with too many new files. */
export async function changedLines(
  root: string,
  { changes, checkout }: Repo,
  validate: Validate,
): Promise<Repo["lines"]> {
  const created = changes.filter(({ status }) => status === "??");
  if (!checkout?.head || created.length > MAX_COUNTED_FILES) return;
  const stat = await git(root, [...diffArgs, "--shortstat", "HEAD", "--", "."]);
  const count = (unit: RegExp) => Number(unit.exec(stat)?.[1] ?? 0);
  let added = count(/(\d+) insertion/);
  for (const { path } of created) {
    try {
      added += await linesOf(validate(path));
    } catch {
      // It was removed since, or is no regular file.
    }
  }
  return { added, removed: count(/(\d+) deletion/) };
}

// Resolve a single regular stage-zero entry. Read by object ID so a concurrent
// index update cannot change the blob between checking its size and reading it.
export async function indexBytes(root: string, path: string, maxBytes: number) {
  const entry = await git(root, ["ls-files", "--stage", "-z", "--", path]);
  const match = /^100(?:644|755) ([0-9a-f]{40}(?:[0-9a-f]{24})?) 0\t/.exec(entry);
  if (!match || entry.slice(match[0].length) !== path + "\0") return null;
  const size = Number(await git(root, ["cat-file", "-s", match[1]]));
  if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) return null;
  return gitBytes(root, ["cat-file", "blob", match[1]]);
}

export async function gitDiff(root: string, path: string, scope?: GitScope, from?: string) {
  if (scope === "staged")
    return git(root, [...patchArgs, "--cached", "--", ...(from ? [from] : []), path]);
  const status = await git(root, [...statusArgs, path]);
  if (!status.split("\0").some((row) => row && !row.startsWith("#"))) return "";
  if (status.includes("\0? ") || (!scope && status.startsWith("# branch.oid (initial)"))) {
    if (!existsSync(join(root, path))) return "";
    return git(root, [...diffArgs, "--no-index", "--", "/dev/null", path], undefined, true);
  }
  return git(root, [...(scope ? patchArgs : [...diffArgs, "HEAD"]), "--", path]);
}

export type CommitChanges = {
  branch: string;
  /** One line per file, without the skipped ones. */
  files: string[];
  patch: string;
  /** Files left out because their name suggests keys or passwords. */
  skipped: string[];
};
/**
 * What a commit message describes: the staged changes, or every change when nothing is staged.
 * Files are read one by one and by path, so a skipped file's contents never enter the patch.
 */
export async function commitChanges(
  root: string,
  validate: Validate,
  limit: number,
): Promise<CommitChanges> {
  const { branch, checkout } = await gitStatus(root, validate);
  if (!checkout) throw Error("This folder is not a Git repository.");
  const staged = checkout.staged.length > 0;
  const entries = staged ? checkout.staged : checkout.unstaged;
  const described = await describeEntries(entries, limit, async ({ path, from, status }) => {
    if (staged) return gitDiff(root, path, "staged", from);
    return status === "?"
      ? git(root, [...diffArgs, "--no-index", "--", "/dev/null", path], undefined, true)
      : git(root, [...patchArgs, "--", path]);
  });
  return { branch, ...described };
}

/** Reads the patch of each file on its own, and never of one that may hold secrets. */
export async function describeEntries(
  entries: GitEntry[],
  limit: number,
  read: (entry: GitEntry) => Promise<string>,
) {
  // A secrets file moved by hand shows as a deleted file and a new one, so with such a file
  // gone, any new file may hold what it held.
  const moved = entries.some((entry) => entry.status === "D" && looksSecret(entry.path));
  const secret = (entry: GitEntry) =>
    looksSecret(entry.path) ||
    looksSecret(entry.from ?? "") ||
    (moved && (entry.status === "?" || entry.status === "A"));
  const shown = entries.filter((entry) => !secret(entry) && !entry.unavailable);
  const diff = (entry: GitEntry) => read(entry).catch(() => undefined);
  const files: string[] = [];
  let patch = "";
  for (let i = 0; i < shown.length; i += 8) {
    const batch = shown.slice(i, i + 8);
    const texts = patch.length < limit ? await Promise.all(batch.map(diff)) : [];
    for (const [index, { path, from, status }] of batch.entries()) {
      const text = texts[index];
      const binary = !!text && /^(Binary files .* differ|GIT binary patch)$/m.test(text);
      if (text && !binary) patch += text;
      files.push(
        (status === "?" ? "A" : status) +
          " " +
          (from ? from + " -> " : "") +
          path +
          (binary ? " (binary)" : ""),
      );
    }
  }
  return { files, patch, skipped: entries.filter(secret).map((entry) => entry.path) };
}

/** The subjects of the latest commits, as examples of how this repository writes them. */
export async function recentSubjects(root: string) {
  const log = ["log", "-n", "20", "--no-merges", "--no-show-signature", "--encoding=UTF-8"];
  const text = await git(root, [...log, "--pretty=format:%s"]).catch(() => "");
  return text.split("\n").filter(Boolean);
}

export const pending = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "rebase-apply",
  "rebase-merge",
  "sequencer",
  "BISECT_LOG",
];

export async function applyGitAction(root: string, action: GitAction, validate: Validate) {
  const top = (await git(root, ["rev-parse", "--show-toplevel"])).trimEnd();
  if (realpathSync(top) !== root || !existsSync(join(root, ".git")))
    throw Error("Open the repository root first.");
  const dir = (await git(root, ["rev-parse", "--absolute-git-dir"])).trimEnd();
  if (pending.some((name) => existsSync(join(dir, name))))
    throw Error("Finish the current Git operation first.");
  const verify = async () => {
    const { checkout } = await gitStatus(root, validate);
    if (!checkout || checkout.revision !== action.revision)
      throw Error("Git status changed. Review the files and try again.");
    if (checkout.readOnly) throw Error(checkout.readOnly);
    return checkout;
  };
  const checkout = await verify();
  if (
    action.kind === "stageHunk" ||
    action.kind === "unstageHunk" ||
    action.kind === "stageLines" ||
    action.kind === "unstageLines"
  ) {
    const reverse = action.kind === "unstageHunk" || action.kind === "unstageLines";
    const scope = reverse ? "staged" : "unstaged";
    const entry = checkout[scope].find((file) => file.path === action.path);
    if (!entry || entry.unavailable || entry.deleted || entry.status !== "M" || entry.from)
      throw Error("Select a modified text file.");
    const patch = textHunks(entry, await gitDiff(root, entry.path, scope));
    if (!patch) throw Error("Hunk changed or unavailable. Review the file and try again.");
    let verified: string;
    if ("hunks" in action) {
      if (
        (action.kind !== "stageLines" && action.kind !== "unstageLines") ||
        Object.keys(action).some((key) => !["kind", "path", "revision", "hunks"].includes(key))
      )
        throw Error("Invalid hunk selection.");
      verified = await selectedPatch(patch, scope, action.hunks);
    } else if (action.kind === "stageLines" || action.kind === "unstageLines") {
      const { hunk, hunkId, lines } = action;
      verified = await selectedPatch(patch, scope, [{ hunk, hunkId, lines }]);
    } else {
      const hunk = patch.hunks[action.hunk];
      if (
        !Number.isSafeInteger(action.hunk) ||
        !hunk ||
        (await hunkId(scope, patch.header, hunk)) !== action.hunkId
      )
        throw Error("Hunk changed or unavailable. Review the file and try again.");
      verified = patch.header + isolatedHunk(hunk, reverse);
    }
    await verify();
    await git(
      root,
      ["apply", "--cached", "--whitespace=nowarn", ...(reverse ? ["--reverse"] : []), "-"],
      verified,
    );
    return true;
  }
  if (action.kind === "commit") {
    if (!checkout.staged.length) throw Error("Stage changes before committing.");
    if (typeof action.message !== "string" || !action.message.trim() || action.message.includes("\0"))
      throw Error("Enter a commit message.");
    const { author, signOff, whitespace, todos } = action.options;
    const args = ["commit"];
    if (author?.trim()) {
      if (!/^[^<>\r\n\0]+\s+<[^<>\s\0]+>$/.test(author.trim()))
        throw Error("Enter an author as Name <email>.");
      args.push("--author=" + author.trim());
    }
    if (signOff === true) args.push("--signoff");
    if (whitespace) await git(root, [...diffArgs, "--cached", "--check", "--"]);
    if (
      todos &&
      /^\+(?!\+\+ ).*\b(?:TODO|FIXME)\b/im.test(await git(root, [...diffArgs, "--cached", "-U0", "--"]))
    ) {
      throw Error("The changes introduce a TODO or FIXME.");
    }
    if (whitespace || todos) await verify();
    await git(root, [...args, "-F", "-"], action.message.trim());
    return true;
  }
  if (
    (action.kind !== "stage" && action.kind !== "unstage") ||
    !Array.isArray(action.paths) ||
    !action.paths.length
  )
    throw Error("Select changed files.");
  const stage = action.kind === "stage";
  const entries = new Map(
    (stage ? checkout.unstaged : checkout.staged).map((entry) => [entry.path, entry]),
  );
  const files = new Set<string>();
  for (const path of action.paths) {
    const entry = entries.get(path);
    if (!entry || entry.unavailable) throw Error(entry?.unavailable || "Select changed files.");
    files.add(path);
    if (entry.status === "R" && entry.from) files.add(entry.from);
  }
  const args = stage ? ["add"] : ["reset", "-q"];
  // Literal, NUL-delimited paths also work before the first commit and never reset working files.
  await git(
    root,
    [...args, "--pathspec-from-file=-", "--pathspec-file-nul"],
    [...files].join("\0") + "\0",
  );
  return true;
}
