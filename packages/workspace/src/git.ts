import { Context, Effect, Layer } from "effect";
import { attempt, io, refused, runWorkspace, workspaceMethod, type WorkspaceError } from "./effects";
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
import type { ChangeBreakdown, GitAction, GitEntry, GitScope, Repo } from "@w-code/contracts";
import { classifyChangedFile } from "./changedFileKind";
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

const gitBytesEffect = Effect.fn("Git.bytes")(function* (
  root: string,
  args: string[],
  input?: string,
  allowDifferences = false,
  signal?: AbortSignal,
  /** A copy of the repository's index, which this call may update. */
  ownIndex?: string,
) {
  yield* attempt("git.abort", () => signal?.throwIfAborted());
  const push = args[0] === "push";
  const download = args[0] === "clone" || args[0] === "fetch";
  const spawn = attempt("git.spawn", () =>
    Bun.spawn(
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
    ),
  );
  const [out, err, code] = yield* Effect.acquireUseRelease(
    spawn,
    (proc) => {
      const stop = () => stopProcess(proc);
      signal?.addEventListener("abort", stop, { once: true });
      if (signal?.aborted) stop();
      return Effect.all(
        [
          io("git.stdout", () => new Response(proc.stdout).bytes()),
          io("git.stderr", () => new Response(proc.stderr).text()),
          io("git.exit", () => proc.exited),
        ],
        { concurrency: 3 },
      ).pipe(Effect.ensuring(Effect.sync(() => signal?.removeEventListener("abort", stop))));
    },
    (proc) =>
      Effect.promise(async () => {
        if (proc.exitCode === null && !proc.signalCode) await stopProcess(proc);
        await proc.exited;
      }),
  );
  if (code === 0 || (code === 1 && allowDifferences)) return out;
  if (args[0] === "status" && code === 128 && err.includes("not a git repository"))
    return new Uint8Array();
  return yield* refused("git.exit", err.trim() || "Git command failed");
});

export const gitEffect = (...args: Parameters<typeof gitBytesEffect>) =>
  Effect.map(gitBytesEffect(...args), (bytes) => new TextDecoder().decode(bytes));

export const git = workspaceMethod(gitEffect);

/** Only active checkouts have entries. Failed acquisition never releases another action's lock. */
export function makeGit() {
  const active = new Set<string>();
  const exclusive = <A, E, R>(root: string, work: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      attempt("git.lock", () => {
        const path = realpathSync.native(root);
        const key = process.platform === "win32" ? path.toLowerCase() : path;
        if (active.has(key)) throw Error("A Git action is already running.");
        active.add(key);
        return key;
      }),
      () => work,
      (key) =>
        Effect.sync(() => {
          active.delete(key);
        }),
    );
  return { exclusive, run: gitEffect, bytes: gitBytesEffect };
}

export class Git extends Context.Service<Git, ReturnType<typeof makeGit>>()("w-code/Git") {
  static live = makeGit();
  static layer = Layer.succeed(Git, Git.live);
}

export const command = (...args: Parameters<typeof gitEffect>) =>
  Effect.flatMap(Git, (service) => service.run(...args));

export const gitMethod =
  <Args extends unknown[], A>(method: (...args: Args) => Effect.Effect<A, WorkspaceError, Git>) =>
  (...args: Args) =>
    runWorkspace(Effect.provideService(method(...args), Git, Git.live));

export const mutate = <A, R>(root: string, work: Effect.Effect<A, WorkspaceError, R>) =>
  Effect.flatMap(Git, (service) => service.exclusive(root, Effect.uninterruptible(work)));

