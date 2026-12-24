import { afterAll, expect, test } from "bun:test";
import type { PullAction } from "../pulls/model";
import type { PullProvider } from "../pulls/provider";
import { connected, removeCheckouts } from "./fixtures/checkout";
import { fakeGitlab } from "./fixtures/gitlab";
import { lineIn } from "./patch";

afterAll(removeCheckouts);

const from = { title: "Match tags in project search", body: "" };
const line = (line: number, side: "left" | "right", body: string) => ({
  path: "src/search.ts",
  line,
  side,
  body,
});
/** The pull request of a provider as an action leaves it. */
const after = (provider: PullProvider, number: number) => {
  const ref = { ...provider.scope, number };
  return async (action: PullAction) => {
    await provider.act(ref, action);
    return provider.detail(ref);
  };
};
const review = (sha: string, more: object = {}): PullAction => ({
  kind: "review",
  sha,
  verdict: "comment",
  body: "",
  comments: [],
  ...more,
});

async function gitlab(more?: Parameters<typeof fakeGitlab>[2]) {
  const repository = "team/web/orbit";
  const made = await connected(
    "git@git.acme.com:team/web/orbit.git",
    { service: "gitlab", address: "https://git.acme.com", token: "glpat-1" },
    {
      "https://git.acme.com": {
        authorization: "Bearer glpat-1",
        answer: fakeGitlab(repository, "https://git.acme.com", more),
      },
    },
  );
  return { ...made, provider: (await made.store.pulls(made.root))! };
}
const sha = "8c29a6c1";

test("finds a line of a patch on both sides", () => {
  const patch = "@@ -7,3 +7,3 @@ x\n-a\n+b\n c\n\\ No newline at end of file\n@@ -20 +20,2 @@\n d\n+e";
  expect(lineIn(patch, "left", 7)).toEqual({ old: 7 });
  expect(lineIn(patch, "right", 7)).toEqual({ next: 7 });
  expect(lineIn(patch, "right", 8)).toEqual({ old: 8, next: 8 });
  expect(lineIn(patch, "right", 21)).toEqual({ next: 21 });
  expect(lineIn(patch, "right", 9)).toBeUndefined();
  expect(lineIn(patch, "left", 21)).toBeUndefined();
});

test("offers what GitLab allows on a merge request", async () => {
  const { provider } = await gitlab();
  const detail = (number: number) => provider.detail({ ...provider.scope, number });
  expect(await detail(41)).toMatchObject({
    can: expect.arrayContaining(["merge", "close", "draft", "comment", "review", "edit", "labels"]),
    merge: { methods: ["merge", "squash"], preferred: "merge", queue: false },
    verdicts: ["comment", "approve", "request changes"],
  });
  const draft = await detail(40);
  expect(draft.can).toContain("ready");
  for (const kind of ["merge", "autoMerge", "reopen", "draft"] as const)
    expect(draft.can).not.toContain(kind);
  // It is their own.
  expect(draft.verdicts).toEqual(["comment", "approve"]);
  expect((await detail(38)).merge.blocked).toBe("It has conflicts with the base branch.");
  expect((await detail(35)).can).not.toContain("close");

  const reader = await gitlab({
    pull: {
      userPermissions: {
        canMerge: false,
        createNote: false,
        updateMergeRequest: false,
        adminMergeRequest: false,
      },
    },
    project: { merge_method: "ff", squash_option: "always" },
  });
  expect(await reader.provider.detail({ ...reader.provider.scope, number: 41 })).toMatchObject({
    can: ["resolve"],
    merge: { methods: ["squash"] },
  });
});

test("comments, replies, resolves and edits on GitLab", async () => {
  const { provider } = await gitlab();
  const act = after(provider, 41);
  expect((await act({ kind: "comment", body: " Looks close. " })).events[0]).toMatchObject({
    author: "sam",
    body: "Looks close.",
  });
  expect((await act({ kind: "reply", thread: "a3", body: "Done." })).threads[0]).toMatchObject({
    id: "a3",
    side: "right",
    canReply: true,
    canResolve: true,
    comments: [{ author: "kai" }, { author: "sam", body: "Done." }],
  });
  expect((await act({ kind: "resolve", thread: "a3", resolved: false })).threads[0].resolved).toBe(
    false,
  );
  const { body } = await provider.detail({ ...provider.scope, number: 41 });
  const edit = { kind: "edit" as const, title: "Match tags", body: "", from: { ...from, body } };
  expect(await act(edit)).toMatchObject({ title: "Match tags", body: "" });
  await expect(act(edit)).rejects.toThrow("changed on GitLab since");
  await expect(act({ kind: "comment", body: "  " })).rejects.toThrow("Write a comment first");

  expect((await act({ kind: "labels", add: ["docs"], remove: ["search"] })).labels).toEqual([
    { name: "docs", color: "5CB85C" },
  ]);
  expect((await act({ kind: "reviewers", add: ["maya"], remove: ["kai"] })).requested).toEqual(["maya"]);
  expect((await act({ kind: "assignees", add: [], remove: ["maya"] })).assignees).toEqual([]);
  expect(await provider.options("")).toMatchObject({ people: ["kai", "maya", "sam"] });
});

