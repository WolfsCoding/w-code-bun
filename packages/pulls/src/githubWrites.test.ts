import { expect, test } from "bun:test";
import type { GitHub } from "@w-code/github";
import { act as write } from "./githubActions";
import { readReactions } from "./githubRemarks";
import type { PullAction } from "./model";

const ref = { repository: "example/orbit", number: 17 };
const sha = "a".repeat(40);
/** Answers each query by its name and keeps what is written. */
function github(answers: Record<string, unknown>, refused?: string) {
  const writes: unknown[][] = [];
  const nameOf = (document: string) => /Workspace(\w+)/.exec(document)![1];
  const target = { repository: { pullRequest: { id: "PR", headRefOid: sha } } };
  const client: GitHub = {
    repository: ref.repository,
    get: async <T>(path: string) => answers[path] as T,
    query: async <T>(document: string) => ({ PullTarget: target, ...answers })[nameOf(document)] as T,
    async write<T>(method: string, path: (string | number)[]) {
      writes.push([method, path.join("/")]);
      return undefined as T;
    },
    async mutate<T>(document: string, variables: object) {
      const name = nameOf(document);
      if (name === refused) throw Error("GitHub said no.");
      writes.push([name, (variables as { input: unknown }).input]);
      return { [name]: answers[name] } as T;
    },
  };
  const act = (action: PullAction) =>
    write(client, ref, action, async () => {
      throw Error("unexpected rebase");
    });
  return { client, writes, act };
}

const merged = {
  state: "MERGED",
  headRefName: "feat/tags",
  headRefOid: sha,
  baseRefName: "main",
  headRef: { target: { oid: sha } },
  headRepository: {
    id: "REPO",
    nameWithOwner: "Example/Orbit",
    defaultBranchRef: { name: "main" },
  },
};
const branch = (change: object = {}, above: number[] = []) => ({
  PullBranch: {
    repository: {
      pullRequest: { ...merged, ...change },
      pullRequests: { nodes: above.map((number) => ({ number })) },
    },
  },
});
const deletion = { kind: "deleteBranch", branch: "feat/tags", sha } as const;

test("a branch is deleted only at the commit that was merged", async () => {
  const { act, writes } = github(branch());
  await act(deletion);
  const update = { name: "refs/heads/feat/tags", beforeOid: sha, afterOid: "0".repeat(40) };
  expect(writes).toEqual([["updateRefs", { repositoryId: "REPO", refUpdates: [update] }]]);
});
test.each([
  [branch({ state: "OPEN" }), "open again"],
  [branch({ headRefName: "feat/other" }), "changed"],
  [branch({ headRef: null }), "already gone"],
  [branch({ headRef: { target: { oid: "b".repeat(40) } } }), "newer commits"],
  [branch({}, [18]), "#18 is based on this branch"],
])("a branch that is still needed stays", async (answers, reason) => {
  const { act, writes } = github(answers);
  await expect(act(deletion)).rejects.toThrow(reason);
  expect(writes).toEqual([]);
});
test("a branch of a fork does not wait for pull requests here that are based on its name", async () => {
  const headRepository = { ...merged.headRepository, nameWithOwner: "kai/orbit" };
  const { act, writes } = github(branch({ headRepository }, [18]));
  await act(deletion);
  expect(writes).toHaveLength(1);
});

test("only the waiting runs of the commit that was shown are approved", async () => {
  const runs = [
    { id: 1, head_sha: sha, pull_requests: [] },
    { id: 2, head_sha: sha, pull_requests: [{ number: 18 }] },
    { id: 3, head_sha: sha, pull_requests: [{ number: 17 }] },
  ];
  const { act, writes } = github({ "actions/runs": { workflow_runs: runs } });
  await expect(act({ kind: "approveRuns", sha: "b".repeat(40) })).rejects.toThrow("newer commits");
  await act({ kind: "approveRuns", sha });
  expect(writes).toEqual([
    ["POST", "actions/runs/1/approve"],
    ["POST", "actions/runs/3/approve"],
  ]);
});

test("a revert gives the pull request it opened", async () => {
  const answer = { revertPullRequest: { revertPullRequest: { number: 21 } } };
  expect(await github(answer).act({ kind: "revert" })).toEqual({ ...ref, number: 21 });
  await expect(github({}).act({ kind: "revert" })).rejects.toThrow("Check GitHub");
});

test("closing with a comment says so when only the comment was accepted", async () => {
  const { act, writes } = github({}, "closePullRequest");
  await expect(act({ kind: "close", comment: "Not needed." })).rejects.toThrow(
    "Your comment was posted, but it could not close. GitHub said no.",
  );
  expect(writes).toEqual([["addComment", { subjectId: "PR", body: "Not needed." }]]);
});

const remark = (__typename: string, number = 17) => ({
  PullRemark: {
    node: {
      __typename,
      body: "Old",
      [__typename === "IssueComment" ? "commented" : "pullRequest"]: {
        number,
        repository: { nameWithOwner: "Example/Orbit" },
      },
    },
  },
});
const edit = { kind: "editComment", comment: "ID", body: " New ", from: "Old" } as const;

test("each kind of comment is edited in its own way", async () => {
  for (const [type, written] of [
    ["IssueComment", ["updateIssueComment", { id: "ID", body: "New" }]],
    [
      "PullRequestReviewComment",
      ["updatePullRequestReviewComment", { pullRequestReviewCommentId: "ID", body: "New" }],
    ],
    ["PullRequestReview", ["updatePullRequestReview", { pullRequestReviewId: "ID", body: "New" }]],
  ] as const) {
    const { act, writes } = github(remark(type));
    await act(edit);
    expect(writes).toEqual([written as unknown as unknown[]]);
  }
});
test("a comment that changed, or is on another pull request, is not written to", async () => {
  const changed = github(remark("IssueComment"));
  await expect(changed.act({ ...edit, from: "Older" })).rejects.toThrow("changed on GitHub");
  const elsewhere = github(remark("IssueComment", 18));
  const gone = "no longer on the pull request";
  await expect(elsewhere.act(edit)).rejects.toThrow(gone);
  await expect(elsewhere.act({ kind: "deleteComment", comment: "ID" })).rejects.toThrow(gone);
  await expect(
    elsewhere.act({ kind: "react", subject: "ID", reaction: "heart", on: true }),
  ).rejects.toThrow(gone);
  const review = github(remark("PullRequestReview"));
  await expect(review.act({ kind: "deleteComment", comment: "ID" })).rejects.toThrow("keeps");
  expect([changed, elsewhere, review].flatMap(({ writes }) => writes)).toEqual([]);
});

test("reactions are read in their usual order, without those nobody gave", async () => {
  const group = (content: string, logins: string[], viewerHasReacted = false) => ({
    content,
    viewerHasReacted,
    reactors: { totalCount: logins.length, nodes: logins.map((login) => ({ login })) },
  });
  const reactionGroups = [
    group("EYES", ["kai"]),
    group("HEART", []),
    group("THUMBS_UP", ["maya", "kai"], true),
  ];
  const nodes = [{ id: "C", viewerCanReact: true, reactionGroups }, null];
  const { client } = github({ PullReactions: { nodes } });
  expect(await readReactions(client, ["C", "gone"])).toEqual({
    C: {
      can: true,
      given: [
        { name: "thumbs up", count: 2, mine: true, people: ["maya", "kai"] },
        { name: "eyes", count: 1, mine: false, people: ["kai"] },
      ],
    },
  });
});
