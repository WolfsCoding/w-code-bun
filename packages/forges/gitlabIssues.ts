import { gone, graphql, missing, present, type Nodes, type Person } from "./gitlab";
import { path } from "./http";
import type { ServiceContext } from "./index";
import { allowed, openOrClosed, type IssueService, type ServiceIssue } from "./issues";

type Named = Nodes<{ title: string; color: string }>;
type Issue = {
  iid: string;
  title: string;
  state: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  author: Person;
  labels: Named;
  assignees: Nodes<{ username: string }>;
  userNotesCount: number;
};
type Notes = Nodes<{
  id: string;
  author: Person;
  createdAt: string;
  body: string;
  system: boolean;
  url: string | null;
}> & { pageInfo: { hasPreviousPage: boolean; startCursor: string | null } };

const fields = (labels: number, people: number) => `
  iid title state createdAt updatedAt closedAt author { username } userNotesCount
  labels(first: ${labels}) { nodes { title color } }
  assignees(first: ${people}) { nodes { username } }
`;
const notes = `
  pageInfo { hasPreviousPage startCursor }
  nodes { id author { username } createdAt body system url }
`;
const listing = `query Issues($path: ID!, $after: String, $state: IssuableState, $sort: IssueSort,
  $search: String, $labels: [String], $author: String, $assignees: [String!]) {
  project(fullPath: $path) {
    issuesEnabled
    issues(first: 50, after: $after, state: $state, sort: $sort, search: $search,
      labelName: $labels, authorUsername: $author, assigneeUsernames: $assignees) {
      pageInfo { hasNextPage endCursor } nodes { ${fields(20, 10)} }
    }
  }
}`;
const detail = `query Issue($path: ID!, $iid: String!) {
  project(fullPath: $path) {
    issue(iid: $iid) {
      ${fields(100, 100)} description upvotes downvotes notes(last: 100) { ${notes} }
      userPermissions { adminIssue updateIssue reopenIssue createNote }
    }
  }
}`;
const older = `query Notes($path: ID!, $iid: String!, $before: String!) {
  project(fullPath: $path) { issue(iid: $iid) { notes(last: 100, before: $before) { ${notes} } } }
}`;
const options = `query Options($path: ID!) {
  project(fullPath: $path) {
    labels(first: 100, includeAncestorGroups: true) { pageInfo { hasNextPage } nodes { title color } }
    projectMembers(first: 100, relations: [DIRECT, INHERITED, INVITED_GROUPS]) {
      pageInfo { hasNextPage } nodes { user { username } }
    }
  }
}`;

const label = ({ title, color }: { title: string; color: string }) => ({
  name: title,
  color: color.replace("#", ""),
});
const row = (item: Issue): ServiceIssue => ({
  number: Number(item.iid),
  title: item.title,
  state: item.state === "closed" ? "CLOSED" : "OPEN",
  stateReason: null,
  author: item.author?.username ?? gone,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
  closedAt: item.closedAt,
  labels: present(item.labels).map(label),
  assignees: present(item.assignees).map((person) => person.username),
  commentCount: item.userNotesCount,
});

