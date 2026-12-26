import { Effect } from "effect";
import { githubEffects, runGitHub, type GitHub, type GitHubEffects } from "@w-code/github";
import { checked, problem, request } from "./effects";
import type { IssueProvider } from "./provider";
import type { IssueAction, IssueFilters, IssueLabel, IssueRow, IssueStatus } from "./types";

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
  locked: boolean;
  viewerCanUpdate: boolean;
  viewerCanClose: boolean;
  viewerCanReopen: boolean;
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
 repository(owner:$owner, name:$name) { hasIssuesEnabled isArchived }
 search(query:$q,type:ISSUE,first:50,after:$cursor) {
   pageInfo { hasNextPage endCursor }
   nodes { ... on Issue { ${rowFields} comments {totalCount} } }
 }
}`;
const detailDocument = `query IssueDetail($owner:String!,$name:String!,$number:Int!) {
 repository(owner:$owner,name:$name) {
  isArchived viewerPermission
  issue(number:$number) {
   ${rowFields} body locked viewerCanUpdate viewerCanClose viewerCanReopen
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
type Access = { isArchived: boolean; viewerPermission: string | null };
const closings: IssueStatus[] = [
  { id: "completed", name: "Close as completed", state: "CLOSED", stateReason: "COMPLETED" },
  { id: "not_planned", name: "Close as not planned", state: "CLOSED", stateReason: "NOT_PLANNED" },
  { id: "duplicate", name: "Close as duplicate", state: "CLOSED", stateReason: "DUPLICATE" },
];
const reopening: IssueStatus = { id: "open", name: "Reopen issue", state: "OPEN", stateReason: null };
const reasons: Record<string, string> = { NOT_PLANNED: "Not planned", DUPLICATE: "Duplicate" };
/** What this account may do. GitHub lets those who sort issues close ones they cannot edit. */
function offers({ isArchived, viewerPermission }: Access, issue: RawDetail) {
  const open = issue.state === "OPEN";
  const writer = ["ADMIN", "MAINTAIN", "WRITE"].includes(viewerPermission ?? "");
  const triager = writer || viewerPermission === "TRIAGE";
  const statuses = open ? (issue.viewerCanClose ? closings : []) : [reopening];
  const can: IssueAction["kind"][] = [
    ...(statuses.length && (open || issue.viewerCanReopen) ? (["status"] as const) : []),
    ...(issue.viewerCanUpdate ? (["edit"] as const) : []),
    ...(triager ? (["labels", "assignees"] as const) : []),
    ...(!issue.locked || writer ? (["comment"] as const) : []),
  ];
  return {
    can: isArchived ? [] : can,
    status: open ? "Open" : (reasons[issue.stateReason ?? ""] ?? "Closed"),
    statuses,
  };
}
const sameNames = (wanted: string[], applied: string[]) =>
  wanted.length === applied.length &&
  wanted.every((name) => applied.some((other) => other.toLowerCase() === name.toLowerCase()));
type RestIssue = {
  number: number;
  title: string;
  html_url: string;
  labels: { name: string }[];
  assignees: { login: string }[];
};
function makeTracker(client: GitHubEffects) {
  const { repository, host } = client;
  const at = host && { host };
  const [owner, name] = repository.split("/");
  const target = { owner, name };
  return {
    scope: { ...at, repository },
    list: Effect.fn("issues.github.list")(function* (
      ...[filters, cursor]: Parameters<IssueProvider["list"]>
    ) {
      const page = yield* client.query<{
        repository: { hasIssuesEnabled: boolean; isArchived: boolean };
        search: Nodes<RawRow> & { pageInfo: { hasNextPage: boolean; endCursor: string | null } };
      }>(listDocument, {
        ...target,
        q: yield* checked(() => search(repository, filters)),
        cursor,
      });
      if (!page.repository?.hasIssuesEnabled)
        return yield* Effect.fail(problem("list", "Issues are disabled for this repository."));
      const { pageInfo, nodes } = page.search;
      return {
        service: "GitHub",
        creates: !page.repository.isArchived,
        ...at,
        repository,
        rows: nodes
          .filter((i) => i?.repository?.nameWithOwner.toLowerCase() === repository.toLowerCase())
          .map((item) => ({ ...row(item), ...at })),
        next: pageInfo.hasNextPage ? pageInfo.endCursor : null,
      };
    }),
    detail: Effect.fn("issues.github.detail")(function* (
      ...[number]: Parameters<IssueProvider["detail"]>
    ) {
      const data = yield* client.query<{ repository: Access & { issue: RawDetail | null } }>(
        detailDocument,
        {
          ...target,
          number,
        },
      );
      const item = data.repository?.issue;
      if (!item)
        return yield* Effect.fail(
          problem("detail", "Issue not found. Check the number and your access."),
        );
      return {
        ...row(item),
        ...at,
        ...comments(item.comments),
        service: "GitHub",
        body: item.body,
        ...offers(data.repository, item),
        pulls: item.closedByPullRequestsReferences.nodes.map((p) => ({
          ...p,
          ...at,
          repository: p.repository.nameWithOwner,
        })),
        events: item.timelineItems.nodes.filter(Boolean).map((e) => ({
          id: e.id,
          createdAt: e.createdAt,
          actor: e.actor?.login ?? "ghost",
          text: eventText(e),
        })),
        reactions: item.reactionGroups
          .filter((g) => g.reactors.totalCount > 0)
          .map((g) => ({ content: g.content, count: g.reactors.totalCount })),
      };
    }),
    comments: Effect.fn("issues.github.comments")(function* (
      ...[number, before]: Parameters<IssueProvider["comments"]>
    ) {
      const data = yield* client.query<{ repository: { issue: { comments: Comments } } }>(
        commentsDocument,
        { ...target, number, cursor: before },
      );
      return comments(data.repository.issue.comments);
    }),
    options: Effect.fn("issues.github.options")(function* (...[]: Parameters<IssueProvider["options"]>) {
      type Options<T> = Nodes<T> & { pageInfo: { hasNextPage: boolean } };
      const data = yield* client.query<{
        repository: { labels: Options<IssueLabel>; assignableUsers: Options<{ login: string }> };
      }>(optionsDocument, target);
      const { labels, assignableUsers } = data.repository;
      return {
        labels: labels.nodes,
        assignees: assignableUsers.nodes.map((u) => u.login),
        moreLabels: labels.pageInfo.hasNextPage,
        moreAssignees: assignableUsers.pageInfo.hasNextPage,
      };
    }),
    create: Effect.fn("issues.github.create")(function* (
      ...[input]: Parameters<IssueProvider["create"]>
    ) {
      const made = yield* client.write<RestIssue>("POST", ["issues"], input);
      if (!Number.isSafeInteger(made?.number) || made.number < 1)
        return yield* Effect.fail(
          problem("create", "GitHub gave no issue number. Check GitHub before you retry."),
        );
      return { ...at, repository, number: made.number, title: made.title, url: made.html_url };
    }),
    change: Effect.fn("issues.github.change")(function* (
      ...[number, change]: Parameters<IssueProvider["change"]>
    ) {
      const issue = ["issues", number];
      if ("comment" in change) {
        yield* client.write("POST", [...issue, "comments"], { body: change.comment });
        return;
      }
      if ("status" in change) {
        const { state, stateReason } = change.status;
        yield* client.write("PATCH", issue, {
          state: state.toLowerCase(),
          ...(stateReason && { state_reason: stateReason.toLowerCase() }),
        });
        return;
      }
      const { labels, assignees } = yield* client.write<RestIssue>("PATCH", issue, change);
      // GitHub answers with success when it leaves out a name this account may not set.
      if (
        ("labels" in change &&
          !sameNames(
            change.labels,
            labels.map(({ name }) => name),
          )) ||
        ("assignees" in change &&
          !sameNames(
            change.assignees,
            assignees.map(({ login }) => login),
          ))
      )
        return yield* Effect.fail(
          problem("change", "GitHub did not apply all of this. Refresh the issue to see what it kept."),
        );
    }),
  };
}

const trackers = new WeakMap<IssueProvider, ReturnType<typeof makeTracker>>();

export function trackerEffects(provider: IssueProvider) {
  return (
    trackers.get(provider) ?? {
      scope: provider.scope,
      list: (...args: Parameters<IssueProvider["list"]>) =>
        request("list", () => provider.list(...args)),
      detail: (...args: Parameters<IssueProvider["detail"]>) =>
        request("detail", () => provider.detail(...args)),
      comments: (...args: Parameters<IssueProvider["comments"]>) =>
        request("comments", () => provider.comments(...args)),
      options: (...args: Parameters<IssueProvider["options"]>) =>
        request("options", () => provider.options(...args)),
      create: (...args: Parameters<IssueProvider["create"]>) =>
        request("create", () => provider.create(...args)),
      change: (...args: Parameters<IssueProvider["change"]>) =>
        request("change", () => provider.change(...args)),
    }
  );
}

export function githubIssues(client: GitHub): IssueProvider {
  const tracker = makeTracker(githubEffects(client));
  const provider: IssueProvider = {
    scope: tracker.scope,
    list: (...args) => runGitHub(tracker.list(...args)),
    detail: (...args) => runGitHub(tracker.detail(...args)),
    comments: (...args) => runGitHub(tracker.comments(...args)),
    options: (...args) => runGitHub(tracker.options(...args)),
    create: (...args) => runGitHub(tracker.create(...args)),
    change: (...args) => runGitHub(tracker.change(...args)),
  };
  trackers.set(provider, tracker);
  return provider;
}
