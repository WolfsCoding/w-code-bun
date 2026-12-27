const assert = require("node:assert/strict");
const test = require("node:test");
const { planRelease } = require("./plan-release.cjs");

const nightly = "v1.0.1-nightly.20261226.12";
function fixture(channel, eventName = "workflow_dispatch", tags = ["v1.0.0", nightly]) {
  const sha = "a".repeat(40);
  const github = {
    rest: {
      repos: {
        compareCommitsWithBasehead: async () => ({ data: { status: "ahead" } }),
        getCommit: async ({ ref }) => {
          assert.equal(ref, nightly);
          return { data: { sha: "b".repeat(40) } };
        },
      },
    },
    paginate: async (_, __, map) => map({ data: tags.map((tag_name) => ({ tag_name, draft: false })) }),
    graphql: async () => ({
      repository: {
        releases: {
          nodes: tags.map((tagName) => ({
            tagName,
            isDraft: false,
            publishedAt: "2026-01-01T00:00:00Z",
          })),
          pageInfo: { hasNextPage: false },
        },
      },
    }),
  };
  return {
    github,
    context: {
      eventName,
      ref: "refs/heads/main",
      sha,
      runNumber: 13,
      repo: {},
      payload: { repository: { default_branch: "main" } },
    },
    env: { DISPATCH_CHANNEL: channel },
    core: { info() {} },
    date: new Date("2026-12-27T18:00:00Z"),
  };
}

test("manual Stable promotes exactly the last published Nightly revision", async () => {
  const plan = await planRelease(fixture("stable"));
  assert.equal(plan.tag, "v1.0.1");
  assert.equal(plan.ref, "b".repeat(40));
  assert.equal(plan.name, "W Code v1.0.1");
  assert.equal(plan.previous_tag, "v1.0.0");
});
test("manual Stable refuses promotion without a published Nightly", async () => {
  await assert.rejects(planRelease(fixture("stable", "workflow_dispatch", [])), /No published nightly/);
});
test("nightly uses the latest Stable patch and retains its own history", async () => {
  const plan = await planRelease(fixture("nightly"));
  assert.equal(plan.tag, "v1.0.1-nightly.20261227.13");
  assert.equal(plan.previous_tag, nightly);
  assert.equal(plan.ref, "a".repeat(40));
});
test("a scheduled tick inside the release gap does no work", async () => {
  const args = fixture("", "schedule");
  args.github.graphql = async () => ({
    repository: {
      releases: {
        nodes: [{ tagName: nightly, publishedAt: new Date().toISOString() }],
        pageInfo: { hasNextPage: false },
      },
    },
  });
  assert.equal(await planRelease(args), undefined);
});
test("stable tag pushes use their own commit and reject an older version", async () => {
  const args = fixture("", "push");
  args.context.ref = "refs/tags/v1.3.0";
  assert.equal((await planRelease(args)).ref, args.context.sha);
  args.context.ref = "refs/tags/v0.9.0";
  await assert.rejects(planRelease(args), /newer Stable/);
});
test("fresh repository permits an isolated preview from the package version", async () => {
  const plan = await planRelease(fixture("preview", "workflow_dispatch", []));
  assert.match(plan.tag, /^v\d+\.\d+\.\d+-preview\.20261227\.13$/);
  assert.equal(plan.is_prerelease, true);
  assert.equal(plan.make_latest, false);
});
