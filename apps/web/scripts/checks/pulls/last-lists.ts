// Run after build:web. After a new start the Issues and Pull Requests pages show their last lists
// at once, and then what GitHub answers.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fakeGithub, fakePull, repository } from "@w-code/testing/fakeGithub";
import { fakeIssue } from "@w-code/testing/fakeIssues";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
for (const args of [
  ["init", "-q", "-b", "main"],
  ["remote", "add", "origin", `https://github.com/${repository}.git`],
])
  assert.equal(Bun.spawnSync(["git", ...args], { cwd: project.root }).exitCode, 0);
const pull = fakePull(284, "Match names and tags");
const issue = fakeIssue(148, "Return focus to search", "lena");
const github = await fakeGithub(project.profile, [pull], [issue]);
const browser = await chromium.launch();
const pages = [
  { name: "Issues", method: "issueList", row: ".is-row", before: issue.title },
  { name: "Pull Requests", method: "pulls", row: ".pr-row", before: pull.title },
];

async function started(check: (page: import("playwright").Page) => Promise<void>) {
  const host = startHost({ ...project, assets: repoPath("dist") });
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    await page.goto(host.url);
    await check(page);
  } finally {
    await context.close();
    await host.close();
  }
}
async function open(page: import("playwright").Page, name: string) {
  const nav = page.getByRole("navigation", { name: "Pages" });
  const button = (name: string) => nav.getByRole("button", { name, exact: true });
  await button(name).or(button("Back")).waitFor();
  if (await button("Back").count()) await button("Back").click();
  await button(name).click();
}
try {
  await started(async (page) => {
    for (const { name, row, before } of pages) {
      await open(page, name);
      await page.locator(row).filter({ hasText: before }).waitFor();
    }
    // A search is not what the page starts with next time.
    const searched = page.waitForResponse(
      (answer) => answer.url().endsWith("/api/pulls") && answer.request().postData()!.includes("xyz"),
    );
    await page.getByLabel("Search pull requests").fill("xyz");
    await (await searched).finished();
  });
  pull.title = "Match names, tags and owners";
  issue.title = "Return focus to search and select it";
  await started(async (page) => {
    for (const [at, { name, method, row, before }] of pages.entries()) {
      const answer = Promise.withResolvers<void>();
      await page.route("**/api/" + method, async (route) => {
        await answer.promise;
        await route.continue();
      });
      await open(page, name);
      await page.locator(row).getByText(before, { exact: true }).waitFor();
      answer.resolve();
      const now = [issue.title, pull.title][at];
      await page.locator(row).getByText(now, { exact: true }).waitFor();
    }
  });
  console.log("The last lists show at once.");
} finally {
  await browser.close();
  github.close();
  await rm(project.profile, { recursive: true, force: true }).catch(console.warn);
}
