import { expect, test } from "bun:test";
import type { GitHub } from "../github";
import { githubIssues } from "./github";
import { issueMethods } from "./index";
import { defaultFilters } from "./types";

const repository = "example/demo";
const ref = { repository, number: 42 };
const raw = {
  number: 42,
  repository: { nameWithOwner: repository },
  title: "Example",
  labels: { nodes: [{ name: "bug", color: "cc0000" }] },
  assignees: { nodes: [{ login: "kim" }] },
  author: null,
  comments: { totalCount: 1 },
};
const issue = {
  ...raw,
  state: "OPEN",
  body: "test",
  viewerCanUpdate: true,
  viewerCanClose: true,
  viewerCanReopen: true,
  locked: false,
  comments: {
    nodes: [{ id: "1", author: null, body: "Hello" }],
    pageInfo: { hasPreviousPage: true, startCursor: "older" },
    totalCount: 1,
  },
  reactionGroups: [{ content: "HEART", reactors: { totalCount: 2 } }],
  timelineItems: { nodes: [{ __typename: "ClosedEvent", actor: { login: "kim" } }] },
  closedByPullRequestsReferences: { nodes: [{ ...raw, number: 9 }] },
};
function stub(data: unknown, answer?: unknown) {
  const writes: unknown[][] = [];
  const calls: { document: string; variables: Record<string, string | number | null> }[] = [];
  const client: GitHub = {
    repository,
    get: async () => {
      throw Error("unexpected REST call");
    },
    async write<T>(...sent: unknown[]) {
      if (answer === undefined) throw Error("unexpected write");
      writes.push(sent);
      return answer as T;
    },
    mutate: async () => {
      throw Error("unexpected write");
    },
    async query<T>(document: string, variables: Record<string, string | number | null>) {
      calls.push({ document, variables });
      return data as T;
    },
  };
  const trackers = { provider: async () => githubIssues(client), sources: async () => [] };
  return { calls, writes, methods: issueMethods(trackers) };
}

test("issue search quotes user terms, scopes results, separates pull requests and passes cursors", async () => {
  const { calls, methods } = stub({
    repository: { hasIssuesEnabled: true },
    search: {
      nodes: [{}, null, raw, { ...raw, repository: { nameWithOwner: "other/project" } }],
      pageInfo: { hasNextPage: true, endCursor: "next" },
    },
  });
  const page = await methods.issueList(
    {
      ...defaultFilters,
      who: "mentioned",
      status: "closed",
      order: "created",
      assignee: "kai",
      labels: ["help wanted"],
      q: "x repo:other/project",
    },
    "after",
  );
  expect(calls[0].variables).toEqual({
    owner: "example",
    name: "demo",
    cursor: "after",
    q: 'is:issue repo:example/demo is:closed mentions:@me label:"help wanted" assignee:"kai" sort:created-desc "x" "repo:other/project"',
  });
  expect(page.next).toBe("next");
  expect(page.rows).toHaveLength(1);
  expect(page.rows[0]).toMatchObject({
    number: 42,
    author: "ghost",
    assignees: ["kim"],
    commentCount: 1,
  });
});
test("rejects foreign refs and invalid filters before transport", async () => {
  const { calls, methods } = stub(null);
  await expect(methods.issueDetail({ ...ref, repository: "other/demo" })).rejects.toThrow(
    "another repository",
  );
  await expect(methods.issueComments({ ...ref, number: 0 }, "before")).rejects.toThrow("number");
  await expect(methods.issueList({ ...defaultFilters, q: "x".repeat(201) })).rejects.toThrow("filters");
  await expect(
    methods.issueAction({ ...ref, repository: "other/demo" }, { kind: "comment", body: "test" }),
  ).rejects.toThrow("another repository");
  await expect(
    methods.createIssue({ repository }, { title: " ", body: "", labels: [] }),
  ).rejects.toThrow("title");
  expect(calls).toHaveLength(0);
});
test("details and older comments retain cursors, events and linked PR references", async () => {
  const { methods, calls } = stub({ repository: { issue } });
  const detail = await methods.issueDetail(ref);
  expect(detail.events[0].text).toBe("closed this");
  expect(detail.reactions[0].count).toBe(2);
  expect(detail.pulls[0].repository).toBe(repository);
  expect(detail.older).toBe("older");
  const older = await methods.issueComments(ref, detail.older!);
  expect(older.comments[0].author).toBe("ghost");
  expect(calls[1].variables.cursor).toBe("older");
});
test("offers only the writes the account has, and none in an archived repository", async () => {
  const can = async (about: object, changes: object = {}) =>
    (
      await stub({ repository: { ...about, issue: { ...issue, ...changes } } }).methods.issueDetail(ref)
    ).can.toSorted();
  const all = ["assignees", "comment", "edit", "labels", "status"];
  expect(await can({ viewerPermission: "WRITE" })).toEqual(all as never);
  expect(await can({ viewerPermission: "WRITE", isArchived: true })).toEqual([]);
  const reader = { viewerCanUpdate: false, viewerCanClose: false, viewerCanReopen: false };
  expect(await can({ viewerPermission: "READ" }, reader)).toEqual(["comment"]);
  expect(await can({ viewerPermission: "READ" }, { ...reader, locked: true })).toEqual([]);
  expect(await can({ viewerPermission: "TRIAGE" }, { ...reader, state: "CLOSED" })).toEqual([
    "assignees",
    "comment",
    "labels",
  ]);
});
test("writes start from the issue as it is now and are checked before they are sent", async () => {
  const answer = {
    labels: [{ name: "bug" }, { name: "search" }],
    assignees: [{ login: "kim" }],
  };
  const { methods, writes } = stub({ repository: { viewerPermission: "WRITE", issue } }, answer);
  await methods.issueAction(ref, { kind: "labels", add: ["search"], remove: [] });
  await methods.issueAction(ref, { kind: "edit", field: "title", text: " Better ", from: "Example" });
  await methods.issueAction(ref, { kind: "status", status: "duplicate" });
  await methods.issueAction(ref, { kind: "comment", body: "Thanks" });
  const issuePath = ["issues", 42];
  expect(writes).toEqual([
    ["PATCH", issuePath, { labels: ["bug", "search"] }],
    ["PATCH", issuePath, { title: "Better" }],
    ["PATCH", issuePath, { state: "closed", state_reason: "duplicate" }],
    ["POST", [...issuePath, "comments"], { body: "Thanks" }],
  ]);
  const refused = [
    [{ kind: "edit", field: "body", text: "new", from: "old" }, "changed on GitHub"],
    [{ kind: "edit", field: "title", text: " ", from: "Example" }, "Enter a title"],
    [{ kind: "status", status: "open" }, "cannot move there"],
    [{ kind: "comment", body: " " }, "Write a comment"],
    [{ kind: "labels", add: "bug", remove: [] }, "Invalid selection"],
    [{ kind: "delete" }, "does not let you"],
  ] as const;
  for (const [action, reason] of refused)
    await expect(methods.issueAction(ref, action as never)).rejects.toThrow(reason);
  expect(writes).toHaveLength(4);
  // GitHub says nothing when it leaves out someone who cannot be assigned.
  await expect(
    methods.issueAction(ref, { kind: "assignees", add: ["sam"], remove: [] }),
  ).rejects.toThrow("did not apply all");
});
test("disabled or missing issues are distinguishable from a successful empty result", async () => {
  const { methods } = stub({ repository: { hasIssuesEnabled: false, issue: null } });
  await expect(methods.issueList(defaultFilters)).rejects.toThrow("disabled");
  await expect(methods.issueDetail(ref)).rejects.toThrow("not found");
});
