import { test, expect } from "bun:test";
import type { GitHub } from "@w-code/github";
import {
  createPull,
  pull,
  pullCommits,
  pullDraft,
  pullFiles,
  pullLinks,
  pulls,
  viewedFiles,
} from "./github";
import { defaults, rowStatus, linkOf, samePull, pullReference } from "./model";

const repository = "example/orbit";
const ref = { repository, number: 17 };
const sample = {
  ...ref,
  repository: { nameWithOwner: "Example/Orbit" },
  title: "Add search",
  state: "OPEN",
  isDraft: true,
  author: null,
  labels: { nodes: [] },
  updatedAt: "2026-04-04",
  additions: 15,
  deletions: 6,
  mergeable: "CONFLICTING",
  reviewDecision: "CHANGES_REQUESTED",
  commits: {
    nodes: [
      {
        commit: {
          statusCheckRollup: {
            state: "FAILURE",
            contexts: {
              totalCount: 120,
              nodes: [
                {
                  name: "Lint",
                  status: "COMPLETED",
                  conclusion: "FAILURE",
                  detailsUrl: "https://github.com/example/orbit/actions",
                },
                { context: "Preview", state: "PENDING", targetUrl: "javascript:bad()" },
              ],
            },
          },
        },
      },
    ],
  },
  headRefName: "search",
  baseRefName: "main",
  changedFiles: 1,
  body: "Description",
  reviews: {
    nodes: [
      { id: "R1", author: { login: "Lee" }, createdAt: "2026-04-02", state: "APPROVED", body: "LGTM" },
      { id: "R2", author: { login: "kim" }, createdAt: "2026-04-04", state: "PENDING", body: "Draft" },
    ],
    totalCount: 2,
  },
  locked: false,
  viewerDidAuthor: false,
  reviewThreads: {
    nodes: [
      {
        id: "T1",
        path: "src/search.ts",
        line: 12,
        diffSide: "LEFT",
        startLine: 10,
        startDiffSide: "LEFT",
        isResolved: true,
        isOutdated: false,
        viewerCanReply: true,
        viewerCanResolve: false,
        viewerCanUnresolve: true,
        comments: {
          totalCount: 1,
          nodes: [{ id: "C1", author: { login: "Ali" }, createdAt: "2026-04-01", body: "Trim input" }],
        },
      },
    ],
    totalCount: 1,
  },
  comments: {
    nodes: [{ id: "C2", author: null, createdAt: "2026-04-03", body: "Thanks" }],
    totalCount: 70,
  },
  assignees: { nodes: [] },
  reviewRequests: { nodes: [{ requestedReviewer: { combinedSlug: "example/Team" } }] },
  mergeStateStatus: "DIRTY",
  isInMergeQueue: false,
  isMergeQueueEnabled: false,
  autoMergeRequest: null,
  viewerCanUpdate: true,
  viewerCanClose: true,
  viewerCanReopen: false,
  viewerCanEnableAutoMerge: false,
  viewerCanDisableAutoMerge: false,
  baseRef: null,
};
function fixture(data: unknown) {
  const calls: unknown[][] = [];
  const client: GitHub = {
    repository,
    async query<T>(document: string, variables: Record<string, string | number | null>) {
      expect(document).toStartWith("query Workspace");
      expect(document).not.toContain("mutation");
      calls.push([document, variables]);
      return data as T;
    },
    async get<T>(path: string, query?: Record<string, string>) {
      calls.push([path, query]);
      return data as T;
    },
    write: async () => {
      throw Error("unexpected write");
    },
    mutate: async () => {
      throw Error("unexpected write");
    },
  };
  return { calls, client };
}
const found = (item: object = {}, rules: object = {}) => ({
  viewer: { login: "kim" },
  repository: {
    mergeCommitAllowed: true,
    squashMergeAllowed: true,
    rebaseMergeAllowed: true,
    viewerDefaultMergeMethod: "MERGE",
    viewerPermission: "WRITE",
    ...rules,
    pullRequest: { ...sample, ...item },
  },
});
test("scoped search uses cursor, involvement and closed excludes merged", async () => {
  const { client, calls } = fixture({
    search: {
      nodes: [sample, null, {}, { ...sample, repository: { nameWithOwner: "elsewhere/demo" } }],
      issueCount: 42,
      pageInfo: { endCursor: "more", hasNextPage: true },
    },
  });
  const result = await pulls(
    client,
    { search: "#17", state: "closed", involvement: "reviewing", sort: "comments" },
    "start",
  );
  expect(calls[0][1]).toEqual({
    q: "repo:example/orbit is:pr is:closed is:unmerged review-requested:@me sort:comments-desc 17",
    after: "start",
  });
  expect(result.next).toBe("more");
  expect(result.rows).toHaveLength(1);
  const row = result.rows[0];
  expect(row.author).toBe("Deleted user");
  expect(rowStatus(row)).toBe("FAILURE");
  expect(rowStatus({ ...row, checks: "SUCCESS" })).toBe("CONFLICTING");
  expect(rowStatus({ ...row, state: "merged" })).toBeNull();
  expect(samePull(linkOf(row), ref)).toBeTrue();
  expect(linkOf(row)).not.toHaveProperty("checks");
});
const searched = (...nodes: object[]) => ({
  search: { nodes, issueCount: nodes.length, pageInfo: { endCursor: null, hasNextPage: false } },
});
const layered = {
  ...sample,
  commits: undefined,
  statusCheckRollup: { state: "SUCCESS" },
  stack: { size: 3 },
  stackEntry: { position: 2 },
};
test("a list takes one request, with the checks and the place in a stack", async () => {
  const { client, calls } = fixture(
    searched(layered, { ...layered, number: 18, stack: null, stackEntry: null }),
  );
  const { rows } = await pulls(client, defaults, null);
  expect(calls).toHaveLength(1);
  expect(rows[0]).toMatchObject({ checks: "SUCCESS", layer: { position: 2, size: 3 } });
  expect(rows[1]).not.toHaveProperty("layer");
});
test("a list goes without stacks where GitHub refuses them, and never asks an Enterprise server", async () => {
  const { client, calls } = fixture(searched(sample));
  const { query } = client;
  client.query = async (document, variables) => {
    if (!document.includes("stackEntry")) return query(document, variables);
    calls.push(["refused"]);
    throw Error("GitHub request failed. Check your connection and try again.");
  };
  expect((await pulls(client, defaults, null)).rows[0].checks).toBe("FAILURE");
  expect(calls).toHaveLength(2);
  calls.length = 0;
  await pulls({ ...client, host: "github.acme.com" }, defaults, null);
  expect(calls).toHaveLength(1);
  client.query = async () => {
    calls.push(["limited"]);
    throw Error("GitHub rate limit reached. Try again later.");
  };
  await expect(pulls(client, defaults, null)).rejects.toThrow("rate limit");
  expect(calls).toHaveLength(2);
});
test("a page asks for everything at once and shows the checks of the commit it names", async () => {
  const { client } = fixture(undefined);
  const asked: string[] = [];
  const all = Promise.withResolvers<void>();
  const answer = async (name: string, data: unknown) => {
    if (asked.push(name) === 3) all.resolve();
    // None is answered before all of them were asked.
    await all.promise;
    return data;
  };
  const now = {
    ...sample,
    headRefOid: "new",
    viewerCanUpdateBranch: true,
    baseRef: { compare: { behindBy: 4 } },
  };
  client.get = async <T>(path: string) => (await answer(path, [])) as T;
  client.query = async <T>(document: string) => {
    const name = /query (\w+)/.exec(document)![1];
    const data = found(
      name === "WorkspacePullStanding" ? now : { mergeable: "MERGEABLE", headRefOid: "old" },
    );
    return (await answer(name, data)) as T;
  };
  const item = await pull(client, ref);
  expect(asked.toSorted()).toEqual(["WorkspacePull", "WorkspacePullStanding", "stacks"]);
  expect(item).toMatchObject({ sha: "new", behind: 4, checks: "FAILURE" });
});
test("a page opens where GitHub cannot compare the branches, or has no branch rules to tell", async () => {
  const { client, calls } = fixture(found());
  const { query } = client;
  client.query = async (document, variables) => {
    if (document.includes("compare(")) throw Error("GitHub could not find this resource.");
    return query(document, variables);
  };
  expect(await pull(client, ref)).not.toHaveProperty("behind");
  calls.length = 0;
  const host = "github.acme.com";
  await pull({ ...client, host }, { ...ref, host });
  expect(calls.map(([document]) => document).join()).not.toMatch(/\brules\b|refUpdateRule/);
});
test("a page opens for a token that may not read the single checks", async () => {
  const [commit] = sample.commits.nodes;
  const { client } = fixture(
    found({ commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] } }),
  );
  expect(commit.commit.statusCheckRollup.contexts.nodes).toHaveLength(2);
  const { query } = client;
  client.query = async (document, variables) => {
    if (document.includes("contexts(")) throw Error("GitHub denied access. Check your account.");
    return query(document, variables);
  };
  expect(await pull(client, ref)).toMatchObject({
    checks: "FAILURE",
    partialChecks: false,
    runs: [
      {
        name: "All checks",
        state: "FAILURE",
        url: "https://github.com/example/orbit/pull/17/checks",
      },
    ],
  });
});
test("links are read together, and an unknown number does not hold up the others", async () => {
  const node = (number: number, state = "OPEN") => ({
    ...{ number, title: "Part " + number, state, isDraft: true, headRefName: "part-" + number },
  });
  const { client } = fixture(undefined);
  const asked: number[][] = [];
  client.query = async <T>(document: string) => {
    const numbers = [...document.matchAll(/number: (\d+)/g)].map((match) => Number(match[1]));
    asked.push(numbers);
    if (numbers.includes(9)) throw Error("GitHub could not find this resource.");
    return {
      repository: Object.fromEntries(
        numbers.map((number) => ["p" + number, node(number, number === 2 ? "MERGED" : "OPEN")]),
      ),
    } as T;
  };
  const refs = (...numbers: number[]) => numbers.map((number) => ({ repository, number }));
  const links = await pullLinks(client, [...refs(1, 2, 2), { repository: "else/where", number: 3 }]);
  expect(asked).toEqual([[1, 2]]);
  expect(links.map(({ state, draft }) => [state, draft])).toEqual([
    ["open", true],
    ["merged", false],
  ]);
  expect(links[0]).toMatchObject({ head: "part-1", url: "https://github.com/example/orbit/pull/1" });
  expect((await pullLinks(client, refs(1, 9))).map(({ number }) => number)).toEqual([1]);
  asked.length = 0;
  expect(await pullLinks(client, [{ repository: "else/where", number: 3 }])).toEqual([]);
  expect(asked).toEqual([]);
});
test("rejects foreign repositories, invalid paths, pages and filters before any reads", async () => {
  const { client, calls } = fixture(null);
  await expect(pull(client, { ...ref, repository: "bad/repo" })).rejects.toThrow("different repository");
  await expect(pullFiles(client, { ...ref, number: NaN }, 1)).rejects.toThrow("number");
  await expect(pullFiles(client, ref, 101)).rejects.toThrow("page");
  await expect(pulls(client, { ...defaults, search: "repo:bad/repo" }, null)).rejects.toThrow(
    "current repository",
  );
  await expect(pulls(client, { ...defaults, search: "a".repeat(257) }, null)).rejects.toThrow("filters");
  expect(calls).toHaveLength(0);
});
test("reviews, latest head checks, safe links and truncation markers", async () => {
  const { client, calls } = fixture(found());
  const item = await pull(client, ref);
  expect(calls[0][1]).toEqual({ owner: "example", name: "orbit", number: 17 });
  expect(item.runs[0].state).toBe("FAILURE");
  expect(item.runs[1].url).toBeUndefined();
  expect(item.events.map((e) => e.author)).toEqual(["Deleted user", "Lee"]);
  expect(item.threads).toEqual([
    {
      id: "T1",
      path: "src/search.ts",
      side: "left",
      line: 12,
      start: { line: 10, side: "left" },
      resolved: true,
      outdated: false,
      canReply: true,
      canResolve: true,
      comments: [{ id: "C1", author: "Ali", date: "2026-04-01", body: "Trim input" }],
      partial: false,
    },
  ]);
  expect(item.can).toContain("comment");
  expect(item.verdicts).toEqual(["comment", "approve", "request changes"]);
  expect(item.requested).toEqual(["example/Team"]);
  expect(item.partial && item.partialChecks).toBeTrue();
  await expect(pull(fixture({ repository: { pullRequest: null } }).client, ref)).rejects.toThrow(
    "unavailable",
  );
});
test("offers a verdict only on someone else's open pull request, and no comments on a locked one", async () => {
  const read = async (item: object, rules?: object) =>
    await pull(fixture(found(item, rules)).client, ref);
  expect((await read({ viewerDidAuthor: true })).verdicts).toEqual(["comment"]);
  expect((await read({ state: "MERGED" })).verdicts).toEqual(["comment"]);
  const locked = await read({ locked: true }, { viewerPermission: "READ" });
  expect(locked.can).not.toContain("comment");
  expect(locked.can).not.toContain("review");
  expect((await read({ locked: true })).can).toContain("comment");
});
test("a pull request in a stack merges with those below it, and only when all of them can", async () => {
  const layer = (number: number, patch = {}) => ({
    number,
    state: "open",
    head: { ref: "part-" + number, sha: "abc" },
    ...patch,
  });
  const read = async (stacks: unknown, item = {}) => {
    const detail = found({ isDraft: false, ...item }, { defaultBranchRef: { name: "main" } });
    const { client } = fixture(detail);
    client.get = async <T>() => stacks as T;
    const { can, stack } = await pull(client, ref);
    const kinds = ["merge", "mergeStack", "rebaseStack", "stack"];
    return { can: can.filter((kind) => kinds.includes(kind)), stack };
  };
  const stack = (...pull_requests: object[]) => [{ number: 1, url: "", base: "main", pull_requests }];
  expect((await read(stack(layer(16), layer(17), layer(18)))).can).toEqual([
    "mergeStack",
    "rebaseStack",
  ]);
  expect((await read(stack(layer(16, { draft: true }), layer(17)))).can).toEqual(["rebaseStack"]);
  expect((await read(stack(layer(16, { state: "closed" }), layer(17)))).can).toEqual([]);
  expect((await read([], { baseRefName: "part-16" })).can).toEqual(["merge", "stack"]);
  expect((await read([], { baseRefName: "main" })).can).toEqual(["merge"]);
  // Without an answer the page says so, and the pull request can still be merged on its own.
  expect(await read("unreadable")).toEqual({ can: ["merge"], stack: null });
});
test("offers the merge methods the repository and its branch rules allow, and only what is possible", async () => {
  const open = { isDraft: false, mergeStateStatus: "CLEAN" };
  const moves = ["merge", "cancelAutoMerge", "autoMerge", "close", "reopen", "ready", "draft"];
  const read = async (item: object, rules?: object) => {
    const detail = await pull(fixture(found({ ...open, ...item }, rules)).client, ref);
    return { ...detail, can: detail.can.filter((kind) => moves.includes(kind)) };
  };
  const plain = await read({});
  expect(plain.merge).toEqual({
    methods: ["merge", "squash", "rebase"],
    preferred: "merge",
    queue: false,
  });
  expect(plain.can).toEqual(["merge", "close", "draft"]);
  const rules = (list: object[]) => ({
    baseRef: { refUpdateRule: null, rules: { nodes: [null, ...list] } },
  });
  const linear = rules([{ type: "REQUIRED_LINEAR_HISTORY", parameters: null }]);
  expect((await read(linear)).merge).toMatchObject({
    methods: ["squash", "rebase"],
    preferred: "squash",
  });
  const listed = rules([
    { type: "PULL_REQUEST", parameters: { allowedMergeMethods: ["MERGE", "REBASE"] } },
  ]);
  expect((await read(listed, { rebaseMergeAllowed: false })).merge.methods).toEqual(["merge"]);
  expect((await read({ mergeStateStatus: "BLOCKED" })).merge.blocked).toContain("checks are missing");

  const waiting = await read({
    autoMergeRequest: { mergeMethod: "SQUASH" },
    viewerCanDisableAutoMerge: true,
  });
  expect(waiting.merge.waiting).toBe("squash");
  expect(waiting.can).toEqual(["cancelAutoMerge", "close", "draft"]);
  expect((await read({}, { viewerPermission: "READ" })).can).not.toContain("merge");
  expect((await read({ isDraft: true })).can).toEqual(["close", "ready"]);
  expect((await read({ state: "CLOSED", viewerCanReopen: true })).can).toEqual(["reopen"]);
  expect((await read({ state: "MERGED" })).can).toEqual([]);
});
test("reads the viewed files of every page", async () => {
  const { client } = fixture(undefined);
  const seen: unknown[] = [];
  client.query = async <T>(_: string, { after }: Record<string, unknown>) => {
    seen.push(after);
    const nodes = after
      ? [{ path: "c.ts", viewerViewedState: "VIEWED" }]
      : [
          { path: "a.ts", viewerViewedState: "UNVIEWED" },
          { path: "b.ts", viewerViewedState: "DISMISSED" },
        ];
    const pageInfo = { endCursor: after ? null : "next", hasNextPage: !after };
    return { repository: { pullRequest: { files: { nodes, pageInfo } } } } as T;
  };
  expect(await viewedFiles(client, ref)).toEqual({ "b.ts": "changed", "c.ts": "viewed" });
  expect(seen).toEqual([null, "next"]);
});
test("direct navigation accepts a GitHub PR URL or current repository number", () => {
  expect(pullReference("https://github.com/example/orbit/pull/17#discussion")).toEqual(ref);
  expect(pullReference("https://github.com/example/orbit/pull/17/files#diff-abcd")).toEqual(ref);
  expect(pullReference("https://github.com/example/orbit/pull/17/commits/abc123")).toEqual(ref);
  expect(pullReference("#17", { repository })).toEqual(ref);
  expect(pullReference("https://elsewhere/example/orbit/pull/17")).toBeNull();
  expect(pullReference("17")).toBeNull();
});
test("changed files use the repository-relative GET, never a path supplied by a PR", async () => {
  const { client, calls } = fixture([
    { filename: "src/a.ts", additions: 3, deletions: 0, patch: "+ hi", extra: "ignored" },
  ]);
  expect((await pullFiles(client, ref, 2))[0]).not.toHaveProperty("extra");
  expect(calls[0]).toEqual(["pulls/17/files", { page: "2", per_page: "30" }]);
});
test("lists the commits by the first line of their message and reads the files of one", async () => {
  const sha = "a".repeat(40);
  const listed = fixture([{ sha, commit: { message: "Add search\n\nMore words", author: {} } }]);
  expect(await pullCommits(listed.client, ref)).toEqual([{ sha, title: "Add search" }]);
  expect(listed.calls).toEqual([["pulls/17/commits", { page: "1", per_page: "100" }]]);
  const { client, calls } = fixture({ files: [{ filename: "a.ts", additions: 1, deletions: 0 }] });
  expect((await pullFiles(client, ref, 1, sha))[0].filename).toBe("a.ts");
  expect(calls).toEqual([["commits/" + sha, { page: "1", per_page: "30" }]]);
  await expect(pullFiles(client, ref, 1, "../pulls")).rejects.toThrow("Invalid commit");
  expect(calls).toHaveLength(1);
});

