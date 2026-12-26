import { afterAll, expect, test } from "bun:test";
import { defaults, pullReference } from "@w-code/pulls/model";
import { branch, checkout, connected, removeCheckouts } from "./fixtures/checkout";
import { basic } from "./fixtures";
import { fakeAzure } from "./fixtures/azure";
import { fakeBitbucket } from "./fixtures/bitbucket";
import { fakeForgejo } from "./fixtures/forgejo";
import { fakeGitcafe } from "./fixtures/gitcafe";
import { fakeGitlab } from "./fixtures/gitlab";
import { fakeOrigin } from "./fixtures/origin";
import { fakeTanstack } from "./fixtures/tanstack";
import { count, splitPatch } from "./patch";

afterAll(removeCheckouts);

const repository = "team/web/orbit";
const gitlab = (origin = "git@git.acme.com:team/web/orbit.git") =>
  connected(
    origin,
    { service: "gitlab", address: "https://git.acme.com", token: "glpat-1" },
    { "https://git.acme.com": { authorization: "Bearer glpat-1", answer: fakeGitlab(repository) } },
  );

test("lists GitLab merge requests with their checks, reviews and filters", async () => {
  const { root, store } = await gitlab();
  const provider = (await store.pulls(root))!;
  const page = await provider.list(defaults, null);
  expect(page).toMatchObject({ service: "GitLab", host: "git.acme.com", repository, total: 3 });
  expect(page.rows[0]).toMatchObject({
    host: "git.acme.com",
    repository,
    number: 41,
    url: "https://git.acme.com/team/web/orbit/-/merge_requests/41",
    checks: "FAILURE",
    review: "APPROVED",
    labels: [{ name: "search", color: "428BCA" }],
    additions: 34,
  });
  expect(page.rows[1]).toMatchObject({
    title: "Keep filters between projects",
    draft: true,
    checks: "PENDING",
    review: null,
  });
  expect(page.rows[2]).toMatchObject({ conflicts: true, review: "CHANGES_REQUESTED", checks: null });
  const numbers = async (filters: object) =>
    (await provider.list({ ...defaults, ...filters }, null)).rows.map((row) => row.number);
  expect(await numbers({ state: "merged" })).toEqual([35]);
  expect(await numbers({ involvement: "authored" })).toEqual([40]);
  expect(await numbers({ involvement: "reviewing" })).toEqual([38]);
  expect(await numbers({ search: "#40" })).toEqual([40]);
  expect(await numbers({ search: 'label:"search" feed' })).toEqual([38]);
  expect(await numbers({ search: "label:none" })).toEqual([]);
  await expect(provider.list({ ...defaults, sort: "comments" }, null)).rejects.toThrow("comments");
  await expect(provider.list({ ...defaults, state: "constructor" as "all" }, null)).rejects.toThrow(
    "filters",
  );
});

test("a GitLab merge request that was reviewed is no longer asked for", async () => {
  const reviewers = [{ username: "sam", mergeRequestInteraction: { reviewState: "APPROVED" } }];
  const answer = fakeGitlab(repository, undefined, {
    pull: { reviewers: { nodes: reviewers } },
    size: 1,
  });
  const { root, store } = await connected(
    "git@git.acme.com:team/web/orbit.git",
    { service: "gitlab", address: "https://git.acme.com", token: "glpat-1" },
    { "https://git.acme.com": { authorization: "Bearer glpat-1", answer } },
  );
  const provider = (await store.pulls(root))!;
  // The first page holds only what was approved, so the next one is read too.
  expect(await provider.list({ ...defaults, involvement: "reviewing" }, null)).toMatchObject({
    rows: [{ number: 38 }],
    total: null,
    next: null,
  });
});

const on8 = { path: "src/search.ts", line: 8, resolved: true, comments: [{ author: "kai" }] };

