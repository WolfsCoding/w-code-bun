import { Effect } from "effect";
import { mergeMethods, verdicts } from "@w-code/pulls/model";
import { mergeChoice, offered } from "./actions";
import { bitbucketActions, strategyOf } from "./bitbucketActions";
import { path, ServiceError, utc } from "./http";
import type { ServiceContext } from ".";
import { pageOf } from "./issues";
import { splitPatch } from "./patch";
import type { PullService } from "./pulls";

// Bitbucket Cloud, checked against the live answers of public repositories.
type User = { uuid?: string; nickname?: string; display_name?: string } | null;
type Page<T> = { values: T[]; size?: number; next?: string };
export type Pull = {
  id: number;
  title: string;
  description?: string | null;
  state: "OPEN" | "MERGED" | "DECLINED" | "SUPERSEDED";
  draft?: boolean;
  author?: User;
  updated_on: string;
  source: {
    branch: { name: string };
    commit?: { hash: string } | null;
    repository?: { full_name: string } | null;
  };
  destination: {
    branch: { name: string; merge_strategies?: string[]; default_merge_strategy?: string };
  };
  reviewers?: User[];
  participants?: {
    user?: User;
    state?: "approved" | "changes_requested" | null;
    participated_on?: string | null;
  }[];
};
type Comment = {
  id: number;
  content?: { raw?: string } | null;
  user?: User;
  created_on: string;
  deleted?: boolean;
  pending?: boolean;
  parent?: { id: number } | null;
  inline?: { path: string; from?: number | null; to?: number | null } | null;
  resolution?: object | null;
};
type Status = { key: string; name?: string | null; state: string; url?: string | null };
type Stat = { lines_added?: number; lines_removed?: number };

/** The most Bitbucket gives. Asking for more gives an empty page. */
const LIMIT = 50;
const by = (user?: User) => user?.nickname || user?.display_name || "Deleted user";
const quoted = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
const states = {
  open: 'state = "OPEN"',
  merged: 'state = "MERGED"',
  closed: '(state = "DECLINED" OR state = "SUPERSEDED")',
  all: '(state = "OPEN" OR state = "MERGED" OR state = "DECLINED" OR state = "SUPERSEDED")',
};
const sorts = {
  updated: "-updated_on",
  newest: "-created_on",
  oldest: "created_on",
  comments: "-comment_count",
};
const checks: Record<string, string> = {
  SUCCESSFUL: "SUCCESS",
  FAILED: "FAILURE",
  STOPPED: "CANCELLED",
  INPROGRESS: "PENDING",
};

const repo = (repository: string) => {
  const [workspace = "", name = ""] = repository.split("/");
  return path`/repositories/${workspace}/${name}`;
};
export const pullsAt = (repository: string) => repo(repository) + "/pullrequests";
/** An answer leaves these out unless they are asked for. */
export const strategyFields =
  "+destination.branch.merge_strategies,+destination.branch.default_merge_strategy";

