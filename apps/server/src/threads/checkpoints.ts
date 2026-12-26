import { Effect } from "effect";
import { asyncMethod, persist, persistAsync } from "./persistence";
import { Workspace } from "@w-code/workspace";
import { gitProgram } from "@w-code/workspace/gitProgram";
import type { TurnChange } from "@w-code/contracts";

export type Snapshot = {
  files: Map<string, { text: string; version: string; mode?: number }>;
  paths: Set<string>;
  incomplete: boolean;
};

/** Whether a file is one that usually holds credentials. The journal never keeps its text. */
export const holdsCredentials = (path: string) =>
  /(^|[\\/])(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|.*\.(?:key|pem|pfx))($|[\\/])/i.test(path);

const readBatch = Workspace.prototype.readCheckpointBatch;

// Use the project's Git ignore rules without creating objects, altering its index or touching refs.
// Only bounded text changes are retained. The journal retains the baseline until the after-snapshot commits.
export const snapshotEffect = Effect.fn("TurnJournal.snapshot")(function* (
  root: string,
  workspace: Workspace,
  signal: AbortSignal,
) {
  if (signal.aborted) return null;
  const env = { ...process.env };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key];
  const spawn = persist("snapshot.spawn", () =>
    Bun.spawn(
      [
        gitProgram(),
        "--no-optional-locks",
        "-c",
        "core.fsmonitor=false",
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        ".",
      ],
      {
        cwd: root,
        env,
        stdout: "pipe",
        stderr: "ignore",
        stdin: "ignore",
        timeout: 3000,
        maxBuffer: 4 * 1024 * 1024,
      },
    ),
  );
  const [raw, code, killed] = yield* Effect.acquireUseRelease(
    spawn,
    (proc) =>
      Effect.gen(function* () {
        const stop = () => proc.kill();
        signal.addEventListener("abort", stop, { once: true });
        if (signal.aborted) stop();
        const [raw, code] = yield* Effect.all(
          [
            persistAsync("snapshot.stdout", () => new Response(proc.stdout).text()),
            persistAsync("snapshot.exit", () => proc.exited),
          ],
          { concurrency: 2 },
        ).pipe(Effect.ensuring(Effect.sync(() => signal.removeEventListener("abort", stop))));
        return [raw, code, proc.signalCode] as const;
      }),
    (proc) =>
      Effect.promise(async () => {
        if (proc.exitCode === null && !proc.signalCode) proc.kill();
        await proc.exited;
      }),
  );
  if (code || killed || signal.aborted) return null;
  const paths = new Set(raw.split("\0").filter(Boolean));
  const files: Snapshot["files"] = new Map();
  let bytes = 0;
  let incomplete = false;
  const end = performance.now() + 3000;
  const readable = [...paths].filter((path) => !holdsCredentials(path));
  if (readable.length < paths.size) incomplete = true;
  // Read one after another, a large repository takes seconds before every turn.
  for (let i = 0; i < readable.length; i += 16) {
    const batch = readable.slice(i, i + 16);
    // Keep injected readers, but run the built-in reader in this fiber and scope.
    const read = yield* workspace.readCheckpointBatch === readBatch
      ? workspace.effects.readCheckpointBatch(batch)
      : persistAsync("snapshot.read", () => workspace.readCheckpointBatch(batch));
    if (signal.aborted) return null;
    for (const [index, path] of batch.entries()) {
      if (files.size >= 3000 || bytes >= 16 * 1024 * 1024 || performance.now() > end)
        return { files, paths, incomplete: true };
      const result = read[index];
      if (result.status === "fulfilled") {
        bytes += Buffer.byteLength(result.value.text);
        files.set(path, result.value);
      }
      // A tracked deletion still appears in ls-files. Never treat an unreadable file as deleted.
      else if ((result.reason as NodeJS.ErrnoException).code === "ENOENT") paths.delete(path);
      else incomplete = true;
    }
  }
  return { files, paths, incomplete } satisfies Snapshot;
});

export const snapshot = asyncMethod(snapshotEffect);

export function changes(before: Snapshot, after: Snapshot) {
  const files: TurnChange[] = [];
  for (const path of new Set([...before.files.keys(), ...after.files.keys()])) {
    const old = before.files.get(path);
    const next = after.files.get(path);
    if (
      old?.version === next?.version ||
      (!old && before.paths.has(path)) ||
      (!next && after.paths.has(path))
    )
      continue;
    files.push({
      path,
      before: old?.text ?? null,
      after: next?.text ?? null,
      createMode: !old || !next ? (old ?? next)?.mode : undefined,
      version: next?.version ?? null,
    });
  }
  return {
    files,
    coverage:
      (before.incomplete || after.incomplete ? "Partial snapshot. " : "") +
      "Git-visible text files only. Changes may include concurrent edits.",
  };
}