test("reads a GitLab merge request, its discussion and its files", async () => {
  const { root, store } = await gitlab();
  const provider = (await store.pulls(root))!;
  const ref = { host: "git.acme.com", repository, number: 41 };
  const item = await provider.detail(ref);
  expect(item).toMatchObject({
    service: "GitLab",
    viewer: "sam",
    base: "main",
    head: "search-tags",
    sha: "8c29a6c1",
    changedFiles: 2,
    requested: ["kai"],
    partial: false,
  });
  expect(item.runs).toEqual([
    { name: "typecheck", state: "SUCCESS", url: "https://git.acme.com/team/web/orbit/-/jobs/1" },
    { name: "unit tests", state: "FAILURE", url: "https://git.acme.com/team/web/orbit/-/jobs/2" },
  ]);
  expect(item.events).toMatchObject([
    { author: "kai", state: "APPROVED", body: "" },
    { author: "maya", state: "DISMISSED", body: "" },
  ]);
  expect(item.threads).toMatchObject([on8]);
  const files = await provider.files(ref, 1);
  expect(files[0]).toMatchObject({ filename: "src/search.ts", additions: 2, deletions: 1 });
  expect(files[0].patch).toStartWith("@@ -7,3 +7,4 @@");
  expect(files[1]).toEqual({ filename: "old/index.bin", additions: 0, deletions: 0 });
  await expect(provider.detail({ ...ref, number: 999 })).rejects.toThrow("unavailable");
});

test("opens a GitLab merge request once, after pushing the branch", async () => {
  const { root, store } = await gitlab();
  const provider = (await store.pulls(root))!;
  const pushed: string[] = [];
  const work = branch("trim", pushed);
  const draft = await provider.draft(work);
  expect(draft).toMatchObject({
    repository,
    base: "main",
    title: "Trim the query",
    existing: undefined,
  });
  expect((await provider.draft(branch("search-tags"))).existing).toMatchObject({ number: 41 });
  const input = { head: "abc", branch: "trim", base: "main", title: " Trim ", body: "", draft: true };
  expect(await provider.create(work, input)).toEqual({
    host: "git.acme.com",
    repository,
    number: 42,
    title: "Trim",
    draft: true,
    head: "trim",
    state: "open",
    url: "https://git.acme.com/team/web/orbit/-/merge_requests/42",
  });
  expect(pushed).toEqual(["trim"]);
  expect((await provider.list(defaults, null)).rows[0]).toMatchObject({
    number: 42,
    title: "Trim",
    draft: true,
  });
  await expect(provider.create(work, input)).rejects.toThrow(
    "Another open merge request already exists",
  );
  await expect(provider.create(work, { ...input, branch: "main" })).rejects.toThrow("other than main");
});

test("a changed remote reaches no token and sends nothing", async () => {
  const { root, store, sent } = await gitlab();
  const point = (remote: string) =>
    Bun.spawnSync(["git", "remote", "set-url", "origin", remote], { cwd: root });
  for (const remote of [
    "https://git.acme.com@evil.example/team/web/orbit.git",
    "https://git.acme.com.evil.example/team/web/orbit.git",
    "git@evil.example:team/web/orbit.git",
    "https://git.acme.com:9/team/web/orbit.git",
  ]) {
    point(remote);
    await expect(store.pulls(root)).rejects.toThrow("Settings");
  }
  // GitHub keeps its own client, and gets no token of another service.
  point("https://github.com/team/orbit.git");
  expect(await store.pulls(root)).toBeUndefined();
  expect(sent).toEqual([]);
});

test("refuses a pull request of another server or repository", async () => {
  const { root, store, sent } = await gitlab();
  const provider = (await store.pulls(root))!;
  for (const ref of [
    { repository, number: 41 },
    { repository, number: 41, host: "gitlab.com" },
    { repository: "team/other", number: 41, host: "git.acme.com" },
    { repository, number: 1.5, host: "git.acme.com" },
  ])
    await expect(provider.detail(ref)).rejects.toThrow();
  expect(sent).toEqual([]);
});

