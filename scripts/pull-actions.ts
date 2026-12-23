// Run after build:web. Works through pull requests in the real host against a GitHub in memory.
// Pass a folder to keep the screenshots.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "../packages/host";
import { fakeGithub, fakePull, repository, sha } from "./fakeGithub";
import { fixture } from "./fixture";
import { tip } from "./ui";

const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const git = (...args: string[]) =>
  assert.equal(Bun.spawnSync(["git", ...args], { cwd: project.root }).exitCode, 0, args.join(" "));
git("init", "-q", "-b", "main");
git("remote", "add", "origin", `https://github.com/${repository}.git`);

const github = await fakeGithub(project.profile, [
  fakePull(284, "Make project search match names and tags"),
  { ...fakePull(283, "Keep keyboard focus on the active result", "kai"), status: "BLOCKED" },
  { ...fakePull(282, "Group projects by their latest activity"), isDraft: true },
]);
const host = startHost({
  ...project,
  assets: resolve("dist"),
  run: async () => {
    throw Error("Unexpected agent run");
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (e) => {
    if (e.message !== "Canceled") errors.push(e.message);
  });
  const detail = page.locator(".pr-detail");
  const actions = detail.locator(".pr-actions");
  const button = (name: string) => actions.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("alertdialog");
  const answer = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
  const row = (number: number) =>
    page.locator(".pr-row").filter({ has: page.getByText("#" + number, { exact: true }) });
  const menu = async (title: string, item: string) => {
    await tip(actions, title).click();
    await page.locator(".pr-menu:popover-open").getByText(item, { exact: true }).click();
  };
  const last = () => github.writes.at(-1);
  async function shot(name: string) {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.mouse.move(2, 2);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  async function open(number: number) {
    await row(number).click();
    await detail.getByRole("link", { name: "#" + number }).waitFor();
  }
  await page.goto(host.url);
  await page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { name: "Pull Requests", exact: true })
    .click();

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
  await tip(detail, "Refresh pull request").click();
  await page.locator('.pr-detail[aria-busy="false"]').waitFor();
  await menu("Merge options", "Rebase and merge");
  await button("Rebase and merge").click();
  await answer("Merge");
  await detail.getByText("merged", { exact: false }).first().waitFor();
  assert.deepEqual(last(), {
    name: "mergePullRequest",
    input: { pullRequestId: "PR_284", expectedHeadOid: sha("b"), mergeMethod: "REBASE" },
  });
  await row(284).getByLabel("Merged").waitFor();
  assert.equal(await actions.getByRole("button").count(), 0);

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
  await tip(detail, "Refresh pull request").click();
  await button("Ready for review").click();
  await button("Ready for review").waitFor({ state: "detached" });
  assert.equal(await button("Squash and merge").count(), 0);
  github.rules.permission = "WRITE";
  await tip(detail, "Refresh pull request").click();
  await button("Squash and merge").waitFor();
  await tip(actions, "Merge options").click();
  assert.equal(await page.locator(".pr-menu:popover-open").getByText("Rebase and merge").count(), 0);
  await page.keyboard.press("Escape");

  assert.deepEqual(errors, []);
  if (process.env.WCB_GRAPHQL_LOG)
    await Bun.write(
      process.env.WCB_GRAPHQL_LOG,
      JSON.stringify(Object.fromEntries(github.documents), null, 1),
    );
  console.log("Verified merge, auto-merge, close, reopen, draft and ready, and refusals.");
} finally {
  await browser.close();
  await host.close();
  github.close();
  await rm(project.profile, { recursive: true, force: true });
}