function publishing(existing: unknown[] = []) {
  const calls: unknown[] = [];
  const client: GitHub = {
    repository,
    query: async () => {
      throw Error("unexpected query");
    },
    async get<T>(path: string, query?: Record<string, string>) {
      if (!path) return { default_branch: "main" } as T;
      calls.push([path, query]);
      return existing as T;
    },
    async write<T>(method: string, path: (string | number)[], data: object) {
      expect([method, ...path]).toEqual(["POST", "pulls"]);
      calls.push(data);
      return { number: 18, ...data } as T;
    },
    mutate: async () => {
      throw Error("unexpected mutation");
    },
  };
  const work = {
    commits: [
      { subject: "Trim the query", body: "Spaces no longer count." },
      { subject: "Match tags", body: "" },
    ],
    remoteBranches: async () => ["develop", "main"],
    comparison: async () => ({
      branch: "search",
      head: "abc",
      commits: work.commits,
      files: 2,
      additions: 9,
      deletions: 1,
    }),
    push: async (...args: unknown[]) => void calls.push(["push", ...args]),
  };
  return { calls, client, work };
}
const request = {
  head: "abc",
  branch: "search",
  base: "main",
  title: " Search ",
  body: "",
  draft: true,
};
test("a pull request draft is written from the commits against the default branch", async () => {
  const { client, work, calls } = publishing();
  expect(await pullDraft(client, work)).toMatchObject({
    base: "main",
    bases: ["develop", "main"],
    commits: 2,
    title: "Trim the query",
    body: "- Trim the query\n- Match tags",
    existing: undefined,
  });
  expect(calls).toEqual([["pulls", { head: "example:search", state: "open", per_page: "1" }]]);
  work.commits.pop();
  calls.length = 0;
  const onDevelop = await pullDraft(client, work, "develop");
  expect(onDevelop).toMatchObject({ body: "Spaces no longer count.", below: undefined });
  expect(calls).toContainEqual(["pulls", { head: "example:develop", state: "open", per_page: "1" }]);
  const taken = publishing([{ number: 9, title: "Search", draft: false }]);
  expect((await pullDraft(taken.client, taken.work)).existing).toMatchObject({
    number: 9,
    head: "search",
    url: "https://github.com/example/orbit/pull/9",
  });
});
test("a pull request is opened once its branch is pushed, and never without commits", async () => {
  const { client, work, calls } = publishing();
  expect(await createPull(client, work, request)).toEqual({
    ...ref,
    number: 18,
    title: "Search",
    url: "https://github.com/example/orbit/pull/18",
    state: "open",
    draft: true,
    head: "search",
  });
  expect(calls).toEqual([
    ["push", "abc", "search"],
    { title: "Search", body: "", head: "search", base: "main", draft: true },
  ]);
  calls.length = 0;
  for (const patch of [{ title: " " }, { branch: "main" }, { draft: "yes" as unknown as boolean }])
    await expect(createPull(client, work, { ...request, ...patch })).rejects.toThrow();
  work.commits.length = 0;
  await expect(createPull(client, work, request)).rejects.toThrow("Commit your changes first");
  expect(calls).toHaveLength(0);
});
