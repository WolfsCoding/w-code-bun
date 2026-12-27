import { expect, test } from "bun:test";
import type { GitHub } from "@w-code/github";
import { act as write } from "./githubActions";
import type { PullAction, PullRef } from "./model";

const act = (client: GitHub, ref: PullRef, action: PullAction) =>
  write(client, ref, action, async () => {
    throw Error("unexpected rebase");
  });

const ref = { repository: "example/orbit", number: 17 };
const sha = "a".repeat(40);
function github(target: object | null = {}) {
  const writes: unknown[][] = [];
  const client: GitHub = {
    repository: ref.repository,
    get: async () => {
      throw Error("unexpected read");
    },
    async query<T>(document: string, variables: Record<string, unknown>) {
      if (document.startsWith("query WorkspacePullThread")) {
        const number = { here: 17, elsewhere: 18 }[variables.id as string];
        const pullRequest = number && { number, repository: { nameWithOwner: "Example/Orbit" } };
        return { node: pullRequest ? { pullRequest } : null } as T;
      }
      expect(document).toMatch(/^query Workspace(PullTarget|MergeMessage)/);
      return {
        repository: {
          pullRequest: target && {
            id: "PR",
            title: "Old title",
            body: "Old text",
            headRefOid: sha,
            isInMergeQueue: false,
            isMergeQueueEnabled: false,
            ...target,
          },
        },
      } as T;
    },
    async write<T>(method: string, path: (string | number)[], data: object) {
      writes.push([method, path.join("/"), data]);
      return undefined as T;
    },
    async mutate<T>(document: string, variables: object) {
      writes.push([/Workspace(\w+)/.exec(document)![1], (variables as { input: unknown }).input]);
      return {} as T;
    },
  };
  return { client, writes };
}

test("a merge is pinned to the reviewed commit and joins the queue where there is one", async () => {
  const merge = { kind: "merge", method: "squash", sha } as const;
  const plain = github();
  await act(plain.client, ref, merge);
  await act(plain.client, ref, { ...merge, kind: "autoMerge" });
  await act(plain.client, ref, { kind: "cancelAutoMerge" });
  const pinned = { pullRequestId: "PR", mergeMethod: "SQUASH", expectedHeadOid: sha };
  expect(plain.writes).toEqual([
    ["mergePullRequest", pinned],
    ["enablePullRequestAutoMerge", pinned],
    ["disablePullRequestAutoMerge", { pullRequestId: "PR" }],
  ]);
  const queue = github({ isMergeQueueEnabled: true, isInMergeQueue: true });
  await act(queue.client, ref, merge);
  await act(queue.client, ref, { kind: "cancelAutoMerge" });
  expect(queue.writes).toEqual([
    ["enqueuePullRequest", { pullRequestId: "PR", expectedHeadOid: sha }],
    ["dequeuePullRequest", { id: "PR" }],
  ]);
});

test("a review sends its line comments at once, for the commit they were written on", async () => {
  const { client, writes } = github();
  const review = {
    kind: "review" as const,
    sha,
    verdict: "approve" as const,
    body: " ",
    comments: [],
  };
  await act(client, ref, review);
  await act(client, ref, {
    ...review,
    verdict: "request changes",
    body: "Two things.\n",
    comments: [
      { path: "src/a.ts", line: 4, side: "left", body: "Keep this" },
      {
        path: "src/a.ts",
        start: { line: 4, side: "left" },
        line: 9,
        side: "right",
        body: "All of these",
      },
    ],
  });
  const base = { pullRequestId: "PR", commitOID: sha };
  expect(writes).toEqual([
    ["addPullRequestReview", { ...base, event: "APPROVE", threads: [] }],
    [
      "addPullRequestReview",
      {
        ...base,
        event: "REQUEST_CHANGES",
        body: "Two things.",
        threads: [
          { path: "src/a.ts", line: 4, side: "LEFT", body: "Keep this" },
          {
            path: "src/a.ts",
            line: 9,
            side: "RIGHT",
            startLine: 4,
            startSide: "LEFT",
            body: "All of these",
          },
        ],
      },
    ],
  ]);
  const line = { path: "src/a.ts", line: 0, side: "right" as const, body: "No line" };
  for (const bad of [
    { verdict: "comment" as const },
    { comments: [line] },
    { comments: [{ ...line, line: 1, body: "  " }] },
    { comments: [{ ...line, line: 1, start: { line: 0, side: "right" as const } }] },
    { sha: "HEAD" },
    { verdict: "toString" as "comment" },
  ])
    await expect(act(client, ref, { ...review, ...bad })).rejects.toThrow();
  expect(writes).toHaveLength(2);
});

