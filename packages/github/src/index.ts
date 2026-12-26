import { parseRemote } from "@w-code/forges/remote";
import type { RepositoryInfo, SourceControlStatus } from "@w-code/contracts";
import { accountEnv, chosenAccount, dotCom, onGitHub, withheld } from "./accounts";

// Host-only transport. Repository paths and GraphQL documents come from server code,
// never from the browser. The CLI keeps credentials out of the webview and app state.
export type GitHub = {
  /** The GitHub Enterprise server that has it. Left out for github.com. */
  host?: string;
  repository: string;
  get<T>(path: string, query?: Record<string, string>): Promise<T>;
  query<T>(document: string, variables: Record<string, string | number | null | string[]>): Promise<T>;
  /**
   * Writes below `repos/<repository>`. Each part of `path` is one segment and is escaped here.
   * This and `mutate` are the only writes, and a refusal throws GitHub's own reason.
   */
  write<T>(
    method: "POST" | "PUT" | "PATCH" | "DELETE",
    path: (string | number)[],
    data: object,
  ): Promise<T>;
  mutate<T>(document: string, variables: object): Promise<T>;
};

export function githubRepository(remote: string) {
  const match =
    /^(?:https:\/\/(?:[^/?#@\s]+@)?github\.com(?::443)?\/|(?:ssh:\/\/)?git@github\.com(?::22\/|[:/])|ssh:\/\/git@ssh\.github\.com:443\/)([a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+?)\/?$/i.exec(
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

/** GitHub's own words for a refused write. `gh` prints its answer on a failure too. */
export function refusal(output: string, problem: string) {
  const general = failure(problem);
  if (/^(?:Sign in|GitHub rate limit)/.test(general.message)) return general;
  let answer: { message?: string; errors?: (string | { message?: string })[] } = {};
  try {
    answer = JSON.parse(output);
  } catch {
    // No answer came back, so the line `gh` printed is all there is.
  }
  const details = (Array.isArray(answer?.errors) ? answer.errors : []).flatMap((error) =>
    typeof error === "string" ? error : (error?.message ?? []),
  );
  const reason =
    [...new Set(details)].join(" ") ||
    answer?.message ||
    /^gh: (.+?)(?: \(HTTP \d+\))?$/m.exec(problem)?.[1];
  return reason && !/^(?:validation failed|not found)$/i.test(reason) ? Error(reason) : general;
}

/** gh acts as the account picked for the server a call is for. */
async function identity([command, ...args]: string[]) {
  const at = args.indexOf("--hostname");
  const host = at < 0 ? dotCom : args[at + 1];
  return command === "api" || command === "repo" ? accountEnv(host) : withheld(host);
}
export async function execute(
  command: "git" | "gh",
  args: string[],
  cwd?: string,
  input?: string,
  timeout = 20000,
  refused = (_output: string, problem: string) => failure(problem),
) {
  const env = { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", LC_ALL: "C" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"])
    delete (env as NodeJS.ProcessEnv)[key];
  if (command === "gh")
    for (const [key, value] of Object.entries(await identity(args)))
      if (value === undefined) delete (env as NodeJS.ProcessEnv)[key];
      else (env as NodeJS.ProcessEnv)[key] = value;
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
    throw refused(out, error);
  }
  return out;
}

async function api<T>(
  args: string[],
  input?: string,
  refused?: typeof refusal,
  host = dotCom,
): Promise<T> {
  const raw = await execute(
    "gh",
    ["api", "--hostname", host, ...args],
    undefined,
    input,
    undefined,
    refused,
  );
  // A write without anything to report, such as a removed label, has no body.
  if (refused && !raw.trim()) return undefined as T;
  try {
    return JSON.parse(raw);
  } catch {
    throw Error("GitHub returned an unreadable response.");
  }
}

/** The whole log of a GitHub Actions job, as text. */
export const readJobLog = (repository: string, job: string, host = dotCom) =>
  execute(
    "gh",
    ["api", "--hostname", host, `repos/${repository}/actions/jobs/${job}/logs`],
    undefined,
    undefined,
    60000,
  );

/** The HTML that GitHub makes of a comment in this repository. */
export const renderMarkdown = (repository: string, text: string) =>
  execute(
    "gh",
    ["api", "--hostname", "github.com", "--method", "POST", "markdown", "--input", "-"],
    undefined,
    JSON.stringify({ text, mode: "gfm", context: repository }),
  );

/** Creates an issue or a comment, or changes an issue. `path` comes from server code only. */
export function writeIssue<T>(
  repository: string,
  method: "POST" | "PATCH",
  path: string,
  data: Record<string, string | string[]>,
  host?: string,
) {
  return api<T>(
    ["--method", method, `repos/${repository}/issues${path}`, "--input", "-"],
    JSON.stringify(data),
    undefined,
    host,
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
    account: chosenAccount(dotCom) ?? auth.match(/github\.com account ([a-z0-9-]+)/i)?.[1],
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

/**
 * Creates a repository for the checkout at `root`, adds it as origin and pushes the branch to it.
 * A name without an owner is one of the signed-in account's.
 */
export async function publishRepository(root: string, name: string, visibility = "private") {
  if (!/^([a-z0-9][a-z0-9-]*\/)?[a-z0-9_.-]+$/i.test(name) || /(^|\/)\.+$/.test(name))
    throw Error("Enter the repository as owner/name.");
  if (visibility !== "private" && visibility !== "public") throw Error("Choose private or public.");
  const repository = name.includes("/") ? name : (await account()) + "/" + name;
  await execute(
    "gh",
    [
      "repo",
      "create",
      "github.com/" + repository,
      "--" + visibility,
      "--source=.",
      "--remote=origin",
      "--push",
    ],
    root,
    undefined,
    120000,
  ).catch(async (error: Error) => {
    const origin = await originRepository(root).catch(() => null);
    if (origin?.toLowerCase() !== repository.toLowerCase()) throw error;
    throw Error(
      `Created ${repository} and added it as origin, but the push did not finish. Push again.`,
    );
  });
  return repository;
}

/** `owner/name` of the checkout's origin, or null when that is not on GitHub. */
export const originRepository = async (root: string) =>
  githubRepository(await execute("git", ["remote", "get-url", "origin"], root));

/** The repository of an origin on a GitHub Enterprise server that gh is signed in to. */
async function enterprise(root: string) {
  const remote = parseRemote(await execute("git", ["remote", "get-url", "origin"], root));
  return remote &&
    /^[a-z0-9][a-z0-9_-]*\/[a-z0-9_.-]+$/i.test(remote.path) &&
    (await onGitHub(remote.host))
    ? remote
    : null;
}

export async function github(root: string): Promise<GitHub> {
  const own = await originRepository(root);
  const other = own ? null : await enterprise(root);
  const repository = own ?? other?.path;
  if (!repository)
    throw Error(
      "Issues and pull requests require an origin on github.com, or on a GitHub Enterprise server that gh is signed in to.",
    );
  const host = other?.host;
  return {
    ...(host && { host }),
    repository,
    get<T>(path: string, query?: Record<string, string>) {
      if (
        path &&
        path.split("/").some((part) => !/^[a-z0-9_.-]+$/i.test(part) || part === "." || part === "..")
      )
        throw Error("Invalid GitHub repository path.");
      const params = new URLSearchParams(query).toString();
      const url = "repos/" + repository + (path ? "/" + path : "") + (params ? "?" + params : "");
      return api<T>(["--method", "GET", url], undefined, undefined, host);
    },
    async query<T>(document: string, variables: Record<string, string | number | null | string[]>) {
      if (!/^\s*query\b/.test(document) || /\b(mutation|subscription)\b/i.test(document))
        throw Error("Only read-only GitHub queries are supported.");
      const result = await api<{ data: T; errors?: unknown[] }>(
        ["graphql", "--input", "-"],
        JSON.stringify({ query: document, variables }),
        undefined,
        host,
      );
      if (!result.data || result.errors?.length) throw failure(JSON.stringify(result.errors ?? []));
      return result.data;
    },
    async write<T>(method: string, path: (string | number)[], data: object) {
      const parts = path.map((part) => encodeURIComponent(part));
      if (parts.some((part) => /^\.{0,2}$/.test(part))) throw Error("Invalid GitHub repository path.");
      return api<T>(
        ["--method", method, ["repos", repository, ...parts].join("/"), "--input", "-"],
        JSON.stringify(data),
        refusal,
        host,
      );
    },
    async mutate<T>(document: string, variables: object) {
      if (!/^\s*mutation\b/.test(document)) throw Error("Only GitHub mutations are supported.");
      const body = JSON.stringify({ query: document, variables });
      const result = await api<{ data: T; errors?: unknown[] }>(
        ["graphql", "--input", "-"],
        body,
        refusal,
        host,
      );
      if (!result.data || result.errors?.length) throw refusal(JSON.stringify(result), "");
      return result.data;
    },
  };
}
