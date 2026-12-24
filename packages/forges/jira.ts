import { adfToMarkdown, markdownToAdf } from "./adf";
import { path, ServiceError, type Api } from "./http";
import type { ServiceContext } from "./index";
import { keyOf, type IssueService, type ServiceIssue } from "./issues";

type User = { accountId: string; displayName?: string } | null;
type Issue = {
  key: string;
  fields: {
    summary: string;
    status: { name: string; statusCategory?: { key: string } };
    reporter?: User;
    assignee?: User;
    labels?: string[];
    created: string;
    updated: string;
    resolutiondate?: string | null;
  };
};
type Item = { field: string; fromString?: string | null; toString?: string | null };
type Detail = Issue & {
  fields: { description?: unknown };
  changelog?: { histories: { id: string; author?: User; created: string; items: Item[] }[] };
};
type Comments = {
  comments: { id: string; author?: User; body: unknown; created: string }[];
  total: number;
};

const fields = "summary status reporter assignee labels created updated resolutiondate".split(" ");
const PAGE = 100;

/** Jira writes `+0000` where a date has `+00:00`. */
const iso = (value: string) => new Date(value.replace(/([+-]\d\d)(\d\d)$/, "$1:$2")).toISOString();
const by = (user?: User) => user?.displayName?.trim() || user?.accountId || "deleted user";
const numberOf = (key: string) => Number(key.slice(key.lastIndexOf("-") + 1));
/** A string in JQL. */
const quoted = (value: string) => JSON.stringify(value.replace(/[\p{Cc}]/gu, " "));

function row({ key, fields: item }: Issue): ServiceIssue {
  const closed = item.status.statusCategory?.key === "done";
  return {
    number: numberOf(key),
    title: item.summary,
    state: closed ? "CLOSED" : "OPEN",
    stateReason: null,
    author: by(item.reporter),
    createdAt: iso(item.created),
    updatedAt: iso(item.updated),
    closedAt: closed && item.resolutiondate ? iso(item.resolutiondate) : null,
    labels: (item.labels ?? []).map((name) => ({ name, color: "" })),
    assignees: item.assignee ? [by(item.assignee)] : [],
    commentCount: 0,
  };
}
const words = (value?: string | null) => (value ?? "").split(/\s+/).filter(Boolean);
function texts({ field, ...item }: Item) {
  // Every object has a toString, so one that Jira left out is not a string.
  const from = typeof item.fromString === "string" ? item.fromString : "";
  const to = typeof item.toString === "string" ? item.toString : "";
  switch (field) {
    case "status":
      return ["moved to " + to];
    case "labels":
      return [
        ...words(to).flatMap((name) => (words(from).includes(name) ? [] : "added " + name)),
        ...words(from).flatMap((name) => (words(to).includes(name) ? [] : "removed " + name)),
      ];
    case "assignee":
      return [...(from ? ["unassigned " + from] : []), ...(to ? ["assigned " + to] : [])];
    case "summary":
      return ["changed the title to " + to];
    default:
      return [];
  }
}

/** Reads numbered pages, up to a limit. */
async function paged<T>(read: (startAt: number) => Promise<T[]>, pages = 5) {
  const items: T[] = [];
  for (let page = 0; page < pages; page++) {
    const found = await read(page * PAGE);
    items.push(...found);
    if (found.length < PAGE) return { items, more: false };
  }
  return { items, more: true };
}

export async function jiraProjects(api: Api) {
  const { items } = await paged(
    async (startAt) =>
      (
        await api.get<{ values: { key: string; name: string }[] }>("/project/search", {
          startAt,
          maxResults: PAGE,
          orderBy: "name",
        })
      ).values,
  );
  return items.map(({ key, name }) => ({ repository: key, name }));
}

