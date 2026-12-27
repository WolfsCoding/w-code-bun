// One list with the issues of every project, from a GitHub and a GitLab in memory. Run after
// build:web, with a folder for screenshots.
import { threadActions } from "@w-code/testing/ui";
import assert from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { fakeNetwork, memoryStore } from "@w-code/forges/fixtures";
import { fakeGitlab } from "@w-code/forges/fixtures/gitlab";
import { startHost } from "@w-code/server";
import { fakeGithub, repository, viewer } from "@w-code/testing/fakeGithub";
import { fakeIssue } from "@w-code/testing/fakeIssues";
import { fixture } from "@w-code/testing/fixture";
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
const github = await fakeGithub(
  project.profile,
  [],
  [fakeIssue(148, "Return focus to search", "lena"), fakeIssue(147, "Allow pinned projects", viewer)],
);
const { request, sent } = fakeNetwork({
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
  const rows = page.locator(".is-row");
  const row = (text: string) => rows.filter({ hasText: text });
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
    await page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("button", { name: "Issues", exact: true })
      .click();
  };
  const choose = async (name: string) => {
    await button("Choose where issues come from").click();
    await page.locator(".is-pop:popover-open").getByRole("button", { name, exact: true }).click();
  };
  await open();
  await row("Return focus to search").waitFor();
  // With one project there is nothing to merge.
  await button("Choose where issues come from").click();
  await page.locator(".is-pop button", { hasText: "This repository" }).waitFor();
  assert.equal(await page.locator(".is-pop button", { hasText: "All projects" }).count(), 0);
  for (const root of others) await call("addProject", root);
  await call("signInForge", { service: "gitlab", address: "https://git.acme.com", token: "1" });
  await open();
  await row("Return focus to search").waitFor();

  await choose("All projects");
  await row("Focus gets lost after clearing search").waitFor();
  // The second checkout of the repository adds nothing, and the folder without an origin says so.
  assert.deepEqual((await rows.locator("code").allTextContents()).toSorted(), [
    repository + "#147",
    repository + "#148",
    "team/web/atlas#12",
    "team/web/atlas#9",
  ]);
  assert.equal(await button("New issue").count(), 0);
  await page.getByText("1 project is not in this list").click();
  await page.getByText(/notes No Git origin found/).waitFor();
  await shot("everywhere");

  // An issue of another project is read and changed with that project's sign-in.
  await row("Focus gets lost after clearing search").click();
  await page.getByLabel("Add a comment").fill("Fixed on the branch.");
  await button("Comment").click();
  await page.locator("article").filter({ hasText: "Fixed on the branch." }).waitFor();
  assert(sent.some((item) => item.method === "POST" && item.path.endsWith("/issues/12/notes")));
  assert.equal(github.writes.length, 0);
  await button("Issue state, Open").click();
  await button("Close issue").click();
  await row("Focus gets lost after clearing search").waitFor({ state: "detached" });
  await button("Issue state, Closed").waitFor();
  await shot("everywhere-detail");
  await row("Return focus to search").click();
  await page.getByRole("link", { name: "Open #148 on GitHub" }).waitFor();

  // The link in a thread leads there, although the thread belongs to another project.
  await button("#12").click();
  await button("Link to thread").click();
  await page.getByLabel("Search threads to link").fill("Improve");
  await page.locator("dialog[open] button").first().click();
  await button("Linked from 1 thread").waitFor();
  await choose("This repository");
  await row("team/web/atlas").waitFor({ state: "detached" });
  await button("New issue").waitFor();
  await page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { name: "Back", exact: true })
    .click();
  await threadActions(page);
  await page.getByText("Issue #12: Focus gets lost").click();
  await page.getByRole("link", { name: "Open #12 on GitLab" }).waitFor();

  await choose("All projects");
  await page.getByLabel("Search issues").fill("pinned");
  await page.waitForFunction(() => document.querySelectorAll(".is-row").length === 1);
  await page.getByLabel("Search issues").fill("");
  await row("Document the search syntax").waitFor();
  await call("preferences", "device", { mode: "light" });
  await open();
  // The choice is kept.
  await row("Document the search syntax").waitFor();
  await shot("everywhere-light");
  await page.setViewportSize({ width: 560, height: 820 });
  await page.keyboard.press("Control+b");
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
