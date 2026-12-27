import { Effect } from "effect";
import { ForgeCommand, commandLayer } from "./command";
import { runProvider } from "./operation";
import { runState, together, webUrl } from "./checks";
import { createApi, path, ServiceError, utc, type Api, type Fetch } from "./http";
import type { PullService } from "./pulls";
import { originHost } from "./services";

// Cursor Origin, after its API reference: https://docs.grok.com/build/agents-window/api/origin.md.
// Requests go through its CLI, which signs them with a key of its own and never shows us a token.
const NAME = "Cursor Origin";
const base = "https://api.cursor.com/v1/origin";
const signedOut = "The Origin CLI is not signed in. Run origin auth login in a terminal.";

/** Runs `origin`. Undefined when it is not installed. */
export type OriginCli = (
  args: string[],
  input?: string,
  signal?: AbortSignal,
) => Promise<{ code: number | null; out: string; error: string } | undefined>;

export const runOrigin = Effect.fn("origin.run")(function* (args: string[], input?: string) {
  const command = yield* ForgeCommand;
  const executable = command.which("origin");
  if (!executable) return;
  const env: Record<string, string | undefined> = { ...process.env, NO_COLOR: "1" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key];
  const { code, out, error } = yield* command.run({ executable, args, env, input, timeout: 30_000 });
  return { code, out, error };
});

export const originCli: OriginCli = (args, input, signal) =>
  runProvider(Effect.provide(runOrigin(args, input), commandLayer), signal);

export type OriginStatus = { account?: string };
/** Undefined when the CLI is not installed. Only the email leaves this function. */
export async function originStatus(cli: OriginCli = originCli): Promise<OriginStatus | undefined> {
  const said = await cli(["auth", "status", "--json", "account"]);
  if (!said) return;
  try {
    const email = said.code === 0 ? JSON.parse(said.out).account?.email : undefined;
    return typeof email === "string" && email ? { account: email } : {};
  } catch {
    return {};
  }
}

/** Sends what `createApi` built through the CLI, and reads the status its failure names. */
const throughCli =
  (cli: OriginCli): Fetch =>
  async (url, { method = "GET", body, signal }) => {
    const input = typeof body === "string" ? body : undefined;
    const said = await cli(
      ["api", "-X", method, ...(input === undefined ? [] : ["--input", "-"]), url.slice(base.length)],
      input,
      signal ?? undefined,
    );
    if (said?.code === 0) return new Response(said.out);
    const text = `${said?.error}\n${said?.out}`;
    if (/not authenticated|not (?:logged|signed) in|auth login|unauthenticated|unauthorized/i.test(text))
      throw new ServiceError(signedOut, 401);
    const status = /\b(?:HTTP|status(?: code)?)[ :]*([45]\d\d)\b/i.exec(text)?.[1];
    return new Response(said?.out, {
      status: status
        ? Number(status)
        : /not[_ ]found/i.test(text)
          ? 404
          : /rate.?limit|too many requests/i.test(text)
            ? 429
            : /permission.?denied|forbidden/i.test(text)
              ? 403
              : /invalid.?argument|"code":\s*3\b/i.test(text)
                ? 400
                : 500,
    });
  };

export const originApi = (cli: OriginCli = originCli) => createApi(NAME, base, {}, throughCli(cli));
export async function openOrigin(repository: string, cli: OriginCli = originCli) {
  const status = await originStatus(cli);
  if (!status)
    throw Error(
      "Install the Origin CLI (origin) from cursor.com/docs/origin/cli and run origin auth login.",
    );
  if (!status.account) throw Error(signedOut);
  return originPulls(createApi(NAME, base, {}, throughCli(cli)), repository, status.account);
}

type Named = { id?: string; displayName?: string };
type Actor = { user?: Named & { email?: string; handle?: string }; app?: Named; serviceAccount?: Named };
/** Numbers of pull requests arrive as text. */
type Row = {
  number: string;
  state: string;
  draft?: boolean;
  merged?: boolean;
  title: string;
  body?: string;
  head: { ref: string; sha: string };
  base: { ref: string };
  author?: Actor;
  createdAt: string;
  updatedAt?: string;
  additions?: number | string;
  deletions?: number | string;
  changedFiles?: number | string;
  labels?: { name: string; color?: string }[];
  version?: { headSha?: string; potentialMergeCommit?: { state?: string } };
};
type Comment = {
  author?: Actor;
  body?: string;
  createdAt: string;
  thread?: { path?: string; startLine?: number; endLine?: number; resolvedAt?: string };
};
type Review = {
  author?: Actor;
  verdict: string;
  body?: string;
  submittedAt: string;
  dismissal?: object;
};
type Run = { name: string; status: string; conclusion?: string; detailsUrl?: string };
type File = { filename: string; additions?: number; deletions?: number; patch?: string };
type Reviewer = Actor & { group?: Named & { name?: string } };
type Paged<K extends string, T> = { [key in K]?: T[] } & { nextPageToken?: string };