export const ignoredPathsEffect = Effect.fn("Git.ignoredPaths")(function* (root: string) {
  const paths = yield* gitEffect(root, [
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
});
export const ignoredPaths = workspaceMethod(ignoredPathsEffect);
export const checkIgnoredPathsEffect = Effect.fn("Git.checkIgnoredPaths")(function* (
  root: string,
  paths: string[],
  ...flags: "--no-index"[]
) {
  if (!paths.length) return new Set<string>();
  const args = ["check-ignore", ...flags, "--stdin", "-z"];
  const result = yield* command(root, args, paths.join("\0") + "\0", true);
  return new Set(result.split("\0"));
});
export const checkIgnoredPaths = gitMethod(checkIgnoredPathsEffect);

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
export const trackedPathsEffect = Effect.fn("Git.trackedPaths")(function* (root: string) {
  const files = yield* command(root, ["ls-files", "-z", "--cached", "--", "."]).pipe(
    Effect.catch((failure) => {
      if (failure.message.includes("not a git repository")) return Effect.succeed("");
      // The full index can exceed the output limit. Ask for the smaller subset then.
      return command(root, ["ls-files", "-z", "--cached", "--ignored", "--exclude-standard"]);
    }),
  );
  const found = new Set<string>();
  for (let path of files.split("\0"))
    for (; path && !found.has(path); path = path.slice(0, Math.max(0, path.lastIndexOf("/"))))
      found.add(path);
  return found;
});
export const trackedPaths = gitMethod(trackedPathsEffect);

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
export const savingStatusEffect = Effect.fn("Git.savingStatus")(function* (root: string) {
  const find = ["rev-parse", "--path-format=absolute", "--git-path", "index"];
  const index = (yield* command(root, find)).trimEnd();
  return yield* Effect.acquireUseRelease(
    io("index.temp", () => mkdtemp(join(tmpdir(), "w-code-index-"))),
    (folder) =>
      Effect.gen(function* () {
        const copy = join(folder, "index");
        const before = yield* attempt("index.stat", () => lstatSync(index));
        const bytes = yield* io("index.read", () => readFile(index));
        // Saving would drop the file monitor the user set up, which W Code leaves out.
        if (bytes.includes("FSMN")) return yield* command(root, [...statusArgs, "."]);
        yield* io("index.copy", () => writeFile(copy, bytes));
        yield* attempt("index.timestamp", () => keepTime(copy, before));
        const raw = yield* command(root, [...statusArgs, "."], undefined, false, undefined, copy);
        const refreshed = yield* io("index.refreshed", () => readFile(copy));
        if (!refreshed.equals(bytes)) {
          const written = yield* attempt("index.stat", () => lstatSync(copy));
          yield* replaceIndex(index, before, refreshed, written);
        }
        return raw;
      }),
    (folder) => io("index.cleanup", () => rm(folder, { recursive: true, force: true })),
  );
});
export const savingStatus = gitMethod(savingStatusEffect);
/** Git reads a file again when it is not older than the index, so a copy must never look newer. */
const keepTime = (path: string, { mtimeMs }: Stats) =>
  utimesSync(path, Math.floor(mtimeMs) / 1000, Math.floor(mtimeMs) / 1000);
/** Changes the index the way Git does, unless Git changed it since or is about to. */
function replaceIndex(index: string, before: Stats, bytes: Uint8Array, written: Stats) {
  const lock = index + ".lock";
  // A failed exclusive open must never clean up somebody else's lock.
  return Effect.acquireUseRelease(
    attempt("index.lock", () => openSync(lock, "wx", before.mode)),
    (fd) =>
      Effect.gen(function* () {
        yield* attempt("index.write", () => {
          try {
            writeFileSync(fd, bytes);
          } finally {
            closeSync(fd);
          }
        });
        yield* attempt("index.publish", () => {
          keepTime(lock, written);
          const { ino, size, mtimeMs } = lstatSync(index);
          if (ino !== before.ino || size !== before.size || mtimeMs !== before.mtimeMs)
            throw Error("The index changed");
          renameSync(lock, index);
        });
      }),
    (_, exit) =>
      exit._tag === "Failure"
        ? attempt("index.unlock", () => rmSync(lock, { force: true }))
        : Effect.void,
  ).pipe(Effect.uninterruptible, Effect.ignore);
}

const rawStatus = Effect.fn("Git.rawStatus")(function* (root: string) {
  const start = performance.now();
  const plain = command(root, [...statusArgs, "."]);
  return yield* (
    slowRoots.has(root) ? savingStatusEffect(root).pipe(Effect.catch(() => plain)) : plain
  ).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        if (performance.now() - start > SLOW_STATUS) slowRoots.add(root);
        else slowRoots.delete(root);
      }),
    ),
  );
});

