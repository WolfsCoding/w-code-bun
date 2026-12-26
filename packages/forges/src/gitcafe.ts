import { Effect } from "effect";
import { runState, together, webUrl } from "./checks";
import { path, ServiceError, utc, type Api } from "./http";
import type { IssueStatus } from "@w-code/issues/types";
import type { ServiceContext } from ".";
import { allowed, idsOf, pageOf, type IssueService, type ServiceIssue } from "./issues";
import type { PullEvent, PullService } from "./pulls";

// Follows https://git.cafe/api/openapi/json, checked against the live answers for theo/t3code.
type Actor =
  { kind: "local"; handle: string } | { kind: "github"; login: string } | { kind: "unavailable" };
type Label = { id: string; name: string; color: string | null };
type Verdict = "approve" | "request_changes" | "comment";
type Person = { id: string; actor: Actor };
type Row = {
  number: number;
  title: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  sourceBranch: string;
  targetBranch: string;
  headOid: string | null;
  author: Actor;
  updatedAt: string;
  version: number;
  labels?: Label[];
  reviewers?: { actor: Actor }[];
  reviewVerdicts?: { items: { verdict: Verdict }[] };
  providerConflictCheck?: { state: string } | null;
};
type Pull = Row & {
  description: string | null;
  /** Null for this repository, and for a fork that GitCafe does not have. */
  sourceRepo: { owner: string; name: string } | null;
  isCrossFork: boolean;
};
type Status = {
  merge: { conflicts: string };
  checks: { contexts: { context: string; state: string; url?: string; skipped?: boolean }[] };
};
type Comment = {
  id: string;
  author: Actor;
  body: string | null;
  createdAt: string;
  path?: string | null;
  line?: number | null;
  resolvedAt?: string | null;
  threadId?: string;
};
type Review = Comment & { verdict: Verdict; dismissedAt: string | null };
type Change = {
  path: string;
  additions?: number;
  deletions?: number;
  hunks?: {
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    lines: { origin: string; content: string }[];
  }[];
};
type Issue = {
  number: number;
  title: string;
  description: string | null;
  stateType: string;
  author: Actor;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  labels: Label[];
  assignees: Person[];
  version: number;
  capabilities: Record<
    "edit" | "comment" | "close" | "reopen" | "manageAssignees" | "manageLabels",
    boolean
  >;
  reactionCounts?: { items: { emojiValue?: string; count: number }[] };
};
type Page<T> = { items: T[]; next: string | null };

const LIMIT = 100;
const by = (actor: Actor) =>
  actor.kind === "local" ? actor.handle : actor.kind === "github" ? actor.login : "Deleted user";
const label = ({ name, color }: Label) => ({ name, color: (color ?? "888888").replace("#", "") });
const isMissing = (error: unknown) => error instanceof ServiceError && error.status === 404;
const repo = (repository: string) => {
  const [owner = "", name = ""] = repository.split("/");
  return path`/repos/${owner}/${name}`;
};
const carries = (names: string[]) => (item: { labels?: Label[] }) =>
  names.every((name) => item.labels?.some((other) => other.name === name));

/** Everything a list holds, up to `limit` pages. `next` is set when there is more. */
async function all<T>(api: Api, at: string, query = {}, limit = 10): Promise<Page<T>> {
  return api.run(
    Effect.gen(function* () {
      const items: T[] = [];
      let after: string | undefined;
      for (let read = 1; ; read++) {
        const found: Page<T> = yield* api.effects.get<Page<T>>(at, { ...query, limit: LIMIT, after });
        items.push(...found.items);
        if (!found.next || found.next === after || read === limit) return { items, next: found.next };
        after = found.next;
      }
    }),
  );
}
const labelsOf = (api: Api, root: string) => all<Label>(api, root + "/labels");
/** The filters and writes take ids. A list matches any of several, so `carries` checks the rest. */
async function labelId(api: Api, root: string, name?: string) {
  return name === undefined
    ? undefined
    : (await labelsOf(api, root)).items.find((item) => item.name === name)?.id;
}

function verdict(given: Verdict[], requested: number) {
  if (given.includes("request_changes")) return "CHANGES_REQUESTED";
  if (requested) return "REVIEW_REQUIRED";
  return given.includes("approve") ? "APPROVED" : null;
}
const states = { approve: "APPROVED", request_changes: "CHANGES_REQUESTED", comment: "COMMENTED" };

