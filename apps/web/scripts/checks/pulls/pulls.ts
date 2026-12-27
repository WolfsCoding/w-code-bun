// Run after bun run build:web. The demo intercepts every forge call and never starts an agent.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { fixture } from "@w-code/testing/fixture";
import { choose, draftOf, threadActions, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import type { PullDetail, PullFilters, PullRow } from "@w-code/pulls/model";
import { repoPath } from "@w-code/testing/repo";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
const repository = "northstar/orbit";
const examples = [
  [
    "Make project search match names and tags",
    "maya",
    "enhancement",
    "82d6ae",
    "SUCCESS",
    "APPROVED",
    86,
    21,
  ],
  [
    "Keep keyboard focus on the active result",
    "kai",
    "accessibility",
    "bb96fa",
    "PENDING",
    "REVIEW_REQUIRED",
    44,
    10,
  ],
  ["Restore the activity feed after reconnecting", "jules", "bug", "f38d92", "FAILURE", null, 116, 43],
  ["Group projects by their most recent activity", "lin", "workspace", "71b2ff", null, null, 215, 32],
  [
    "Cache the tag index across searches",
    "kai",
    "performance",
    "e5ad60",
    "SUCCESS",
    "CHANGES_REQUESTED",
    53,
    9,
  ],
  ["Document workspace keyboard shortcuts", "nora", "documentation", "99c5ec", "SUCCESS", null, 38, 7],
  ["Preserve filters when switching projects", "maya", "workspace", "71b2ff", "SUCCESS", null, 121, 68],
  [
    "Add a compact layout for the project picker",
    "lin",
    "design",
    "bb96fa",
    "SUCCESS",
    "APPROVED",
    177,
    45,
  ],
  ["Avoid duplicate entries in recent projects", "jules", "bug", "f38d92", "PENDING", null, 17, 5],
  [
    "Support multiple selections in the tag editor",
    "kai",
    "enhancement",
    "82d6ae",
    "SUCCESS",
    null,
    83,
    24,
  ],
  ["Make long branch names easier to read", "nora", "design", "bb96fa", "SUCCESS", null, 18, 3],
] as const;
const rows: PullRow[] = examples.map(
  ([title, author, name, color, checks, review, additions, deletions], i) => ({
    title,
    author,
    number: 284 - i,
    repository,
    url: "https://github.com/" + repository + "/pull/" + (284 - i),
    state: "open",
    draft: i === 3,
    review,
    checks,
    conflicts: i === 6,
    updatedAt: ago([4, 18, 43, 76, 151, 280, 365, 605, 980, 1511, 2300][i]),
    labels: [{ name, color }],
    additions,
    deletions,
  }),
);
function detail(row: PullRow): PullDetail {
  return {
    ...row,
    service: "GitHub",
    viewer: "maya",
    can: ["merge", "close", "draft"],
    merge: { methods: ["merge", "squash"], preferred: "squash", queue: false },
    body: "Search now trims extra spaces and matches **project names and tags** without regard to case. Empty searches still return the ten most recent projects.\n\n### Verification\n- Added coverage for mixed case and empty input.\n- Verified that tag matches respect the result limit.",
    changedFiles: 2,
    head: "feat/project-search",
    base: "main",
    sha: "8c29a6c",
    assignees: [row.author],
    requested: [],
    partial: false,
    partialChecks: false,
    events: [
      {
        id: "review",
        author: "kai",
        state: "APPROVED",
        body: "The new tag tests cover the edge cases I was looking for.",
        date: ago(4),
      },
      {
        id: "comment",
        author: "maya",
        body: "Added a regression test for whitespace-only queries.",
        date: ago(36),
      },
    ],
    threads: [
      {
        id: "thread",
        path: "src/search.ts",
        line: 12,
        side: "right",
        resolved: true,
        outdated: false,
        canReply: false,
        canResolve: false,
        partial: false,
        comments: [
          {
            id: "remark",
            author: "kai",
            body: "Can we also cover empty input after trimming?",
            date: ago(57),
          },
        ],
      },
    ],
    verdicts: ["comment"],
    runs: ["TypeScript", "Unit tests", "Build workbench"].map((name) => ({ name, state: "SUCCESS" })),
  };
}

const project = await fixture();
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true }));
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    run: async () => {
      throw Error("Unexpected agent run");
    },
  });
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  page.setDefaultTimeout(4500);
  const errors: string[] = [];
  page.on("pageerror", (e) => {
    if (e.message !== "Canceled") errors.push(e.message);
  });
  const title = (name: string) => tip(page, name);
  const text = (name: string) => page.getByText(name, { exact: true });
  const click = (name: string) => title(name).click();
  const sidebar = page.locator(".sidebar-host");
  const pulls = page.locator(".pulls");
  const search = pulls.getByRole("searchbox", { name: "Search pull requests" });
  const detailTitle = pulls.locator(".pr-detail h2");
  const closePulls = () => sidebar.getByRole("button", { name: "Back", exact: true }).click();
  async function openLinkedPull(thread: string) {
    await sidebar.getByRole("button", { name: thread, exact: true }).click({ button: "right" });
    await sidebar.getByText("Open Pull Request #284", { exact: true }).click();
  }
  async function shot(name: string) {
    if (process.env.WCB_PULL_SHOTS) {
      await page.evaluate(() => document.fonts.ready);
      await page.mouse.move(2, 2);
      await page.screenshot({
        path: join(process.env.WCB_PULL_SHOTS, name + ".png"),
        animations: "disabled",
      });
    }
  }
  let failed = false;
  await page.route("**/api/pulls", async (route) => {
    const [, filters, after] = route.request().postDataJSON() as [string, PullFilters, string | null];
    if (after && !failed) {
      failed = true;
      return route.fulfill({ status: 400, body: "Failed to load more." });
    }
    if (filters.search === "auth")
      return route.fulfill({ status: 400, body: "Sign in to GitHub with gh auth login, then retry." });
    const result =
      filters.search === "none" || filters.state === "merged"
        ? []
        : after
          ? rows.slice(10)
          : rows.slice(0, 10);
    await route.fulfill({
      json: {
        service: "GitHub",
        repository,
        rows: result,
        total: result.length ? 11 : 0,
        next: result.length && !after ? "more" : null,
      },
    });
  });
  let detailFailure = false;
  await page.route("**/api/pull", async (route) => {
    const [, { number, repository: requestedRepo }] = route.request().postDataJSON();
    assert.equal(requestedRepo, repository);
    if (detailFailure)
      return route.fulfill({
        status: 400,
        body: "GitHub request failed. Check your connection and try again.",
      });
    if (number === 283) await Bun.sleep(350);
    await route.fulfill({ json: detail(rows.find((r) => r.number === number)!) });
  });
  await page.route("**/api/pullFiles", (route) =>
    route.fulfill({
      json: [
        {
          filename: "src/search.ts",
          additions: 21,
          deletions: 13,
          patch:
            "@@ -10,5 +10,6 @@ function matches(project, term) {\n-  return project.name.includes(term);\n+  return project.name.toLowerCase().includes(term)\n+    || project.tags.some(tag => tag.toLowerCase().includes(term));\n }",
        },
        {
          filename: "src/search.test.ts",
          additions: 65,
          deletions: 8,
          patch:
            "@@ -32,1 +32,3 @@\n+test('matches project tags', () => {\n+  expect(searchProjects(projects, {query: 'MAPS'})).toContain(atlas);\n+});",
        },
      ],
    }),
  );
  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  const first = pulls.locator(".pr-row").first();
  await page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { name: "Pull Requests", exact: true })
    .click();
  await first.waitFor();
  assert.equal(await pulls.locator(".pr-detail").count(), 0);
  await shot("list");
  await closePulls();
  await page.keyboard.press("Control+Shift+p");
  await text("Show Pull Requests").click();
  await first.waitFor();
  await text("Load More").click();
  await text("Retry").click();
  await page.locator(".pr-row").nth(10).waitFor();
  await page.locator(".pr-row").nth(1).click();
  await first.click();
  await page.locator(".pr-run").first().waitFor();
  await page.waitForTimeout(380);
  assert.equal(await detailTitle.innerText(), rows[0].title);
  await shot("detail");
  await text("Timeline").click();
  await page.locator(".pr-comment").first().waitFor();
  await shot("timeline");
  await text("Code").click();
  await page.getByRole("button", { name: "Expand all files" }).click();
  await page.locator('.pr-files .patch-line[data-sign="+"]').first().waitFor();
  await shot("code");
  await text("Summary").click();
  await click("Manage in Thread");
  await page.locator(".pr-choices button").first().click();
  await click("Manage in Thread");
  await page.locator(".pr-choices button[aria-pressed=true]").waitFor();
  await shot("threads");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 720, height: 760 });
  await sidebar.waitFor({ state: "hidden" });
  await shot("narrow");
  await click("Back to List");
  await page.setViewportSize({ width: 1550, height: 824 });
  await page.keyboard.press("Control+b");
  await sidebar.waitFor({ state: "visible" });
  await search.fill("#282");
  await search.press("Enter");
  await page.locator(".pr-run").first().waitFor();
  assert.equal(await detailTitle.innerText(), rows[2].title);
  await click("Back to List");
  await click("Clear search");
  await click("Filter pull requests");
  await choose(page.getByRole("combobox", { name: "State" }), "merged");
  await page.keyboard.press("Escape");
  await page.getByText("No pull requests match these filters.").waitFor();
  await shot("empty");
  await click("Saved views");
  await page.getByLabel("View name").fill("Recent merges");
  await text("Save View").click();
  await page.locator(".pr-status button").click();
  await first.waitFor();
  await search.fill("auth");
  await page.locator(".pulls").getByRole("alert").waitFor();
  await shot("auth");
  await page.reload();
  await openLinkedPull("Improve project search");
  assert.equal(await detailTitle.innerText(), rows[0].title);
  await closePulls();
  await threadActions(page);
  await page.getByText("#284: Make project search", { exact: false }).click();
  await page.locator(".pr-run").first().waitFor();
  await click("Saved views");
  await text("Recent merges").waitFor();
  await page.keyboard.press("Escape");
  await click("Manage in Thread");
  const linked = page.locator(".pr-choices button[aria-pressed=true]");
  await linked.click();
  await linked.waitFor({ state: "detached" });
  await click("Manage in Thread");
  await text("Review this PR").click();
  assert((await draftOf(page.getByLabel("Message agent"))).includes(rows[0].url));
  detailFailure = true;
  await openLinkedPull("#284 " + rows[0].title);
  await page.locator(".pr-detail").getByRole("alert").waitFor();
  await first.waitFor();
  await shot("error");
  detailFailure = false;
  await text("Retry").click();
  await page.locator(".pr-run").first().waitFor();
  assert.equal(await detailTitle.innerText(), rows[0].title);
  await page.keyboard.press("Escape");
  await page.locator(".pr-detail").waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await page.locator(".pulls").waitFor({ state: "detached" });
  assert((await draftOf(page.getByLabel("Message agent"))).includes(rows[0].url));
  assert.deepEqual(errors, []);
  console.log(
    "Verified sidebar and palette launch, linked PR and number targeting, pagination retry, stale responses, tabs, responsive layout, persistence, empty/auth states and review draft.",
  );
});
