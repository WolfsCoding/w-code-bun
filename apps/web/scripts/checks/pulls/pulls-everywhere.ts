// One list with the pull requests of every project, and its filters, from a GitHub and a GitLab in
// memory. Run after build:web, with a folder for screenshots.
import assert from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { fakeNetwork, memoryStore } from "@w-code/forges/fixtures";
import { fakeGitlab } from "@w-code/forges/fixtures/gitlab";
import { startHost } from "@w-code/server";
import { fakeGithub, fakePull, repository } from "@w-code/testing/fakeGithub";
import { fixture } from "@w-code/testing/fixture";
import { choose, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
const checkout = async (name: string, origin?: string) => {
  const root = join(project.profile, name);
  await mkdir(root, { recursive: true });
  const git = (...args: string[]) =>
    assert.equal(Bun.spawnSync(["git", ...args], { cwd: root }).exitCode, 0, args.join(" "));
  git("init", "-q", "-b", "main");
  if (origin) git("remote", "add", "origin", origin);
  return realpath(root);
};
await checkout("orbit", `https://github.com/${repository}.git`);
const others = [
  await checkout("atlas", "https://git.acme.com/team/web/atlas.git"),
  await checkout("orbit-copy", `https://github.com/${repository}.git`),
  await checkout("notes"),
];
const github = await fakeGithub(project.profile, [
  { ...fakePull(284, "Make project search match names"), labels: ["search"] },
  { ...fakePull(283, "Update the parser", "renovate[bot]"), isDraft: true },
  {
    ...fakePull(282, "Keep focus on the active result", "kai"),
    checks: [{ name: "Unit tests", conclusion: "FAILURE" }],
  },
]);
const { request } = fakeNetwork({
  "https://git.acme.com": { authorization: "Bearer 1", answer: fakeGitlab("team/web/atlas") },
});
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  forges: { secrets: memoryStore().secrets, request, origin: async () => undefined },
  run: async () => {
    throw Error("Unexpected agent run");
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 900 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const rows = page.locator(".pr-row");
  const detail = page.locator(".pr-detail");
  /** Waits until these are the numbers in the list. */
  const listed = async (...numbers: number[]) => {
    await page.waitForFunction(
      (wanted) =>
        [...document.querySelectorAll(".pr-row code:not(.pr-stats)")]
          .map((code) => code.textContent!.slice(1))
          .toSorted()
          .join() === wanted,
      numbers.map(String).toSorted().join(),
    );
  };
  const shot = async (name: string) => {
    if (!process.argv[2]) return;
    await mkdir(process.argv[2], { recursive: true });
    await page.mouse.move(2, 2);
    await page.screenshot({ path: join(process.argv[2], name + ".png"), animations: "disabled" });
  };
  const call = (method: string, ...args: unknown[]) =>
    page.evaluate(
      async ([method, args]) => {
        const answer = await fetch("/api/" + method, {
          method: "POST",
          headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
          body: JSON.stringify(args),
        });
        if (!answer.ok) throw Error(await answer.text());
      },
      [method, args] as const,
    );
  const open = async () => {
    await (page.url() === "about:blank" ? page.goto(host.url) : page.reload());
    const sidebar = page.locator(".sidebar-host");
    await sidebar.waitFor({ state: "attached" });
    // A narrow window starts with the sidebar folded.
    if (await sidebar.isHidden()) await page.keyboard.press("Control+b");
    await page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("button", { name: "Pull Requests", exact: true })
      .click();
  };
  const menu = page.locator(".pr-menu:popover-open");
  const field = (name: string) => menu.getByRole("combobox", { name, exact: true });
  const filter = async (name: string, value: string) => {
    if (!(await menu.isVisible())) await tip(page.locator(".pr-tools"), "Filter pull requests").click();
    await choose(field(name), value);
  };

  // One project: its filters go to GitHub in the words of its search.
  await open();
  await listed(284, 283, 282);
  await tip(page.locator(".pr-tools"), "Filter pull requests").click();
  await field("Author").waitFor();
  assert.equal(await field("Projects").count(), 0);
  await filter("Author", "renovate[bot]");
  await listed(283);
  await filter("Author", "");
  await filter("Label", "search");
  await listed(284);
  await filter("Label", "");
  await filter("Drafts", "hide");
  await filter("Checks", "failure");
  await listed(282);
  await shot("filters");
  await menu.getByRole("button", { name: "Reset Filters" }).click();
  await listed(284, 283, 282);

  for (const root of others) await call("addProject", root);
  await call("signInForge", { service: "gitlab", address: "https://git.acme.com", token: "1" });
  await open();
  await listed(284, 283, 282);
  await filter("Projects", "all");
  await page.keyboard.press("Escape");
  // The second checkout of the repository adds nothing, and the folder without an origin says so.
  await listed(284, 283, 282, 41, 40, 38);
  await page.getByText("1 project is not in this list").click();
  await page.getByText(/notes No Git origin found/).waitFor();
  await shot("everywhere");
  await filter("Drafts", "only");
  await listed(283, 40);
  await filter("Checks", "failure");
  await listed();
  await page
    .getByText(/GitLab does not filter its list by reviews or checks/)
    .waitFor({ state: "attached" });
  await menu.getByRole("button", { name: "Reset Filters" }).click();
  await listed(284, 283, 282, 41, 40, 38);

  // One of another project is read there, and a thread about it starts there.
  await rows.filter({ hasText: "Match tags in project search" }).click();
  await detail.getByRole("heading", { name: "Match tags in project search" }).waitFor();
  assert.equal(await detail.getByRole("button", { name: "Watch", exact: true }).count(), 0);
  await shot("everywhere-detail");
  await tip(detail, "Manage in Thread").click();
  await menu.getByText("Explain this PR").click();
  await page
    .getByRole("button", { name: /^atlas/ })
    .first()
    .waitFor();
  await shot("everywhere-thread");
  await page.setViewportSize({ width: 620, height: 820 });
  await call("preferences", "device", { mode: "light" });
  await open();
  // The choice is kept.
  await listed(284, 283, 282, 41, 40, 38);
  await shot("everywhere-narrow");
  assert.deepEqual(errors, []);
  console.log("One list for every project passed.");
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(process.argv[2] ?? project.profile, "failed.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  github.close();
  await rm(project.profile, { recursive: true, force: true }).catch(console.warn);
}