export const gitStatusEffect = Effect.fn("Git.gitStatus")(function* (root: string, validate: Validate) {
  const raw = yield* rawStatus(root);
  const repo: Repo = { branch: "", changes: [] };
  if (!raw) return repo;
  if (!raw.endsWith("\0")) return yield* refused("git.validate", "Incomplete Git status");
  const records = raw.split("\0");
  const prefix = !existsSync(join(root, ".git"))
    ? (yield* command(root, ["rev-parse", "--show-prefix"])).replace(/\r?\n$/, "")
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
});
export const gitStatus = gitMethod(gitStatusEffect);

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

/** Compare the working tree with the common ancestor, including committed and pending edits. */
export const changedLinesEffect = Effect.fn("Git.changedLines")(function* (
  root: string,
  { changes, checkout }: Repo,
  validate: Validate,
  base?: { baseRef: string; tip: string },
) {
  const created = changes.filter(({ status }) => status === "??");
  if (!checkout?.head || created.length > MAX_COUNTED_FILES) return;
  const common =
    base && base.tip !== checkout.head
      ? yield* command(root, ["merge-base", "--end-of-options", base.tip, checkout.head]).pipe(
          Effect.map((out) => out.trim()),
          Effect.orElseSucceed(() => undefined),
        )
      : base?.tip;
  let added = 0;
  let removed = 0;
  const empty = () => ({ added: 0, removed: 0 });
  const breakdown: ChangeBreakdown = {
    code: empty(), tests: empty(), mocks: empty(), generated: empty(), docs: empty(),
  };
  const count = (path: string, plus: number, minus: number) => {
    const bucket = breakdown[classifyChangedFile(path)];
    bucket.added += plus;
    bucket.removed += minus;
    added += plus;
    removed += minus;
  };
  // Keep the output bounded on large checkouts. Otherwise one diff supplies both totals and
  // the file kinds for the thread card. -z leaves tabs and newlines in filenames intact.
  const detailed = changes.length <= MAX_COUNTED_FILES;
  const args = detailed ? ["--numstat", "-z", "--relative"] : ["--shortstat"];
  const stat = yield* command(root, [...diffArgs, ...args, common || checkout.head, "--", "."]);
  if (detailed) {
    const records = stat.split("\0");
    for (let i = 0; i < records.length - 1; i++) {
      const record = records[i];
      const first = record.indexOf("\t");
      const second = record.indexOf("\t", first + 1);
      // A rename has an empty name followed by the old and new names in separate fields.
      let path = record.slice(second + 1);
      if (!path) {
        i += 2;
        path = records[i];
      }
      if (!path || first < 0 || second < 0 || record.startsWith("-")) continue;
      count(path, Number(record.slice(0, first)), Number(record.slice(first + 1, second)));
    }
  } else {
    added = Number(/(\d+) insertion/.exec(stat)?.[1] ?? 0);
    removed = Number(/(\d+) deletion/.exec(stat)?.[1] ?? 0);
  }
  for (const { path } of created) {
    // It can be removed between status and counting.
    const lines = yield* io("git.countLines", () => linesOf(validate(path))).pipe(
      Effect.orElseSucceed(() => 0),
    );
    count(path, lines, 0);
  }
  return {
    added,
    removed,
    ...(common && base && { baseRef: base.baseRef }),
    ...(detailed && (added || removed) ? { breakdown } : {}),
  };
});
export const changedLines = gitMethod(changedLinesEffect);

// Resolve a single regular stage-zero entry. Read by object ID so a concurrent
// index update cannot change the blob between checking its size and reading it.
export const indexBytesEffect = Effect.fn("Git.indexBytes")(function* (
  root: string,
  path: string,
  maxBytes: number,
) {
  const entry = yield* command(root, ["ls-files", "--stage", "-z", "--", path]);
  const match = /^100(?:644|755) ([0-9a-f]{40}(?:[0-9a-f]{24})?) 0\t/.exec(entry);
  if (!match || entry.slice(match[0].length) !== path + "\0") return null;
  const size = Number(yield* command(root, ["cat-file", "-s", match[1]]));
  if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) return null;
  return yield* (yield* Git).bytes(root, ["cat-file", "blob", match[1]]);
});
export const indexBytes = gitMethod(indexBytesEffect);

