// Merges, closes, reopens and drafts pull requests in the real app. See pullPage.ts.
import assert from "node:assert/strict";
import { fakePull, sha } from "@w-code/testing/fakeGithub";
import { pullPage } from "@w-code/testing/pullPage";
import { tip } from "@w-code/testing/ui";

const pulls = [
  fakePull(284, "Make project search match names and tags"),
  { ...fakePull(283, "Keep keyboard focus on the active result", "kai"), status: "BLOCKED" },
  { ...fakePull(282, "Group projects by their latest activity"), isDraft: true },
];
await pullPage(pulls, async (view) => {
  const { page, github, detail, actions, row, button, last, open, menu, refresh, shot } = view;
  const dialog = page.getByRole("alertdialog");
  const answer = (name: string) => dialog.getByRole("button", { name, exact: true }).click();

  // Merge asks first, and a cancelled question writes nothing.
  await open(284);
  await button("Squash and merge").click();
  await dialog.getByText("Squash and merge: feat/search-284 into main.").waitFor();
  await shot("merge-confirm");
  await answer("Cancel");
  assert.equal(github.writes.length, 0);
  // A push since the page was read makes GitHub refuse, in its own words.
  github.find(284).sha = sha("b");
  await button("Squash and merge").click();
  await answer("Merge");
  await dialog.getByText("Head branch was modified. Review and try the merge again.").waitFor();
  assert.equal(github.writes.length, 0);
  await shot("merge-refused");
  await answer("Cancel");
  await refresh();
  await menu("Merge options", "Rebase and merge");
  await button("Rebase and merge").click();
  await answer("Merge");
  await row(284).getByLabel("Merged").waitFor();
  assert.deepEqual(last(), {
    name: "mergePullRequest",
    input: { pullRequestId: "PR_284", expectedHeadOid: sha("b"), mergeMethod: "REBASE" },
  });
  // What is left is in the menu: its branch and a revert.
  assert.equal(await actions.getByRole("button").count(), 1);

  // With a check in the way auto-merge is offered first. Merging now shows GitHub's reason.
  await open(283);
  await detail.getByText("Required reviews or checks are missing.").waitFor();
  await shot("blocked");
  await menu("Merge options", "Merge now…");
  await answer("Merge");
  await dialog.getByText('Required status check "Build workbench" is failing.').waitFor();
  await answer("Cancel");
  await button("Auto-merge").click();
  await answer("Turn on auto-merge");
  await actions.getByText("Auto-merge is on").waitFor();
  assert.equal(last()?.name, "enablePullRequestAutoMerge");
  await shot("auto-merge");
  await button("Turn off auto-merge").click();
  await button("Auto-merge").waitFor();
  assert.equal(last()?.name, "disablePullRequestAutoMerge");

  // Close asks, reopen does not.
  await menu("More pull request actions", "Close pull request…");
  await shot("close-confirm");
  await answer("Cancel");
  assert.equal(last()?.name, "disablePullRequestAutoMerge");
  await menu("More pull request actions", "Close pull request…");
  await answer("Close pull request");
  await button("Reopen").waitFor();
  assert.equal(last()?.name, "closePullRequest");
  github.refuse("reopenPullRequest", "Could not open the pull request. The branch was deleted.");
  await button("Reopen").click();
  await detail.getByRole("alert").getByText("The branch was deleted", { exact: false }).waitFor();
  await shot("reopen-refused");
  github.refuse("reopenPullRequest");
  await button("Reopen").click();
  await button("Auto-merge").waitFor();
  assert.equal(await detail.getByRole("alert").count(), 0);

  await open(282);
  await button("Ready for review").click();
  await button("Squash and merge").waitFor();
  await menu("More pull request actions", "Convert to draft");
  await button("Ready for review").waitFor();
  assert.equal(last()?.name, "convertPullRequestToDraft");

  // Without write access nothing is offered that GitHub would refuse.
  github.rules.permission = "READ";
  github.rules.methods = ["SQUASH"];
  await refresh();
  await button("Ready for review").click();
  await button("Ready for review").waitFor({ state: "detached" });
  assert.equal(await button("Squash and merge").count(), 0);
  github.rules.permission = "WRITE";
  await refresh();
  await button("Squash and merge").waitFor();
  await tip(actions, "Merge options").click();
  const methods = page.locator(".pr-menu:popover-open");
  assert.equal(await methods.getByText("Rebase and merge").count(), 0);
  await page.keyboard.press("Escape");
});
console.log("Verified merge, auto-merge, close, reopen, draft and ready, and refusals.");
