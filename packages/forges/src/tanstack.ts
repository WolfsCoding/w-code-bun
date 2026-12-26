import { Effect } from "effect";
import { runState, together, webUrl } from "./checks";
import { path, ServiceError, utc, type Api } from "./http";
import type { ServiceContext } from ".";
import { everything, openOrClosed, pageOf, type IssueService, type ServiceIssue } from "./issues";
import { splitPatch } from "./patch";
import type { PullEvent, PullService } from "./pulls";

// Follows https://source.tanstack.com/llms.txt, checked against the live answers for tanstack/query.
type Label = { name: string; color: string };
type Item = {
  number: number;
  title: string;
  state: "open" | "closed" | "merged";
  moderation?: string;
  author: string | null;
  labels: string[];
  assignees: string[];
  createdAt: number;
};
type Listed = Item & { comments: number; updatedAt: number; closedAt: number | null };
/** `head` is a ref of its own for a pull request that came from GitHub, which has the branch apart. */
type Branches = { base: string; head: string; githubHeadLabel?: string | null; draft: boolean };
type Row = Listed & Branches & { buckets?: { conflicts?: boolean } | null };
type Pull = Item &
  Branches & {
    body: string | null;
    headSha: string;
    mergeable: boolean | null;
    changedFiles: number;
    reviewRequests: (string | { username: string })[];
  };
type Said = {
  id: number;
  comment: string | null;
  author: string | null;
  at: number;
  moderation?: string;
  review?: "approved" | "changes_requested" | "commented" | null;
  /** Set on a comment on a line, which `comments` of the pull request has with its line. */
  path?: string | null;
};
type Happened = { event: string; actor: string | null; at: number };
type Conversation = Listed & {
  kind: "issue" | "pull";
  body: string | null;
  timeline: (Said | Happened)[];
  next: string | null;
  fixedBy?: { number: number; title: string }[];
};
type Thread = {
  id: number;
  path: string;
  line: number | null;
  resolved: boolean;
  comments: Omit<Said, "review" | "path">[];
};
type Run = {
  view?: string;
  name: string;
  status: string;
  conclusion: string | null;
  url: string | null;
};
type Page<T> = { items: T[]; next: string | null };

const by = (user: string | null) => user ?? "Deleted user";
const visible = ({ moderation }: { moderation?: string }) =>
  moderation === undefined || moderation === "visible";
const isMissing = (error: unknown) => error instanceof ServiceError && error.status === 404;
const repo = (repository: string) => {
  const [owner = "", name = ""] = repository.split("/");
  return path`/repos/${owner}/${name}`;
};

/** The names a row has, with the colors only the list of labels knows. */
async function painter(api: Api, root: string) {
  const known = await api.get<Label[]>(root + "/labels");
  const colors = new Map(known.map(({ name, color }) => [name, color.replace("#", "")]));
  return (names: string[]) => names.map((name) => ({ name, color: colors.get(name) ?? "888888" }));
}

/** Pages until one holds a match, because the service takes one label and does not tell merged. */
async function search<T extends Item>(
  api: Api,
  at: string,
  query: Record<string, string | undefined>,
  after: string | null,
  wanted: (item: T) => boolean,
) {
  return api.run(
    Effect.gen(function* () {
      for (let cursor = after ?? undefined, read = 1; ; read++) {
        const { items, next }: Page<T> = yield* api.effects.get<Page<T>>(at, { ...query, cursor });
        const rows = items.filter((item) => visible(item) && wanted(item));
        if (rows.length || !next || read === 5) return { rows, next };
        cursor = next;
      }
    }),
  );
}

/** The conversation from its start, which is the only way the service gives it. */
async function conversation(api: Api, at: string) {
  return api.run(
    Effect.gen(function* () {
      const first = yield* api.effects.get<Conversation>(at);
      const timeline = [...first.timeline];
      let { next } = first;
      for (let read = 1; next && read < 10; read++) {
        const more = yield* api.effects.get<Conversation>(at, { cursor: next });
        timeline.push(...more.timeline);
        next = more.next;
      }
      const said = timeline.filter((entry) => "id" in entry).filter(visible);
      return { ...first, said, happened: timeline.filter((entry) => "event" in entry), partial: !!next };
    }),
  );
}