function patchOf({ hunks }: Change) {
  const ends = (origin?: string) => origin === "=" || origin === "<" || origin === ">";
  return hunks
    ?.flatMap(({ oldStart, oldLines, newStart, newLines, lines }) => [
      `@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`,
      ...lines.flatMap(({ origin, content }, at) => {
        const mark = "\\ No newline at end of file";
        if (ends(origin)) return [mark];
        const line = origin + content.replace(/\n$/, "");
        return content.endsWith("\n") || ends(lines[at + 1]?.origin) ? [line] : [line, mark];
      }),
    ])
    .join("\n");
}

export function gitcafePulls(context: ServiceContext): PullService {
  const { api, site, host, repository, login, user } = context;
  const root = repo(repository);
  const url = (number: number) => `${site}/${repository}/pulls/${number}`;
  const row = (item: Row) => ({
    number: item.number,
    title: item.title,
    url: url(item.number),
    state: item.state,
    draft: item.state === "open" && item.draft,
    author: by(item.author),
    updatedAt: utc(item.updatedAt),
    labels: (item.labels ?? []).map(label),
    review: verdict(
      (item.reviewVerdicts?.items ?? []).map((given) => given.verdict),
      item.reviewers?.length ?? 0,
    ),
    checks: null,
    conflicts: item.state === "open" && item.providerConflictCheck?.state === "conflicting",
  });
  return {
    service: "GitCafe",
    host,
    repository,
    viewer: login,
    url,
    async list({ state, sort, involvement, text, labels, number }, after) {
      const wanted = (item: Row) => (state === "all" || item.state === state) && carries(labels)(item);
      if (number) {
        const [item, given] = await Promise.all([
          api.get<Pull>(root + path`/pulls/${number}`),
          api.get<Page<Label>>(root + path`/pulls/${number}/labels`, { limit: LIMIT }),
        ]).catch((error) => {
          if (isMissing(error)) return [undefined, undefined];
          throw error;
        });
        const found = item && { ...item, labels: given?.items };
        const rows = found && wanted(found) ? [row(found)] : [];
        return { rows, total: rows.length, next: null };
      }
      if (sort === "comments")
        throw Error("GitCafe cannot sort pull requests by comments. Choose another order.");
      const id = await labelId(api, root, labels[0]);
      if (labels.length && !id) return { rows: [], total: 0, next: null };
      const mine = JSON.stringify([user]);
      const query = {
        limit: LIMIT,
        // GitCafe orders by creation only.
        sort: sort === "oldest" ? "oldest" : "newest",
        state: state === "all" ? undefined : state,
        q: text || undefined,
        labels: id && JSON.stringify([id]),
        authors: involvement === "authored" ? mine : undefined,
        reviewers: involvement === "reviewing" ? mine : undefined,
      };
      return api.run(
        Effect.gen(function* () {
          let cursor = after ?? undefined;
          for (let read = 1; ; read++) {
            const { items, next }: Page<Row> = yield* api.effects.get<Page<Row>>(root + "/pulls", {
              ...query,
              after: cursor,
            });
            const rows = items.filter(wanted).map(row);
            if (rows.length || !next || read === 5) return { rows, total: null, next };
            cursor = next;
          }
        }),
      );
    },
    async detail(number) {
      const pull = root + path`/pulls/${number}`;
      const [item, status, labels, asked, comments, reviews, changes, assignees] = await Promise.all([
        api.get<Pull>(pull),
        api.get<Status>(pull + "/status"),
        all<Label>(api, pull + "/labels"),
        all<Person>(api, pull + "/reviewers"),
        all<Comment>(api, pull + "/comments"),
        all<Review>(api, pull + "/reviews"),
        all<Change>(api, pull + "/changes"),
        all<Person>(api, pull + "/assignees"),
      ]).catch((error) => {
        throw isMissing(error)
          ? Error("Pull request unavailable. Check the number and repository access.")
          : error;
      });
      const runs = status.checks.contexts.map(({ context, state, url, skipped }) => ({
        name: context,
        state: runState(state === "pending" ? state : "completed", skipped ? "skipped" : state),
        url: webUrl(url),
      }));
      const last = new Map<string, Verdict>();
      for (const review of reviews.items)
        if (!review.dismissedAt && review.verdict !== "comment")
          last.set(by(review.author), review.verdict);
      const resolved = new Set(
        comments.items.filter((item) => item.resolvedAt).map((item) => item.threadId ?? item.id),
      );
      const events: PullEvent[] = [
        ...comments.items.map((item) => ({
          author: by(item.author),
          date: utc(item.createdAt),
          body: item.body ?? "",
          ...(item.path && {
            location: item.path + (item.line ? ":" + item.line : ""),
            resolved: resolved.has(item.threadId ?? item.id),
          }),
        })),
        ...reviews.items
          .filter((review) => review.body || review.verdict !== "comment")
          .map((review) => ({
            author: by(review.author),
            date: utc(review.createdAt),
            body: review.body ?? "",
            state: review.dismissedAt ? "DISMISSED" : states[review.verdict],
          })),
      ];
      return {
        ...row({ ...item, labels: labels.items }),
        review: verdict([...last.values()], asked.items.length),
        checks: together(runs.map(({ state }) => state)),
        conflicts: item.state === "open" && status.merge.conflicts === "conflicting",
        body: item.description ?? "",
        base: item.targetBranch,
        head: (item.sourceRepo ? item.sourceRepo.owner + ":" : "") + item.sourceBranch,
        sha: item.headOid ?? "",
        changedFiles: changes.items.length,
        assignees: assignees.items.map(({ actor }) => by(actor)),
        requested: asked.items.map(({ actor }) => by(actor)),
        events,
        partial: !!(comments.next || reviews.next),
        partialChecks: false,
        runs,
      };
    },
    async files(number, at) {
      const pull = root + path`/pulls/${number}`;
      const { version } = await api.get<Pull>(pull);
      const pages = Math.ceil((at * 30) / LIMIT);
      const { items } = await all<Change>(api, pull + "/changes", { expectedVersion: version }, pages);
      const paths = items.slice((at - 1) * 30, at * 30).map((file) => file.path);
      if (!paths.length) return [];
      // A read, which takes the names in its body.
      const found = await api.post<{ items: Change[] }>(pull + "/diff-files", {
        paths,
        expectedVersion: version,
      });
      return found.items.map((file) => ({
        filename: file.path,
        additions: file.additions,
        deletions: file.deletions,
        patch: patchOf(file) || undefined,
      }));
    },
    defaultBranch: async () => (await api.get<{ defaultBranch: string }>(root)).defaultBranch,
    async openFor(branch) {
      const { items } = await api.get<Page<Row>>(root + "/pulls", {
        limit: 1,
        state: "open",
        sourceBranches: JSON.stringify([branch]),
        crossForkValues: "[false]",
      });
      return items[0] && row(items[0]);
    },
    async create({ title, body, head, base, draft }) {
      const { id } = await api.get<{ id: string }>(root);
      const made = await api.post<Row>(root + "/pulls", {
        repo: id,
        source: head,
        target: base,
        title,
        ...(body && { description: body }),
      });
      if (draft && !made.draft)
        await api
          .post(root + path`/pulls/${made.number}/draft`, { expectedVersion: made.version })
          .catch(() => {
            throw Error(`Pull request #${made.number} was opened, but GitCafe did not make it a draft.`);
          });
      return made.number;
    },
  };
}

