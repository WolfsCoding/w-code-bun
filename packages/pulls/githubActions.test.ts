import { expect, test } from "bun:test";
import type { GitHub } from "../github";
import { act } from "./githubActions";
import type { PullAction } from "./model";

const ref = { repository: "example/orbit", number: 17 };
const sha = "a".repeat(40);
function github(target: object | null = {}) {
  const writes: unknown[][] = [];
  const client: GitHub = {
    repository: ref.repository,
    get: async () => {
      throw Error("unexpected read");
    },
    async query<T>(document: string) {
      expect(document).toStartWith("query WorkspacePullTarget");
      return {
        repository: {
          pullRequest: target && { id: "PR", isInMergeQueue: false, isMergeQueueEnabled: false, ...target },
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