test("reads the pull request addresses of every service", () => {
  const read = (address: string) => {
    const ref = pullReference(address);
    return ref && [ref.host, ref.repository, ref.number].join(" ");
  };
  expect(read("https://git.acme.com/a/b/c/-/merge_requests/7/diffs")).toBe("git.acme.com a/b/c 7");
  expect(read("https://bitbucket.org/a/b/pull-requests/7")).toBe("bitbucket.org a/b 7");
  expect(read("https://dev.azure.com/Acme/My%20Shop/_git/app/pullrequest/7?_a=files")).toBe(
    "dev.azure.com/acme My Shop/app 7",
  );
  expect(read("https://codeberg.org/a/b/pulls/7")).toBe("codeberg.org a/b 7");
  expect(read("https://git.cafe/a/b/pulls/7")).toBe("git.cafe a/b 7");
  expect(read("https://source.tanstack.com/@a/b/pull/7")).toBe("source.tanstack.com a/b 7");
  expect(read("https://cursor.com/codebase/a/b/pull/7")).toBe("origin.cursor.com a/b 7");
  for (const other of [
    "https://example.com/a/b/pulls/7",
    "http://git.acme.com/a/-/merge_requests/7",
    "https://bitbucket.org/a/b/pull-requests/0",
    "https://codeberg.org/a/b/issues/7",
  ])
    expect(read(other)).toBeNull();
});

test("splits a Git diff into files", () => {
  const files = splitPatch(
    [
      "diff --git a/src/a b.ts b/src/a b.ts",
      "index 1..2 100644",
      "--- a/src/a b.ts\t",
      "+++ b/src/a b.ts\t",
      "@@ -1,2 +1,2 @@",
      " same",
      "--- was a rule",
      "+diff --git a/x b/x",
      "diff --git a/gone.ts b/gone.ts",
      "deleted file mode 100644",
      "--- a/gone.ts",
      "+++ /dev/null",
      "@@ -1 +0,0 @@",
      "-bye",
      "diff --git a/old.ts b/new.ts",
      "similarity index 100%",
      "rename from old.ts",
      "rename to new.ts",
      'diff --git "a/caf\\303\\251.bin" "b/caf\\303\\251.bin"',
      "Binary files differ",
      "",
    ].join("\n"),
  );
  expect(files.map(({ filename, additions, deletions }) => [filename, additions, deletions])).toEqual([
    ["src/a b.ts", 1, 1],
    ["gone.ts", 0, 1],
    ["new.ts", 0, 0],
    ["café.bin", 0, 0],
  ]);
  expect(files[0].patch).toBe("@@ -1,2 +1,2 @@\n same\n--- was a rule\n+diff --git a/x b/x");
  expect(count("@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file")).toEqual({
    additions: 1,
    deletions: 1,
  });
});