const by = ({ user, app, serviceAccount }: Actor = {}) =>
  user?.handle ||
  user?.displayName ||
  user?.email ||
  app?.displayName ||
  serviceAccount?.displayName ||
  user?.id ||
  app?.id ||
  serviceAccount?.id ||
  "Deleted user";
const known = (value?: number | string) => (value === undefined ? undefined : Number(value));
const verdicts: Record<string, string> = {
  approve: "APPROVED",
  request_changes: "CHANGES_REQUESTED",
  comment: "COMMENTED",
};

/** What a list of the API holds, up to 500. Each page starts the CLI again. */
function all<K extends string, T>(api: Api, at: string, key: K) {
  return Effect.gen(function* () {
    const items: T[] = [];
    let pageToken: string | undefined;
    for (let read = 1; ; read++) {
      const page: Paged<K, T> = yield* api.effects.get<Paged<K, T>>(at, { pageSize: 100, pageToken });
      items.push(...((page[key] as T[] | undefined) ?? []));
      pageToken = page.nextPageToken || undefined;
      if (!pageToken || read === 5) return { items, more: !!pageToken };
    }
  });
}

export function originPulls(api: Api, repository: string, email: string): PullService {
  const [owner = "", name = "", ...rest] = repository.split("/");
  if (rest.length) throw Error("The origin of this repository is not an address of Cursor Origin.");
  const root = path`/repos/${owner}/${name}`;
  const url = (number: number) => `https://cursor.com/codebase/${owner}/${name}/pull/${number}`;
  const row = (item: Row) => {
    const state =
      item.merged || item.state === "merged"
        ? ("merged" as const)
        : item.state === "closed"
          ? ("closed" as const)
          : ("open" as const);
    return {
      number: Number(item.number),
      title: item.title,
      url: url(Number(item.number)),
      state,
      draft: state === "open" && !!item.draft,
      author: by(item.author),
      updatedAt: utc(item.updatedAt || item.createdAt),
      labels: (item.labels ?? []).map(({ name, color }) => ({
        name,
        color: color?.replace("#", "") || "888888",
      })),
      additions: known(item.additions),
      deletions: known(item.deletions),
      review: null,
      checks: null,
      // The state of an older version says nothing about a new head.
      conflicts:
        state === "open" &&
        item.version?.headSha === item.head.sha &&
        item.version.potentialMergeCommit?.state === "merge_conflict",
    };
  };
  return {
    service: NAME,
    host: originHost,
    repository,
    viewer: email,
    url,
    async list({ state, sort, involvement, text, labels, number }, after) {
      const wanted = (item: Row) =>
        (state === "all" || row(item).state === state) &&
        labels.every((label) => item.labels?.some((other) => other.name === label));
      if (number) {
        const found = await api.get<Row>(root + path`/pulls/${number}`).catch((error) => {
          if (error instanceof ServiceError && error.status === 404) return undefined;
          throw error;
        });
        const rows = found && wanted(found) ? [row(found)] : [];
        return { rows, total: rows.length, next: null };
      }
      // The list knows no words, reviewers or comment counts, and takes one label from here. Origin
      // calls its search a preview, so it is only asked for those.
      const searched = !!text || involvement === "reviewing" || sort === "comments";
      const quoted = (label: string) => `label:"${label.replaceAll('"', "")}"`;
      const query = searched
        ? {
            repo: `${owner}/${name}`,
            q: [
              // Words alone, so that none of them reaches into another repository.
              text.replace(/[:()"]/g, " ").trim(),
              state !== "all" && "is:" + state,
              involvement === "authored" && "author:@me",
              involvement === "reviewing" && "review-requested:@me",
              ...labels.map(quoted),
            ]
              .filter(Boolean)
              .join(" "),
            sort: sort === "newest" || sort === "oldest" ? "created" : sort,
            order: sort === "oldest" ? "asc" : "desc",
          }
        : {
            state,
            author: involvement === "authored" ? email : undefined,
            labels: labels[0],
            sortBy: sort === "updated" ? "updated" : "created",
            direction: sort === "oldest" ? "asc" : "desc",
          };
      return api.run(
        Effect.gen(function* () {
          let pageToken = after ?? undefined;
          for (let read = 1; ; read++) {
            const page = yield* api.effects.get<Paged<"pullRequests", Row> & { totalCount?: number }>(
              searched ? "/search/pulls" : root + "/pulls",
              { ...query, pageSize: 50, pageToken },
            );
            const next = page.nextPageToken || null;
            const rows = (page.pullRequests ?? []).filter(wanted).map(row);
            // "closed" holds merged ones too, so a page may have no match at all.
            if (rows.length || !next || read === 5)
              return { rows, total: page.totalCount ?? null, next };
            pageToken = next;
          }
        }),
      );
    },
    async detail(number) {
      const pull = root + path`/pulls/${number}`;
      const [item, comments, reviews, asked] = await api
        .run(
          Effect.all(
            [
              api.effects.get<Row>(pull),
              all<"comments", Comment>(api, pull + "/comments", "comments"),
              all<"reviews", Review>(api, pull + "/reviews", "reviews"),
              api.effects.get<{ reviewers?: Reviewer[] }>(pull + "/requested_reviewers"),
            ],
            { concurrency: "unbounded" },
          ),
        )
        .catch((error) => {
          throw error instanceof ServiceError && error.status === 404
            ? Error("Pull request unavailable. Check the number and repository access.")
            : error;
        });
      const checks = await api.run(
        all<"checkRuns", Run>(api, root + path`/commits/${item.head.sha}/check-runs`, "checkRuns"),
      );
      const runs = checks.items.map((run) => ({
        name: run.name,
        state: runState(run.status, run.conclusion),
        url: webUrl(run.detailsUrl),
      }));
      const last = new Map<string, string>();
      for (const review of reviews.items)
        if (!review.dismissal && review.verdict !== "comment")
          last.set(by(review.author), review.verdict);
      const given = [...last.values()];
      const requested = (asked.reviewers ?? []).map((who) =>
        who.group ? (who.group.name ?? who.group.displayName ?? "A team") : by(who),
      );
      return {
        ...row(item),
        review: given.includes("request_changes")
          ? "CHANGES_REQUESTED"
          : requested.length
            ? "REVIEW_REQUIRED"
            : given.length
              ? "APPROVED"
              : null,
        checks: together(runs.map(({ state }) => state)),
        body: item.body ?? "",
        base: item.base.ref,
        head: item.head.ref,
        sha: item.head.sha,
        changedFiles: known(item.changedFiles) ?? 0,
        // Origin has no assignees.
        assignees: [],
        requested,
        events: [
          ...comments.items.map(({ author, createdAt, body, thread }) => {
            const line = thread?.endLine || thread?.startLine;
            return {
              author: by(author),
              date: utc(createdAt),
              body: body ?? "",
              ...(thread?.path && {
                location: thread.path + (line ? ":" + line : ""),
                resolved: !!thread.resolvedAt,
              }),
            };
          }),
          ...reviews.items
            .filter((review) => review.body || review.verdict !== "comment")
            .map((review) => ({
              author: by(review.author),
              date: utc(review.submittedAt),
              body: review.body ?? "",
              state: review.dismissal ? "DISMISSED" : (verdicts[review.verdict] ?? "COMMENTED"),
            })),
        ],
        partial: comments.more || reviews.more,
        partialChecks: checks.more,
        runs,
      };
    },
    async files(number, at) {
      return api.run(
        Effect.gen(function* () {
          let pageToken: string | undefined;
          for (let read = 1; ; read++) {
            // The pages before this one are only passed for their token.
            const page = yield* api.effects.get<Paged<"files", File>>(
              root + path`/pulls/${number}` + "/files",
              {
                pageSize: 30,
                pageToken,
                excludePatch: read < at || undefined,
              },
            );
            if (read === at)
              return (page.files ?? []).map(({ filename, additions, deletions, patch }) => ({
                filename,
                additions,
                deletions,
                patch: patch?.replace(/\n$/, "") || undefined,
              }));
            pageToken = page.nextPageToken || undefined;
            if (!pageToken) return [];
          }
        }),
      );
    },
    defaultBranch: async () => (await api.get<{ defaultBranch: string }>(root)).defaultBranch,
    async openFor(branch) {
      const { pullRequests } = await api.get<Paged<"pullRequests", Row>>(root + "/pulls", {
        state: "open",
        head: branch,
      });
      return pullRequests?.[0] && row(pullRequests[0]);
    },
    create: async (request) => Number((await api.post<Row>(root + "/pulls", request)).number),
  };
}
