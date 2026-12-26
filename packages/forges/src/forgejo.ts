import { Effect } from "effect";
import { mergeChoice, offered } from "./actions";
import { forgejoActions, scheduled } from "./forgejoActions";
import { path, ServiceError, utc, type Api } from "./http";
import type { ServiceContext } from ".";
import { allowed, idsOf, openOrClosed, pageOf, type IssueService, type ServiceIssue } from "./issues";
import { splitPatch } from "./patch";
import { mergeMethods, verdicts } from "@w-code/pulls/model";
import type { PullEvent, PullService } from "./pulls";

// Forgejo and Gitea, checked against the live answers of codeberg.org.
export type User = { login: string } | null;
type Label = { id: number; name: string; color: string };
type Issue = {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  user: User;
  labels: Label[] | null;
  assignees: NonNullable<User>[] | null;
  comments: number;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  is_locked?: boolean;
  repository?: { full_name: string } | null;
  pull_request?: { merged: boolean; draft?: boolean } | null;
};
export type Pull = Omit<Issue, "pull_request" | "repository"> & {
  draft?: boolean;
  mergeable?: boolean;
  is_locked?: boolean;
  merged: boolean;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  requested_reviewers?: User[] | null;
  base: { ref: string };
  head: { ref: string; sha: string; repo: { full_name: string } | null };
};
export type Repository = {
  default_branch: string;
  archived?: boolean;
  permissions?: { push?: boolean };
  allow_merge_commits?: boolean;
  allow_squash_merge?: boolean;
  allow_rebase?: boolean;
  default_merge_style?: string;
  default_delete_branch_after_merge?: boolean;
};
type Comment = { id: number; body: string; user: User; created_at: string; html_url: string };
type Review = Omit<Comment, "created_at"> & {
  state: string;
  dismissed?: boolean;
  submitted_at: string;
  comments_count: number;
};
type ReviewComment = Comment & {
  path: string;
  position: number;
  original_position: number;
  resolver: User;
};
type Status = { context: string; status: string; target_url: string | null };
type Entry = {
  id: number;
  type: string;
  user: User;
  created_at: string;
  body?: string;
  label?: Label | null;
  assignee?: User;
  removed_assignee?: boolean;
  new_title?: string;
  ref_issue?:
    (Pick<Issue, "number" | "title" | "repository" | "pull_request"> & { html_url: string }) | null;
};

const LIMIT = 50;
export const by = (user?: User) => user?.login ?? "Deleted user";
const label = ({ name, color }: Label) => ({ name, color: color.replace("#", "") });
export const repo = (repository: string) => {
  const [owner = "", name = ""] = repository.split("/");
  return path`/repos/${owner}/${name}`;
};
const isMissing = (error: unknown) => error instanceof ServiceError && error.status === 404;

/** One page of a list, and whether the server has another. */
export function page<T>(api: Api, at: string, number: number, query = {}) {
  return api.run(pageEffect<T>(api, at, number, query));
}
export function pageEffect<T>(api: Api, at: string, number: number, query = {}) {
  return Effect.gen(function* () {
    const { data, headers } = yield* api.effects.json<T[] | null>(at, {
      query: { ...query, limit: LIMIT, page: number },
    });
    const total = headers.get("x-total-count");
    return {
      rows: data ?? [],
      total: total === null ? null : Number(total),
      more: /rel="?next/.test(headers.get("link") ?? ""),
    };
  });
}
/** The labels of the repository, and of the organization when that is what owns it. */
export function labelsOf(api: Api, repository: string) {
  return api.run(labelsEffect(api, repository));
}
export const labelsEffect = Effect.fn("forgejo.labels")(function* (api: Api, repository: string) {
  const owner = repository.split("/")[0];
  const [own, shared] = yield* Effect.all(
    [
      pageEffect<Label>(api, repo(repository) + "/labels", 1),
      pageEffect<Label>(api, path`/orgs/${owner}/labels`, 1).pipe(
        Effect.orElseSucceed(() => ({ rows: [], more: false })),
      ),
    ],
    { concurrency: "unbounded" },
  );
  return { rows: [...own.rows, ...shared.rows], more: own.more || shared.more };
});
/** A server without the label answers as if it was not asked for, and takes several as "any of". */
const carries = (names: string[]) => (item: Issue) =>
  names.every((name) => item.labels?.some((other) => other.name === name));