export function gitlabIssues({ api, site, host, repository, login }: ServiceContext): IssueService {
  const project = path`/v4/projects/${repository}`;
  const url = (number: number) => `${site}/${repository}/-/issues/${number}`;
  const comments = (number: number, found: Notes) => ({
    comments: present(found)
      .filter((note) => !note.system)
      .map((note) => ({
        id: note.id,
        author: note.author?.username ?? gone,
        createdAt: note.createdAt,
        body: note.body,
        url: note.url ?? url(number),
      })),
    older: found.pageInfo.hasPreviousPage ? found.pageInfo.startCursor : null,
  });
  return {
    service: "GitLab",
    host,
    repository,
    url,
    async list({ status, who, order, q, labels, assignee }, after) {
      if (who === "mentioned") throw Error("GitLab does not list the issues that mention you.");
      const assignees = [...(who === "assigned" ? [login] : []), ...(assignee ? [assignee] : [])];
      const { project: found } = await graphql<{
        project: {
          issuesEnabled: boolean | null;
          issues: Nodes<Issue> & { pageInfo: { hasNextPage: boolean; endCursor: string | null } };
        } | null;
      }>(api, listing, {
        path: repository,
        after,
        state: status === "open" ? "opened" : status,
        sort: order === "created" ? "CREATED_DESC" : "UPDATED_DESC",
        search: q.trim() || undefined,
        labels: labels.length ? labels : undefined,
        author: who === "authored" ? login : undefined,
        assignees: assignees.length ? assignees : undefined,
      });
      if (!found) throw missing(repository);
      if (found.issuesEnabled === false) throw Error("Issues are disabled for this repository.");
      const { pageInfo, ...page } = found.issues;
      return {
        rows: present(page).map(row),
        next: pageInfo.hasNextPage ? pageInfo.endCursor : null,
      };
    },
    async detail(number) {
      type Detail = Issue & {
        description: string | null;
        upvotes: number;
        downvotes: number;
        notes: Notes;
        userPermissions: Record<"adminIssue" | "updateIssue" | "reopenIssue" | "createNote", boolean>;
      };
      type Related = {
        iid: number;
        title: string;
        web_url: string;
        references?: { full: string };
      };
      const [data, related] = await Promise.all([
        graphql<{ project: { issue: Detail | null } | null }>(api, detail, {
          path: repository,
          iid: String(number),
        }),
        // Missing when the project has no merge requests.
        api
          .get<Related[]>(project + path`/issues/${number}/related_merge_requests`, { per_page: 20 })
          .catch(() => []),
      ]);
      const item = data.project?.issue;
      if (!item) throw Error("Issue not found. Check the number and your access.");
      const { adminIssue, updateIssue, reopenIssue, createNote } = item.userPermissions;
      return {
        ...row(item),
        ...comments(number, item.notes),
        body: item.description ?? "",
        can: allowed({
          status: item.state === "closed" ? reopenIssue : updateIssue,
          edit: updateIssue,
          comment: createNote,
          labels: adminIssue,
          assignees: adminIssue,
        }),
        ...openOrClosed(row(item).state),
        pulls: related.map((pull) => ({
          host,
          repository: pull.references?.full.replace(/!\d+$/, "") ?? repository,
          number: pull.iid,
          title: pull.title,
          url: pull.web_url,
        })),
        events: present(item.notes)
          .filter((note) => note.system)
          .map((note) => ({
            id: note.id,
            createdAt: note.createdAt,
            actor: note.author?.username ?? gone,
            text: note.body.replace(/~"([^"]+)"/g, "$1").split("\n")[0],
          })),
        reactions: [
          { content: "THUMBS_UP", count: item.upvotes },
          { content: "THUMBS_DOWN", count: item.downvotes },
        ].filter(({ count }) => count > 0),
      };
    },
    async comments(number, before) {
      const data = await graphql<{ project: { issue: { notes: Notes } | null } | null }>(api, older, {
        path: repository,
        iid: String(number),
        before,
      });
      if (!data.project?.issue) throw Error("Issue not found. Check the number and your access.");
      return comments(number, data.project.issue.notes);
    },
    async options() {
      type More = { pageInfo: { hasNextPage: boolean } };
      const { project: found } = await graphql<{
        project: {
          labels: Named & More;
          projectMembers: Nodes<{ user: Person }> & More;
        } | null;
      }>(api, options, { path: repository });
      if (!found) throw missing(repository);
      const members = present(found.projectMembers).flatMap(({ user }) => user?.username ?? []);
      return {
        labels: present(found.labels).map(label),
        assignees: [...new Set(members)].sort(),
        moreLabels: found.labels.pageInfo.hasNextPage,
        moreAssignees: found.projectMembers.pageInfo.hasNextPage,
      };
    },
    async create({ title, body, labels }) {
      const created = await api.post<{ iid: number }>(project + "/issues", {
        title,
        description: body,
        ...(labels.length && { labels: labels.join(",") }),
      });
      return created.iid;
    },
    async change(number, change) {
      const issue = project + path`/issues/${number}`;
      if ("comment" in change) return api.write("POST", issue + "/notes", { body: change.comment });
      if ("assignees" in change) {
        const ids = await Promise.all(
          change.assignees.map(async (username) => {
            const [person] = await api.get<{ id: number }[]>("/v4/users", { username });
            if (!person) throw Error(`GitLab has no user "${username}".`);
            return person.id;
          }),
        );
        const { data } = await api.json<{ assignees: { username: string }[] }>(issue, {
          method: "PUT",
          body: { assignee_ids: ids },
        });
        // The free plan takes several and keeps one.
        if (data.assignees.length < ids.length)
          throw Error(
            `GitLab kept only ${data.assignees.map((person) => person.username).join(", ") || "none"}. Several assignees need a paid plan. Refresh the issue.`,
          );
        return;
      }
      await api.write(
        "PUT",
        issue,
        "title" in change
          ? { title: change.title }
          : "body" in change
            ? { description: change.body }
            : "labels" in change
              ? { labels: change.labels.join(",") }
              : { state_event: change.status.state === "CLOSED" ? "close" : "reopen" },
      );
    },
  };
}
