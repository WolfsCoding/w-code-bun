import { Data, Effect } from "effect";
import { ForgeCommand, commandLayer } from "@w-code/forges/command";
import { providerCall, runProvider } from "@w-code/forges/operation";
import { parseRemote } from "@w-code/forges/remote";
import type { RepositoryInfo, SourceControlStatus } from "@w-code/contracts";
import {
  environmentToken,
  tokenApi,
  githubEnabled,
  savedLogin,
  accountEnv,
  chosenAccount,
  dotCom,
  onGitHub,
  withheld,
} from "./accounts";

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
async function identity([command, ...args]: string[], repository?: string) {
  const at = args.indexOf("--hostname");
  const host = at < 0 ? dotCom : args[at + 1];
  return command === "api" || command === "repo" ? accountEnv(host, repository) : withheld(host);
}
export class GitHubError extends Data.TaggedError("GitHubError")<{ message: string }> {}
const problem = (cause: unknown) =>
  new GitHubError({ message: cause instanceof Error ? cause.message : String(cause) });

export const executeEffect = Effect.fn("github.execute")(function* (
  command: "git" | "gh",
  args: string[],
  cwd?: string,
  input?: string,
  timeout = 20000,
  refused = (_output: string, problem: string) => failure(problem),
  repository?: string,
) {
  const env = { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", LC_ALL: "C" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"])
    delete (env as NodeJS.ProcessEnv)[key];
  if (command === "gh")
    for (const [key, value] of Object.entries(
      yield* Effect.tryPromise({ try: () => identity(args, repository), catch: problem }),
    ))
      if (value === undefined) delete (env as NodeJS.ProcessEnv)[key];
      else (env as NodeJS.ProcessEnv)[key] = value;
  const { which, run } = yield* ForgeCommand;
  const executable = which(command);
  if (!executable)
    return yield* Effect.fail(
      problem(
        command === "gh" ? "Install GitHub CLI (gh) and run gh auth login." : "Git is unavailable.",
      ),
    );
  const { out, error, code, signal } = yield* run({
    executable,
    args,
    cwd,
    env,
    input: input || undefined,
    timeout,
  });
  if (signal) return yield* Effect.fail(problem("The request timed out or was interrupted. Try again."));
  if (code !== 0) {
    if (command === "git")
      return yield* Effect.fail(problem("No Git origin found. Open a repository with a GitHub origin."));
    return yield* Effect.fail(problem(refused(out, error)));
  }
  return out;
});

export type GitHubRequirements = ForgeCommand;
export { providerCall };
export const runGitHub = <A, E>(effect: Effect.Effect<A, E, ForgeCommand>, signal?: AbortSignal) =>
  runProvider(Effect.provide(effect, commandLayer), signal);

export const execute = (...args: Parameters<typeof executeEffect>) => runGitHub(executeEffect(...args));

export function apiEffect<T>(
  args: string[],
  input?: string,
  refused?: typeof refusal,
  host = dotCom,
  repository?: string,
) {
  return Effect.gen(function* () {
    const api = yield* Effect.tryPromise({
      try: () => tokenApi(host, args[0] === "graphql"),
      catch: problem,
    });
    if (api) {
      const graph = args[0] === "graphql";
      const method = graph ? "POST" : (args[1] as "GET" | "PATCH" | "DELETE" | "POST" | "PUT");
      const path = graph ? "/graphql" : "/" + args[2];
      const body = input ? JSON.parse(input) : undefined;
      return yield* Effect.tryPromise({
        try: async (signal) => {
          const result = await api.run(api.effects.send(path, { method, body }), { signal });
          return result.text ? (JSON.parse(result.text) as T) : (undefined as T);
        },
        catch: problem,
      });
    }
    const raw = yield* executeEffect(
      "gh",
      ["api", "--hostname", host, ...args],
      undefined,
      input,
      undefined,
      refused,
      repository,
    );
    // A write without anything to report, such as a removed label, has no body.
    if (refused && !raw.trim()) return undefined as T;
    return yield* Effect.try({
      try: () => JSON.parse(raw) as T,
      catch: () => problem("GitHub returned an unreadable response."),
    });
  });
}

