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
function stub(data: unknown) {
  const calls: { document: string; variables: Record<string, string | number | null> }[] = [];
  const client: GitHub = {
    repository,
    get: async () => {
      throw Error("unexpected REST call");
    },
    write: async () => {
      throw Error("unexpected write");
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
  return { calls, methods: issueMethods(trackers) };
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
test("rejects foreign refs, invalid filters and all writes before transport", async () => {
  const { calls, methods } = stub(null);
  await expect(methods.issueDetail({ ...ref, repository: "other/demo" })).rejects.toThrow(
    "another repository",
  );
  await expect(methods.issueComments({ ...ref, number: 0 }, "before")).rejects.toThrow("number");
  await expect(methods.issueList({ ...defaultFilters, q: "x".repeat(201) })).rejects.toThrow("filters");
  await expect(methods.issueAction(ref, { comment: "test" })).rejects.toThrow("read-only");
  expect(calls).toHaveLength(0);
});
test("details and older comments retain cursors, events and linked PR references", async () => {
  const { methods, calls } = stub({
    repository: {
      issue: {
        ...raw,
        body: "test",
        comments: {
          nodes: [{ id: "1", author: null, body: "Hello" }],
          pageInfo: { hasPreviousPage: true, startCursor: "older" },
          totalCount: 1,
        },
        reactionGroups: [{ content: "HEART", reactors: { totalCount: 2 } }],
        timelineItems: { nodes: [{ __typename: "ClosedEvent", actor: { login: "kim" } }] },
        closedByPullRequestsReferences: { nodes: [{ ...raw, number: 9 }] },
      },
    },
  });
  const detail = await methods.issueDetail(ref);
  expect(detail.writable).toBe(false);
  expect(detail.events[0].text).toBe("closed this");
  expect(detail.reactions[0].count).toBe(2);
  expect(detail.pulls[0].repository).toBe(repository);
  expect(detail.older).toBe("older");
  const older = await methods.issueComments(ref, detail.older!);
  expect(older.comments[0].author).toBe("ghost");
  expect(calls[1].variables.cursor).toBe("older");
});
test("disabled or missing issues are distinguishable from a successful empty result", async () => {
  const { methods } = stub({ repository: { hasIssuesEnabled: false, issue: null } });
  await expect(methods.issueList(defaultFilters)).rejects.toThrow("disabled");
  await expect(methods.issueDetail(ref)).rejects.toThrow("not found");
});