export function bitbucketPulls(context: ServiceContext): PullService {
  const { api, site, host, repository, login, user = "" } = context;
  const root = repo(repository);
  const pulls = pullsAt(repository);
  const url = (number: number) => `${site}/${repository}/pull-requests/${number}`;

  function row(item: Pull) {
    const voted = (item.participants ?? []).filter(({ state }) => state);
    const waiting = (item.reviewers ?? []).filter(
      (reviewer) => !voted.some((vote) => vote.user?.uuid === reviewer?.uuid),
    );
    const state =
      item.state === "OPEN"
        ? ("open" as const)
        : item.state === "MERGED"
          ? ("merged" as const)
          : ("closed" as const);
    return {
      number: item.id,
      title: item.title,
      url: url(item.id),
      state,
      draft: item.draft ?? false,
      author: by(item.author),
      updatedAt: utc(item.updated_on),
      labels: [],
      review: voted.some((vote) => vote.state === "changes_requested")
        ? "CHANGES_REQUESTED"
        : waiting.length
          ? "REVIEW_REQUIRED"
          : voted.length
            ? "APPROVED"
            : null,
      checks: null,
      conflicts: false,
      requested: waiting.map(by),
    };
  }
  /** Reads on until the end or the fifth page, and says whether there was more. */
  async function every<T>(at: string) {
    return api.run(
      Effect.gen(function* () {
        const found: T[] = [];
        for (let page = 1; page <= 5; page++) {
          const { values, next } = yield* api.effects.get<Page<T>>(at, { pagelen: LIMIT, page });
          found.push(...values);
          if (!next) return { found, more: false };
        }
        return { found, more: true };
      }),
    );
  }
  /** Not every token may ask. Bitbucket itself then decides, when it is asked to merge. */
  async function writes() {
    const at = path`/user/workspaces/${repository.split("/")[0]}/permissions/repositories`;
    const q = "repository.full_name=" + quoted(repository);
    return api.get<Page<{ permission: string }>>(at, { q }).then(
      ({ values: [found] }) => !found || found.permission !== "read",
      () => true,
    );
  }
  function offers(item: Pull, writer: boolean, conflicts: boolean) {
    const { branch } = item.destination;
    const open = item.state === "OPEN";
    const own = !!user && item.author?.uuid === user;
    const choice = mergeChoice(
      {
        merge: strategyOf("merge", branch),
        squash: strategyOf("squash", branch),
        rebase: strategyOf("rebase", branch),
      },
      mergeMethods.find((method) => strategyOf(method, branch) === branch.default_merge_strategy),
    );
    return {
      closesForGood: true as const,
      merge: { ...choice, ...(conflicts && { blocked: "It has conflicts with the base branch." }) },
      verdicts: own ? verdicts.filter((verdict) => verdict !== "request changes") : [...verdicts],
      can: offered({
        merge: open && writer && !item.draft,
        close: open && (writer || own),
        comment: true,
        review: open,
        reply: true,
        resolve: true,
        edit: open && (writer || own),
      }),
    };
  }
  const search = (q: string[], page: number, sort: string) =>
    api.get<Page<Pull>>(pulls, {
      q: q.join(" AND "),
      sort,
      page,
      pagelen: LIMIT,
      // A list leaves these out unless they are asked for.
      fields: "+values.reviewers,+values.participants",
    });

  return {
    service: "Bitbucket",
    host,
    repository,
    viewer: login,
    url,
    async list({ state, sort, involvement, text, labels, number }, after) {
      if (labels.length) throw Error("Bitbucket pull requests have no labels to filter by.");
      const page = pageOf(after);
      const { values, size, next } = await search(
        [
          states[state],
          ...(number
            ? ["id = " + number]
            : text
              ? [`(title ~ ${quoted(text)} OR description ~ ${quoted(text)})`]
              : []),
          ...(involvement === "authored" ? ["author.uuid = " + quoted(user)] : []),
          ...(involvement === "reviewing" ? ["reviewers.uuid = " + quoted(user)] : []),
        ],
        page,
        sorts[sort],
      );
      return {
        rows: values.map(row).map(({ requested: _, ...item }) => item),
        total: size ?? null,
        next: next ? String(page + 1) : null,
      };
    },
    async detail(number) {
      const pull = pulls + path`/${number}`;
      const [item, writer, comments, statuses, stats] = await Promise.all([
        api.get<Pull>(pull, { fields: strategyFields }),
        writes(),
        every<Comment>(pull + "/comments"),
        every<Status>(pull + "/statuses"),
        every<Stat>(pull + "/diffstat"),
      ]).catch((error) => {
        if (error instanceof ServiceError && error.status === 404)
          throw Error("Pull request unavailable. Check the number and repository access.");
        throw error;
      });
      const conflicts =
        item.state === "OPEN" &&
        // Bitbucket has no answer when a branch is gone.
        (await api.get<Page<unknown>>(pull + "/conflicts").then(
          ({ values }) => values.length > 0,
          () => false,
        ));
      const byId = new Map(comments.found.map((comment) => [comment.id, comment]));
      const first = (comment: Comment) => {
        let at = comment;
        for (let up = byId.get(at.parent?.id ?? 0); up; up = byId.get(at.parent?.id ?? 0)) at = up;
        return at;
      };
      const runs = statuses.found.map((status) => ({
        name: status.name || status.key,
        state: checks[status.state] ?? "NEUTRAL",
        url: status.url && /^https?:\/\//.test(status.url) ? status.url : undefined,
      }));
      const reached = runs.map(({ state }) => state);
      return {
        ...row(item),
        ...offers(item, writer, conflicts),
        conflicts,
        additions: stats.found.reduce((sum, stat) => sum + (stat.lines_added ?? 0), 0),
        deletions: stats.found.reduce((sum, stat) => sum + (stat.lines_removed ?? 0), 0),
        changedFiles: stats.found.length,
        checks: !reached.length
          ? null
          : reached.includes("FAILURE") || reached.includes("CANCELLED")
            ? "FAILURE"
            : reached.includes("PENDING")
              ? "PENDING"
              : "SUCCESS",
        body: item.description ?? "",
        base: item.destination.branch.name,
        head: item.source.branch.name,
        sha: item.source.commit?.hash ?? "",
        assignees: [],
        events: [
          ...comments.found
            .filter(({ deleted, pending, content }) => !deleted && !pending && content?.raw?.trim())
            .map((comment) => {
              const thread = first(comment);
              const line = thread.inline?.to ?? thread.inline?.from;
              return {
                author: by(comment.user),
                date: utc(comment.created_on),
                body: comment.content?.raw ?? "",
                ...(thread.inline && {
                  location: thread.inline.path + (line ? ":" + line : ""),
                  resolved: !!thread.resolution,
                  thread: {
                    id: String(thread.id),
                    side: thread.inline.to || !line ? ("right" as const) : ("left" as const),
                    canReply: true,
                    canResolve: true,
                  },
                }),
              };
            }),
          ...(item.participants ?? []).flatMap(({ user, state, participated_on }) =>
            state && participated_on
              ? [{ author: by(user), date: utc(participated_on), body: "", state: state.toUpperCase() }]
              : [],
          ),
        ],
        partial: comments.more || stats.more,
        partialChecks: statuses.more,
        runs,
      };
    },
    files: async (number, page) =>
      splitPatch(await api.text(pulls + path`/${number}` + "/diff")).slice((page - 1) * 30, page * 30),
    act: bitbucketActions(context),
    async defaultBranch() {
      const { mainbranch } = await api.get<{ mainbranch?: { name: string } | null }>(root);
      if (!mainbranch) throw Error("This Bitbucket repository has no main branch yet.");
      return mainbranch.name;
    },
    async openFor(branch) {
      const { values } = await search(
        [
          states.open,
          "source.branch.name = " + quoted(branch),
          "source.repository.full_name = " + quoted(repository),
        ],
        1,
        sorts.updated,
      );
      return values[0] && row(values[0]);
    },
    async create({ title, body, head, base, draft }) {
      const created = await api.post<{ id: number }>(pulls, {
        title,
        description: body,
        source: { branch: { name: head } },
        destination: { branch: { name: base } },
        draft,
      });
      return created.id;
    },
  };
}