export function tanstackPulls({ api, site, host, repository, login }: ServiceContext): PullService {
  const root = repo(repository);
  const url = (number: number) => `${site}/@${repository}/pull/${number}`;
  const headOf = ({ head, githubHeadLabel }: Branches) => githubHeadLabel || head;
  const row = (item: Item & Branches, updatedAt: number) => ({
    number: item.number,
    title: item.title,
    url: url(item.number),
    state: item.state,
    draft: item.state === "open" && item.draft,
    author: by(item.author),
    updatedAt: utc(updatedAt),
    review: null,
    checks: null,
    conflicts: false,
  });
  return {
    service: "TanStack Source",
    host,
    repository,
    viewer: login,
    url,
    async list({ state, sort, involvement, text, labels, number }, after) {
      if (sort === "oldest" || sort === "comments")
        throw Error("TanStack Source lists the newest pull requests first. Choose another order.");
      const wanted = (item: Item) =>
        (state === "all" || item.state === state) &&
        labels.every((name) => item.labels.includes(name)) &&
        (!number || item.number === number);
      const [paint, { rows, next }] = await Promise.all([
        painter(api, root),
        search<Row>(
          api,
          root + "/pulls",
          {
            state: state === "merged" ? "closed" : state,
            query: number ? String(number) : text || undefined,
            label: labels[0],
            author: involvement === "authored" ? "@me" : undefined,
            reviewRequested: involvement === "reviewing" ? "@me" : undefined,
          },
          after,
          wanted,
        ),
      ]);
      return {
        rows: rows.map((item) => ({
          ...row(item, item.updatedAt),
          labels: paint(item.labels),
          conflicts: item.state === "open" && !!item.buckets?.conflicts,
        })),
        total: null,
        next: number ? null : next,
      };
    },
    async detail(number) {
      const pull = root + path`/pulls/${number}`;
      const [item, talk, threads, { files }, paint] = await Promise.all([
        api.get<Pull>(pull),
        conversation(api, root + path`/issues/${number}`),
        api.get<Thread[]>(pull + "/comments"),
        api.get<{ files?: { additions: number; deletions: number }[] }>(pull + "/files"),
        painter(api, root),
      ]).catch((error) => {
        throw isMissing(error)
          ? Error("Pull request unavailable. Check the number and repository access.")
          : error;
      });
      const runs = (await api.get<Run[]>(root + "/check-runs", { sha: item.headSha }))
        .filter(({ view }) => view !== "superseded")
        .map((run) => ({
          name: run.name,
          state: runState(run.status, run.conclusion),
          url: webUrl(run.url),
        }));
      const verdicts = new Map<string, string>();
      for (const { review, author } of talk.said)
        if (review && review !== "commented") verdicts.set(by(author), review);
      const given = [...verdicts.values()];
      const requested = item.reviewRequests.map((who) => (typeof who === "string" ? who : who.username));
      const events: PullEvent[] = [
        ...talk.said
          .filter(({ path, review, comment }) => !path && (comment || review !== "commented"))
          .map(({ author, at, comment, review }) => ({
            author: by(author),
            date: utc(at),
            body: comment ?? "",
            ...(review && { state: review.toUpperCase() }),
          })),
        ...threads.flatMap(({ path, line, resolved, comments }) =>
          comments.filter(visible).map(({ author, at, comment }) => ({
            author: by(author),
            date: utc(at),
            body: comment ?? "",
            location: path + (line ? ":" + line : ""),
            resolved,
          })),
        ),
      ];
      const sum = (key: "additions" | "deletions") =>
        files?.reduce((total, file) => total + file[key], 0);
      return {
        ...row(item, talk.updatedAt),
        labels: paint(item.labels),
        additions: sum("additions"),
        deletions: sum("deletions"),
        review: given.includes("changes_requested")
          ? "CHANGES_REQUESTED"
          : requested.length
            ? "REVIEW_REQUIRED"
            : given.length
              ? "APPROVED"
              : null,
        checks: together(runs.map(({ state }) => state)),
        conflicts: item.state === "open" && item.mergeable === false,
        body: item.body ?? "",
        base: item.base,
        head: headOf(item),
        sha: item.headSha,
        changedFiles: item.changedFiles,
        assignees: item.assignees,
        requested,
        events,
        partial: talk.partial,
        partialChecks: false,
        runs,
      };
    },
    async files(number, at) {
      const diff = await api.get<{ patch: string | null; available: boolean; tooLarge: unknown }>(
        root + path`/pulls/${number}` + "/diff",
      );
      if (!diff.available || diff.tooLarge)
        throw Error("TanStack Source cannot show the changes of this pull request.");
      return splitPatch(diff.patch ?? "").slice((at - 1) * 30, at * 30);
    },
    defaultBranch: async () => (await api.get<{ defaultBranch: string }>(root)).defaultBranch,
    async openFor(branch) {
      const { items } = await api.get<Page<Row>>(root + "/pulls", { state: "open", head: branch });
      const found = items.find((item) => headOf(item) === branch);
      return found && row(found, found.updatedAt);
    },
    create: async (request) => (await api.post<{ number: number }>(root + "/pulls", request)).number,
  };
}