const checks: Record<string, string> = {
  success: "SUCCESS",
  failure: "FAILURE",
  error: "FAILURE",
  skipped: "SKIPPED",
  warning: "NEUTRAL",
};
const check = (status: string) => checks[status] ?? "PENDING";
export const work = /^(?:\[WIP\]|WIP:)\s*/i;

export function forgejoPulls(context: ServiceContext): PullService {
  const { api, site, host, repository, login } = context;
  const root = repo(repository);
  const url = (number: number) => `${site}/${repository}/pulls/${number}`;
  function row(item: Issue | Pull) {
    const { merged, draft } = "merged" in item ? item : (item.pull_request ?? { merged: false });
    const state = merged ? ("merged" as const) : item.state;
    return {
      number: item.number,
      title: item.title.replace(work, ""),
      url: url(item.number),
      state,
      draft: state === "open" && (draft ?? work.test(item.title)),
      author: by(item.user),
      updatedAt: utc(item.updated_at),
      labels: (item.labels ?? []).map(label),
      review: null,
      checks: null,
      conflicts: false,
    };
  }
  function verdict(reviews: Review[], requested: number) {
    const last = new Map<string, string>();
    for (const review of reviews)
      if (!review.dismissed && (review.state === "APPROVED" || review.state === "REQUEST_CHANGES"))
        last.set(by(review.user), review.state);
    const given = [...last.values()];
    if (given.includes("REQUEST_CHANGES")) return "CHANGES_REQUESTED";
    return requested ? "REVIEW_REQUIRED" : given.length ? "APPROVED" : null;
  }
  function offers(item: Pull, rules: Repository, waiting: boolean, settled: boolean) {
    const active = !rules.archived;
    const open = active && item.state === "open";
    const { draft } = row(item);
    const writer = active && !!rules.permissions?.push;
    const own = item.user?.login === login;
    const editor = writer || (active && own);
    const mergeable = open && writer && !draft && !waiting;
    const choice = mergeChoice(
      {
        merge: rules.allow_merge_commits,
        squash: rules.allow_squash_merge,
        rebase: rules.allow_rebase,
      },
      mergeMethods.find((method) => method === rules.default_merge_style),
    );
    return {
      merge: {
        ...choice,
        // It does not say with which method.
        ...(waiting && { waiting: choice.preferred ?? "merge" }),
        ...(open &&
          !draft &&
          item.mergeable === false && {
            blocked: "Forgejo cannot merge it as it is now. It may have conflicts with the base branch.",
          }),
      },
      verdicts: own ? (["comment"] as const).slice() : [...verdicts],
      can: offered({
        merge: mergeable,
        autoMerge: mergeable && item.mergeable !== false && !settled,
        cancelAutoMerge: open && writer && waiting,
        close: open && editor,
        reopen: active && item.state === "closed" && !item.merged && editor,
        ready: open && draft && editor,
        draft: open && !draft && editor,
        comment: active && (writer || !item.is_locked),
        review: open,
        edit: editor,
        labels: writer,
        assignees: writer,
        reviewers: open && editor,
      }),
    };
  }
  return {
    service: "Forgejo",
    host,
    repository,
    viewer: login,
    url,
    async list({ state, sort, involvement, text, labels, number }, after) {
      const wanted = (item: Issue) =>
        !!item.pull_request &&
        carries(labels)(item) &&
        (state === "all" || row(item).state === state) &&
        (!item.repository || item.repository.full_name.toLowerCase() === repository.toLowerCase());
      if (number) {
        const found = await api.get<Issue>(root + path`/issues/${number}`).catch((error) => {
          if (isMissing(error)) return undefined;
          throw error;
        });
        const rows = found && wanted(found) ? [row(found)] : [];
        return { rows, total: rows.length, next: null };
      }
      const query = {
        type: "pulls",
        state: state === "merged" ? "closed" : state,
        q: text || undefined,
        labels: labels.join(",") || undefined,
        sort: { updated: "recentupdate", newest: "latest", oldest: "oldest", comments: "mostcomment" }[
          sort
        ],
      };
      const [list, more] =
        involvement === "reviewing"
          ? // Only the search over every repository knows who was asked to review.
            ["/repos/issues/search", { review_requested: true, owner: repository.split("/")[0] }]
          : [root + "/issues", { created_by: involvement === "authored" ? login : undefined }];
      // The server cannot tell merged from closed, so a page of its own may hold no match at all.
      return api.run(
        Effect.gen(function* () {
          for (let at = pageOf(after), read = 1; ; at++, read++) {
            const found = yield* pageEffect<Issue>(api, list, at, { ...query, ...more });
            const rows = found.rows.filter(wanted).map(row);
            if (!rows.length && found.more && read < 5) continue;
            const exact =
              (state === "open" || state === "all") && !labels.length && involvement !== "reviewing";
            return { rows, total: exact ? found.total : null, next: found.more ? String(at + 1) : null };
          }
        }),
      );
    },
    async detail(number) {
      const pull = root + path`/pulls/${number}`;
      const [item, rules, comments, reviews] = await Promise.all([
        api.get<Pull>(pull),
        api.get<Repository>(root),
        api.get<Comment[] | null>(root + path`/issues/${number}/comments`),
        page<Review>(api, pull + "/reviews", 1),
      ]).catch((error) => {
        if (isMissing(error))
          throw Error("Pull request unavailable. Check the number and repository access.");
        throw error;
      });
      const [statuses, waiting, inline] = await Promise.all([
        page<Status>(api, root + path`/statuses/${item.head.sha}`, 1, { sort: "recentupdate" }),
        item.state === "open" && scheduled(context, number),
        Promise.all(
          reviews.rows
            .filter((review) => review.comments_count > 0 && review.state !== "PENDING")
            .slice(-20)
            .map((review) => api.get<ReviewComment[] | null>(pull + `/reviews/${review.id}/comments`)),
        ),
      ]);
      // Every run of a check is kept, the latest first.
      const latest = statuses.rows.filter(
        (status, at, all) => all.findIndex((other) => other.context === status.context) === at,
      );
      const states = latest.map(({ status }) => check(status));
      const requested = (item.requested_reviewers ?? []).flatMap((user) => user?.login ?? []);
      const events: PullEvent[] = [
        ...(comments ?? []).map((comment) => ({
          author: by(comment.user),
          date: utc(comment.created_at),
          body: comment.body,
        })),
        ...reviews.rows
          .filter(
            ({ state, body }) =>
              /^(APPROVED|REQUEST_CHANGES)$/.test(state) || (state === "COMMENT" && body),
          )
          .map((review) => ({
            author: by(review.user),
            date: utc(review.submitted_at),
            body: review.body,
            state: review.dismissed
              ? "DISMISSED"
              : review.state === "REQUEST_CHANGES"
                ? "CHANGES_REQUESTED"
                : review.state === "COMMENT"
                  ? "COMMENTED"
                  : review.state,
          })),
        ...inline
          .flatMap((found) => found ?? [])
          .map((comment) => {
            const line = comment.position || comment.original_position;
            return {
              author: by(comment.user),
              date: utc(comment.created_at),
              body: comment.body,
              location: comment.path + (line ? ":" + line : ""),
              resolved: !!comment.resolver,
              // Both sides have a line of the same number. The left one has a conversation of its own.
              ...(!comment.position && {
                thread: { id: `${comment.path}:${line} left`, side: "left" as const },
              }),
            };
          }),
      ];
      return {
        ...row(item),
        additions: item.additions,
        deletions: item.deletions,
        review: verdict(reviews.rows, requested.length),
        checks: !states.length
          ? null
          : (["FAILURE", "PENDING"].find((state) => states.includes(state)) ?? "SUCCESS"),
        body: item.body ?? "",
        base: item.base.ref,
        head: item.head.ref,
        sha: item.head.sha,
        changedFiles: item.changed_files ?? 0,
        assignees: (item.assignees ?? []).map(by),
        requested,
        events,
        ...offers(
          item,
          rules,
          waiting,
          !states.some((state) => state === "PENDING" || state === "FAILURE"),
        ),
        partial: reviews.more,
        partialChecks: statuses.more,
        runs: latest.map(({ context, status, target_url }) => ({
          name: context || "check",
          state: check(status),
          url:
            target_url &&
            URL.canParse(target_url, site) &&
            /^https?:/.test(new URL(target_url, site).href)
              ? new URL(target_url, site).href
              : undefined,
        })),
      };
    },
    // The list of files has no patches, and the whole diff has both.
    files: async (number, at) =>
      splitPatch(await api.text(root + path`/pulls/${number}` + ".diff")).slice((at - 1) * 30, at * 30),
    act: forgejoActions(context),
    async options() {
      const { labels, assignees, moreLabels, moreAssignees } = await forgejoIssues(context).options();
      return { labels, people: assignees, more: { labels: moreLabels, people: moreAssignees } };
    },
    defaultBranch: async () => (await api.get<Repository>(root)).default_branch,
    async openFor(branch) {
      return api.run(
        Effect.gen(function* () {
          for (let at = 1; at <= 5; at++) {
            // Forgejo 16 finds the branch itself. Older servers ignore `head` and list all.
            const { rows, more } = yield* pageEffect<Pull>(api, root + "/pulls", at, {
              state: "open",
              sort: "recentupdate",
              head: branch,
            });
            const found = rows.find(
              ({ head }) =>
                head.ref === branch && head.repo?.full_name.toLowerCase() === repository.toLowerCase(),
            );
            if (found) return row(found);
            if (!more) return;
          }
        }),
      );
    },
    async create({ title, body, head, base, draft }) {
      const created = await api.post<{ number: number }>(root + "/pulls", {
        title: draft ? "WIP: " + title : title,
        body,
        head,
        base,
      });
      return created.number;
    },
  };
}

