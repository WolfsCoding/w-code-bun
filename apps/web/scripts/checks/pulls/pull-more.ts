// Updates, reverts and cleans up pull requests, and edits and reacts to comments. See pullPage.ts.
import assert from "node:assert/strict";
import { fakePull, sha } from "@w-code/testing/fakeGithub";
import { pullPage } from "@w-code/testing/pullPage";
import { tip } from "@w-code/testing/ui";

const said = (author: string, body: string, minutes: number) => ({ author, body, minutes });
const pulls = [
  {
    ...fakePull(284, "Make project search match names and tags"),
    behind: 3,
    comments: [said("kai", "Does this also match archived projects?", 40), said("maya", "Not yet.", 30)],
    threads: [
      {
        path: "src/search.ts",
        line: 11,
        comments: [said("kai", "Trim the term first.", 20), said("maya", "It is trimmed above.", 10)],
      },
    ],
    reactions: { "": { HEART: ["kai", "lena"] }, C_284_0: { THUMBS_UP: ["lena"] } },
  },
  {
    ...fakePull(283, "Keep keyboard focus on the active result", "tomas"),
    fork: true,
    waiting: [71, 72],
  },
  { ...fakePull(282, "Send the project list in pages"), fork: true },
];
await pullPage(pulls, async (view) => {
  const { page, github, detail, actions, row, button, last, open, tab, menu, refresh, shot } = view;
  const dialog = page.getByRole("alertdialog");
  const answer = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
  const more = "More pull request actions";
  const narrow = async (name: string) => {
    await page.setViewportSize({ width: 620, height: 824 });
    await shot(name);
    await page.setViewportSize({ width: 1550, height: 824 });
  };

  // Update by merge goes at once, a rebase rewrites the branch and asks.
  await open(284);
  await button("Update branch").waitFor();
  assert.match((await button("Update branch").getAttribute("data-tip"))!, /3 commits behind main/);
  await shot("more-behind");
  await narrow("more-behind-narrow");
  await menu("Update options", "Rebase onto the base branch…");
  await shot("more-rebase");
  await answer("Rebase branch");
  await button("Update branch").waitFor({ state: "detached" });
  assert.deepEqual(last(), {
    name: "updatePullRequestBranch",
    input: { pullRequestId: "PR_284", expectedHeadOid: sha("a4"), updateMethod: "REBASE" },
  });
  github.find(284).behind = 1;
  await refresh();
  await button("Update branch").click();
  await button("Update branch").waitFor({ state: "detached" });
  assert.equal(last()?.input.updateMethod, "MERGE");

  // Reactions show who gave them, and change without reading the page again.
  const under = (text: string) =>
    detail.locator(".pr-section, .pr-comment").filter({ hasText: text }).last();
  const reaction = (text: string, name: string) =>
    under(text).getByRole("group", { name: "Reactions" }).getByRole("button", { name, exact: true });
  const heart = reaction("Search now matches", "heart, 2");
  assert.equal(await heart.getAttribute("data-tip"), "kai, lena");
  await heart.click();
  await reaction("Search now matches", "heart, 3").waitFor();
  await reaction("Search now matches", "Add a reaction").click();
  await shot("more-picker");
  await page.locator(".pr-menu:popover-open").getByRole("button", { name: "rocket" }).click();
  await reaction("Search now matches", "rocket, 1").waitFor();
  github.refuse("removeReaction", "You are blocked.");
  await reaction("Search now matches", "heart, 3").click();
  await detail.getByRole("alert").getByText("You are blocked.").waitFor();
  await reaction("Search now matches", "heart, 3").waitFor();
  github.refuse("removeReaction");
  const written = page.waitForResponse((response) => response.url().endsWith("/api/pullAction"));
  await reaction("Search now matches", "heart, 3").click();
  await reaction("Search now matches", "heart, 2").waitFor();
  await written;
  assert.deepEqual(github.find(284).reactions[""], { HEART: ["kai", "lena"], ROCKET: ["maya"] });

  // An answer from before a click does not undo it.
  const [asked, held] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  await page.route(
    "**/api/pullReactions",
    async (route) => {
      const response = await route.fetch();
      asked.resolve();
      await held.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  const refreshed = refresh();
  await asked.promise;
  const changed = page.waitForResponse((response) => response.url().endsWith("/api/pullAction"));
  await reaction("Search now matches", "rocket, 1").click();
  await reaction("Search now matches", "rocket, 1").waitFor({ state: "detached" });
  await changed;
  const again = page.waitForResponse(
    async (response) =>
      response.url().endsWith("/api/pullReactions") && !(await response.text()).includes("rocket"),
  );
  held.resolve();
  await Promise.all([refreshed, again]);
  assert.equal(await reaction("Search now matches", "rocket, 1").count(), 0);

  // Only your own comments can be changed. An edit keeps a newer version on GitHub.
  await tab("Timeline");
  await reaction("archived projects", "thumbs up, 1").waitFor();
  assert.equal(await under("archived projects").getByLabel("Comment actions").count(), 0);
  const kept = page.waitForResponse((response) => response.url().endsWith("/api/preferences"));
  await detail.getByRole("button", { name: "Newest first" }).click();
  assert.match((await kept).request().postData()!, /"pullsOldestFirst":true/);
  await tab("Summary");
  await tab("Timeline");
  await detail.getByRole("button", { name: "Oldest first" }).click();
  await detail.getByRole("button", { name: "Newest first" }).waitFor();
  const change = async (text: string, item: string) => {
    await under(text).getByLabel("Comment actions").last().click();
    await page.locator(".pr-menu:popover-open").getByText(item, { exact: true }).click();
  };
  const box = detail.getByRole("textbox", { name: "Edit comment" });
  await change("Not yet.", "Edit");
  assert.equal(await box.inputValue(), "Not yet.");
  await box.fill("Not yet. That comes **next**.");
  await shot("more-edit");
  github.find(284).comments[1].body = "Changed elsewhere.";
  await detail.getByRole("button", { name: "Save", exact: true }).click();
  await detail.getByRole("alert").getByText("changed on GitHub", { exact: false }).waitFor();
  github.find(284).comments[1].body = "Not yet.";
  await detail.getByRole("button", { name: "Save", exact: true }).click();
  await detail.getByText("Not yet. That comes next.").waitFor();
  assert.deepEqual(last(), {
    name: "updateIssueComment",
    input: { id: "C_284_1", body: "Not yet. That comes **next**." },
  });
  await shot("more-timeline");
  await narrow("more-timeline-narrow");
  await change("Trim the term first.", "Delete…");
  await shot("more-delete");
  await answer("Delete comment");
  await detail.getByText("It is trimmed above.").waitFor({ state: "detached" });
  assert.deepEqual(last(), {
    name: "deletePullRequestReviewComment",
    input: { id: "L_284_0_1" },
  });

  // Close with a comment, and reopen with one.
  const comment = detail.getByRole("textbox", { name: "Leave a comment" });
  await comment.fill("Something else comes first.");
  await detail.getByRole("button", { name: "Close with comment" }).click();
  await button("Reopen").waitFor();
  assert.deepEqual(
    github.writes.slice(-2).map(({ name }) => name),
    ["addComment", "closePullRequest"],
  );
  assert.equal(await comment.inputValue(), "");
  await comment.fill("Now it is time.");
  await detail.getByRole("button", { name: "Reopen with comment" }).click();
  await button("Squash and merge").waitFor();

  // After the merge its branch can go, but not while another pull request is based on it.
  await button("Squash and merge").click();
  await answer("Merge");
  await row(284).getByLabel("Merged").waitFor();
  github.find(282).base = "feat/search-284";
  await menu(more, "Delete branch…");
  await answer("Delete branch");
  await dialog.getByText("#282 is based on this branch", { exact: false }).waitFor();
  github.find(282).base = "main";
  await shot("more-branch");
  await answer("Delete branch");
  await dialog.waitFor({ state: "detached" });
  assert.equal(last()?.input.refUpdates[0].name, "refs/heads/feat/search-284");
  await tip(actions, more).click();
  await shot("more-merged");
  await page.locator(".pr-menu:popover-open").getByText("Delete branch…").waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await menu(more, "Revert changes…");
  await answer("Open revert");
  await detail.getByRole("link", { name: "#984" }).waitFor();
  assert.deepEqual(last(), { name: "revertPullRequest", input: { pullRequestId: "PR_284" } });

  // Code of a fork waits until someone lets its workflows run.
  await open(283);
  await button("Approve 2 workflows").click();
  await shot("more-approve");
  await answer("Approve and run");
  await button("Approve 2 workflows").waitFor({ state: "detached" });
  assert.deepEqual(
    github.writes.slice(-2).map(({ name }) => name),
    ["POST actions/runs/71/approve", "POST actions/runs/72/approve"],
  );

  // Your own pull request from a fork can take commits of the maintainers.
  await open(282);
  const allow = page.getByRole("menuitemcheckbox", { name: "Allow edits from maintainers" });
  await tip(actions, more).click();
  assert.equal(await allow.getAttribute("aria-checked"), "false");
  await allow.click();
  await page.locator('[role="menuitemcheckbox"][aria-checked="true"]').waitFor({ state: "attached" });
  assert.deepEqual(last(), {
    name: "updatePullRequest",
    input: { pullRequestId: "PR_282", maintainerCanModify: true },
  });
  await tip(actions, more).click();
  await shot("more-maintainers");
});
console.log("Verified updates, branches, reverts, approvals, reactions and edited comments.");
