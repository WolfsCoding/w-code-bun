// Run after build:web. Back and Forward go through pages and what was open on them, not only through
// threads. The demo has no Git origin: every issue and pull request here is made up in this process.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { IssueDetail, IssueRef } from "@w-code/issues/types";
import type { PullRef } from "@w-code/pulls/model";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/back-forward");
await mkdir(shots, { recursive: true });
const repository = "example/orbit";
const at = new Date().toISOString();
const issues = ["Focus gets lost after a search", "Pin projects in the quick switcher"].map(
  (title, i): IssueDetail => ({
    ...{ service: "GitHub", repository, number: 12 - i, title, url: "https://github.com/" + repository },
    ...{ state: "OPEN", stateReason: null, author: "kai", createdAt: at, closedAt: null, updatedAt: at },
    ...{ labels: [], assignees: [], commentCount: 0, comments: [], older: null, body: "" },
    ...{ events: [], reactions: [], pulls: [], can: [], status: "OPEN", statuses: [] },
  }),
);
const project = await fixture();
const host = startHost({ database: project.database, assets: repoPath("dist"), run: async () => {} });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 850 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/issue*", (route) => {
    const [, ref] = route.request().postDataJSON();
    const list = route.request().url().endsWith("/issueList");
    return route.fulfill({
      json: list
        ? { service: "GitHub", creates: false, repository, rows: issues, next: null }
        : issues.find((issue) => issue.number === (ref as IssueRef).number),
    });
  });
  await page.route("**/api/pulls", (route) =>
    route.fulfill({ json: { service: "GitHub", repository, rows: [], total: 0, next: null } }),
  );
  await page.route("**/api/pull", (route) => {
    const [, ref] = route.request().postDataJSON();
    return route.fulfill({ status: 400, body: `No access to #${(ref as PullRef).number}.` });
  });
  await page.goto(host.url);
  const pages = page.getByRole("navigation", { name: "Pages" });
  const thread = async (name: string) => {
    await page.locator(".issues-page, .pulls").waitFor({ state: "detached" });
    await page.locator(".chat-head strong").getByText(name, { exact: true }).waitFor();
  };
  const issue = page.locator(".is-tabs .selected");
  const pulls = page.locator(".pulls");
  const back = () => page.keyboard.press("Control+[");
  const forward = () => page.keyboard.press("Control+]");

  // A thread, an issue, a second one, two pull requests, and another thread.
  await thread("Improve project search");
  await pages.getByRole("button", { name: "Issues", exact: true }).click();
  const rows = page.locator(".is-row");
  await rows.filter({ hasText: issues[0].title }).click();
  await issue.getByText("#12").waitFor();
  await rows.filter({ hasText: issues[1].title }).click();
  await issue.getByText("#11").waitFor();
  await pages.getByRole("button", { name: "Back", exact: true }).click();
  await thread("Improve project search");
  await pages.getByRole("button", { name: "Pull Requests", exact: true }).click();
  const search = pulls.getByRole("searchbox", { name: "Search pull requests" });
  for (const number of [7, 8]) {
    await search.fill(`https://github.com/${repository}/pull/${number}`);
    await search.press("Enter");
    await pulls.getByText(`No access to #${number}.`).waitFor();
  }
  await page
    .locator(".threadbar")
    .getByRole("button", { name: "Refine dark mode", exact: true })
    .click();
  await thread("Refine dark mode");

  await back();
  await pulls.getByText("No access to #8.").waitFor();
  await page.screenshot({ path: join(shots, "pull.png"), animations: "disabled" });
  await back();
  await back();
  await pulls.getByText("No access to #7.").waitFor();
  await back();
  await back();
  await thread("Improve project search");
  // The open file has the focus now, and in the editor these keys indent.
  const menu = page.getByRole("button", { name: "Application Menu" });
  await menu.focus();
  await back();
  await issue.getByText("#11").waitFor();
  await back();
  await issue.getByText("#12").waitFor();
  await page.screenshot({ path: join(shots, "issue.png"), animations: "disabled" });
  await back();
  await issue.waitFor({ state: "detached" });
  await rows.first().waitFor();
  await back();
  await thread("Improve project search");

  // The same way forward. An issue that was folded away shows again.
  await menu.focus();
  await back();
  await thread("Improve project search");
  await forward();
  await forward();
  await issue.getByText("#12").waitFor();
  await page.getByRole("button", { name: "Back to issues" }).click();
  await issue.waitFor({ state: "hidden" });
  await forward();
  await issue.getByText("#11").waitFor();
  await forward();
  await thread("Improve project search");
  await menu.focus();
  for (const number of [7, 8]) {
    // Searching goes back to the list, which is a step too.
    await forward();
    await search.waitFor();
    await forward();
    await pulls.getByText(`No access to #${number}.`).waitFor();
  }
  await forward();
  await thread("Refine dark mode");

  await page.getByRole("button", { name: "Application Menu" }).click();
  await page.getByRole("menuitem", { name: "Go", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Back/ }).click();
  await pulls.getByText("No access to #8.").waitFor();

  assert.deepEqual(errors, []);
  console.log("Back and forward check passed. Screenshots: " + shots);
} catch (error) {
  for (const page of browser.contexts().flatMap((context) => context.pages()))
    await page.screenshot({ path: join(shots, "failed.png") }).catch(() => {});
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