test("a conversation of another pull request is not touched", async () => {
  const { client, writes } = github();
  await act(client, ref, { kind: "reply", thread: "here", body: "Done " });
  await act(client, ref, { kind: "resolve", thread: "here", resolved: true });
  await act(client, ref, { kind: "resolve", thread: "here", resolved: false });
  expect(writes).toEqual([
    ["addPullRequestReviewThreadReply", { pullRequestReviewThreadId: "here", body: "Done" }],
    ["resolveReviewThread", { threadId: "here" }],
    ["unresolveReviewThread", { threadId: "here" }],
  ]);
  for (const thread of ["elsewhere", "gone"])
    await expect(act(client, ref, { kind: "resolve", thread, resolved: true })).rejects.toThrow(
      "no longer on the pull request",
    );
  expect(writes).toHaveLength(3);
});

test("an edit sends only what changed and never overwrites a newer text", async () => {
  const { client, writes } = github();
  const from = { title: "Old title", body: "Old text" };
  await act(client, ref, { kind: "edit", ...from, title: " New title ", from });
  await act(client, ref, { kind: "edit", ...from, body: "", from });
  await act(client, ref, { kind: "edit", ...from, from });
  expect(writes).toEqual([
    ["updatePullRequest", { pullRequestId: "PR", title: "New title" }],
    ["updatePullRequest", { pullRequestId: "PR", body: "" }],
  ]);
  const newer = github({ body: "Newer text" });
  const edit = { kind: "edit" as const, ...from, title: "New title", from };
  await expect(act(newer.client, ref, edit)).rejects.toThrow("changed on GitHub");
  await expect(act(client, ref, { ...edit, title: " " })).rejects.toThrow("Enter a title");
  expect(newer.writes).toEqual([]);
});

test("labels, assignees and reviewers are set and removed by name, teams apart from people", async () => {
  const { client, writes } = github();
  await act(client, ref, { kind: "labels", add: ["bug", "good first issue"], remove: ["a/b"] });
  await act(client, ref, { kind: "assignees", add: ["kim"], remove: ["lee"] });
  await act(client, ref, { kind: "reviewers", add: ["kim", "example/core"], remove: [] });
  expect(writes).toEqual([
    ["POST", "issues/17/labels", { labels: ["bug", "good first issue"] }],
    ["DELETE", "issues/17/labels/a/b", {}],
    ["POST", "issues/17/assignees", { assignees: ["kim"] }],
    ["DELETE", "issues/17/assignees", { assignees: ["lee"] }],
    ["POST", "pulls/17/requested_reviewers", { reviewers: ["kim"], team_reviewers: ["core"] }],
  ]);
  await expect(act(client, ref, { kind: "labels", add: [" "], remove: [] })).rejects.toThrow();
});

test("a file is marked as viewed only for the commit that was on screen", async () => {
  const { client, writes } = github();
  const file = { kind: "viewed" as const, path: "src/a.ts", viewed: true, sha };
  await act(client, ref, file);
  await act(client, ref, { ...file, viewed: false });
  await expect(act(client, ref, { ...file, sha: "b".repeat(40) })).rejects.toThrow("newer commits");
  const input = { pullRequestId: "PR", path: "src/a.ts" };
  expect(writes).toEqual([
    ["markFileAsViewed", input],
    ["unmarkFileAsViewed", input],
  ]);
});

test("nothing is written for another repository, a missing pull request or a bad request", async () => {
  const { client, writes } = github();
  await expect(act(client, { ...ref, repository: "other/repo" }, { kind: "close" })).rejects.toThrow(
    "different repository",
  );
  for (const action of [
    { kind: "merge", method: "squash", sha: "main" },
    { kind: "merge", method: "octopus", sha },
    { kind: "destroy" },
  ])
    await expect(act(client, ref, action as PullAction)).rejects.toThrow();
  const missing = github(null);
  await expect(act(missing.client, ref, { kind: "close" })).rejects.toThrow("unavailable");
  expect([...writes, ...missing.writes]).toEqual([]);
});

test("clean merge and auto-merge bodies keep human trailers and skip rebase", async () => {
  const human = "Co-authored-by: Pat <pat@example.org>";
  const { client, writes } = github({
    viewerMergeBodyText: [
      human,
      "Generated by Codex",
      "Co-authored-by: Claude <noreply@anthropic.com>",
    ].join("\n"),
  });
  for (const kind of ["merge", "autoMerge"] as const)
    await write(
      client,
      ref,
      { kind, method: "squash", sha },
      async () => {
        throw Error("unexpected rebase");
      },
      true,
    );
  expect(writes.map((item) => item[1])).toEqual(
    Array(2).fill({
      pullRequestId: "PR",
      mergeMethod: "SQUASH",
      expectedHeadOid: sha,
      commitBody: human,
    }),
  );
  await write(
    client,
    ref,
    { kind: "merge", method: "rebase", sha },
    async () => {
      throw Error("unexpected rebase");
    },
    true,
  );
  expect(writes[2][1]).not.toHaveProperty("commitBody");
});