test("lists, reads and opens Forgejo pull requests", async () => {
  const host = "code.acme.com";
  const repository = "team/orbit";
  const { root, store } = await connected(
    "git@code.acme.com:team/orbit.git",
    { service: "forgejo", address: "https://code.acme.com", token: "f-1" },
    { "https://code.acme.com": { authorization: "token f-1", answer: fakeForgejo(repository) } },
  );
  const provider = (await store.pulls(root))!;
  const first = await provider.list(defaults, null);
  expect(first).toMatchObject({ service: "Forgejo", host, repository, total: 3, next: "2" });
  expect(first.rows).toMatchObject([
    { number: 41, state: "open", draft: false, url: "https://code.acme.com/team/orbit/pulls/41" },
    { number: 40, title: "Keep filters between projects", draft: true },
  ]);
  expect(first.rows[0].updatedAt).toEndWith("Z");
  expect(await provider.list(defaults, "2")).toMatchObject({ rows: [{ number: 38 }], next: null });
  const numbers = async (filters: object) =>
    (await provider.list({ ...defaults, ...filters }, null)).rows.map((row) => row.number);
  // The server only knows "closed", so what was merged is told apart here.
  expect(await numbers({ state: "merged" })).toEqual([35]);
  expect(await numbers({ state: "closed" })).toEqual([36]);
  expect(await numbers({ involvement: "authored" })).toEqual([40]);
  expect(await numbers({ involvement: "reviewing" })).toEqual([38]);
  expect(await numbers({ search: "#40" })).toEqual([40]);
  expect(await numbers({ search: "#999" })).toEqual([]);
  expect(await numbers({ search: "label:none" })).toEqual([]);

  const ref = { host, repository, number: 41 };
  const item = await provider.detail(ref);
  expect(item).toMatchObject({
    review: "APPROVED",
    checks: "FAILURE",
    head: "search-tags",
    additions: 34,
    changedFiles: 2,
    runs: [
      {
        name: "unit tests",
        state: "FAILURE",
        url: "https://code.acme.com/team/orbit/actions/runs/2",
      },
      { name: "typecheck", state: "SUCCESS" },
    ],
  });
  expect(item.events).toMatchObject([
    { author: "kai", state: "APPROVED", body: "Good now." },
    { author: "kai", state: "CHANGES_REQUESTED" },
    { author: "maya", body: "Ready for another look." },
  ]);
  expect(item.threads).toMatchObject([on8]);
  expect((await provider.detail({ ...ref, number: 38 })).requested).toEqual(["sam"]);
  expect(await provider.files(ref, 1)).toMatchObject([
    { filename: "src/search.ts", additions: 2, deletions: 1 },
    { filename: "old/index.bin", additions: 0, deletions: 0 },
  ]);
  await expect(provider.detail({ ...ref, number: 999 })).rejects.toThrow("unavailable");

  expect((await provider.draft(branch("search-tags"))).existing).toMatchObject({ number: 41 });
  const input = { head: "abc", branch: "trim", base: "main", title: "Trim", body: "", draft: true };
  expect(await provider.create(branch("trim"), input)).toMatchObject({ number: 42, draft: true });
  expect((await provider.list(defaults, null)).rows[0]).toMatchObject({ title: "Trim", draft: true });
  await expect(provider.create(branch("trim"), input)).rejects.toThrow("already exists");
});

test("lists, reads and opens Bitbucket pull requests", async () => {
  const host = "bitbucket.org";
  const repository = "team/orbit";
  const { root, store, sent } = await connected(
    "git@bitbucket.org:team/orbit.git",
    { service: "bitbucket", email: "sam@acme.com", token: "b-1" },
    {
      "https://api.bitbucket.org": {
        authorization: basic("sam@acme.com", "b-1"),
        answer: fakeBitbucket(repository),
      },
    },
  );
  const provider = (await store.pulls(root))!;
  const first = await provider.list(defaults, null);
  expect(first).toMatchObject({ service: "Bitbucket", host, repository, total: 3, next: null });
  expect(first.rows).toMatchObject([
    { number: 41, review: "APPROVED", url: "https://bitbucket.org/team/orbit/pull-requests/41" },
    { number: 40, review: null, draft: true },
    { number: 38, review: "CHANGES_REQUESTED" },
  ]);
  const numbers = async (filters: object) =>
    (await provider.list({ ...defaults, ...filters }, null)).rows.map((row) => row.number);
  expect(await numbers({ state: "merged" })).toEqual([35]);
  expect(await numbers({ state: "closed" })).toEqual([36]);
  expect(await numbers({ involvement: "authored" })).toEqual([40]);
  expect(await numbers({ involvement: "reviewing" })).toEqual([38]);
  expect(await numbers({ search: "#40" })).toEqual([40]);
  // A quote in the search stays part of the words.
  expect(await numbers({ search: '"activity"' })).toEqual([38]);
  await expect(numbers({ search: "label:bug" })).rejects.toThrow("no labels");

  const ref = { host, repository, number: 41 };
  const item = await provider.detail(ref);
  expect(item).toMatchObject({
    checks: "FAILURE",
    conflicts: false,
    additions: 34,
    deletions: 9,
    changedFiles: 2,
    requested: [],
    partial: false,
    runs: [
      { name: "typecheck", state: "SUCCESS", url: "https://ci.acme.com/1" },
      { name: "2", state: "FAILURE", url: undefined },
    ],
  });
  expect(item.events).toMatchObject([{ author: "kai", state: "APPROVED" }]);
  const comments = [{ author: "kai" }, { author: "maya", body: "Covered now." }];
  expect(item.threads).toMatchObject([{ ...on8, comments }]);
  expect(item.threads[0].comments).toHaveLength(2);
  expect(await provider.files(ref, 1)).toMatchObject([{ filename: "src/search.ts", additions: 2 }]);
  await expect(provider.detail({ ...ref, number: 999 })).rejects.toThrow("unavailable");

  expect((await provider.draft(branch("search-tags"))).existing).toMatchObject({ number: 41 });
  const input = { head: "abc", branch: "trim", base: "main", title: "Trim", body: "", draft: true };
  expect(await provider.create(branch("trim"), input)).toMatchObject({ number: 42, draft: true });
  expect((await provider.list(defaults, null)).rows[0]).toMatchObject({ title: "Trim", draft: true });
  expect(new Set(sent.map(({ origin }) => origin))).toEqual(new Set(["https://api.bitbucket.org"]));
});

