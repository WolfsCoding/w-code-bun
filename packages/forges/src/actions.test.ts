import { afterAll, expect, test } from "bun:test";
import type { PullAction } from "@w-code/pulls/model";
import type { PullProvider } from "@w-code/pulls/provider";
import { connected, removeCheckouts } from "./fixtures/checkout";
import { basic } from "./fixtures";
import { fakeAzure } from "./fixtures/azure";
import { fakeBitbucket } from "./fixtures/bitbucket";
import { fakeForgejo } from "./fixtures/forgejo";
import { fakeGitlab } from "./fixtures/gitlab";
import { createApi } from "./http";
import { gitlabPulls } from "./gitlab";
import { pullsOf } from "./pulls";
import { lineIn, splitPatch } from "./patch";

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

test("interrupting a GitLab rebase aborts its poll and prevents squash and merge writes", async () => {
  const polling = Promise.withResolvers<AbortSignal>();
  const response = Promise.withResolvers<Response>();
  const writes: string[] = [];
  const site = "https://gitlab.invalid";
  const sha = "a".repeat(40);
  const api = createApi("GitLab", site, {}, async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (init.method === "PUT") {
      writes.push(pathname.split("/").at(-1)!);
      return new Response("");
    }
    if (searchParams.has("include_rebase_in_progress")) {
      polling.resolve(init.signal!);
      return response.promise;
    }
    return Response.json(pathname.endsWith("/1") ? { sha, detailed_merge_status: "need_rebase" } : {});
  });
  const provider = pullsOf(
    gitlabPulls({ api, site, host: "gitlab.invalid", login: "sam", repository: "sam/orbit" }),
  );
  const controller = new AbortController();
  const merge = provider.act(
    { ...provider.scope, number: 1 },
    { kind: "merge", method: "merge", sha },
    controller.signal,
  );
  const signal = await polling.promise;
  controller.abort();
  await expect(merge).rejects.toThrow();
  expect(signal.aborted).toBe(true);
  response.resolve(Response.json({ sha: "b".repeat(40), squash: true }));
  await Bun.sleep(0);
  expect(writes).toEqual(["rebase"]);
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

test("adds to the merge train of a GitLab project that has one", async () => {
  const { provider } = await gitlab({ project: { merge_trains_enabled: true } });
  const act = after(provider, 41);
  expect((await provider.detail({ ...provider.scope, number: 41 })).merge.queue).toBeTrue();
  const added = await act({ kind: "merge", method: "merge", sha });
  expect(added).toMatchObject({ state: "open", merge: { waiting: "queue" } });
  expect(added.can).toContain("cancelAutoMerge");
});

async function forgejo(more?: Parameters<typeof fakeForgejo>[2]) {
  const made = await connected(
    "git@code.acme.com:team/orbit.git",
    { service: "forgejo", address: "https://code.acme.com", token: "f-1" },
    {
      "https://code.acme.com": {
        authorization: "token f-1",
        answer: fakeForgejo("team/orbit", "https://code.acme.com", more),
      },
    },
  );
  return { ...made, provider: (await made.store.pulls(made.root))! };
}

test("changes a Forgejo pull request", async () => {
  const { provider } = await forgejo();
  const act = after(provider, 41);
  const before = await provider.detail({ ...provider.scope, number: 41 });
  expect(before).toMatchObject({
    merge: { methods: ["merge", "squash", "rebase"], preferred: "merge" },
    verdicts: ["comment", "approve", "request changes"],
  });
  expect(before.can).toContain("autoMerge");
  for (const kind of ["reply", "resolve", "ready", "reopen", "cancelAutoMerge"] as const)
    expect(before.can).not.toContain(kind);
  const own = await provider.detail({ ...provider.scope, number: 40 });
  expect(own.verdicts).toEqual(["comment"]);
  expect(own.can).toContain("ready");
  expect(own.can).not.toContain("merge");

  expect((await act({ kind: "comment", body: "Looks close." })).events[0].body).toBe("Looks close.");
  expect(await act({ kind: "draft" })).toMatchObject({ draft: true, title: before.title });
  const edit = { kind: "edit" as const, title: "Match tags", body: "", from: before };
  expect(await act(edit)).toMatchObject({ draft: true, title: "Match tags", body: "" });
  await expect(act(edit)).rejects.toThrow("changed on Forgejo since");
  expect((await act({ kind: "ready" })).draft).toBe(false);
  expect(
    (await act({ kind: "labels", add: ["docs"], remove: ["bug"] })).labels.map(({ name }) => name),
  ).toEqual(["docs"]);
  await expect(act({ kind: "labels", add: ["none"], remove: [] })).rejects.toThrow('no label "none"');
  expect((await act({ kind: "assignees", add: ["kai"], remove: ["maya"] })).assignees).toEqual(["kai"]);
  expect((await act({ kind: "reviewers", add: ["kai"], remove: [] })).requested).toEqual(["kai"]);
  expect((await act({ kind: "reviewers", add: [], remove: ["kai"] })).requested).toEqual([]);
  const closed = await act({ kind: "close" });
  expect(closed.state).toBe("closed");
  expect(closed.can).toContain("reopen");
  expect((await act({ kind: "reopen" })).state).toBe("open");
});

test("reviews and merges a Forgejo pull request", async () => {
  const { provider, sent } = await forgejo();
  const act = after(provider, 41);
  const sha = "8c29a6c41";
  const reviewed = await act(
    review(sha, {
      verdict: "approve",
      body: "Good work.",
      comments: [line(8, "left", "Why?"), line(8, "right", "Same here.")],
    }),
  );
  expect(reviewed.events[0]).toMatchObject({ author: "sam", state: "APPROVED", body: "Good work." });
  // The lines share their number, not the conversation.
  expect(reviewed.threads.map(({ side, line, comments }) => [side, line, comments.length])).toEqual(
    expect.arrayContaining([
      ["left", 8, 1],
      ["right", 8, 2],
    ]),
  );
  await expect(act(review("0000000", { verdict: "approve" }))).rejects.toThrow("newer commits");

  const waiting = await act({ kind: "autoMerge", method: "merge", sha });
  expect(waiting.merge.waiting).toBe("merge");
  expect(waiting.can).toContain("cancelAutoMerge");
  expect((await act({ kind: "cancelAutoMerge" })).merge.waiting).toBeUndefined();
  await expect(act({ kind: "merge", method: "merge", sha: "0000000" })).rejects.toThrow("newer");
  await expect(
    after(provider, 38)({ kind: "merge", method: "merge", sha: "8c29a6c38" }),
  ).rejects.toThrow("Please try again later");
  // The server refuses to delete the branch, which does not undo the merge.
  sent.length = 0;
  expect((await act({ kind: "merge", method: "squash", sha })).state).toBe("merged");
  expect(sent.filter(({ method }) => method === "POST")).toHaveLength(1);
});

test("offers nothing on an archived Forgejo repository", async () => {
  const { provider } = await forgejo({ rules: { archived: true } });
  expect((await provider.detail({ ...provider.scope, number: 41 })).can).toEqual([]);
});

test("a patch keeps the earlier name of a renamed file", () => {
  const [file] = splitPatch(
    "diff --git a/old.ts b/new.ts\nrename from old.ts\nrename to new.ts\n--- a/old.ts\n+++ b/new.ts\n@@ -1 +1 @@\n-a\n+b",
  );
  expect(file).toMatchObject({ filename: "new.ts", from: "old.ts" });
});

async function bitbucket(more?: Parameters<typeof fakeBitbucket>[1]) {
  const made = await connected(
    "git@bitbucket.org:team/orbit.git",
    { service: "bitbucket", email: "sam@acme.com", token: "b-1" },
    {
      "https://api.bitbucket.org": {
        authorization: basic("sam@acme.com", "b-1"),
        answer: fakeBitbucket("team/orbit", more),
      },
    },
  );
  return { ...made, provider: (await made.store.pulls(made.root))! };
}

test("changes a Bitbucket pull request", async () => {
  const { provider } = await bitbucket();
  const act = after(provider, 41);
  const before = await provider.detail({ ...provider.scope, number: 41 });
  expect(before).toMatchObject({
    can: ["merge", "close", "comment", "review", "reply", "resolve", "edit"],
    merge: { methods: ["merge", "squash", "rebase"], preferred: "merge" },
    closesForGood: true,
  });
  const own = await provider.detail({ ...provider.scope, number: 40 });
  expect(own.verdicts).toEqual(["comment", "approve"]);
  expect(own.can).not.toContain("merge");

  expect((await act({ kind: "comment", body: "Looks close." })).events[0].body).toBe("Looks close.");
  const answered = await act({ kind: "reply", thread: "2", body: "Thanks." });
  expect(answered.threads).toHaveLength(1);
  expect(answered.threads[0].comments.map(({ body }) => body)).toEqual([
    "Can we also cover empty input?",
    "Covered now.",
    "Thanks.",
  ]);
  expect((await act({ kind: "resolve", thread: "2", resolved: false })).threads[0].resolved).toBe(false);
  expect((await act({ kind: "resolve", thread: "2", resolved: true })).threads[0].resolved).toBe(true);
  const edit = { kind: "edit" as const, title: "Match tags", body: "", from: before };
  expect(await act(edit)).toMatchObject({ title: "Match tags", body: "" });
  await expect(act({ kind: "draft" })).rejects.toThrow("Bitbucket cannot do this here");
  const closed = await act({ kind: "close" });
  expect(closed.state).toBe("closed");
  for (const kind of ["reopen", "merge", "edit", "close"] as const)
    expect(closed.can).not.toContain(kind);
});

test("reviews and merges a Bitbucket pull request", async () => {
  const { provider, sent } = await bitbucket();
  const act = after(provider, 41);
  const comments = [line(7, "left", "Why?"), line(9, "right", "Same here.")];
  const reviewed = await act(review(sha, { verdict: "request changes", body: "Not yet.", comments }));
  expect(reviewed.review).toBe("CHANGES_REQUESTED");
  expect(reviewed.threads).toMatchObject([
    { side: "right", line: 9 },
    { side: "left", line: 7 },
    { id: "2" },
  ]);
  expect((await act(review(sha, { verdict: "approve" }))).review).toBe("APPROVED");
  sent.length = 0;
  // Bitbucket ties neither a comment nor an approval to a commit.
  await expect(act(review("0000000", { comments }))).rejects.toThrow("newest one only");
  await expect(act(review("0000000", { verdict: "approve" }))).rejects.toThrow("newer commits");
  await expect(act({ kind: "merge", method: "merge", sha: "0000000" })).rejects.toThrow("newer");
  expect(sent.filter(({ method }) => method !== "GET")).toEqual([]);
  // The branch allows a rebase only as a fast-forward.
  expect((await act({ kind: "merge", method: "rebase", sha })).state).toBe("merged");
  await expect(after(provider, 38)({ kind: "merge", method: "merge", sha })).rejects.toThrow(
    "resolve all merge conflicts",
  );
});

test("offers no merge on Bitbucket to someone who may only read", async () => {
  const { provider } = await bitbucket({ permission: "read" });
  const { can } = await provider.detail({ ...provider.scope, number: 41 });
  expect(can).toEqual(["comment", "review", "reply", "resolve"]);
});

async function azure(strategies?: object) {
  const made = await connected(
    "git@ssh.dev.azure.com:v3/acme/Web%20Shop/orbit",
    { service: "azure", address: "acme", token: "a-1" },
    {
      "https://dev.azure.com": {
        authorization: basic("", "a-1"),
        answer: fakeAzure("Web Shop", "orbit", "acme", strategies),
      },
    },
  );
  return { ...made, provider: (await made.store.pulls(made.root))! };
}

test("changes an Azure DevOps pull request", async () => {
  const { provider } = await azure();
  const act = after(provider, 41);
  const before = await provider.detail({ ...provider.scope, number: 41 });
  expect(before).toMatchObject({
    sha,
    merge: { methods: ["merge", "squash", "rebase"], blocked: "Not met yet: Minimum reviewers." },
    verdicts: ["comment", "approve", "request changes"],
  });
  for (const kind of ["reopen", "ready", "labels", "cancelAutoMerge"] as const)
    expect(before.can).not.toContain(kind);
  expect((await provider.detail({ ...provider.scope, number: 38 })).can).not.toContain("autoMerge");

  expect((await act({ kind: "comment", body: "Looks close." })).events[0].body).toBe("Looks close.");
  expect((await act({ kind: "reply", thread: "3", body: "Done." })).threads[0]).toMatchObject({
    id: "3",
    resolved: true,
    comments: [{ author: "Kai" }, { author: "Sam", body: "Done." }],
  });
  expect((await act({ kind: "resolve", thread: "3", resolved: false })).threads[0].resolved).toBe(false);
  const edit = { kind: "edit" as const, title: "Match tags", body: "", from: before };
  expect(await act(edit)).toMatchObject({ title: "Match tags", body: "" });
  expect((await act({ kind: "draft" })).can).toContain("ready");
  expect((await act({ kind: "ready" })).draft).toBe(false);
  expect((await act({ kind: "close" })).can).toContain("reopen");
  expect((await act({ kind: "reopen" })).state).toBe("open");
});

test("reviews and merges an Azure DevOps pull request", async () => {
  const { provider, sent } = await azure();
  const act = after(provider, 41);
  await expect(act({ kind: "merge", method: "merge", sha })).rejects.toThrow("one more approval");
  const waiting = await act({ kind: "autoMerge", method: "squash", sha });
  expect(waiting.merge.waiting).toBe("squash");
  expect(waiting.can).toContain("cancelAutoMerge");
  expect((await act({ kind: "cancelAutoMerge" })).merge.waiting).toBeUndefined();

  sent.length = 0;
  const comments = [line(2, "left", "Why?"), line(5, "right", "Same here.")];
  await expect(act(review("0000000", { comments }))).rejects.toThrow("newest one only");
  await expect(act(review("0000000", { verdict: "approve" }))).rejects.toThrow("newer commits");
  await expect(act({ kind: "merge", method: "merge", sha: "0000000" })).rejects.toThrow("newer");
  expect(sent.filter(({ method }) => method !== "GET")).toEqual([]);
  const reviewed = await act(review(sha, { verdict: "approve", body: "Good work.", comments }));
  expect(reviewed.events.slice(0, 2)).toMatchObject([
    { author: "Sam", state: "APPROVED" },
    { author: "Sam", body: "Good work." },
  ]);
  expect(reviewed.threads).toMatchObject([
    { side: "right", line: 5 },
    { side: "left", line: 2 },
    { id: "3" },
  ]);
  expect(reviewed.merge.blocked).toBeUndefined();
  expect(reviewed.can).not.toContain("autoMerge");
  expect((await act({ kind: "merge", method: "squash", sha })).state).toBe("merged");
  await expect(after(provider, 38)({ kind: "merge", method: "merge", sha })).rejects.toThrow(
    "conflicts",
  );
});

test("offers only the merge strategies that the Azure DevOps branch allows", async () => {
  const { provider } = await azure({ allowRebaseMerge: true });
  const { merge } = await provider.detail({ ...provider.scope, number: 41 });
  expect(merge).toMatchObject({ methods: ["rebase"], preferred: "rebase" });
});