/** The whole log of a GitHub Actions job, as text. */
export const jobLogEffect = (repository: string, job: string, host = dotCom) =>
  Effect.gen(function* () {
    const path = "repos/" + repository + "/actions/jobs/" + job + "/logs";
    const api = yield* Effect.tryPromise({ try: () => tokenApi(host, false, true), catch: problem });
    if (api)
      return yield* Effect.tryPromise({
        try: (signal) =>
          api
            .run(api.effects.send("/" + path, { accept: "text/plain" }), { signal })
            .then((result) => result.text),
        catch: problem,
      });
    return yield* executeEffect(
      "gh",
      ["api", "--hostname", host, path],
      undefined,
      undefined,
      60000,
      undefined,
      repository,
    );
  });
export const readJobLog = (repository: string, job: string, host = dotCom, signal?: AbortSignal) =>
  runGitHub(jobLogEffect(repository, job, host), signal);

/** The HTML that GitHub makes of a comment in this repository. */
export async function renderMarkdown(repository: string, text: string) {
  const api = await tokenApi(dotCom);
  const body = { text, mode: "gfm", context: repository };
  if (api)
    return (await api.run(api.effects.send("/markdown", { method: "POST", body, accept: "text/html" })))
      .text;
  return execute(
    "gh",
    ["api", "--hostname", dotCom, "--method", "POST", "markdown", "--input", "-"],
    undefined,
    JSON.stringify(body),
    undefined,
    undefined,
    repository,
  );
}

/** Creates an issue or a comment, or changes an issue. `path` comes from server code only. */
export function writeIssueEffect<T>(
  repository: string,
  method: "POST" | "PATCH",
  path: string,
  data: Record<string, string | string[]>,
  host?: string,
) {
  return apiEffect<T>(
    ["--method", method, `repos/${repository}/issues${path}`, "--input", "-"],
    JSON.stringify(data),
    undefined,
    host,
    repository,
  );
}

export function writeIssue<T>(...args: Parameters<typeof writeIssueEffect>) {
  return runGitHub(writeIssueEffect<T>(...args));
}

/** Only versions and the login leave this function. The rest of the output describes the token. */
export const sourceControlEffect = Effect.gen(function* () {
  const probe = (...args: Parameters<typeof executeEffect>) =>
    executeEffect(...args).pipe(Effect.catch(() => Effect.succeed("")));
  const { which, run } = yield* ForgeCommand;
  const jj = which("jj");
  const [git, gh, auth, version] = yield* Effect.all(
    [
      probe("git", ["--version"]),
      probe("gh", ["--version"]),
      probe("gh", ["auth", "status", "--active", "--hostname", "github.com"]),
      jj
        ? run({ executable: jj, args: ["--version"], env: process.env, timeout: 3000 }).pipe(
            Effect.map(({ code, out }) => (code === 0 ? out.match(/^jj\s+(\S+)/)?.[1] : undefined)),
            Effect.orElseSucceed(() => undefined),
          )
        : Effect.succeed(undefined),
    ],
    { concurrency: "unbounded" },
  );
  const environment =
    githubEnabled(dotCom) && !savedLogin(dotCom) && environmentToken(dotCom)
      ? yield* apiEffect<{ login: string }>(["--method", "GET", "user"]).pipe(
          Effect.map((item) => item.login),
          Effect.orElseSucceed(() => undefined),
        )
      : undefined;
  return {
    ...(version && { jj: version }),
    git: git.match(/version (\S+)/)?.[1],
    gh: gh.match(/version (\S+)/)?.[1],
    account: githubEnabled(dotCom)
      ? (savedLogin(dotCom) ??
        environment ??
        chosenAccount(dotCom) ??
        auth.match(/github\.com account ([a-z0-9-]+)/i)?.[1])
      : undefined,
  };
});

export const sourceControl = (): Promise<SourceControlStatus> => runGitHub(sourceControlEffect);

const account = Effect.gen(function* () {
  const { account } = yield* sourceControlEffect;
  if (!account) return yield* Effect.fail(problem("Sign in to GitHub with gh auth login, then retry."));
  return account;
});

