import { github, type GitHub } from "../github";
import type { IssueFilters, IssueLabel, IssueMethods, IssueRef, IssueRow } from "./types";

// Fields and search semantics follow W Code's GitHubIssueTracker and issues.graphql.
type Person = { login: string } | null;
type Nodes<T> = { nodes: T[] };
type RawRow = Omit<IssueRow, "author" | "repository" | "labels" | "assignees" | "commentCount"> & {
  repository: { nameWithOwner: string };
  author: Person;
  labels: Nodes<IssueLabel>;
  assignees: Nodes<{ login: string }>;
  comments: { totalCount: number };
};
type Comments = Nodes<{ id: string; author: Person; createdAt: string; body: string; url: string }> & {
  pageInfo: { hasPreviousPage: boolean; startCursor: string | null };
};
type Timeline = {
  id: string;
  createdAt: string;
  actor: Person;
  __typename: string;
  label?: IssueLabel;
  assignee?: Person;
  currentTitle?: string;
};
type RawDetail = RawRow & {
  body: string;
  comments: Comments;
  closedByPullRequestsReferences: Nodes<Pick<RawRow, "number" | "title" | "url" | "repository">>;
  timelineItems: Nodes<Timeline>;
  reactionGroups: { content: string; reactors: { totalCount: number } }[];
};
const rowFields = `
 number title url state stateReason createdAt updatedAt closedAt
 repository { nameWithOwner } author { login }
 labels(first: 100) { nodes { name color } }
 assignees(first: 100) { nodes { login } }
`;
const commentFields = `
 pageInfo { hasPreviousPage startCursor }
 nodes { id author { login } body createdAt url }
`;
const listDocument = `query Issues($q: String!, $cursor: String, $owner:String!, $name:String!) {
 repository(owner:$owner, name:$name) { hasIssuesEnabled }
 search(query:$q,type:ISSUE,first:50,after:$cursor) {
   pageInfo { hasNextPage endCursor }
   nodes { ... on Issue { ${rowFields} comments {totalCount} } }
 }
}`;
const detailDocument = `query IssueDetail($owner:String!,$name:String!,$number:Int!) {
 repository(owner:$owner,name:$name) {
  issue(number:$number) {
   ${rowFields} body
   comments(last:100) { totalCount ${commentFields} }
   reactionGroups { content reactors {totalCount} }
   closedByPullRequestsReferences(first:20,includeClosedPrs:true) {
    nodes { number title url repository {nameWithOwner} }
   }
   timelineItems(last:100,itemTypes:[CLOSED_EVENT REOPENED_EVENT LABELED_EVENT UNLABELED_EVENT ASSIGNED_EVENT UNASSIGNED_EVENT RENAMED_TITLE_EVENT]) {
    nodes {
     __typename
     ... on ClosedEvent { id createdAt actor { login } }
     ... on ReopenedEvent { id createdAt actor { login } }
     ... on LabeledEvent { id createdAt actor { login } label {name} }
     ... on UnlabeledEvent { id createdAt actor { login } label {name} }
     ... on AssignedEvent { id createdAt actor { login } assignee {... on User {login}} }
     ... on UnassignedEvent { id createdAt actor { login } assignee {... on User {login}} }
     ... on RenamedTitleEvent { id createdAt actor { login } currentTitle }
    }
   }
  }
 }
}`;
const commentsDocument = `query OlderComments($owner:String!,$name:String!,$number:Int!,$cursor:String!){
 repository(owner:$owner,name:$name) {issue(number:$number) {
  comments(last:100,before:$cursor) { ${commentFields} }
 }}
}`;
const optionsDocument = `query IssueOptions($owner:String!,$name:String!) {
 repository(owner:$owner,name:$name) {
  labels(first:100) { nodes {name color} pageInfo {hasNextPage} }
  assignableUsers(first:100) { nodes {login} pageInfo {hasNextPage} }
 }
}`;

function search(repository: string, filters: IssueFilters) {
  const { q, status, who, order, labels, assignee } = filters;
  const involvement = {
    all: "",
    assigned: "assignee:@me",
    authored: "author:@me",
    mentioned: "mentions:@me",
  };
  if (
    !Object.hasOwn(involvement, who) ||
    !["open", "closed", "all"].includes(status) ||
    !["created", "updated"].includes(order) ||
    !Array.isArray(labels) ||
    labels.length > 20 ||
    ![q, assignee, ...labels].every(
      (text) => typeof text === "string" && text.length <= 200 && !/[\r\n]/.test(text),
    )
  )
    throw Error("Invalid issue filters.");
  return [
    "is:issue",
    "repo:" + repository,
    status === "all" ? "" : "is:" + status,
    involvement[who],
    ...labels.map((name) => "label:" + JSON.stringify(name)),
    assignee ? "assignee:" + JSON.stringify(assignee) : "",
    "sort:" + order + "-desc",
    ...q
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((term) => JSON.stringify(term)),
  ]
    .filter(Boolean)
    .join(" ");
}

