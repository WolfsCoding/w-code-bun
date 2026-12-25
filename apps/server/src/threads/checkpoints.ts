import type { Workspace } from "@w-code/workspace";
import type { TurnChange } from "@w-code/contracts";

export type Snapshot = {
  files: Map<string, { text: string; version: string; mode?: number }>;
  paths: Set<string>;
  incomplete: boolean;
};

/** Whether a file is one that usually holds credentials. The journal never keeps its text. */
export const holdsCredentials = (path: string) =>
  /(^|[\\/])(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|.*\.(?:key|pem|pfx))($|[\\/])/i.test(path);

// Use the project's Git ignore rules without creating objects, altering its index or touching refs.
// Only bounded text changes are retained. The journal retains the baseline until the after-snapshot commits.
export async function snapshot(
  root: string,
  workspace: Workspace,
  signal: AbortSignal,
): Promise<Snapshot | null> {
  const env = { ...process.env };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key];
  const proc = Bun.spawn(
    [
      "git",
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
  );
  const [raw, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code || proc.signalCode) return null;
  const paths = new Set(raw.split("\0").filter(Boolean));
  const files: Snapshot["files"] = new Map();
  let bytes = 0;
  let incomplete = false;
  const end = performance.now() + 3000;
  for (const path of paths) {
    if (signal.aborted) return null;
    if (files.size >= 3000 || bytes >= 16 * 1024 * 1024 || performance.now() > end) {
      incomplete = true;
      break;
    }
    if (holdsCredentials(path)) {
      incomplete = true;
      continue;
    }
    try {
      const file = await workspace.readCheckpoint(path);
      bytes += Buffer.byteLength(file.text);
      files.set(path, file);
    } catch (error) {
      // A tracked deletion still appears in ls-files. Never treat an unreadable file as deleted.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") paths.delete(path);
      else incomplete = true;
    }
  }
  return { files, paths, incomplete };
}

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