export const gitDiffEffect = Effect.fn("Git.gitDiff")(function* (
  root: string,
  path: string,
  scope?: GitScope,
  from?: string,
) {
  if (scope === "staged")
    return yield* command(root, [...patchArgs, "--cached", "--", ...(from ? [from] : []), path]);
  const status = yield* command(root, [...statusArgs, path]);
  if (!status.split("\0").some((row) => row && !row.startsWith("#"))) return "";
  if (status.includes("\0? ") || (!scope && status.startsWith("# branch.oid (initial)"))) {
    if (!existsSync(join(root, path))) return "";
    return yield* command(root, [...diffArgs, "--no-index", "--", "/dev/null", path], undefined, true);
  }
  return yield* command(root, [...(scope ? patchArgs : [...diffArgs, "HEAD"]), "--", path]);
});
export const gitDiff = gitMethod(gitDiffEffect);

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
export const commitChangesEffect = Effect.fn("Git.commitChanges")(function* (
  root: string,
  validate: Validate,
  limit: number,
) {
  const { branch, checkout } = yield* gitStatusEffect(root, validate);
  if (!checkout) return yield* refused("git.validate", "This folder is not a Git repository.");
  const staged = checkout.staged.length > 0;
  const entries = staged ? checkout.staged : checkout.unstaged;
  const described = yield* describeEntriesEffect(entries, limit, ({ path, from, status }) => {
    if (staged) return gitDiffEffect(root, path, "staged", from);
    return status === "?"
      ? command(root, [...diffArgs, "--no-index", "--", "/dev/null", path], undefined, true)
      : command(root, [...patchArgs, "--", path]);
  });
  return { branch, ...described };
});
export const commitChanges = gitMethod(commitChangesEffect);

/** Reads the patch of each file on its own, and never of one that may hold secrets. */
export const describeEntriesEffect = Effect.fn("Git.describeEntries")(function* (
  entries: GitEntry[],
  limit: number,
  read: (entry: GitEntry) => Effect.Effect<string, WorkspaceError, Git>,
) {
  // A secrets file moved by hand shows as a deleted file and a new one, so with such a file
  // gone, any new file may hold what it held.
  const moved = entries.some((entry) => entry.status === "D" && looksSecret(entry.path));
  const secret = (entry: GitEntry) =>
    looksSecret(entry.path) ||
    looksSecret(entry.from ?? "") ||
    (moved && (entry.status === "?" || entry.status === "A"));
  const shown = entries.filter((entry) => !secret(entry) && !entry.unavailable);
  const diff = (entry: GitEntry) => read(entry).pipe(Effect.orElseSucceed(() => undefined));
  const files: string[] = [];
  let patch = "";
  for (let i = 0; i < shown.length; i += 8) {
    const batch = shown.slice(i, i + 8);
    const texts = patch.length < limit ? yield* Effect.forEach(batch, diff, { concurrency: 8 }) : [];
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
});
export const describeEntries = gitMethod(
  (entries: GitEntry[], limit: number, read: (entry: GitEntry) => Promise<string>) =>
    describeEntriesEffect(entries, limit, (entry) => io("git.describe", () => read(entry))),
);

/** The subjects of the latest commits, as examples of how this repository writes them. */
export const recentSubjectsEffect = Effect.fn("Git.recentSubjects")(function* (root: string) {
  const log = ["log", "-n", "20", "--no-merges", "--no-show-signature", "--encoding=UTF-8"];
  const text = yield* command(root, [...log, "--pretty=format:%s"]).pipe(Effect.orElseSucceed(() => ""));
  return text.split("\n").filter(Boolean);
});
export const recentSubjects = gitMethod(recentSubjectsEffect);

export const pending = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "rebase-apply",
  "rebase-merge",
  "sequencer",
  "BISECT_LOG",
];

