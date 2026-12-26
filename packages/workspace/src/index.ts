import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { searchContents } from "./search";
import type { SearchOptions } from "@w-code/contracts/search";
import {
  applyGitAction,
  changedLines,
  commitChanges,
  gitDiff,
  gitStatus,
  indexBytes,
  recentSubjects,
} from "./git";
import { branchAction, branches } from "./branches";
import { branchChanges, comparison, pushBranch, remoteBranches } from "./publish";
import { checkoutPull, type PullCheckout } from "./pullCheckout";
import { detectIndentation } from "@w-code/editor/model";
import type { BranchAction, GitAction, GitScope, TurnChange } from "@w-code/contracts";
import { changeEntry, explorerReader, findPaths, listFiles } from "./explorer";
import type { ExplorerOperation } from "@w-code/contracts";
import { locateFiles } from "./locate";
import type { SourceRequest } from "@w-code/contracts/sourceFiles";
import { sourceFiles } from "./sourceFiles";

const MAX_BYTES = 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const versionOf = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

type Stage = (path: string, name: string, identity: string, side: "before" | "after") => void;
function identity(stat: import("node:fs").BigIntStats) {
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

function validName(name: string) {
  if (!name || name === "." || name === ".." || /[\\:\0]/.test(name) || /^\.git$/i.test(name))
    return false;
  return (
    process.platform !== "win32" ||
    !/([. ]$|^(?:git~1|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$))/i.test(name)
  );
}

function decode(bytes: Uint8Array) {
  if (bytes.length > MAX_BYTES) throw new Error("File too large (1 MiB maximum)");
  if (bytes.includes(0)) throw new Error("Binary file");
  try {
    return decoder.decode(bytes);
  } catch {
    throw new Error("Binary file or invalid UTF-8");
  }
}

export class Workspace {
  private readonly root: string;
  private readonly explorer: ReturnType<typeof explorerReader>;

  constructor(absoluteDir: string) {
    if (!isAbsolute(absoluteDir)) throw new Error("Workspace root must be absolute");
    this.root = realpathSync(absoluteDir);
    this.explorer = explorerReader(this.root);
    if (!lstatSync(this.root).isDirectory()) throw new Error("Invalid workspace directory");
  }

  // Inspect each component, including dangling links and Windows junctions.
  private target(
    path: string,
    kind: "file" | "directory" | "create" | "entry" = "file",
    directories?: Set<string>,
  ) {
    if (!directories?.has(this.root)) {
      if (!lstatSync(this.root).isDirectory()) throw new Error("Workspace root changed");
      directories?.add(this.root);
    }
    if (kind === "directory" && path === "") return this.root;
    const parts = path.split("/");
    if (!parts.every(validName)) throw new Error("Invalid workspace path");
    let file = this.root;
    for (const [i, part] of parts.entries()) {
      file = join(file, part);
      if (i < parts.length - 1 && directories?.has(file)) continue;
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) throw new Error("Symlinks are not allowed");
      if (i < parts.length - 1 || kind === "directory") {
        if (!stat && kind === "create") mkdirSync(file);
        else if (stat && !stat.isDirectory()) throw new Error("Expected directory");
        else if (stat) directories?.add(file);
      } else if (stat && kind !== "entry") {
        if (!stat.isFile()) throw new Error("Expected regular file");
        if (stat.size > MAX_BYTES) throw new Error("File too large (1 MiB maximum)");
      }
    }
    return file;
  }

  async list(path = "") {
    const entries = await readdir(this.target(path, "directory"), { withFileTypes: true });
    return entries
      .filter((e) => validName(e.name) && (e.isDirectory() || e.isFile()))
      .map((e) => ({
        name: e.name,
        path: path ? path + "/" + e.name : e.name,
        directory: e.isDirectory(),
      }))
      .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
  }

  async explore(path: string) {
    return this.explorer(await this.list(path));
  }

  async findPaths(query: string, showHidden = true) {
    return findPaths(this.root, (path) => this.list(path), query, showHidden);
  }

  async files() {
    return listFiles(this.root, (path) => this.list(path));
  }

  async changeEntry(operation: ExplorerOperation) {
    return changeEntry(operation, (path) => this.target(path, "entry"));
  }

  existingEntry(path: string) {
    const entry = this.target(path, "entry");
    const stat = lstatSync(entry);
    if (!stat.isFile() && !stat.isDirectory()) throw Error("Expected file or directory");
    return entry;
  }

  /** The full path of a file of any size, reached without a link. */
  existingFile(path: string) {
    const entry = this.existingEntry(path);
    if (!lstatSync(entry).isFile()) throw Error("Expected regular file");
    return entry;
  }

  /** The files of this workspace that terminal output names. See `locate.ts`. */
  locateFiles(texts: string[], folders: string[] = []) {
    const valid = (list: unknown, limit: number) =>
      Array.isArray(list) &&
      list.length <= limit &&
      list.every((text) => typeof text === "string" && text.length <= 2000 && !text.includes("\0"));
    if (!valid(texts, 100) || !valid(folders, 5)) throw Error("Invalid file names");
    return locateFiles(this.root, (path) => !!this.existingFile(path), texts, folders);
  }

  async read(path: string) {
    return this.readText(this.target(path));
  }

  private async readText(file: string) {
    const bytes = await Bun.file(file)
      .slice(0, MAX_BYTES + 1)
      .bytes();
    return { text: decode(bytes), version: versionOf(bytes) };
  }

  /** Sibling files share their parent checks only during this synchronous
   * pass. No path or contents are reused after yielding to the event loop. */
  readCheckpointBatch(paths: string[]) {
    const directories = new Set<string>();
    return Promise.allSettled(
      paths.map(async (path) => {
        const file = await this.readText(this.target(path, "file", directories));
        if (process.platform === "win32") return file;
        return { ...file, mode: lstatSync(this.target(path)).mode & 0o777 };
      }),
    );
  }

  async save(path: string, text: string, version: string | null) {
    return this.saveNow(path, text, version);
  }

  private saveNow(
    path: string,
    text: string,
    version: string | null,
    createMode?: number | null,
    stage?: Stage,
    side?: "before" | "after",
  ) {
    if (typeof text !== "string" || text.includes("\0")) throw new Error("Expected text");
    if (Buffer.byteLength(text) > MAX_BYTES) throw new Error("File too large (1 MiB maximum)");
    const bytes = Buffer.from(text);
    const file = this.target(path, version === null ? "create" : "file");
    const stat = lstatSync(file, { throwIfNoEntry: false });
    // Keep comparison and publication synchronous so concurrent editor saves serialize.
    if (version === null) {
      if (stat) throw new Error("Conflict: file already exists");
      const mode = process.platform !== "win32" && createMode != null ? createMode & 0o777 : 0o666;
      try {
        writeFileSync(file, bytes, { flag: "wx", mode });
      } catch (error) {
        // On a full disk a part of it is there, and would refuse the next try.
        if ((error as NodeJS.ErrnoException).code === "ENOSPC") unlinkSync(file);
        throw error;
      }
    } else {
      if (!stat?.isFile() || stat.size > MAX_BYTES) throw new Error("Conflict: file missing or changed");
      const name = "." + crypto.randomUUID() + ".tmp";
      const temp = join(dirname(file), name);
      const fd = openSync(temp, "wx", stat.mode);
      let stamp: string | undefined;
      try {
        try {
          stamp = identity(fstatSync(fd, { bigint: true }));
          if (stage && side) stage(path, name, stamp, side);
          writeFileSync(fd, bytes);
        } finally {
          closeSync(fd);
        }
        const current = readFileSync(this.target(path));
        if (versionOf(current) !== version) throw new Error("Conflict: file changed on disk");
        decode(current);
        if (identity(lstatSync(temp, { bigint: true })) !== stamp) throw Error("Temporary file changed");
        renameSync(temp, file);
      } catch (error) {
        const remaining = lstatSync(temp, { bigint: true, throwIfNoEntry: false });
        if (remaining && identity(remaining) === stamp) unlinkSync(temp);
        throw error;
      }
    }
    return { version: versionOf(bytes) };
  }

  // Only an exact, privately journaled sibling may be a partial checkpoint write.
  // A replaced file or content other than a prefix of our intended bytes is left alone.
  cleanCheckpointStage(path: string, name: string, stamp: string, text: string) {
    if (!/^\.[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.tmp$/.test(name)) return;
    const sibling = path.slice(0, path.lastIndexOf("/") + 1) + name;
    if (path === sibling) return;
    const temp = this.target(sibling);
    const stat = lstatSync(temp, { bigint: true, throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.ino || identity(stat) !== stamp) return;
    const bytes = readFileSync(temp);
    if (!bytes.equals(Buffer.from(text).subarray(0, bytes.length))) return;
    const current = lstatSync(this.target(sibling), { bigint: true });
    if (identity(current) === stamp && current.ctimeNs === stat.ctimeNs) unlinkSync(temp);
  }

  restoreCheckpoint(rows: TurnChange[], target: "before" | "after") {
    this.planCheckpoint(rows, target).apply();
  }

  planCheckpoint(rows: TurnChange[], target: "before" | "after") {
    const source = target === "before" ? "after" : "before";
    const inspect = ({ path, createMode }: TurnChange) => {
      const file = this.target(path);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (stat && process.platform !== "win32" && createMode != null) {
        const mode = stat.mode & 0o777;
        if (mode !== createMode && mode !== (createMode & ~process.umask()))
          throw Error("Conflict: " + path + " permissions changed on disk");
      }
      return { file, text: stat ? decode(readFileSync(file)) : null };
    };
    const publish = (row: TurnChange, side: "before" | "after", stage?: Stage) => {
      const previous = side === "after" ? row.before : row.after;
      const text = row[side];
      if (text === null) {
        if (previous === null) throw Error("Missing checkpoint contents");
        const { file, text } = inspect(row);
        if (text !== previous) throw Error("Conflict: " + row.path + " changed on disk");
        unlinkSync(file);
      } else {
        this.saveNow(
          row.path,
          text,
          previous === null ? null : versionOf(Buffer.from(previous)),
          row.createMode,
          stage,
          side,
        );
      }
    };
    // No await between preflight and publication. Recheck each path at publication in
    // case an external writer intervened, including during any best-effort rollback.
    // The host tracks ownership independently. A matching file needs no write.
    const pending = rows.filter((row) => {
      const { text } = inspect(row);
      if (text === row[target]) return false;
      if (text !== row[source]) throw Error("Conflict: " + row.path + " changed on disk");
      return true;
    });
    const remaining = new Set<string>();
    return {
      writes: pending.map((row) => row.path),
      remaining,
      apply(stage?: Stage) {
        try {
          for (const row of pending) {
            publish(row, target, stage);
            remaining.add(row.path);
          }
        } catch (error) {
          for (const row of pending.slice(0, remaining.size).reverse()) {
            try {
              publish(row, source, stage);
              remaining.delete(row.path);
            } catch {
              // Keep the journal intent only for writes we could not reverse.
            }
          }
          if (remaining.size) throw Error("Partial restore. Check " + [...remaining].join(", "));
          throw error;
        }
      },
    };
  }

  searchContents(options: SearchOptions, signal?: AbortSignal) {
    return searchContents(this, this.target("", "directory"), options, signal);
  }

  async search(query: string) {
    const { groups } = await searchContents(
      this,
      this.target("", "directory"),
      { query },
      undefined,
      true,
    );
    return groups.flatMap(({ path, lines }) => lines.map(({ line, text }) => ({ path, line, text })));
  }

  private counted?: { revision: string; lines: ReturnType<typeof changedLines> };
  async git() {
    const root = this.target("", "directory");
    const validate = (path: string) => this.target(path);
    const repo = await gitStatus(root, validate);
    const revision = repo.checkout?.revision;
    if (!revision) return repo;
    if (this.counted?.revision !== revision)
      this.counted = { revision, lines: changedLines(root, repo, validate).catch(() => undefined) };
    return { ...repo, lines: await this.counted.lines };
  }
  commitChanges(limit: number) {
    return commitChanges(this.target("", "directory"), (path) => this.target(path), limit);
  }
  recentSubjects() {
    return recentSubjects(this.target("", "directory"));
  }

  remoteBranches() {
    return remoteBranches(this.target("", "directory"));
  }
  comparison(base: string) {
    return comparison(this.target("", "directory"), base);
  }
  branchChanges(base: string, limit: number) {
    return branchChanges(this.target("", "directory"), base, limit);
  }

  private changingGit = false;
  private async changeGit<T>(work: () => Promise<T>) {
    if (this.changingGit) throw Error("A Git action is already running.");
    this.changingGit = true;
    try {
      return await work();
    } finally {
      this.changingGit = false;
    }
  }
  branches() {
    return branches(this.target("", "directory"));
  }
  branchAction(action: BranchAction) {
    return this.changeGit(() => branchAction(this.target("", "directory"), action));
  }
  checkoutPull(checkout: PullCheckout) {
    return this.changeGit(() => checkoutPull(this.target("", "directory"), checkout));
  }
  push(head: string, branch?: string) {
    return this.changeGit(async () => {
      this.pushing = new AbortController();
      try {
        await pushBranch(this.target("", "directory"), head, branch, this.pushing.signal);
      } finally {
        this.pushing = undefined;
      }
    });
  }
  private pushing?: AbortController;
  /** Stops a push that is on its way. What the remote took already stays there. */
  cancelPush() {
    this.pushing?.abort();
    return !!this.pushing;
  }
  gitAction(action: GitAction) {
    return this.changeGit(async () => {
      if (
        action.kind === "stageHunk" ||
        action.kind === "unstageHunk" ||
        action.kind === "stageLines" ||
        action.kind === "unstageLines"
      )
        await this.read(action.path);
      return applyGitAction(this.target("", "directory"), action, (path) => this.target(path));
    });
  }

  sourceFiles(request: SourceRequest) {
    return sourceFiles(this.target("", "directory"), request);
  }

  async indexIndentation(path: string) {
    this.target(path);
    const bytes = await indexBytes(this.root, path, MAX_BYTES);
    if (!bytes) return null;
    try {
      const { label, tabSize } = detectIndentation(decode(bytes), path);
      return { label, tabSize };
    } catch {
      return null;
    }
  }

  async diff(path: string, scope?: GitScope, from?: string | null) {
    const file = this.target(path);
    if (scope === "staged") {
      if (from != null) this.target(from);
      return gitDiff(this.root, path, scope, from ?? undefined);
    }
    if (scope !== undefined && scope !== "unstaged") throw Error("Invalid Git scope");
    if (lstatSync(file, { throwIfNoEntry: false })) await this.read(path);
    return gitDiff(this.root, path, scope);
  }
}