const happenings: Record<string, string> = {
  closed: "closed this",
  reopened: "reopened this",
  labeled: "changed the labels",
  unlabeled: "changed the labels",
  assigned: "changed who is assigned",
  unassigned: "changed who is assigned",
  renamed: "changed the title",
};

export function tanstackIssues({ api, site, host, repository }: ServiceContext): IssueService {
  const root = repo(repository);
  const url = (number: number) => `${site}/@${repository}/issues/${number}`;
  const row = (item: Listed): Omit<ServiceIssue, "labels"> => ({
    number: item.number,
    title: item.title,
    state: item.state === "open" ? "OPEN" : "CLOSED",
    stateReason: null,
    author: by(item.author),
    createdAt: utc(item.createdAt),
    updatedAt: utc(item.updatedAt),
    closedAt: item.closedAt ? utc(item.closedAt) : null,
    assignees: item.assignees,
    commentCount: item.comments,
  });
  const none = () => Error("Issue not found. Check the number and your access.");
  async function read(number: number, before = Infinity) {
    const talk = await conversation(api, root + path`/issues/${number}`).catch((error) => {
      throw isMissing(error) ? none() : error;
    });
    // Pull requests share the numbers of issues.
    if (talk.kind !== "issue") throw none();
    const end = Math.min(before, talk.said.length);
    const start = Math.max(0, end - 100);
    return {
      talk,
      page: {
        comments: talk.said.slice(start, end).map(({ id, author, at, comment }) => ({
          id: String(id),
          author: by(author),
          createdAt: utc(at),
          body: comment ?? "",
          url: `${url(number)}#comment-${id}`,
        })),
        older: start ? String(start) : null,
      },
    };
  }
  return {
    service: "TanStack Source",
    host,
    repository,
    url,
    async list({ status, who, q, labels, assignee }, after) {
      const [paint, { rows, next }] = await Promise.all([
        painter(api, root),
        search<Listed>(
          api,
          root + "/issues",
          {
            state: status,
            query: q.trim() || undefined,
            label: labels[0],
            author: who === "authored" ? "@me" : undefined,
            mention: who === "mentioned" ? "@me" : undefined,
            assignee: assignee || (who === "assigned" ? "@me" : undefined),
          },
          after,
          (item) => labels.every((name) => item.labels.includes(name)),
        ),
      ]);
      return { rows: rows.map((item) => ({ ...row(item), labels: paint(item.labels) })), next };
    },
    async detail(number) {
      const [{ talk, page }, paint] = await Promise.all([read(number), painter(api, root)]);
      return {
        ...row({ ...talk, comments: talk.said.length }),
        ...page,
        labels: paint(talk.labels),
        body: talk.body ?? "",
        can: everything,
        ...openOrClosed(row(talk).state),
        pulls: (talk.fixedBy ?? []).map((pull) => ({
          host,
          repository,
          number: pull.number,
          title: pull.title,
          url: `${site}/@${repository}/pull/${pull.number}`,
        })),
        events: talk.happened.flatMap(({ event, actor, at }, index) =>
          happenings[event]
            ? [
                {
                  id: "t" + index,
                  createdAt: utc(at),
                  actor: by(actor),
                  text: happenings[event],
                },
              ]
            : [],
        ),
        reactions: [],
      };
    },
    comments: async (number, before) => (await read(number, pageOf(before))).page,
    async options() {
      const [labels, people] = await Promise.all([
        api.get<Label[]>(root + "/labels"),
        // Only those who may write see who can be assigned.
        api.get<{ username: string }[]>(root + "/assignees").catch((error) => {
          if (error instanceof ServiceError && error.status < 500) return [];
          throw error;
        }),
      ]);
      return {
        labels: labels.map(({ name, color }) => ({ name, color: color.replace("#", "") })),
        assignees: people.map(({ username }) => username).sort(),
        moreLabels: false,
        moreAssignees: false,
      };
    },
    async create({ title, body, labels }) {
      const { number } = await api.post<{ number: number }>(root + "/issues", { title, body });
      if (labels.length)
        await api.post(root + path`/issues/${number}/labels`, { labels }).catch(() => {
          throw Error(`Issue #${number} was created without its labels. TanStack Source refused them.`);
        });
      return number;
    },
    async change(number, change) {
      const issue = root + path`/issues/${number}`;
      if ("comment" in change) await api.write("POST", issue + "/comments", { body: change.comment });
      else if ("labels" in change) await api.write("PUT", issue + "/labels", change);
      else if ("assignees" in change) await api.write("PUT", issue + "/assignees", change);
      else
        await api.write(
          "PATCH",
          issue,
          "status" in change ? { state: change.status.state.toLowerCase() } : change,
        );
    },
  };
}