function row(item: RawRow): IssueRow {
  const { number, title, url, state, stateReason, createdAt, updatedAt, closedAt } = item;
  return {
    number,
    title,
    url,
    state,
    stateReason,
    createdAt,
    updatedAt,
    closedAt,
    repository: item.repository.nameWithOwner,
    author: item.author?.login ?? "ghost",
    labels: item.labels.nodes,
    assignees: item.assignees.nodes.map((a) => a.login),
    commentCount: item.comments.totalCount,
  };
}
function comments({ nodes, pageInfo }: Comments) {
  return {
    comments: nodes.map((c) => ({ ...c, author: c.author?.login ?? "ghost" })),
    older: pageInfo.hasPreviousPage ? pageInfo.startCursor : null,
  };
}
function eventText(event: Timeline) {
  switch (event.__typename) {
    case "ClosedEvent":
      return "closed this";
    case "ReopenedEvent":
      return "reopened this";
    case "LabeledEvent":
      return "added " + event.label?.name;
    case "UnlabeledEvent":
      return "removed " + event.label?.name;
    case "AssignedEvent":
      return "assigned " + (event.assignee?.login ?? "a user");
    case "UnassignedEvent":
      return "unassigned " + (event.assignee?.login ?? "a user");
    default:
      return "changed the title to " + event.currentTitle;
  }
}
function target(client: GitHub, repository: string) {
  if (repository.toLowerCase() !== client.repository.toLowerCase())
    throw Error("This issue belongs to another repository.");
  const [owner, name] = client.repository.split("/");
  return { owner, name };
}
function issue(client: GitHub, ref: IssueRef) {
  if (!Number.isSafeInteger(ref.number) || ref.number < 1) throw Error("Invalid issue number.");
  return { ...target(client, ref.repository), number: ref.number };
}
type Handlers = {
  [K in keyof IssueMethods]: (
    ...args: Parameters<IssueMethods[K]>
  ) => Promise<ReturnType<IssueMethods[K]>>;
};
export function issueMethods(root: string, connect = github): Handlers {
  return {
    async issueList(filters, after) {
      const client = await connect(root);
      const { repository } = client;
      const page = await client.query<{
        repository: { hasIssuesEnabled: boolean };
        search: Nodes<RawRow> & { pageInfo: { hasNextPage: boolean; endCursor: string | null } };
      }>(listDocument, {
        ...target(client, repository),
        q: search(repository, filters),
        cursor: after ?? null,
      });
      if (!page.repository?.hasIssuesEnabled) throw Error("Issues are disabled for this repository.");
      const { pageInfo, nodes } = page.search;
      return {
        repository,
        rows: nodes
          .filter((i) => i?.repository?.nameWithOwner.toLowerCase() === repository.toLowerCase())
          .map(row),
        next: pageInfo.hasNextPage ? pageInfo.endCursor : null,
      };
    },
    async issueDetail(ref) {
      const client = await connect(root);
      const data = await client.query<{ repository: { issue: RawDetail | null } }>(
        detailDocument,
        issue(client, ref),
      );
      const item = data.repository?.issue;
      if (!item) throw Error("Issue not found. Check the number and your access.");
      return {
        ...row(item),
        ...comments(item.comments),
        body: item.body,
        writable: false,
        pulls: item.closedByPullRequestsReferences.nodes.map((p) => ({
          ...p,
          repository: p.repository.nameWithOwner,
        })),
        events: item.timelineItems.nodes
          .filter(Boolean)
          .map((e) => ({
            id: e.id,
            createdAt: e.createdAt,
            actor: e.actor?.login ?? "ghost",
            text: eventText(e),
          })),
        reactions: item.reactionGroups
          .filter((g) => g.reactors.totalCount > 0)
          .map((g) => ({ content: g.content, count: g.reactors.totalCount })),
      };
    },
    async issueComments(ref, before) {
      const client = await connect(root);
      const data = await client.query<{ repository: { issue: { comments: Comments } } }>(
        commentsDocument,
        { ...issue(client, ref), cursor: before },
      );
      return comments(data.repository.issue.comments);
    },
    async issueOptions(repository) {
      const client = await connect(root);
      type Options<T> = Nodes<T> & { pageInfo: { hasNextPage: boolean } };
      const data = await client.query<{
        repository: { labels: Options<IssueLabel>; assignableUsers: Options<{ login: string }> };
      }>(optionsDocument, target(client, repository));
      const { labels, assignableUsers } = data.repository;
      return {
        labels: labels.nodes,
        assignees: assignableUsers.nodes.map((u) => u.login),
        moreLabels: labels.pageInfo.hasNextPage,
        moreAssignees: assignableUsers.pageInfo.hasNextPage,
      };
    },
    // Only an isolated fixture supplies a writable issue and handles this operation.
    async issueAction() {
      throw Error("GitHub is read-only. Open the issue on GitHub to make changes.");
    },
  };
}
