// Edits the text, labels and people of a pull request in the real app. See pullPage.ts.
import assert from "node:assert/strict";
import { fakePull } from "@w-code/testing/fakeGithub";
import { pullPage } from "@w-code/testing/pullPage";
import { tip } from "@w-code/testing/ui";

const pulls = [
  {
    ...fakePull(284, "Make project search match names and tags"),
    labels: ["search"],
    requested: ["northstar/core"],
  },
];
await pullPage(pulls, async ({ page, github, detail, row, last, open, refresh, shot }) => {
  const field = (name: string) => page.getByRole("textbox", { name, exact: true });
  const menu = page.locator(".pr-menu:popover-open");
  const choice = (name: string) => menu.getByRole("checkbox", { name });
  const property = (name: string) =>
    detail.locator(".pr-property").filter({ has: page.getByText(name, { exact: true }) });
  const pick = async (name: string) => {
    await choice(name).click();
    await menu.locator('.pr-options[aria-busy="false"]').waitFor();
  };
  const close = async () => {
    await page.keyboard.press("Escape");
    await page.locator(".pr-options").waitFor({ state: "detached" });
  };
  await open(284);

  // Each click is one write, and the menu stays open for the next one.
  await tip(detail, "Edit labels").click();
  await choice("search").and(page.locator("[aria-checked=true]")).waitFor();
  await pick("needs tests");
  assert.deepEqual(last(), { name: "POST issues/284/labels", input: { labels: ["needs tests"] } });
  await pick("search");
  assert.equal(last()?.name, "DELETE issues/284/labels/search");
  await pick("needs tests");
  assert.equal(last()?.name, "DELETE issues/284/labels/needs%20tests");
  await pick("bug");
  await shot("labels");
  await close();
  await property("Labels").getByText("bug", { exact: true }).waitFor();
  // The narrow list hides labels.
  await row(284).getByText("bug", { exact: true }).waitFor({ state: "attached" });

  // The author is not offered, and a search reaches people beyond the first page.
  await tip(detail, "Request a review").click();
  await choice("northstar/core").and(page.locator("[aria-checked=true]")).waitFor();
  await choice("kai").waitFor();
  assert.equal(await choice("maya").count(), 0);
  assert.equal(await choice("tomas").count(), 0);
  await field("Search people with access").fill("tom");
  await choice("tomas").waitFor();
  github.refuse("POST requested_reviewers", "Reviews may only be requested from collaborators.");
  await choice("tomas").click();
  await menu.getByRole("alert").getByText("only be requested from collaborators").waitFor();
  github.refuse("POST requested_reviewers");
  await pick("tomas");
  assert.deepEqual(last(), {
    name: "POST pulls/284/requested_reviewers",
    input: { reviewers: ["tomas"], team_reviewers: [] },
  });
  await field("Search people with access").fill("");
  await pick("northstar/core");
  assert.deepEqual(last(), {
    name: "DELETE pulls/284/requested_reviewers",
    input: { reviewers: [], team_reviewers: ["core"] },
  });
  await shot("reviewers");
  await close();
  await property("Reviewers").getByText("tomas", { exact: true }).waitFor();
  await tip(detail, "Edit assignees").click();
  await pick("maya");
  await close();
  await property("Assignees").getByText("maya", { exact: true }).waitFor();

  // A newer text on GitHub is not overwritten, and the edit is kept.
  await tip(detail, "Edit title and description").click();
  await field("Title").fill("Search project names and tags");
  await field("Description").fill("Search now also matches **tags**.");
  const before = github.writes.length;
  github.find(284).body = "Someone else was faster.";
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await detail.getByRole("alert").getByText("changed on GitHub", { exact: false }).waitFor();
  assert.equal(github.writes.length, before);
  assert.equal(await field("Title").inputValue(), "Search project names and tags");
  await shot("edit");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await refresh();
  await tip(detail, "Edit title and description").click();
  await field("Title").fill("Search project names and tags");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await detail.getByRole("heading", { name: "Search project names and tags" }).waitFor();
  assert.deepEqual(last(), {
    name: "updatePullRequest",
    input: { pullRequestId: "PR_284", title: "Search project names and tags" },
  });
  await row(284).getByText("Search project names and tags").waitFor();
  await shot("summary");

  // Read access shows the same properties without a way to change them.
  github.rules.permission = "READ";
  await refresh();
  assert.equal(await tip(detail, "Edit labels").count(), 0);
  await property("Assignees").getByText("maya", { exact: true }).waitFor();
});
console.log("Verified labels, reviewers, assignees, title and description.");