test("lists, reads and opens Azure DevOps pull requests", async () => {
  const host = "dev.azure.com/acme";
  const repository = "Web Shop/orbit";
  const { root, store, sent } = await connected(
    "git@ssh.dev.azure.com:v3/acme/Web%20Shop/orbit",
    { service: "azure", address: "acme", token: "a-1" },
    {
      "https://dev.azure.com": {
        authorization: basic("", "a-1"),
        answer: fakeAzure("Web Shop", "orbit"),
      },
    },
  );
  const provider = (await store.pulls(root))!;
  const first = await provider.list(defaults, null);
  expect(first).toMatchObject({ service: "Azure DevOps", host, repository, total: 3, next: null });
  expect(first.rows).toMatchObject([
    {
      number: 41,
      review: "APPROVED",
      labels: [{ name: "search" }],
      url: "https://dev.azure.com/acme/Web%20Shop/_git/orbit/pullrequest/41",
    },
    { number: 40, review: null, draft: true },
    { number: 38, review: "CHANGES_REQUESTED", conflicts: true },
  ]);
  const numbers = async (filters: object) =>
    (await provider.list({ ...defaults, ...filters }, null)).rows.map((row) => row.number);
  expect(await numbers({ state: "merged" })).toEqual([35]);
  expect(await numbers({ state: "closed" })).toEqual([36]);
  expect(await numbers({ involvement: "authored" })).toEqual([40]);
  expect(await numbers({ involvement: "reviewing" })).toEqual([38]);
  expect(await numbers({ search: "#40" })).toEqual([40]);
  expect(await numbers({ search: "label:search FEED" })).toEqual([38]);
  await expect(numbers({ sort: "oldest" })).rejects.toThrow("order");

  const ref = { host, repository, number: 41 };
  const item = await provider.detail(ref);
  expect(item).toMatchObject({
    base: "main",
    head: "search-tags",
    checks: "FAILURE",
    changedFiles: 3,
    labels: [{ name: "search" }],
    partialChecks: false,
    // A rule about reviewers is no check.
    runs: [
      { name: "ci/typecheck", state: "SUCCESS", url: "https://ci.acme.com/1" },
      {
        name: "unit tests",
        state: "FAILURE",
        url: "https://dev.azure.com/acme/Web%20Shop/_build/results?buildId=7",
      },
    ],
  });
  expect(item.events).toMatchObject([{ author: "Kai", state: "APPROVED" }]);
  expect(item.threads).toMatchObject([{ ...on8, line: 3, comments: [{ author: "Kai" }] }]);
  const files = await provider.files(ref, 1);
  expect(files).toMatchObject([
    { filename: "src/search.ts", additions: 2, deletions: 1 },
    { filename: "docs/tags.md", additions: 1, deletions: 0, patch: "@@ -0,0 +1,1 @@\n+# Tags" },
    { filename: "old/index.bin", additions: 0, deletions: 0 },
  ]);
  expect(files[0].patch).toStartWith(
    "@@ -1,4 +1,5 @@\n export function search(query: string) {\n-  const term = query.toLowerCase();",
  );
  await expect(provider.detail({ ...ref, number: 999 })).rejects.toThrow("unavailable");

  expect((await provider.draft(branch("search-tags"))).existing).toMatchObject({ number: 41 });
  const input = { head: "abc", branch: "trim", base: "main", title: "Trim", body: "", draft: true };
  expect(await provider.create(branch("trim"), input)).toMatchObject({ number: 42, draft: true });
  expect((await provider.list(defaults, null)).rows[0]).toMatchObject({ title: "Trim", draft: true });
  await expect(provider.create(branch("trim"), input)).rejects.toThrow("already exists");
  // Everything stays within the organization that the token is for.
  expect(sent.every(({ path }) => path.startsWith("/acme/"))).toBe(true);
});

