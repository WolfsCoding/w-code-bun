import { existsSync } from "node:fs";
import { join } from "node:path";

async function git(root: string, args: string[], allowDifferences = false, input?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C" };
  // A host launched by a Git hook can otherwise point at a different checkout.
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_COMMON_DIR;
  const proc = Bun.spawn(
    [
      "git",
      "--no-optional-locks",
      ...(args[0] === "check-ignore" ? [] : ["--literal-pathspecs"]),
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.untrackedCache=false",
      ...args,
    ],
    {
      cwd: root,
      env,
      stdin: input === undefined ? "ignore" : Buffer.from(input),
      stdout: "pipe",
      stderr: "pipe",
      timeout: 10_000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code === 0 || (code === 1 && allowDifferences)) return out;
  if (code === 128 && err.includes("not a git repository")) return "";
  throw new Error(err.trim() || "Git command failed");
}

export async function ignoredPaths(root: string, paths: string[]) {
  if (!paths.length) return new Set<string>();
  const result = await git(root, ["check-ignore", "--stdin", "-z"], true, paths.join("\0") + "\0");
  return new Set(result.split("\0"));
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

export async function gitStatus(root: string) {
  const records = (await git(root, [...statusArgs, "."])).split("\0");
  // Porcelain always reports repository-relative paths, even from a subdirectory.
  const prefix =
    records[0] && !existsSync(join(root, ".git"))
      ? (await git(root, ["rev-parse", "--show-prefix"])).replace(/\r?\n$/, "")
      : "";
  let branch = "";
  const changes: { path: string; status: string }[] = [];
  for (let i = 0; i < records.length; i++) {
    const row = records[i];
    if (row.startsWith("# branch.head ")) branch = row.slice("# branch.head ".length);
    const kind = row[0];
    const fields = fieldsBeforePath[kind];
    if (!fields) continue;
    const name = row.split(" ").slice(fields).join(" ");
    if (kind === "2") i++; // Renames and copies have a second NUL-delimited source path.
    if (!name.startsWith(prefix)) continue;
    const status = kind === "?" ? "??" : row.slice(2, 4).replaceAll(".", "");
    changes.push({ path: name.slice(prefix.length), status });
  }
  return { branch, changes };
}

export async function gitDiff(root: string, path: string) {
  const status = await git(root, [...statusArgs, path]);
  if (!status.split("\0").some((row) => row && !row.startsWith("#"))) return "";
  const args = ["diff", "--no-color", "--no-ext-diff", "--no-textconv"];
  if (status.includes("\0? ") || status.startsWith("# branch.oid (initial)")) {
    if (!existsSync(join(root, path))) return "";
    return git(root, [...args, "--no-index", "--", "/dev/null", path], true);
  }
  return git(root, [...args, "HEAD", "--", path]);
}