/** The issues of one project. `repository` is its key, such as `SHOP`. */
export function jiraIssues({ api, site, host, repository }: ServiceContext): IssueService {
  const project = keyOf(repository);
  const key = (number: number) => `${project}-${number}`;
  const url = (number: number) => `${site}/browse/${key(number)}`;
  async function comments(number: number, startAt: number) {
    const { comments: found, total } = await api.get<Comments>(path`/issue/${key(number)}/comment`, {
      startAt,
      maxResults: 50,
      orderBy: "-created",
    });
    const read = startAt + found.length;
    return {
      total,
      comments: found
        .map((comment) => ({
          id: comment.id,
          author: by(comment.author),
          createdAt: iso(comment.created),
          body: adfToMarkdown(comment.body),
          url: `${url(number)}?focusedCommentId=${encodeURIComponent(comment.id)}`,
        }))
        .reverse(),
      older: found.length && read < total ? String(read) : null,
    };
  }
  return {
    service: "Jira",
    host,
    repository: project,
    key,
    url,
    async list({ status, who, order, q, labels, assignee }, after) {
      const text = q.trim();
      const number = new RegExp(`^(?:${project}-|#)?([1-9]\\d{0,8})$`, "i").exec(text)?.[1];
      // Only an account id names a person exactly.
      const people = assignee
        ? await api.get<NonNullable<User>[]>("/user/search", { query: assignee, maxResults: 20 })
        : [];
      const person = people.find((user) => by(user) === assignee)?.accountId ?? assignee;
      const search = (byNumber: boolean) => {
        const clauses = [
          "project = " + quoted(project),
          status !== "all" && `statusCategory ${status === "closed" ? "=" : "!="} Done`,
          who === "assigned" && "assignee = currentUser()",
          who === "authored" && "reporter = currentUser()",
          // Jira cannot search for mentions. Watching is the nearest it keeps.
          who === "mentioned" && "watcher = currentUser()",
          person && "assignee = " + quoted(person),
          ...labels.map((name) => "labels = " + quoted(name)),
          text &&
            (byNumber
              ? `(text ~ ${quoted(text)} OR key = ${quoted(key(Number(number)))})`
              : "text ~ " + quoted(text)),
        ].filter(Boolean);
        return api.post<{ issues: Issue[]; nextPageToken?: string | null }>("/search/jql", {
          jql: clauses.join(" AND ") + ` ORDER BY ${order === "created" ? "created" : "updated"} DESC`,
          maxResults: 50,
          fields,
          ...(after && { nextPageToken: after }),
        });
      };
      // Jira refuses the whole search over a key that names no issue.
      const page = await search(!!number).catch((error) => {
        if (number && error instanceof ServiceError && error.status === 400) return search(false);
        throw error;
      });
      return { rows: page.issues.map(row), next: page.nextPageToken ?? null };
    },
    async detail(number) {
      const [item, { total, ...page }] = await Promise.all([
        api.get<Detail>(path`/issue/${key(number)}`, {
          fields: [...fields, "description"].join(","),
          expand: "changelog",
        }),
        comments(number, 0),
      ]).catch((error) => {
        if (error instanceof ServiceError && error.status === 404)
          throw Error("Issue not found. Check the number and your access.");
        throw error;
      });
      // An issue that moved to another project still answers to its old key.
      if (item.key !== key(number)) throw Error(`This issue is now ${item.key}.`);
      return {
        ...row(item),
        ...page,
        commentCount: total,
        body: adfToMarkdown(item.fields.description),
        can: [],
        status: item.fields.status.name,
        statuses: [],
        pulls: [],
        events: (item.changelog?.histories ?? []).flatMap((entry) =>
          entry.items.flatMap(texts).map((text, at) => ({
            id: entry.id + ":" + at,
            createdAt: iso(entry.created),
            actor: by(entry.author),
            text,
          })),
        ),
        reactions: [],
      };
    },
    async comments(number, before) {
      const start = Number(before);
      if (!Number.isSafeInteger(start) || start < 1) throw Error("Invalid issue page.");
      const { comments: found, older } = await comments(number, start);
      return { comments: found, older };
    },
    async options() {
      const [labels, people] = await Promise.all([
        paged(async (startAt) => {
          return (await api.get<{ values: string[] }>("/label", { startAt, maxResults: PAGE })).values;
        }),
        paged((startAt) =>
          api.get<NonNullable<User>[]>("/user/assignable/search", {
            project,
            startAt,
            maxResults: PAGE,
          }),
        ),
      ]);
      return {
        labels: labels.items.map((name) => ({ name, color: "" })),
        assignees: [...new Set(people.items.map(by))].sort(),
        moreLabels: labels.more,
        moreAssignees: people.more,
      };
    },
    async create({ title, body, labels }) {
      const { issueTypes } = await api.get<{
        issueTypes: { id: string; name: string; subtask?: boolean }[];
      }>(path`/issue/createmeta/${project}/issuetypes`, { maxResults: PAGE });
      // Jira files nothing without a type. Nearly every project has a Task.
      const type =
        issueTypes.find((item) => item.name === "Task") ?? issueTypes.find((item) => !item.subtask);
      if (!type) throw Error(`You cannot create issues in the Jira project ${project}.`);
      const created = await api.post<{ key: string }>("/issue", {
        fields: {
          project: { key: project },
          issuetype: { id: type.id },
          summary: title,
          ...(body && { description: markdownToAdf(body) }),
          ...(labels.length && { labels }),
        },
      });
      return numberOf(created.key);
    },
  };
}
