import { Context, Effect, Layer, Result } from "effect";
import { attempt, io, refused, runWorkspace, type WorkspaceError } from "./effects";
import { Git } from "./git";
import { Worktrees } from "./worktrees";
export { WorkspaceError } from "./effects";
export { Git } from "./git";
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
  applyGitActionEffect,
  mutate,
  changedLinesEffect,
  commitChangesEffect,
  gitDiffEffect,
  gitStatusEffect,
  indexBytesEffect,
  recentSubjectsEffect,
} from "./git";
import { branchActionEffect, branchesEffect, reviewBaseEffect } from "./branches";
import {
  branchChangesEffect,
  comparisonEffect,
  pushBranchEffect,
  remoteBranchesEffect,
} from "./publish";
import { checkoutPullEffect, type PullCheckout } from "./pullCheckout";
import { detectIndentation } from "@w-code/editor/model";
import type { BranchAction, GitAction, GitScope, Repo, TurnChange } from "@w-code/contracts";
import { changeEntry, explorerReader, findPathsEffect, listFilesEffect } from "./explorer";
import { MAX_EXPLORER_FOLDERS, type ExplorerOperation } from "@w-code/contracts";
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
  readonly effects: ReturnType<typeof makeWorkspaceFiles>;
  readonly checkout: ReturnType<typeof makeCheckout>;
  private readonly explorer: ReturnType<typeof explorerReader>;

  constructor(
    absoluteDir: string,
    private readonly gitService: Git["Service"] = Git.live,
    trees: Worktrees["Service"] = Worktrees.live,
  ) {
    if (!isAbsolute(absoluteDir)) throw new Error("Workspace root must be absolute");
    this.root = realpathSync(absoluteDir);
    this.explorer = explorerReader(this.root);
    this.effects = makeWorkspaceFiles(this.target.bind(this), this.saveNow.bind(this));
    if (!lstatSync(this.root).isDirectory()) throw new Error("Invalid workspace directory");
    this.checkout = makeCheckout(this.gitService, trees, this.target.bind(this), this.effects);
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

  list(path = "") {
    return runWorkspace(this.effects.list(path));
  }

  async explore(path: string) {
    return this.explorer(this.list(path));
  }

  async exploreMany(paths: string[]) {
    if (
      !Array.isArray(paths) ||
      paths.length > MAX_EXPLORER_FOLDERS ||
      paths.some((p) => typeof p !== "string")
    )
      throw Error("Invalid Explorer folder list");
    return Promise.all(
      paths.map((path) => this.explore(path).catch((error: Error) => ({ error: error.message }))),
    );
  }

  async findPaths(query: string, showHidden = true) {
    return runWorkspace(
      findPathsEffect(this.root, this.effects.list, query, showHidden).pipe(
        Effect.provideService(Git, this.gitService),
      ),
    );
  }

  async files() {
    return runWorkspace(
      listFilesEffect(this.root, this.effects.list).pipe(Effect.provideService(Git, this.gitService)),
    );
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

  read(path: string) {
    return runWorkspace(this.effects.read(path));
  }

  readCheckpointBatch(paths: string[]) {
    return runWorkspace(this.effects.readCheckpointBatch(paths));
  }

  async save(path: string, text: string, version: string | null) {
    return Effect.runSync(
      this.effects.save(path, text, version).pipe(Effect.mapError((error) => error.cause)),
    );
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
      let stamp: string | undefined;
      const write = Effect.acquireUseRelease(
        attempt("file.stage", () => openSync(temp, "wx", stat.mode)),
        (fd) =>
          attempt("file.write", () => {
            stamp = identity(fstatSync(fd, { bigint: true }));
            if (stage && side) stage(path, name, stamp, side);
            writeFileSync(fd, bytes);
          }),
        (fd) => attempt("file.close", () => closeSync(fd)),
      );
      return write.pipe(
        Effect.andThen(
          attempt("file.publish", () => {
            const current = readFileSync(this.target(path));
            if (versionOf(current) !== version) throw new Error("Conflict: file changed on disk");
            decode(current);
            if (identity(lstatSync(temp, { bigint: true })) !== stamp)
              throw Error("Temporary file changed");
            renameSync(temp, file);
            return { version: versionOf(bytes) };
          }),
        ),
        Effect.onError(() =>
          Effect.sync(() => {
            const remaining = lstatSync(temp, { bigint: true, throwIfNoEntry: false });
            if (remaining && identity(remaining) === stamp) unlinkSync(temp);
          }),
        ),
      );
    }
    return Effect.succeed({ version: versionOf(bytes) });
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
        Effect.runSync(
          this.effects
            .save(
              row.path,
              text,
              previous === null ? null : versionOf(Buffer.from(previous)),
              row.createMode,
              stage,
              side,
            )
            .pipe(Effect.mapError((error) => error.cause)),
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

  git() {
    return runWorkspace(this.checkout.status());
  }
  commitChanges(limit: number) {
    return runWorkspace(this.checkout.commitChanges(limit));
  }
  recentSubjects() {
    return runWorkspace(this.checkout.recentSubjects());
  }
  remoteBranches() {
    return runWorkspace(this.checkout.remoteBranches());
  }
  comparison(base: string) {
    return runWorkspace(this.checkout.comparison(base));
  }
  branchChanges(base: string, limit: number) {
    return runWorkspace(this.checkout.branchChanges(base, limit));
  }
  branches() {
    return runWorkspace(this.checkout.branches());
  }
  branchAction(action: BranchAction) {
    return runWorkspace(this.checkout.branchAction(action));
  }
  checkoutPull(checkout: PullCheckout) {
    return runWorkspace(this.checkout.checkoutPull(checkout));
  }
  push(head: string, branch?: string) {
    return runWorkspace(this.checkout.push(head, branch));
  }
  /** Stops a push that is on its way. What the remote took already stays there. */
  cancelPush() {
    return this.checkout.cancelPush();
  }
  gitAction(action: GitAction) {
    return runWorkspace(this.checkout.gitAction(action));
  }

  sourceFiles(request: SourceRequest) {
    return sourceFiles(this.target("", "directory"), request);
  }

  indexIndentation(path: string) {
    return runWorkspace(this.checkout.indexIndentation(path));
  }
  diff(path: string, scope?: GitScope, from?: string | null) {
    return runWorkspace(this.checkout.diff(path, scope, from));
  }
}

function makeCheckout(
  git: Git["Service"],
  trees: Worktrees["Service"],
  target: (path: string, kind?: "file" | "directory") => string,
  files: ReturnType<typeof makeWorkspaceFiles>,
) {
  let counted: { revision: string; lines: Effect.Effect<Repo["lines"], never, Git> } | undefined;
  let pushing: AbortController | undefined;
  const root = attempt("git.root", () => target("", "directory"));
  const provide = <A>(work: Effect.Effect<A, WorkspaceError, Git | Worktrees>) =>
    work.pipe(Effect.provideService(Git, git), Effect.provideService(Worktrees, trees));
  const read = <A>(work: (root: string) => Effect.Effect<A, WorkspaceError, Git>) =>
    provide(Effect.flatMap(root, work));
  const change = <A>(work: (root: string) => Effect.Effect<A, WorkspaceError, Git | Worktrees>) =>
    provide(Effect.flatMap(root, (path) => mutate(path, work(path))));
  const status = Effect.fn("WorkspaceGit.status")(function* (root: string) {
    const repo = yield* gitStatusEffect(root, target);
    if (!repo.checkout?.head) return repo;
    const base = yield* reviewBaseEffect(root, repo.branch).pipe(Effect.orElseSucceed(() => undefined));
    const revision = JSON.stringify([repo.checkout.revision, base]);
    if (counted?.revision !== revision) {
      const lines = yield* Effect.cached(
        changedLinesEffect(root, repo, target, base).pipe(Effect.orElseSucceed(() => undefined)),
      );
      counted = { revision, lines };
    }
    return { ...repo, lines: yield* counted.lines };
  });
  return {
    status: () => read(status),
    commitChanges: (limit: number) => read((root) => commitChangesEffect(root, target, limit)),
    recentSubjects: () => read(recentSubjectsEffect),
    remoteBranches: () => read(remoteBranchesEffect),
    comparison: (base: string) => read((root) => comparisonEffect(root, base)),
    branchChanges: (base: string, limit: number) =>
      read((root) => branchChangesEffect(root, base, limit)),
    branches: () => read(branchesEffect),
    branchAction: (action: BranchAction) => change((root) => branchActionEffect(root, action)),
    checkoutPull: (checkout: PullCheckout) => change((root) => checkoutPullEffect(root, checkout)),
    push: (head: string, branch?: string) =>
      change((root) =>
        Effect.acquireUseRelease(
          Effect.sync(() => (pushing = new AbortController())),
          (controller) => pushBranchEffect(root, head, branch, controller.signal),
          () =>
            Effect.sync(() => {
              pushing = undefined;
            }),
        ),
      ),
    cancelPush() {
      pushing?.abort();
      return !!pushing;
    },
    gitAction: (action: GitAction) =>
      change((root) =>
        Effect.gen(function* () {
          if (
            action.kind === "stageHunk" ||
            action.kind === "unstageHunk" ||
            action.kind === "stageLines" ||
            action.kind === "unstageLines"
          )
            yield* files.read(action.path);
          return yield* applyGitActionEffect(root, action, target);
        }),
      ),
    indexIndentation: (path: string) =>
      read((root) =>
        Effect.gen(function* () {
          yield* attempt("git.path", () => target(path));
          const bytes = yield* indexBytesEffect(root, path, MAX_BYTES);
          if (!bytes) return null;
          try {
            const { label, tabSize } = detectIndentation(decode(bytes), path);
            return { label, tabSize };
          } catch {
            return null;
          }
        }),
      ),
    diff: (path: string, scope?: GitScope, from?: string | null) =>
      read((root) =>
        Effect.gen(function* () {
          const file = yield* attempt("git.path", () => target(path));
          if (scope === "staged") {
            if (from != null) yield* attempt("git.from", () => target(from));
            return yield* gitDiffEffect(root, path, scope, from ?? undefined);
          }
          if (scope !== undefined && scope !== "unstaged")
            return yield* refused("git.diff", "Invalid Git scope");
          if (yield* attempt("git.stat", () => lstatSync(file, { throwIfNoEntry: false })))
            yield* files.read(path);
          return yield* gitDiffEffect(root, path, scope);
        }),
      ),
  };
}

export class WorkspaceGit extends Context.Service<WorkspaceGit, ReturnType<typeof makeCheckout>>()(
  "w-code/WorkspaceGit",
) {
  static layer = (root: string) =>
    Layer.effect(
      WorkspaceGit,
      Effect.gen(function* () {
        const git = yield* Git;
        const trees = yield* Worktrees;
        return yield* attempt("git.root", () => new Workspace(root, git, trees).checkout);
      }),
    );
}

type TextFile = { text: string; version: string; mode?: number };

function makeWorkspaceFiles(
  target: (path: string, kind?: "file" | "directory", directories?: Set<string>) => string,
  saveNow: (
    path: string,
    text: string,
    version: string | null,
    createMode?: number | null,
    stage?: Stage,
    side?: "before" | "after",
  ) => Effect.Effect<{ version: string }, WorkspaceError>,
) {
  const resolve = (path: string, directories?: Set<string>) =>
    attempt("file.resolve", () => target(path, "file", directories));
  const readText = Effect.fn("WorkspaceFiles.readText")(function* (file: string) {
    const bytes = yield* io("file.read", () =>
      Bun.file(file)
        .slice(0, MAX_BYTES + 1)
        .bytes(),
    );
    return yield* attempt("file.decode", () => ({ text: decode(bytes), version: versionOf(bytes) }));
  });
  const read = (path: string) => Effect.flatMap(resolve(path), readText);
  const list = Effect.fn("WorkspaceFiles.list")(function* (path = "") {
    const directory = yield* attempt("file.directory", () => target(path, "directory"));
    const entries = yield* io("file.list", () => readdir(directory, { withFileTypes: true }));
    return entries
      .filter((e) => validName(e.name) && (e.isDirectory() || e.isFile()))
      .map((e) => ({
        name: e.name,
        path: path ? path + "/" + e.name : e.name,
        directory: e.isDirectory(),
      }))
      .sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
  });
  const readCheckpointBatch = Effect.fn("WorkspaceFiles.readCheckpointBatch")(function* (
    paths: string[],
  ) {
    // All parent checks sharing this set finish synchronously, before any reads can yield.
    const directories = new Set<string>();
    const checked = yield* Effect.forEach(paths, (path) => Effect.result(resolve(path, directories)));
    return yield* Effect.forEach(
      checked,
      (entry, i) =>
        Effect.gen(function* () {
          if (Result.isFailure(entry)) return yield* Effect.fail(entry.failure);
          const file = entry.success;
          const text = yield* readText(file);
          if (process.platform === "win32") return text;
          const mode = yield* attempt("file.mode", () => lstatSync(target(paths[i])).mode & 0o777);
          return { ...text, mode };
        }).pipe(
          Effect.result,
          Effect.map((outcome): PromiseSettledResult<TextFile> =>
            Result.isSuccess(outcome)
              ? { status: "fulfilled", value: outcome.success }
              : { status: "rejected", reason: outcome.failure.cause },
          ),
        ),
      { concurrency: 16 },
    );
  });
  const save = (...args: Parameters<typeof saveNow>) =>
    attempt("file.prepare", () => saveNow(...args)).pipe(Effect.flatten, Effect.uninterruptible);
  return { list, read, readCheckpointBatch, save };
}

export class WorkspaceFiles extends Context.Service<
  WorkspaceFiles,
  ReturnType<typeof makeWorkspaceFiles>
>()("w-code/WorkspaceFiles") {
  static layer = (root: string) =>
    Layer.effect(
      WorkspaceFiles,
      attempt("file.root", () => new Workspace(root).effects),
    );
}