/** Looks up `owner/name`, or `name` of the signed-in account. */
export const findRepositoryEffect = Effect.fn("github.findRepository")(function* (name: unknown) {
  if (
    typeof name !== "string" ||
    !/^([a-z0-9][a-z0-9-]*\/)?[a-z0-9_.-]+$/i.test(name) ||
    /^\.+$/.test(name)
  )
    return yield* Effect.fail(problem("Enter the full owner/repository name."));
  const path = name.includes("/") ? name : (yield* account) + "/" + name;
  const [found, protocol] = yield* Effect.all(
    [
      apiEffect<{ full_name: string; html_url: string; clone_url: string; ssh_url: string }>(
        ["--method", "GET", "repos/" + path],
        undefined,
        undefined,
        dotCom,
        path,
      ).pipe(
        Effect.mapError((error) =>
          error.message.startsWith("GitHub could not find")
            ? problem(`GitHub could not find ${path}. Check the name and your access.`)
            : error,
        ),
      ),
      executeEffect("gh", ["config", "get", "git_protocol", "--host", "github.com"]).pipe(
        Effect.catch(() => Effect.succeed("")),
      ),
    ],
    { concurrency: "unbounded" },
  );
  return {
    name: found.full_name,
    url: found.html_url,
    clone: protocol.trim() === "ssh" ? found.ssh_url : found.clone_url,
  };
});
export const findRepository = (name: unknown): Promise<RepositoryInfo> =>
  runGitHub(findRepositoryEffect(name));

/**
 * Creates a repository for the checkout at `root`, adds it as origin and pushes the branch to it.
 * A name without an owner is one of the signed-in account's.
 */
export const publishRepositoryEffect = Effect.fn("github.publishRepository")(function* (
  root: string,
  name: string,
  visibility = "private",
) {
  if (!/^([a-z0-9][a-z0-9-]*\/)?[a-z0-9_.-]+$/i.test(name) || /(^|\/)\.+$/.test(name))
    return yield* Effect.fail(problem("Enter the repository as owner/name."));
  if (visibility !== "private" && visibility !== "public")
    return yield* Effect.fail(problem("Choose private or public."));
  const repository = name.includes("/") ? name : (yield* account) + "/" + name;
  yield* executeEffect(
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
    undefined,
    repository,
  ).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        const origin = yield* originEffect(root).pipe(Effect.catch(() => Effect.succeed(null)));
        if (origin?.toLowerCase() !== repository.toLowerCase()) return yield* Effect.fail(error);
        return yield* Effect.fail(
          problem(
            `Created ${repository} and added it as origin, but the push did not finish. Push again.`,
          ),
        );
      }),
    ),
  );
  return repository;
});

export const publishRepository = (...args: Parameters<typeof publishRepositoryEffect>) =>
  runGitHub(publishRepositoryEffect(...args));

/** `owner/name` of the checkout's origin, or null when that is not on GitHub. */
const originEffect = (root: string) =>
  Effect.map(executeEffect("git", ["remote", "get-url", "origin"], root), githubRepository);
export const originRepository = (root: string) => runGitHub(originEffect(root));

export const repositoryEffect = Effect.fn("github.repository")(function* (root: string) {
  const url = yield* executeEffect("git", ["remote", "get-url", "origin"], root);
  const own = githubRepository(url);
  if (own) return { repository: own, host: undefined };
  const remote = parseRemote(url);
  if (
    remote &&
    /^[a-z0-9][a-z0-9_-]*\/[a-z0-9_.-]+$/i.test(remote.path) &&
    (yield* Effect.tryPromise({ try: () => onGitHub(remote.host), catch: problem }))
  )
    return { repository: remote.path, host: remote.host };
  return yield* Effect.fail(
    problem(
      "Issues and pull requests require an origin on github.com, or on a GitHub Enterprise server that gh is signed in to.",
    ),
  );
});

type Request<T> = Effect.Effect<T, GitHubError, ForgeCommand>;
export type GitHubEffects = Pick<GitHub, "host" | "repository"> & {
  get<T>(...args: Parameters<GitHub["get"]>): Request<T>;
  query<T>(...args: Parameters<GitHub["query"]>): Request<T>;
  write<T>(...args: Parameters<GitHub["write"]>): Request<T>;
  mutate<T>(...args: Parameters<GitHub["mutate"]>): Request<T>;
};

function validatePath(path: string) {
  if (
    path &&
    path.split("/").some((part) => !/^[a-z0-9_.-]+$/i.test(part) || part === "." || part === "..")
  )
    throw Error("Invalid GitHub repository path.");
}

