import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { memoryStore } from "@w-code/forges/fixtures";
import { fakeGh } from "@w-code/github/fixtures/gh";
import { startHost } from "@w-code/server";
import { fakeGithub, fakePull, repository } from "@w-code/testing/fakeGithub";
import { fixture } from "@w-code/testing/fixture";
import { standIns } from "@w-code/testing/standIns";
import { choose } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web, with a folder for screenshots. The real workbench and host use a GitHub
// Enterprise server and two accounts on github.com, all behind a stand-in for gh.
const enterprise = "github.acme.com";
const [own, work] = ["sam@github.com", "sam-work@github.com"];
const [shots] = process.argv.slice(2);
if (shots) await mkdir(shots, { recursive: true });
const browser = await chromium.launch();
const project = await fixture();
await standIns(project.profile);
const github = await fakeGithub(project.profile, [
  fakePull(284, "Make project search match names and tags", "kai"),
]);
const service = Bun.which("gh", { PATH: process.env.PATH })!;
const issue = {
  number: 91,
  title: "Search forgets the last query",
  url: `https://${enterprise}/${repository}/issues/91`,
  repository: { nameWithOwner: repository },
  state: "OPEN",
  stateReason: null,
  author: { login: "kai" },
  createdAt: "2026-12-20T10:00:00Z",
  updatedAt: "2026-12-21T10:00:00Z",
  labels: { nodes: [] },
  assignees: { nodes: [] },
  comments: { totalCount: 0, nodes: [] },
};
const gh = await fakeGh(
  join(project.profile, "accounts"),
  { "github.com": ["sam", "sam-work"], [enterprise]: ["sam-acme"] },
  async ({ host, args, input }) => {
    if (input.includes("query Issues("))
      return {
        stdout: JSON.stringify({
          data: {
            repository: { hasIssuesEnabled: true },
            search: { nodes: [issue], pageInfo: { hasNextPage: false, endCursor: null } },
          },
        }),
      };
    const proc = Bun.spawn([service, ...args.map((arg) => (arg === host ? "github.com" : arg))], {
      stdin: input ? new TextEncoder().encode(input) : "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { stdout, stderr, code };
  },
);
// A token from the environment, which must not reach a server only because a remote names it.
process.env.GH_ENTERPRISE_TOKEN = "loose";
const git = (...args: string[]) =>
  assert.equal(Bun.spawnSync(["git", ...args], { cwd: project.root }).exitCode, 0, args.join(" "));
git("init", "-q", "-b", "main");
git("remote", "add", "origin", `git@${enterprise}:${repository}.git`);
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  forges: { secrets: memoryStore().secrets, origin: async () => undefined },
});
/** The servers and tokens of the calls since the last time. */
const used = () => [...new Set(gh.calls.splice(0).map(({ host, token }) => `${token} to ${host}`))];
const page = await browser.newPage({ viewport: { width: 1550, height: 900 }, colorScheme: "dark" });
const shot = async (step: string) => {
  if (!shots) return;
  await page.mouse.move(2, 2);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(shots, `github-${step}.png`), animations: "disabled" });
};
try {
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") errors.push(error.message);
  });
  const open = (name: string) =>
    page.getByRole("navigation", { name: "Pages" }).getByRole("button", { name, exact: true }).click();
  const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const settings = async () => {
    await page.getByLabel("Settings", { exact: true }).first().click();
    await press("Source control & issues");
    await page
      .locator("#pref-github")
      .getByText(/Authenticated as/)
      .waitFor();
  };
  await page.goto(host.url);
  await page.getByRole("button", { name: "Settings", exact: true }).first().waitFor();
  await page.evaluate(async () => {
    await fetch("/api/preferences", {
      method: "POST",
      headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
      body: JSON.stringify(["device", { mode: "system" }]),
    });
  });
  await page.reload();

  // Pull requests of the Enterprise server: read, comment and merge.
  await open("Pull Requests");
  const detail = page.locator(".pr-detail");
  await page.locator(".pr-row").filter({ hasText: "Make project search" }).click();
  const link = detail.getByRole("link", { name: "#284" });
  assert.equal(await link.getAttribute("href"), `https://${enterprise}/${repository}/pull/284`);
  await shot("enterprise-pull");
  await detail
    .getByRole("group", { name: "Pull request tabs" })
    .getByRole("button", { name: "Timeline", exact: true })
    .click();
  await page.getByRole("textbox", { name: "Leave a comment" }).fill("Works on our server.");
  await press("Comment");
  await detail.getByText("Works on our server.").waitFor();
  await detail.getByRole("button", { name: "Squash and merge", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Merge", exact: true }).click();
  await page.locator(".pr-row").getByLabel("Merged").waitFor();
  assert.deepEqual(
    github.writes.map(({ name }) => name),
    ["addComment", "mergePullRequest"],
  );
  await open("Back");
  await open("Issues");
  await page.getByText(issue.title).first().waitFor();
  await shot("enterprise-issues");
  assert.deepEqual(used(), [`sam-acme@${enterprise} to ${enterprise}`]);

  // Settings lists the server, and picks another account for github.com.
  await settings();
  const hub = page.locator("#pref-github");
  const account = hub.getByRole("combobox", { name: "GitHub account for github.com" });
  await hub.getByLabel("Toggle GitHub details").click();
  await hub.getByText(enterprise).waitFor();
  await hub.getByLabel("Toggle source control account visibility").first().click();
  await hub.getByText("sam", { exact: true }).waitFor();
  await shot("accounts");
  await choose(account, "sam-work");
  await hub.getByText("sam-work", { exact: true }).waitFor();
  await page.reload();
  await settings();
  await hub.getByLabel("Toggle source control account visibility").first().click();
  await hub.getByText("sam-work", { exact: true }).waitFor();
  await page.emulateMedia({ colorScheme: "light" });
  await shot("accounts-light");
  await page.setViewportSize({ width: 700, height: 900 });
  await shot("accounts-narrow");
  await page.setViewportSize({ width: 1550, height: 900 });
  await page.emulateMedia({ colorScheme: "dark" });
  assert.deepEqual(used(), []);

  // github.com now gets the picked account's token, and gh's own one after going back.
  const list = async (origin: string, shown: RegExp) => {
    git("remote", "set-url", "origin", origin);
    await page.reload();
    await open("Pull Requests");
    await page.getByText(shown).first().waitFor();
  };
  await list(`https://github.com/${repository}.git`, /Make project search|No pull requests/);
  assert.deepEqual(used(), [`${work} to github.com`]);
  await settings();
  await hub.getByLabel("Toggle GitHub details").click();
  await hub.getByLabel("Toggle source control account visibility").first().click();
  await choose(account, "");
  await hub.getByText("sam", { exact: true }).waitFor();
  await list(`https://github.com/${repository}.git`, /Make project search|No pull requests/);
  assert.deepEqual(used(), [`${own} to github.com`]);

  // Nobody signed in to this server, so it gets no request and no token.
  await list(`https://git.evil.example/${repository}.git`, /is not a service W Code Bun knows/);
  await page.getByText("gh auth login --hostname git.evil.example").waitFor();
  await shot("unknown-server");
  assert.deepEqual(used(), []);
  assert.deepEqual(errors, []);
  console.log("GitHub Enterprise and accounts verified.");
} catch (error) {
  await shot("failed");
  throw error;
} finally {
  await browser.close();
  await host.close();
  github.close();
  await gh.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 }).catch(console.warn);
}