export const applyGitActionEffect = Effect.fn("Git.applyGitAction")(function* (
  root: string,
  action: GitAction,
  validate: Validate,
) {
  const top = (yield* command(root, ["rev-parse", "--show-toplevel"])).trimEnd();
  if ((yield* attempt("git.root", () => realpathSync(top))) !== root || !existsSync(join(root, ".git")))
    return yield* refused("git.validate", "Open the repository root first.");
  const dir = (yield* command(root, ["rev-parse", "--absolute-git-dir"])).trimEnd();
  if (pending.some((name) => existsSync(join(dir, name))))
    return yield* refused("git.validate", "Finish the current Git operation first.");
  const verify = Effect.gen(function* () {
    const { checkout } = yield* gitStatusEffect(root, validate);
    if (!checkout || checkout.revision !== action.revision)
      return yield* refused("git.validate", "Git status changed. Review the files and try again.");
    if (checkout.readOnly) return yield* refused("git.validate", checkout.readOnly);
    return checkout;
  });
  const checkout = yield* verify;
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
      return yield* refused("git.validate", "Select a modified text file.");
    const patch = textHunks(entry, yield* gitDiffEffect(root, entry.path, scope));
    if (!patch)
      return yield* refused(
        "git.validate",
        "Hunk changed or unavailable. Review the file and try again.",
      );
    let verified: string;
    if ("hunks" in action) {
      if (
        (action.kind !== "stageLines" && action.kind !== "unstageLines") ||
        Object.keys(action).some((key) => !["kind", "path", "revision", "hunks"].includes(key))
      )
        return yield* refused("git.validate", "Invalid hunk selection.");
      verified = yield* io("git.patch", () => selectedPatch(patch, scope, action.hunks));
    } else if (action.kind === "stageLines" || action.kind === "unstageLines") {
      const { hunk, hunkId, lines } = action;
      verified = yield* io("git.patch", () => selectedPatch(patch, scope, [{ hunk, hunkId, lines }]));
    } else {
      const hunk = patch.hunks[action.hunk];
      if (
        !Number.isSafeInteger(action.hunk) ||
        !hunk ||
        (yield* io("git.hunk", () => hunkId(scope, patch.header, hunk))) !== action.hunkId
      )
        return yield* refused(
          "git.validate",
          "Hunk changed or unavailable. Review the file and try again.",
        );
      verified = patch.header + isolatedHunk(hunk, reverse);
    }
    yield* verify;
    yield* command(
      root,
      ["apply", "--cached", "--whitespace=nowarn", ...(reverse ? ["--reverse"] : []), "-"],
      verified,
    );
    return true;
  }
  if (action.kind === "commit") {
    if (!checkout.staged.length)
      return yield* refused("git.validate", "Stage changes before committing.");
    if (typeof action.message !== "string" || !action.message.trim() || action.message.includes("\0"))
      return yield* refused("git.validate", "Enter a commit message.");
    const { author, signOff, whitespace, todos } = action.options;
    const args = ["commit"];
    if (author?.trim()) {
      if (!/^[^<>\r\n\0]+\s+<[^<>\s\0]+>$/.test(author.trim()))
        return yield* refused("git.validate", "Enter an author as Name <email>.");
      args.push("--author=" + author.trim());
    }
    if (signOff === true) args.push("--signoff");
    if (whitespace) yield* command(root, [...diffArgs, "--cached", "--check", "--"]);
    if (
      todos &&
      /^\+(?!\+\+ ).*\b(?:TODO|FIXME)\b/im.test(
        yield* command(root, [...diffArgs, "--cached", "-U0", "--"]),
      )
    ) {
      return yield* refused("git.validate", "The changes introduce a TODO or FIXME.");
    }
    if (whitespace || todos) yield* verify;
    yield* command(root, [...args, "-F", "-"], action.message.trim());
    return true;
  }
  if (
    (action.kind !== "stage" && action.kind !== "unstage") ||
    !Array.isArray(action.paths) ||
    !action.paths.length
  )
    return yield* refused("git.validate", "Select changed files.");
  const stage = action.kind === "stage";
  const entries = new Map(
    (stage ? checkout.unstaged : checkout.staged).map((entry) => [entry.path, entry]),
  );
  const files = new Set<string>();
  for (const path of action.paths) {
    const entry = entries.get(path);
    if (!entry || entry.unavailable)
      return yield* refused("git.validate", entry?.unavailable || "Select changed files.");
    files.add(path);
    if (entry.status === "R" && entry.from) files.add(entry.from);
  }
  const args = stage ? ["add"] : ["reset", "-q"];
  // Literal, NUL-delimited paths also work before the first commit and never reset working files.
  yield* command(
    root,
    [...args, "--pathspec-from-file=-", "--pathspec-file-nul"],
    [...files].join("\0") + "\0",
  );
  return true;
});
export const applyGitAction = gitMethod((...args: Parameters<typeof applyGitActionEffect>) =>
  mutate(args[0], applyGitActionEffect(...args)),
);