test("lists, reads and opens TanStack Source pull requests", async () => {
  const host = "source.tanstack.com";
  const repository = "team/orbit";
  const { root, store } = await connected(
    "https://source.tanstack.com/@team/orbit.git",
    { service: "tanstack", token: "t-1" },
    { ["https://" + host]: { authorization: "Bearer t-1", answer: fakeTanstack(repository) } },
  );
  const provider = (await store.pulls(root))!;
  const first = await provider.list(defaults, null);
  expect(first).toMatchObject({ service: "TanStack Source", host, repository, next: "40" });
  expect(first.rows).toMatchObject([
    {
      number: 41,
      labels: [{ name: "bug", color: "d9534f" }],
      url: `https://${host}/@${repository}/pull/41`,
    },
    { number: 40, draft: true },
  ]);
  // What is held for moderation stays out.
  expect(await provider.list(defaults, "40")).toMatchObject({ rows: [{ number: 38, conflicts: true }] });
  const numbers = async (filters: object) =>
    (await provider.list({ ...defaults, ...filters }, null)).rows.map((row) => row.number);
  expect(await numbers({ state: "merged" })).toEqual([35]);
  expect(await numbers({ state: "closed" })).toEqual([36]);
  expect(await numbers({ involvement: "authored" })).toEqual([40]);
  expect(await numbers({ involvement: "reviewing" })).toEqual([38]);
  expect(await numbers({ search: "#40" })).toEqual([40]);
  // The service takes one label, so the second is checked here.
  expect(await numbers({ search: "label:bug label:docs" })).toEqual([38]);
  await expect(numbers({ sort: "oldest" })).rejects.toThrow("newest");

  const ref = { host, repository, number: 41 };
  const item = await provider.detail(ref);
  expect(item).toMatchObject({
    review: "APPROVED",
    checks: "FAILURE",
    additions: 2,
    deletions: 1,
    partial: false,
    runs: [
      { name: "typecheck", state: "SUCCESS" },
      { name: "unit tests", state: "FAILURE" },
    ],
  });
  expect(item.events).toMatchObject([
    { author: "kai", state: "APPROVED", body: "Good now." },
    { author: "kai", state: "CHANGES_REQUESTED" },
    { author: "maya", body: "Ready for another look." },
  ]);
  expect(item.threads).toMatchObject([on8]);
  expect(await provider.files(ref, 1)).toMatchObject([
    { filename: "src/search.ts", additions: 2, deletions: 1 },
    { filename: "old/index.bin" },
  ]);
  await expect(provider.detail({ ...ref, number: 999 })).rejects.toThrow("unavailable");

  expect((await provider.draft(branch("filters"))).existing).toMatchObject({ number: 40 });
  const input = { head: "abc", branch: "trim", base: "main", title: "Trim", body: "", draft: true };
  expect(await provider.create(branch("trim"), input)).toMatchObject({ number: 42 });
  expect((await provider.list(defaults, null)).rows[0]).toMatchObject({ title: "Trim", draft: true });
});