const reactions: Record<string, string> = {
  "+1": "THUMBS_UP",
  "-1": "THUMBS_DOWN",
  laugh: "LAUGH",
  hooray: "HOORAY",
  confused: "CONFUSED",
  heart: "HEART",
  rocket: "ROCKET",
  eyes: "EYES",
};
function text(entry: Entry) {
  switch (entry.type) {
    case "close":
      return "closed this";
    case "reopen":
      return "reopened this";
    case "label":
      return (entry.body === "1" ? "added " : "removed ") + (entry.label?.name ?? "a label");
    case "assignees":
      return (entry.removed_assignee ? "unassigned " : "assigned ") + by(entry.assignee);
    case "change_title":
      return "changed the title to " + entry.new_title;
  }
}

export function forgejoIssues({ api, site, host, repository, login }: ServiceContext): IssueService {
  const root = repo(repository);
  const url = (number: number) => `${site}/${repository}/issues/${number}`;
  const row = (item: Issue): ServiceIssue => ({
    number: item.number,
    title: item.title,
    state: item.state === "closed" ? "CLOSED" : "OPEN",
    stateReason: null,
    author: by(item.user),
    createdAt: utc(item.created_at),
    updatedAt: utc(item.updated_at),
    closedAt: item.closed_at && utc(item.closed_at),
    labels: (item.labels ?? []).map(label),
    assignees: (item.assignees ?? []).map(by),
    commentCount: item.comments,
  });
  /** The server answers with every comment, so older ones are cut off here. */
  async function comments(number: number, before = Infinity) {
    const all = (await api.get<Comment[] | null>(root + path`/issues/${number}/comments`)) ?? [];
    const end = Math.min(before, all.length);
    const start = Math.max(0, end - 100);
    return {
      comments: all.slice(start, end).map((comment) => ({
        id: String(comment.id),
        author: by(comment.user),
        createdAt: utc(comment.created_at),
        body: comment.body,
        url: comment.html_url || url(number),
      })),
      older: start ? String(start) : null,
    };
  }
  const labels = () => labelsOf(api, repository);
  return {
    service: "Forgejo",
    host,
    repository,
    url,
    async list({ status, who, order, q, labels, assignee }, after) {
      const found = await page<Issue>(api, root + "/issues", pageOf(after), {
        type: "issues",
        state: status,
        sort: order === "created" ? "latest" : "recentupdate",
        q: q.trim() || undefined,
        labels: labels.join(",") || undefined,
        created_by: who === "authored" ? login : undefined,
        mentioned_by: who === "mentioned" ? login : undefined,
        assigned_by: assignee || (who === "assigned" ? login : undefined),
      }).catch((error) => {
        throw isMissing(error)
          ? Error(`Forgejo has no issues for ${repository}, or your token cannot read them.`)
          : error;
      });
      const mine = (item: Issue) =>
        who !== "assigned" || !!item.assignees?.some((person) => person.login === login);
      return {
        rows: found.rows
          .filter((item) => !item.pull_request && carries(labels)(item) && mine(item))
          .map(row),
        next: found.more ? String(pageOf(after) + 1) : null,
      };
    },
    async detail(number) {
      const issue = root + path`/issues/${number}`;
      const none = () => Error("Issue not found. Check the number and your access.");
      type Access = { archived?: boolean; permissions?: { push?: boolean } };
      const [item, { archived, permissions }, page_, timeline, given] = await Promise.all([
        api.get<Issue>(issue),
        api.get<Access>(root),
        comments(number),
        // An entry the server cannot show is null.
        page<Entry | null>(api, issue + "/timeline", 1),
        api.get<{ content: string }[] | null>(issue + "/reactions"),
      ]).catch((error) => {
        throw isMissing(error) ? none() : error;
      });
      // Pull requests share the numbers of issues.
      if (item.pull_request) throw none();
      const entries = timeline.rows.filter((entry) => entry !== null);
      const counts = new Map<string, number>();
      for (const { content } of given ?? [])
        counts.set(reactions[content] ?? content, (counts.get(reactions[content] ?? content) ?? 0) + 1);
      const pulls = entries.flatMap(({ ref_issue: ref }) =>
        ref?.pull_request
          ? [
              {
                host,
                repository: ref.repository?.full_name ?? repository,
                number: ref.number,
                title: ref.title,
                url: ref.html_url,
              },
            ]
          : [],
      );
      const writer = !!permissions?.push;
      const author = item.user?.login === login;
      return {
        ...row(item),
        ...page_,
        body: item.body ?? "",
        can: archived
          ? []
          : allowed({
              status: writer || author,
              edit: writer || author,
              comment: writer || !item.is_locked,
              labels: writer,
              assignees: writer,
            }),
        ...openOrClosed(row(item).state),
        pulls: pulls.filter((pull, at) => pulls.findIndex(({ url }) => url === pull.url) === at),
        events: entries.flatMap((entry) => {
          const said = text(entry);
          return said
            ? [
                {
                  id: "t" + entry.id,
                  createdAt: utc(entry.created_at),
                  actor: by(entry.user),
                  text: said,
                },
              ]
            : [];
        }),
        reactions: [...counts].map(([content, count]) => ({ content, count })),
      };
    },
    comments: (number, before) => comments(number, pageOf(before)),
    async options() {
      const [found, people] = await Promise.all([
        labels(),
        api.get<NonNullable<User>[] | null>(root + "/assignees"),
      ]);
      return {
        labels: found.rows.map(label),
        assignees: (people ?? []).map(by).sort(),
        moreLabels: found.more,
        moreAssignees: false,
      };
    },
    async create({ title, body, labels: names }) {
      const known = names.length ? (await labels()).rows : [];
      const ids = names.map((name) => {
        const match = known.find((item) => item.name === name);
        if (!match) throw Error(`Forgejo has no label "${name}" for this repository.`);
        return match.id;
      });
      return (await api.post<{ number: number }>(root + "/issues", { title, body, labels: ids })).number;
    },
    async change(number, change) {
      const issue = root + path`/issues/${number}`;
      if ("comment" in change) return api.write("POST", issue + "/comments", { body: change.comment });
      if ("labels" in change) {
        const [item, known] = await Promise.all([api.get<Issue>(issue), labels()]);
        const none = (name: string) => `Forgejo has no label "${name}" for this repository.`;
        const ids = idsOf(change.labels, item.labels ?? [], known.rows, ({ name }) => name, none);
        return api.write("PUT", issue + "/labels", { labels: ids });
      }
      await api.write(
        "PATCH",
        issue,
        "status" in change ? { state: change.status.state.toLowerCase() } : change,
      );
    },
  };
}
