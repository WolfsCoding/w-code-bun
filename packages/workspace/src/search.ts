import { Effect, Fiber, type Scope } from "effect";
import { attempt, type WorkspaceError } from "./effects";
import ignore from "ignore";
import type { Workspace } from ".";
import type { SearchOptions, SearchResults } from "@w-code/contracts/search";
import { createTextSearch } from "./searchText";
import { ignoredPathsEffect } from "./git";

const excludedFolders = new Set([
  "node_modules",
  ".hutch",
  "build",
  "dist",
  "out",
  ".next",
  "coverage",
  "target",
]);
/** How many files are read at once. One after another takes minutes in a large repository. */
const READ_AHEAD = 32;
// A bare glob applies at any depth. "./" anchors to this checkout. Keep brace lists intact.
function patterns(input = "") {
  const globs = input
    .split(/,(?![^{}]*\})/)
    .map((s) => s.trim().replaceAll("\\", "/").replace(/\/$/, ""))
    .filter(Boolean)
    .map((s) => {
      const pattern = s.startsWith("./") ? s.slice(2) : "**/" + s;
      return new Bun.Glob(process.platform === "win32" ? pattern.toLowerCase() : pattern);
    });
  return (path: string) =>
    globs.some((glob) => glob.match(process.platform === "win32" ? path.toLowerCase() : path));
}

type Rules = { offset: number; matcher: ignore.Ignore }[];
function decision(rules: Rules, path: string) {
  for (const { offset, matcher } of rules) {
    const result = matcher.test(path.slice(offset));
    if (result.ignored || result.unignored) return result.ignored;
  }
}

export const searchEffect = Effect.fn("Workspace.search")(function* (
  ws: Pick<Workspace["effects"], "read" | "list">,
  root: string,
  options: SearchOptions,
  legacy = false,
) {
  const results: SearchResults = { groups: [], truncated: false };
  if (!options.query.trim()) return results;
  const { scan, include, exclude } = yield* attempt("search.compile", () => ({
    ...createTextSearch(options, results, legacy),
    include: patterns(options.include),
    exclude: patterns(options.exclude),
  }));
  const bufferPaths = new Set(options.bufferPaths);
  const scope = options.paths && new Set(options.paths);
  function parents(paths?: Set<string>) {
    const folders = new Set<string>();
    for (const path of paths ?? []) {
      for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1))
        folders.add(path.slice(0, i));
    }
    return folders;
  }
  const folders = parents(scope);
  const bufferFolders = parents(bufferPaths);
  let diskFull = false;
  const useIgnore = options.useIgnore !== false;
  const ignored = useIgnore
    ? yield* ignoredPathsEffect(root).pipe(Effect.orElseSucceed(() => new Set<string>()))
    : new Set<string>();
  const reading: { path: string; file: Fiber.Fiber<{ text: string; version: string } | null> }[] = [];
  /** Scans the file that has waited longest. True when there is nothing left to look for. */
  const scanNext = Effect.gen(function* () {
    const { path, file } = reading.shift()!;
    const read = yield* Fiber.join(file);
    if (!read) return false;
    if (bufferPaths.delete(path)) {
      (results.bufferPaths ??= []).push(path);
      return diskFull && !bufferPaths.size;
    }
    if (diskFull || !scan(path, read.text, read.version)) return false;
    diskFull = results.truncated = true;
    return !bufferPaths.size;
  });
  const visit = Effect.fnUntraced(function* (
    dir: string,
    git: Rules,
    local: Rules,
    included: boolean,
  ): Effect.fn.Return<boolean, WorkspaceError, Scope.Scope> {
    const entries = yield* ws.list(dir);
    if (useIgnore) {
      for (const entry of entries) {
        if (entry.name !== ".gitignore" && entry.name !== ".ignore") continue;
        const file = yield* ws.read(entry.path).pipe(Effect.orElseSucceed(() => null));
        if (!file) continue;
        const rule = {
          offset: dir ? dir.length + 1 : 0,
          matcher: ignore({ ignorecase: process.platform === "win32" }).add(file.text),
        };
        if (entry.name === ".ignore") local = [rule, ...local];
        else git = [rule, ...git];
      }
    }
    for (const { path, name, directory } of entries) {
      if (scope && !(directory ? folders : scope).has(path)) continue;
      // Reaching the disk cap must not hide an open file later in the tree.
      if (diskFull && !(directory ? bufferFolders : bufferPaths).has(path)) continue;
      if (exclude(path)) continue;
      const inScope = included || include(path);
      if (!directory && !inScope) continue;
      const key = directory ? path + "/" : path;
      if (
        useIgnore &&
        (decision(local, key) ??
          decision(git, key) ??
          (ignored.has(key) || (directory && excludedFolders.has(name))))
      )
        continue;
      if (directory) {
        if (
          yield* visit(path, git, local, inScope).pipe(
            Effect.catch((failure) => {
              const code = (failure.cause as NodeJS.ErrnoException)?.code;
              return code === "EACCES" || code === "ENOENT"
                ? Effect.succeed(false)
                : Effect.fail(failure);
            }),
          )
        )
          return true;
        continue;
      }
      // Keep scan order deterministic. The parent interrupts outstanding reads on early return.
      const file = yield* Effect.forkScoped(ws.read(path).pipe(Effect.orElseSucceed(() => null)), {
        startImmediately: true,
      });
      reading.push({ path, file });
      if (reading.length === READ_AHEAD && (yield* scanNext)) return true;
    }
    return false;
  });
  let done = yield* visit("", [], [], !options.include?.trim());
  while (!done && reading.length) done = yield* scanNext;
  if (done) results.truncated = true;
  return results;
}, Effect.scoped);

export async function searchContents(
  ws: Workspace,
  root: string,
  options: SearchOptions,
  signal?: AbortSignal,
  legacy = false,
) {
  try {
    return await Effect.runPromise(
      searchEffect(ws.effects, root, options, legacy).pipe(Effect.mapError((error) => error.cause)),
      { signal },
    );
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  }
}