test("lists, reads and opens GitCafe pull requests", async () => {
  const host = "git.cafe";
  const repository = "team/orbit";
  const { root, store } = await connected(
    "git@git.cafe:team/orbit.git",
    { service: "gitcafe", token: "c-1" },
    { "https://git.cafe": { authorization: "Bearer c-1", answer: fakeGitcafe(repository) } },
  );
  const provider = (await store.pulls(root))!;
  const first = await provider.list(defaults, null);
  expect(first).toMatchObject({ service: "GitCafe", host, repository, next: "2" });
  expect(first.rows).toMatchObject([
    { number: 41, review: "APPROVED", url: "https://git.cafe/team/orbit/pulls/41" },
    { number: 40, author: "sam", draft: true },
  ]);
  expect(await provider.list(defaults, "2")).toMatchObject({
    rows: [{ number: 38, author: "kai-gh", review: "REVIEW_REQUIRED", conflicts: true }],
    next: null,
  });
  const numbers = async (filters: object) =>
    (await provider.list({ ...defaults, ...filters }, null)).rows.map((row) => row.number);
  expect(await numbers({ state: "merged" })).toEqual([35]);
  expect(await numbers({ involvement: "authored" })).toEqual([40]);
  expect(await numbers({ involvement: "reviewing" })).toEqual([38]);
  expect(await numbers({ sort: "oldest" })).toEqual([38, 40]);
  expect(await numbers({ search: "#40" })).toEqual([40]);
  expect(await numbers({ search: "#999" })).toEqual([]);
  // Several labels mean "any of" there, so the first page has no match at all.
  expect(await numbers({ search: "label:bug label:docs" })).toEqual([38]);
  expect(await numbers({ search: "label:none" })).toEqual([]);
  await expect(numbers({ sort: "comments" })).rejects.toThrow("comments");

  const ref = { host, repository, number: 41 };
  const item = await provider.detail(ref);
  expect(item).toMatchObject({
    review: "APPROVED",
    checks: "FAILURE",
    changedFiles: 2,
    assignees: ["maya"],
    runs: [
      { name: "typecheck", state: "SUCCESS", url: "https://git.cafe/runs/1" },
      { name: "unit tests", state: "FAILURE" },
      { name: "preview", state: "SKIPPED" },
    ],
  });
  expect(item.events).toMatchObject([
    { author: "kai", state: "APPROVED", body: "Good now." },
    { author: "kai", state: "CHANGES_REQUESTED" },
    { author: "maya", body: "Ready for another look." },
  ]);
  expect(item.threads).toMatchObject([{ ...on8, comments: [{ author: "kai-gh" }] }]);
  const [file, binary] = await provider.files(ref, 1);
  expect(file).toMatchObject({ filename: "src/search.ts", additions: 2, deletions: 1 });
  expect(file.patch).toBe(
    [
      "@@ -7,2 +7,3 @@",
      "-  const term = query.toLowerCase();",
      "+  const term = query.trim().toLowerCase();",
      "+  if (!term) return projects.slice(0, limit);",
      " }",
      "\\ No newline at end of file",
    ].join("\n"),
  );
  expect(binary).toEqual({ filename: "old/index.bin", additions: 0, deletions: 0, patch: undefined });
  await expect(provider.detail({ ...ref, number: 999 })).rejects.toThrow("unavailable");

  expect((await provider.draft(branch("search-tags"))).existing).toMatchObject({ number: 41 });
  const input = { head: "abc", branch: "trim", base: "main", title: "Trim", body: "", draft: true };
  expect(await provider.create(branch("trim"), input)).toMatchObject({ number: 42 });
  expect((await provider.list(defaults, null)).rows[0]).toMatchObject({ title: "Trim", draft: true });
});

const cursorOrigin = async (remote: string, email?: string | null) => {
  const { cli, calls } = fakeOrigin("team/orbit", email);
  return { ...(await checkout(remote, { origin: cli })), calls };
};