const reactions: Record<string, string> = {
  "👍": "THUMBS_UP",
  "👎": "THUMBS_DOWN",
  "😄": "LAUGH",
  "🎉": "HOORAY",
  "😕": "CONFUSED",
  "❤": "HEART",
  "🚀": "ROCKET",
  "👀": "EYES",
};

const closings: IssueStatus[] = [
  { id: "completed", name: "Close as completed", state: "CLOSED", stateReason: null },
  { id: "canceled", name: "Close as not planned", state: "CLOSED", stateReason: "NOT_PLANNED" },
];
const reopening: IssueStatus = { id: "open", name: "Reopen issue", state: "OPEN", stateReason: null };

export function gitcafeIssues(context: ServiceContext): IssueService {
  const { api, site, host, repository, user } = context;
  const root = repo(repository);
  const url = (number: number) => `${site}/${repository}/issues/${number}`;
  const row = (item: Issue): ServiceIssue => ({
    number: item.number,
    title: item.title,
    state: /^(completed|canceled)$/.test(item.stateType) ? "CLOSED" : "OPEN",
    stateReason: item.stateType === "canceled" ? "NOT_PLANNED" : null,
    author: by(item.author),
    createdAt: utc(item.createdAt),
    updatedAt: utc(item.updatedAt),
    closedAt: item.closedAt && utc(item.closedAt),
    labels: item.labels.map(label),
    assignees: item.assignees.map(({ actor }) => by(actor)),
    // Only the issue itself knows its comments.
    commentCount: 0,
  });
  async function comments(number: number, before = Infinity) {
    const { items } = await all<Comment>(api, root + path`/issues/${number}/comments/`);
    const end = Math.min(before, items.length);
    const start = Math.max(0, end - 100);
    return {
      total: items.length,
      page: {
        comments: items.slice(start, end).map((item) => ({
          id: item.id,
          author: by(item.author),
          createdAt: utc(item.createdAt),
          body: item.body ?? "",
          url: url(number),
        })),
        older: start ? String(start) : null,
      },
    };
  }
  /** Only those who may sort issues see who can be assigned. */
  const people = () =>
    all<Person>(api, root + "/issues/assignee-candidates").catch((error): Page<Person> => {
      if (error instanceof ServiceError && error.status < 500) return { items: [], next: null };
      throw error;
    });
  return {
    service: "GitCafe",
    host,
    repository,
    url,
    async list({ status, who, order, q, labels, assignee }, after) {
      if (who === "mentioned")
        throw Error("GitCafe cannot tell which issues mention you. Choose another filter.");
      const [id, person] = await Promise.all([
        labelId(api, root, labels[0]),
        assignee
          ? people().then(({ items }) => items.find(({ actor }) => by(actor) === assignee)?.id)
          : undefined,
      ]);
      if ((labels.length && !id) || (assignee && !person)) return { rows: [], next: null };
      const { items, next } = await api.get<Page<Issue>>(root + "/issues/", {
        limit: LIMIT,
        sort: order,
        direction: "desc",
        statuses: status === "all" ? undefined : status,
        q: q.trim() || undefined,
        labels: id,
        author: who === "authored" ? user : undefined,
        assignee: person ?? (who === "assigned" ? user : undefined),
        after: after ?? undefined,
      });
      return { rows: items.filter(carries(labels)).map(row), next };
    },
    async detail(number) {
      const issue = root + path`/issues/${number}`;
      const [item, { total, page }, links] = await Promise.all([
        api.get<Issue>(issue),
        comments(number),
        all<{ number: number; title: string }>(api, issue + "/links/"),
      ]).catch((error) => {
        throw isMissing(error) ? Error("Issue not found. Check the number and your access.") : error;
      });
      const { state, stateReason } = row(item);
      const open = state === "OPEN";
      const { edit, comment, close, reopen, manageLabels, manageAssignees } = item.capabilities;
      return {
        ...row(item),
        ...page,
        commentCount: total,
        body: item.description ?? "",
        pulls: links.items.map((pull) => ({
          host,
          repository,
          number: pull.number,
          title: pull.title,
          url: `${site}/${repository}/pulls/${pull.number}`,
        })),
        events: [],
        can: allowed({
          status: open ? close : reopen,
          edit,
          comment,
          labels: manageLabels,
          assignees: manageAssignees,
        }),
        status: open ? "Open" : stateReason ? "Not planned" : "Closed",
        statuses: open ? closings : [reopening],
        reactions: (item.reactionCounts?.items ?? []).flatMap(({ emojiValue = "", count }) => {
          const content = reactions[emojiValue.replaceAll("\uFE0F", "")];
          return content ? [{ content, count }] : [];
        }),
      };
    },
    comments: async (number, before) => (await comments(number, pageOf(before))).page,
    async options() {
      const [labels, found] = await Promise.all([labelsOf(api, root), people()]);
      return {
        labels: labels.items.map(label),
        assignees: found.items.map(({ actor }) => by(actor)).sort(),
        moreLabels: !!labels.next,
        moreAssignees: !!found.next,
      };
    },
    async create({ title, body, labels }) {
      const known = labels.length ? (await labelsOf(api, root)).items : [];
      const labelIds = labels.map((name) => {
        const match = known.find((item) => item.name === name);
        if (!match) throw Error(`GitCafe has no label "${name}" for this repository.`);
        return match.id;
      });
      const made = await api.post<Issue>(root + "/issues/", { title, description: body, labelIds });
      return made.number;
    },
    async change(number, change) {
      const issue = root + path`/issues/${number}`;
      if ("comment" in change) return api.write("POST", issue + "/comments/", { body: change.comment });
      const item = await api.get<Issue>(issue);
      const none = (name: string) => `GitCafe does not offer "${name}" for this repository.`;
      const send = (method: "POST" | "PUT" | "PATCH", at: string, input: object) =>
        api.write(method, issue + at, { ...input, expectedVersion: item.version });
      if ("labels" in change) {
        const { items } = await labelsOf(api, root);
        const labelIds = idsOf(change.labels, item.labels, items, ({ name }) => name, none);
        await send("PUT", "/labels", { labelIds });
      } else if ("assignees" in change) {
        const { items } = await people();
        const nameOf = ({ actor }: Person) => by(actor);
        const actorIds = idsOf(change.assignees, item.assignees, items, nameOf, none);
        await send("PUT", "/assignees", { actorIds });
      } else if ("status" in change) {
        const { id, state } = change.status;
        if (state === "CLOSED") await send("POST", "/close", { state: id });
        else await send("POST", "/reopen", {});
      } else await send("PATCH", "", "title" in change ? change : { description: change.body });
    },
  };
}
