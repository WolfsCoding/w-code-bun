// Run after build:web. The demo has no Git origin. Every tracker operation stays in this process.
import { threadActions } from "@w-code/testing/ui";
import { chromium } from "playwright";
import { rm, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import type { IssueAction, IssueDetail, IssueFilters, IssueRef } from "@w-code/issues/types";
import { repoPath } from "@w-code/testing/repo";

const repository = "example/orbit";
const labels = [
  { name: "bug", color: "e9565b" },
  { name: "accessibility", color: "a881f8" },
  { name: "enhancement", color: "39b8cf" },
  { name: "search", color: "62a4ed" },
  { name: "documentation", color: "a2c658" },
];
const assignees = ["avery", "kai", "sana", "jules", "remy"];
const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString();
const rows: IssueDetail[] = [
  "Keyboard focus gets lost after clearing project search",
  "Allow pinned projects in the quick switcher",
  "Document the workspace search syntax",
  "Keep filters when switching between projects",
  "Improve contrast in the activity feed",
  "Show recent tags in search suggestions",
  "Project links break when names contain spaces",
  "Support compact rows in the dashboard",
  "Add keyboard shortcuts for project tags",
  "Avoid duplicate search results after rename",
].map((title, i) => {
  const number = 148 - i;
  const url = "https://github.com/" + repository + "/issues/" + number;
  const comments = [
    {
      id: "1",
      author: "kai",
      createdAt: ago(75),
      body: "I can reproduce this with the keyboard alone. Focus moves to the page after the clear button disappears.",
      url: url + "#issuecomment-1",
    },
    {
      id: "2",
      author: "avery",
      createdAt: ago(12),
      body: "The fix should also cover clearing a tag filter. I’ll add both cases to the keyboard tests.",
      url: url + "#issuecomment-2",
    },
  ].slice(0, i === 0 ? 2 : i % 3);
  return {
    service: "GitHub",
    repository,
    number,
    title,
    url,
    state: i === 9 ? "CLOSED" : "OPEN",
    stateReason: i === 9 ? "COMPLETED" : null,
    author: assignees[(i + 2) % 5],
    createdAt: ago(3120 + 720 * i),
    closedAt: i === 9 ? ago(5) : null,
    updatedAt: ago([12, 38, 83, 205, 344, 1080, 1800, 3250, 4660, 5890][i]),
    labels: [
      [labels[0], labels[1], labels[3]],
      [labels[2]],
      [labels[4]],
      [labels[0], labels[3]],
      [labels[1]],
      [labels[2], labels[3]],
      [labels[0]],
      [labels[2]],
      [labels[1]],
      [labels[0]],
    ][i],
    assignees: i % 3 === 0 ? ["avery"] : [],
    commentCount: comments.length,
    comments,
    older: null,
    body: "Clearing the query with the **Clear search** button leaves the keyboard without a focus target.\n\n### Steps to reproduce\n1. Open project search and enter a query.\n2. Press `Tab` to focus the clear button.\n3. Press `Enter` and start typing again.\n\nFocus should return to the search field so the next query can start immediately.",
    events: [{ id: "l", actor: "jules", createdAt: ago(450), text: "added accessibility" }],
    reactions: [{ content: "THUMBS_UP", count: 3 }],
    pulls: [],
    can: ["status", "edit", "comment", "labels", "assignees"],
    status: i === 9 ? "Closed" : "Open",
    statuses: [
      i === 9
        ? { id: "open", name: "Reopen issue", state: "OPEN", stateReason: null }
        : { id: "closed", name: "Close issue", state: "CLOSED", stateReason: null },
    ],
  };
});
const listed = { service: "GitHub", creates: false, repository };
const project = await fixture();
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true }));
  const host = startHost({ ...project, assets: repoPath("dist") });
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const shots = resolve(process.argv[2] ?? "dist/issue-shots");
  await mkdir(shots, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(4500);
  let mode = "demo",
    writes = 0;
  let release: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (url: string) => {
          document.body.dataset.copied = url;
        },
      },
    });
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const shot = async (name: string) => {
    await page.mouse.move(2, 2);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  await page.route("**/api/issue*", async (route) => {
    const [, a, b] = route.request().postDataJSON();
    const method = route.request().url().split("/").at(-1);
    if (mode === "auth")
      return route.fulfill({ status: 400, body: "Sign in to GitHub with gh auth login, then retry." });
    if (method === "issueList") {
      if (b === "next") {
        if (mode === "failMore") return route.fulfill({ status: 400, body: "Page unavailable" });
        if (mode === "delayMore") await pending;
        return route.fulfill({ json: { ...listed, rows: rows.slice(2, 5), next: null } });
      }
      if (mode.endsWith("More"))
        return route.fulfill({ json: { ...listed, rows: rows.slice(0, 3), next: "next" } });
      const f = a as IssueFilters;
      const result = rows.filter(
        (r) =>
          (f.status === "all" || r.state.toLowerCase() === f.status) &&
          r.title.toLowerCase().includes(f.q.toLowerCase()) &&
          f.labels.every((l) => r.labels.some((v) => v.name === l)) &&
          (!f.assignee || r.assignees.includes(f.assignee)),
      );
      return route.fulfill({ json: { ...listed, rows: mode === "empty" ? [] : result, next: null } });
    }
    if (method === "issueOptions") return route.fulfill({ json: { labels, assignees } });
    const item = rows.find((r) => r.number === (a as IssueRef).number)!;
    if (method === "issueAction") {
      if (mode === "reject") return route.fulfill({ status: 400, body: "Comment could not be posted." });
      const action = b as IssueAction;
      if (action.kind === "comment") {
        item.comments.push({
          id: "demo",
          body: action.body,
          author: "remy",
          createdAt: ago(0),
          url: item.url,
        });
        item.commentCount++;
      } else if (action.kind === "edit") item[action.field] = action.text;
      else if (action.kind === "status") {
        const open = action.status === "open";
        item.state = open ? "OPEN" : "CLOSED";
        item.status = open ? "Open" : "Closed";
        item.statuses = [
          open
            ? { id: "closed", name: "Close issue", state: "CLOSED", stateReason: null }
            : { id: "open", name: "Reopen issue", state: "OPEN", stateReason: null },
        ];
      } else if (action.kind === "labels")
        item.labels = labels.filter(
          ({ name }) =>
            action.add.includes(name) ||
            (item.labels.some((label) => label.name === name) && !action.remove.includes(name)),
        );
      else
        item.assignees = [
          ...item.assignees.filter((name) => !action.remove.includes(name)),
          ...action.add,
        ];
      writes++;
      return route.fulfill({ json: null });
    }
    return route.fulfill({ json: mode === "readOnly" ? { ...item, can: [] } : item });
  });
  await page.goto(host.url);
  await page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { name: "Issues", exact: true })
    .click();
  const first = page.locator(".is-row").first();
  await first.waitFor();
  assert.equal(await page.locator(".is-row").count(), 9);
  await page.evaluate(() => document.fonts.ready);
  await shot("list");
  await button("Filters").click();
  await page.locator(".is-pop button").filter({ hasText: "Labels" }).click();
  await page.locator(".is-pop button").filter({ hasText: "bug" }).waitFor();
  await shot("filters");
  await page.locator(".is-pop button").filter({ hasText: "bug" }).click();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelectorAll(".is-row").length === 3);
  await button("Saved issue views").click();
  await page.getByLabel("View name").fill("Bugs");
  await button("Save current view").click();
  await button("Filters").click();
  await button("Reset filters").click();
  await page.waitForFunction(() => document.querySelectorAll(".is-row").length === 9);
  mode = "readOnly";
  await first.click();
  await page.getByText(/Read-only/).waitFor();
  assert.equal(await button("Edit title").count(), 0);
  assert.equal(await page.getByLabel("Add a comment").count(), 0);
  await shot("read-only");
  mode = "demo";
  await button("Refresh issue").click();
  await button("Edit title").waitFor();
  await button("Link to thread").click();
  await page.getByLabel("Search threads to link").fill("Improve");
  await shot("picker");
  await page.locator("dialog button").first().click();
  await button("Linked from 1 thread").waitFor();
  await shot("detail");
  await page.keyboard.press("Control+Shift+c");
  await button("Copied").waitFor();
  assert.equal(await page.locator("body").getAttribute("data-copied"), rows[0].url);
  await page.keyboard.press("Control+Alt+b");
  await page.locator(".is-detail").waitFor({ state: "hidden" });
  await page.keyboard.press("Control+Alt+b");
  await button("Edit title").click();
  await page.getByLabel("Issue title").fill("Return focus to search");
  await button("Save").click();
  await page.getByRole("heading", { name: "Return focus to search" }).waitFor();
  await button("Edit description").click();
  await page
    .getByRole("textbox", { name: "Description" })
    .fill("Updated description\n\n- [ ] Retest\n\n| Key | Works |\n| --- | --- |\n| Tab | yes |");
  await button("Save").click();
  await page.getByText("Updated description").waitFor();
  await page.locator(".is-body table").waitFor();
  await page.locator(".is-body li").getByRole("checkbox").check();
  await page.locator(".is-body input:enabled:checked").waitFor();
  assert.match(rows[0].body, /- \[x\] Retest/);
  await shot("task");
  await button("Change labels").click();
  await page.locator(".is-pop button").filter({ hasText: "enhancement" }).click();
  await page.locator(".is-prop .is-label").filter({ hasText: "enhancement" }).waitFor();
  await button("Change assignees").click();
  await page.locator(".is-pop button").filter({ hasText: "jules" }).click();
  await page.locator(".is-prop .is-actor").filter({ hasText: "jules" }).waitFor();
  await button("Issue state, Open").click();
  await button("Close issue").click();
  await button("Issue state, Closed").click();
  await button("Reopen issue").click();
  await button("Issue state, Open").waitFor();
  const comment = page.getByLabel("Add a comment");
  await comment.fill("Test comment");
  mode = "reject";
  await comment.press("Control+Enter");
  await page.getByText("Comment could not be posted.").waitFor();
  assert.equal(await comment.inputValue(), "Test comment");
  mode = "demo";
  await button("Comment").click();
  await page.getByText("Test comment", { exact: true }).waitFor();
  assert.equal(writes, 8);
  await button("Linked from 1 thread").click();
  await page.locator("dialog button").first().click();
  await threadActions(page);
  await page.getByText(/Issue #148/).click();
  await button("Linked from 1 thread").click();
  await button("Unlink from Improve project search").click();
  assert.equal(await button("Linked from 1 thread").count(), 0);
  await page.setViewportSize({ width: 860, height: 760 });
  assert.equal(await first.isVisible(), false);
  await button("Back to issues").click();
  await first.waitFor();
  await page.setViewportSize({ width: 1450, height: 840 });
  await page.getByLabel("Search issues").fill("nonexistent");
  await page.getByText("Nothing matches that.").waitFor();
  await button("Clear search").click();
  await first.waitFor();
  mode = "auth";
  await button("Refresh issues").click();
  await page.getByText(/Sign in to GitHub/).waitFor();
  await first.waitFor();
  mode = "empty";
  await button("Retry").click();
  await page.getByText("No issues under these filters.").waitFor();
  await page.reload();
  await page.locator(".workbench").waitFor();
  mode = "auth";
  await page.keyboard.press("Control+Shift+p");
  const command = page.getByRole("combobox", { name: "Type a command" });
  await command.fill("Issues");
  await page.getByRole("option", { name: "Issues", exact: true, selected: true }).waitFor();
  await command.press("Enter");
  await command.waitFor({ state: "hidden" });
  await page.getByText(/Sign in to GitHub/).waitFor();
  await shot("auth");
  mode = "demo";
  await button("Retry").click();
  await first.waitFor();
  await button("Saved issue views").click();
  await button("Bugs").click();
  await page.waitForFunction(() => document.querySelectorAll(".is-row").length === 3);
  mode = "failMore";
  await button("Refresh issues").click();
  await button("Load more").click();
  await page.getByText("Page unavailable").waitFor();
  mode = "retryMore";
  await button("Retry").click();
  await page.waitForFunction(() => document.querySelectorAll(".is-row").length === 5);
  mode = "demo";
  await button("Refresh issues").click();
  await page.waitForFunction(() => document.querySelectorAll(".is-row").length === 3);
  mode = "delayMore";
  await button("Refresh issues").click();
  const started = page.waitForRequest(
    (r) => r.url().endsWith("/issueList") && r.postDataJSON()[2] === "next",
  );
  await button("Load more").click();
  await started;
  mode = "empty";
  await button("Refresh issues").click();
  await page.getByText("No issues under these filters.").waitFor();
  const finished = page.waitForResponse((r) => r.url().endsWith("/issueList"));
  release!();
  await finished;
  await page.evaluate(
    () => new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))),
  );
  assert.equal(await page.locator(".is-row").count(), 0);
  assert.deepEqual(errors, []);
  console.log("Issues demo passed. Fixture writes:", writes, "Screenshots:", shots);
});