test("lists, reads and opens Cursor Origin pull requests through its CLI", async () => {
  const host = "origin.cursor.com";
  const repository = "team/orbit";
  const { root, store, sent, calls } = await cursorOrigin("https://origin.cursor.com/team/orbit.git");
  const provider = (await store.pulls(root))!;
  const first = await provider.list(defaults, null);
  expect(first).toMatchObject({ service: "Cursor Origin", host, repository, next: "2" });
  expect(first.rows).toMatchObject([
    { number: 41, additions: 34, url: "https://cursor.com/codebase/team/orbit/pull/41" },
    { number: 40, author: "sam", draft: true },
  ]);
  expect(await provider.list(defaults, "2")).toMatchObject({
    rows: [{ number: 38, author: "Tidy", conflicts: true }],
    next: null,
  });
  const numbers = async (filters: object) =>
    (await provider.list({ ...defaults, ...filters }, null)).rows.map((row) => row.number);
  expect(await numbers({ state: "merged" })).toEqual([35, 34]);
  // The first page of "closed" has only merged ones.
  expect(await numbers({ state: "closed" })).toEqual([33]);
  expect(await numbers({ sort: "oldest" })).toEqual([38, 40]);
  expect(await numbers({ involvement: "authored" })).toEqual([40]);
  expect(await numbers({ involvement: "reviewing" })).toEqual([38]);
  expect(await numbers({ search: "#40" })).toEqual([40]);
  expect(await numbers({ search: "#999" })).toEqual([]);
  expect(await numbers({ search: "label:bug label:docs" })).toEqual([38]);
  expect(await numbers({ search: 'activity label:"docs"' })).toEqual([38]);
  // What was typed never becomes a filter for another repository.
  await numbers({ search: "repo:other/secret" });
  expect(new URL(calls.at(-1)!.at(-1)!, "https://x").searchParams.get("q")).toBe(
    "repo other/secret is:open",
  );

  const ref = { host, repository, number: 41 };
  const item = await provider.detail(ref);
  expect(item).toMatchObject({
    viewer: "sam@acme.com",
    review: "REVIEW_REQUIRED",
    requested: ["A team"],
    checks: "FAILURE",
    changedFiles: 2,
    runs: [
      { name: "typecheck", state: "SUCCESS" },
      { name: "unit tests", state: "FAILURE", url: "https://ci.acme.com/2" },
    ],
  });
  expect(item.events).toMatchObject([
    { author: "kai", state: "APPROVED", body: "Good now." },
    { author: "kai", state: "DISMISSED" },
    { author: "maya", body: "Ready for another look." },
  ]);
  expect(item.threads).toMatchObject([on8]);
  expect(await provider.files(ref, 1)).toMatchObject([
    { filename: "src/search.ts", additions: 2, deletions: 1 },
  ]);
  expect(await provider.files(ref, 2)).toMatchObject([{ filename: "old/index.bin" }]);
  expect(await provider.files(ref, 3)).toEqual([]);
  await expect(provider.detail({ ...ref, number: 999 })).rejects.toThrow("unavailable");

  expect((await provider.draft(branch("search-tags"))).existing).toMatchObject({ number: 41 });
  const input = { head: "abc", branch: "trim", base: "main", title: "Trim", body: "", draft: true };
  expect(await provider.create(branch("trim"), input)).toMatchObject({ number: 42 });
  expect((await provider.list(defaults, null)).rows[0]).toMatchObject({ title: "Trim", draft: true });
  expect(sent).toEqual([]);
});

test("runs the CLI of Cursor Origin for its own address only", async () => {
  for (const remote of [
    "https://origin.cursor.com.evil.example/team/orbit.git",
    "https://origin.cursor.com@evil.example/team/orbit.git",
    "https://cursor.com/team/orbit.git",
  ]) {
    const { root, store, calls } = await cursorOrigin(remote);
    await expect(store.pulls(root)).rejects.toThrow("not a service W Code Bun knows");
    expect(calls).toEqual([]);
  }
  const remote = "https://origin.cursor.com/team/orbit.git";
  const { root, store } = await cursorOrigin(remote, null);
  await expect(store.pulls(root)).rejects.toThrow("not signed in");
  await expect(store.issues(root)).rejects.toThrow("no issues");
  const missing = await checkout(remote, { origin: async () => undefined });
  await expect(missing.store.pulls(missing.root)).rejects.toThrow("Install the Origin CLI");
});