export function repositoryClient(repository: string, host?: string): GitHubEffects {
  const request = <T>(args: string[], input?: string, write = false) =>
    apiEffect<T>(args, input, write ? refusal : undefined, host, repository).pipe(
      Effect.mapError(problem),
    );
  function graph<T>(document: string, variables: object, mutation: boolean) {
    return Effect.gen(function* () {
      if (
        mutation
          ? !/^\s*mutation\b/.test(document)
          : !/^\s*query\b/.test(document) || /\b(mutation|subscription)\b/i.test(document)
      )
        return yield* Effect.fail(
          problem(
            mutation
              ? "Only GitHub mutations are supported."
              : "Only read-only GitHub queries are supported.",
          ),
        );
      const body = yield* Effect.try({
        try: () => JSON.stringify({ query: document, variables }),
        catch: problem,
      });
      const result = yield* request<{ data: T; errors?: unknown[] }>(
        ["graphql", "--input", "-"],
        body,
        mutation,
      );
      if (!result.data || result.errors?.length)
        return yield* Effect.fail(
          problem(
            mutation
              ? refusal(JSON.stringify(result), "")
              : failure(JSON.stringify(result.errors ?? [])),
          ),
        );
      return result.data;
    });
  }
  return {
    ...(host && { host }),
    repository,
    get<T>(path: string, query?: Record<string, string>) {
      return Effect.gen(function* () {
        yield* Effect.try({ try: () => validatePath(path), catch: problem });
        const params = new URLSearchParams(query).toString();
        const url = "repos/" + repository + (path ? "/" + path : "") + (params ? "?" + params : "");
        return yield* request<T>(["--method", "GET", url]);
      });
    },
    query: <T>(document: string, variables: object) => graph<T>(document, variables, false),
    write<T>(method: string, path: (string | number)[], data: object) {
      return Effect.gen(function* () {
        const parts = path.map((part) => encodeURIComponent(part));
        if (parts.some((part) => /^\.{0,2}$/.test(part)))
          return yield* Effect.fail(problem("Invalid GitHub repository path."));
        const input = yield* Effect.try({ try: () => JSON.stringify(data), catch: problem });
        return yield* request<T>(
          ["--method", method, ["repos", repository, ...parts].join("/"), "--input", "-"],
          input,
          true,
        );
      });
    },
    mutate: <T>(document: string, variables: object) => graph<T>(document, variables, true),
  };
}

// A production adapter retains its native client. Tests and extensions can still inject plain Promises.
const native = new WeakMap<GitHub, GitHubEffects>();
export function githubEffects(client: GitHub): GitHubEffects {
  const known = native.get(client);
  if (known) return known;
  const call = <T>(request: () => Promise<T>) => providerCall(request, problem);
  return {
    repository: client.repository,
    host: client.host,
    get: <T>(...args: Parameters<GitHub["get"]>) => call(() => client.get<T>(...args)),
    query: <T>(...args: Parameters<GitHub["query"]>) => call(() => client.query<T>(...args)),
    write: <T>(...args: Parameters<GitHub["write"]>) => call(() => client.write<T>(...args)),
    mutate: <T>(...args: Parameters<GitHub["mutate"]>) => call(() => client.mutate<T>(...args)),
  };
}

export const githubMethod =
  <Args extends unknown[], A, E>(
    program: (client: GitHubEffects, ...args: Args) => Effect.Effect<A, E, ForgeCommand>,
  ) =>
  (client: GitHub, ...args: Args) =>
    runGitHub(program(githubEffects(client), ...args));

export async function github(root: string): Promise<GitHub> {
  const { repository, host } = await runGitHub(repositoryEffect(root));
  const service = repositoryClient(repository, host);
  const client: GitHub = {
    ...(host && { host }),
    repository,
    get<T>(...args: Parameters<GitHub["get"]>) {
      validatePath(args[0]); // The original public interface rejects unsafe paths synchronously.
      return runGitHub(service.get<T>(...args));
    },
    query: <T>(...args: Parameters<GitHub["query"]>) => runGitHub(service.query<T>(...args)),
    write: <T>(...args: Parameters<GitHub["write"]>) => runGitHub(service.write<T>(...args)),
    mutate: <T>(...args: Parameters<GitHub["mutate"]>) => runGitHub(service.mutate<T>(...args)),
  };
  native.set(client, service);
  return client;
}
