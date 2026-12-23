import type { RepositoryInfo, SourceControlStatus } from "../protocol";

// Host-only transport. Repository paths and GraphQL documents come from server code,
// never from the browser. The CLI keeps credentials out of the webview and app state.
export type GitHub = {
  repository: string;
  get<T>(path: string, query?: Record<string, string>): Promise<T>;
  query<T>(document: string, variables: Record<string, string | number | null>): Promise<T>;
  /** Opens a pull request. The only call that writes to GitHub. */
  createPull<T>(data: Record<string, string | boolean>): Promise<T>;
};

export function githubRepository(remote: string) {
  const match =
    /^(?:https:\/\/(?:[^/?#@\s]+@)?github\.com(?::443)?\/|(?:ssh:\/\/)?git@github\.com(?::22\/|[:/]))([a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+?)\/?$/i.exec(
      remote.trim(),
    );
  const repo = match?.[1].replace(/\.git$/i, "");
  return repo && !/^\.{0,2}$/.test(repo.split("/")[1]) ? repo : null;
}

function failure(message: string) {
  if (/rate limit|HTTP 429/i.test(message)) return Error("GitHub rate limit reached. Try again later.");
  if (/HTTP 401|auth login|bad credentials|authentication token|not logged in/i.test(message))
    return Error("Sign in to GitHub with gh auth login, then retry.");
  if (/HTTP 403|forbidden|resource not accessible/i.test(message))
    return Error("GitHub denied access. Check your account and repository permissions.");
  if (/HTTP 404|not found|could not resolve to/i.test(message))
    return Error("GitHub could not find this resource. Check the origin and your access.");
  if (/name already exists/i.test(message))
    return Error("GitHub already has a repository with this name.");
  if (/HTTP 422|validation failed|invalid search/i.test(message))
    return Error("GitHub rejected the request. Check what you entered and try again.");
  return Error("GitHub request failed. Check your connection and try again.");
}

async function execute(
  command: "git" | "gh",
  args: string[],
  cwd?: string,
  input?: string,
  timeout = 20000,
) {
  const env = { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", LC_ALL: "C" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"])
    delete (env as NodeJS.ProcessEnv)[key];
  const exe = Bun.which(command, { PATH: process.env.PATH });
  if (!exe)
    throw Error(
      command === "gh" ? "Install GitHub CLI (gh) and run gh auth login." : "Git is unavailable.",
    );
  const proc = Bun.spawn([exe, ...args], {
    cwd,
    env,
    stdin: input ? new TextEncoder().encode(input) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  });
  const [out, error, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (proc.signalCode) throw Error("The request timed out or was interrupted. Try again.");
  if (code !== 0) {
    if (command === "git") throw Error("No Git origin found. Open a repository with a GitHub origin.");
    throw failure(error);
  }
  return out;
}

async function api<T>(args: string[], input?: string): Promise<T> {
  const raw = await execute("gh", ["api", "--hostname", "github.com", ...args], undefined, input);
  try {
    return JSON.parse(raw);
  } catch {
    throw Error("GitHub returned an unreadable response.");
  }
}

/** Creates an issue or a comment, or changes an issue. `path` comes from server code only. */
export function writeIssue<T>(
  repository: string,
  method: "POST" | "PATCH",
  path: string,
  data: Record<string, string | string[]>,
) {
  return api<T>(
    ["--method", method, `repos/${repository}/issues${path}`, "--input", "-"],
    JSON.stringify(data),
  );
}

/** Only versions and the login leave this function. The rest of the output describes the token. */
export async function sourceControl(): Promise<SourceControlStatus> {
  const [git, gh, auth] = await Promise.all([
    execute("git", ["--version"]).catch(() => ""),
    execute("gh", ["--version"]).catch(() => ""),
    execute("gh", ["auth", "status", "--active", "--hostname", "github.com"]).catch(() => ""),
  ]);
  return {
    git: git.match(/version (\S+)/)?.[1],
    gh: gh.match(/version (\S+)/)?.[1],
    account: auth.match(/github\.com account ([a-z0-9-]+)/i)?.[1],
  };
}

async function account() {
  const { account } = await sourceControl();
  if (!account) throw Error("Sign in to GitHub with gh auth login, then retry.");
  return account;
}

/** Looks up `owner/name`, or `name` of the signed-in account. */
export async function findRepository(name: unknown): Promise<RepositoryInfo> {
  if (
    typeof name !== "string" ||
    !/^([a-z0-9][a-z0-9-]*\/)?[a-z0-9_.-]+$/i.test(name) ||
    /^\.+$/.test(name)
  )
    throw Error("Enter the full owner/repository name.");
  const path = name.includes("/") ? name : (await account()) + "/" + name;
  const [found, protocol] = await Promise.all([
    api<{ full_name: string; html_url: string; clone_url: string; ssh_url: string }>([
      "--method",
      "GET",
      "repos/" + path,
    ]).catch((error: Error) => {
      if (!error.message.startsWith("GitHub could not find")) throw error;
      throw Error(`GitHub could not find ${path}. Check the name and your access.`);
    }),
    execute("gh", ["config", "get", "git_protocol", "--host", "github.com"]).catch(() => ""),
  ]);
  return {
    name: found.full_name,
    url: found.html_url,
    clone: protocol.trim() === "ssh" ? found.ssh_url : found.clone_url,
  };
}

/** Creates a private repository for the checkout at `root`, adds it as origin and pushes to it. */
export async function publishRepository(root: string, name: string) {
  const repository = (await account()) + "/" + name;
  await execute(
    "gh",
    [
      "repo",
      "create",
      "github.com/" + repository,
      "--private",
      "--source=.",
      "--remote=origin",
      "--push",
    ],
    root,
    undefined,
    120000,
  );
  return repository;
}

/** `owner/name` of the checkout's origin, or null when that is not on GitHub. */
export const originRepository = async (root: string) =>
  githubRepository(await execute("git", ["remote", "get-url", "origin"], root));

export async function github(root: string): Promise<GitHub> {
  const repository = await originRepository(root);
  if (!repository) throw Error("Issues and pull requests require a github.com origin.");
  return {
    repository,
    get<T>(path: string, query?: Record<string, string>) {
      if (
        path &&
        path.split("/").some((part) => !/^[a-z0-9_.-]+$/i.test(part) || part === "." || part === "..")
      )
        throw Error("Invalid GitHub repository path.");
      const params = new URLSearchParams(query).toString();
      const url = "repos/" + repository + (path ? "/" + path : "") + (params ? "?" + params : "");
      return api<T>(["--method", "GET", url]);
    },
    async query<T>(document: string, variables: Record<string, string | number | null>) {
      if (!/^\s*query\b/.test(document) || /\b(mutation|subscription)\b/i.test(document))
        throw Error("Only read-only GitHub queries are supported.");
      const result = await api<{ data: T; errors?: unknown[] }>(
        ["graphql", "--input", "-"],
        JSON.stringify({ query: document, variables }),
      );
      if (!result.data || result.errors?.length) throw failure(JSON.stringify(result.errors ?? []));
      return result.data;
    },
    createPull<T>(data: Record<string, string | boolean>) {
      return api<T>(
        ["--method", "POST", "repos/" + repository + "/pulls", "--input", "-"],
        JSON.stringify(data),
      );
    },
  };
}