test("closes, reopens and drafts a GitLab merge request", async () => {
  const { provider } = await gitlab();
  const act = after(provider, 41);
  const closed = await act({ kind: "close" });
  expect(closed.state).toBe("closed");
  expect(closed.can).toContain("reopen");
  expect((await act({ kind: "reopen" })).state).toBe("open");
  expect(await act({ kind: "draft" })).toMatchObject({ draft: true, title: from.title });
  const { body } = await provider.detail({ ...provider.scope, number: 41 });
  // The mark of a draft is part of GitLab's title, and an edit keeps it.
  expect(
    await act({ kind: "edit", title: "Match tags", body, from: { title: from.title, body } }),
  ).toMatchObject({ draft: true, title: "Match tags" });
  expect((await act({ kind: "ready" })).draft).toBe(false);
});

test("sends a GitLab review with its line comments", async () => {
  const { provider, sent } = await gitlab();
  const act = after(provider, 41);
  const reviewed = await act(
    review(sha, {
      verdict: "approve",
      body: "Good work.",
      comments: [line(7, "left", "Why?"), line(9, "right", "Same here.")],
    }),
  );
  expect(reviewed.events.slice(0, 2)).toMatchObject([
    { author: "sam", state: "APPROVED" },
    { author: "sam", body: "Good work." },
  ]);
  expect(reviewed.threads).toMatchObject([
    { side: "right", line: 9, comments: [{ body: "Same here." }] },
    { side: "left", line: 7, comments: [{ body: "Why?" }] },
    { id: "a3" },
  ]);
  sent.length = 0;
  const outside = { comments: [line(7, "right", "a"), line(300, "right", "b")] };
  await expect(act(review(sha, outside))).rejects.toThrow("no comment on line 300");
  await expect(act(review("0000000", { verdict: "approve" }))).rejects.toThrow("newer commits");
  await expect(act(review("0000000", outside))).rejects.toThrow("newer commits");
  expect(sent.filter(({ method, path }) => method !== "GET" && !path.endsWith("graphql"))).toEqual([]);
  // GitLab takes one approval per person. What was posted before it is named.
  await expect(act(review(sha, { verdict: "approve", body: "Again." }))).rejects.toThrow(
    "Your summary is on GitLab already. Remove what is there before you send the rest. GitLab does not take your approval.",
  );
  expect(await act(review(sha, { verdict: "request changes", body: "One thing." }))).toMatchObject({
    review: "CHANGES_REQUESTED",
    requested: ["kai", "sam"],
  });
});

test("merges on GitLab the commit that was reviewed", async () => {
  const { provider } = await gitlab();
  const act = after(provider, 41);
  await expect(act({ kind: "merge", method: "merge", sha: "0000000" })).rejects.toThrow("newer commits");
  expect((await act({ kind: "merge", method: "squash", sha })).state).toBe("merged");
  await expect(after(provider, 38)({ kind: "merge", method: "merge", sha })).rejects.toThrow(
    "It has conflicts with the base branch.",
  );
});

test("rebases a GitLab branch first where the project asks for it", async () => {
  const { provider, sent } = await gitlab({
    pull: { detailedMergeStatus: "NEED_REBASE", squashOnMerge: true },
    project: { merge_method: "ff" },
  });
  const act = after(provider, 41);
  expect((await provider.detail({ ...provider.scope, number: 41 })).merge).toEqual({
    methods: ["squash", "rebase"],
    preferred: "squash",
    queue: false,
  });
  expect(await act({ kind: "merge", method: "rebase", sha })).toMatchObject({
    state: "merged",
    merge: { preferred: "rebase" },
  });
  const writes = sent.filter(({ method }) => method === "PUT").map(({ path }) => path.split("/41")[1]);
  expect(writes).toEqual(["/rebase", "", "/merge"]);
});

test("lets GitLab merge once the pipeline passes, and takes it back", async () => {
  const { provider } = await gitlab({
    pull: {
      detailedMergeStatus: "CI_STILL_RUNNING",
      availableAutoMergeStrategies: ["merge_when_checks_pass"],
    },
  });
  const act = after(provider, 41);
  const before = await provider.detail({ ...provider.scope, number: 41 });
  expect(before.can).toContain("autoMerge");
  expect(before.merge.blocked).toBe("The pipeline is still running.");
  const waiting = await act({ kind: "autoMerge", method: "squash", sha });
  expect(waiting).toMatchObject({ state: "open", merge: { waiting: "squash" } });
  expect(waiting.can).toContain("cancelAutoMerge");
  expect(waiting.can).not.toContain("merge");
  expect((await act({ kind: "cancelAutoMerge" })).merge.waiting).toBeUndefined();
});
