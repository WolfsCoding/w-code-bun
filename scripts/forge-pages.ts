import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { fakeNetwork, memoryStore } from "../packages/forges/fixtures";
import { fakeGitlab } from "../packages/forges/fixtures/gitlab";
import type { SignIn } from "../packages/forges/services";
import { startHost } from "../packages/host";
import { fixture } from "./fixture";
import { tip } from "./ui";

// Run after build:web. The real workbench and host read and create pull requests and issues of fake
// services. Pushes go to a local bare repository, and nothing leaves this computer.
type Service = {
  name: string;
  signIn: SignIn;
  origin: string;
  pull?: { open: string; title: string; created: string; comment: string };
  issue?: { open: string; title: string; created?: string; label?: string; comment: string };
};
const services: Service[] = [
  {
    name: "GitLab",
    signIn: { service: "gitlab", address: "https://git.acme.com", token: "glpat-1" },
    origin: "https://git.acme.com/team/web/orbit.git",
    pull: {
      open: "Match tags in project search",
      title: "#41",
      created: "#42",
      comment: "Can we also cover empty input?",
    },
    issue: {
      open: "Focus gets lost after clearing search",
      title: "#12",
      created: "#13",
      label: "docs",
      comment: "I can reproduce this with the keyboard alone.",
    },
  },
];

const project = await fixture();
const { root, profile } = project;
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
function gitIn(cwd: string, ...args: string[]) {
  const proc = Bun.spawnSync(["git", ...args], { cwd, env });
  if (proc.exitCode) throw Error(proc.stderr.toString());
  return proc.stdout.toString().trim();
}
const git = (...args: string[]) => gitIn(root, ...args);
const bare = join(profile, "origin.git").replaceAll("\\", "/");
gitIn(profile, "init", "--bare", "-b", "main", bare);
git("init", "-b", "main");
for (const [key, value] of Object.entries({
  "user.name": "Example",
  "user.email": "example@example.invalid",
  "commit.gpgSign": "false",
  "core.hooksPath": "/dev/null",
  "core.autocrlf": "false",
}))
  git("config", key, value);
git("remote", "add", "origin", services[0].origin);
git("config", "remote.origin.pushurl", bare);
git("add", ".");
git("commit", "-m", "Start the project");
git("push", "--quiet", "origin", "main");

const { request, sent } = fakeNetwork({
  "https://git.acme.com": { authorization: "Bearer glpat-1", answer: fakeGitlab("team/web/orbit") },
});
const { secrets } = memoryStore();
const host = startHost({ ...project, assets: resolve("dist"), forges: { secrets, request } });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") errors.push(error.message);
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const nav = (name: string) =>
    page.getByRole("navigation", { name: "Pages" }).getByRole("button", { name, exact: true }).click();
  const capture = async (name: string) => {
    if (!shots) return;
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  await page.goto(host.url);
  await button("Settings").first().waitFor();

  for (const [at, { name, signIn, origin, pull, issue }] of services.entries()) {
    const file = name.toLowerCase().replaceAll(" ", "-");
    git("switch", "--quiet", "main");
    git("remote", "set-url", "origin", origin);
    git("switch", "--quiet", "-c", "work-" + at);
    await Bun.write(join(root, "src", file + ".ts"), "export const step = " + at + ";\n");
    git("add", ".");
    git("commit", "--quiet", "-m", "Trim the query");

    // Before signing in, the page says where to do it and sends nothing.
    await page.reload();
    await button("Settings").first().waitFor();
    sent.length = 0;
    if (pull) {
      await nav("Pull Requests");
      await page.locator(".pulls").getByText("in Settings, Source control & issues", { exact: false }).waitFor();
      assert.deepEqual(sent, []);
      if (!at) await capture(file + "-signed-out");
    }
    await page.evaluate(async (input) => {
      const answer = await fetch("/api/signInForge", {
        method: "POST",
        headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
        body: JSON.stringify([input]),
      });
      if (!answer.ok) throw Error(await answer.text());
    }, signIn);
    await page.reload();
    await button("Settings").first().waitFor();

    if (pull) {
      await nav("Pull Requests");
      const pulls = page.locator(".pulls");
      const row = pulls.locator(".pr-row").filter({ hasText: pull.open });
      await row.waitFor();
      await capture(file + "-pulls");
      await row.click();
      await pulls.locator(".pr-detail h2").filter({ hasText: pull.open }).waitFor();
      await pulls.locator(".pr-run").first().waitFor();
      await capture(file + "-pull");
      await page.getByText("Timeline", { exact: true }).click();
      await pulls.locator(".pr-comment").filter({ hasText: pull.comment }).waitFor();
      await capture(file + "-pull-timeline");
      await page.getByText("Code", { exact: true }).click();
      await pulls.locator(".pr-add").first().waitFor();
      await capture(file + "-pull-code");

      // Create one from the Changes panel, and find it in the list.
      await page.reload();
      await tip(page, "Source Control").first().click();
      await button("Create Pull Request").click();
      const dialog = page.getByRole("dialog", { name: "Create pull request" });
      assert.equal(await dialog.getByLabel("Title", { exact: true }).inputValue(), "Trim the query");
      await capture(file + "-pull-create");
      await dialog.getByRole("button", { name: "Push & create" }).click();
      await page.getByText("Pull request created", { exact: true }).waitFor();
      assert.equal(gitIn(bare, "rev-parse", "work-" + at), git("rev-parse", "HEAD"));
      await button("Open pull request").click();
      await pulls.locator(".pr-detail h2").filter({ hasText: "Trim the query" }).waitFor();
      await pulls.locator(".pr-row").filter({ hasText: "Trim the query" }).waitFor();
      await capture(file + "-pull-created");
      await pulls.getByLabel("Close pull requests").filter({ visible: true }).click();
    }

    if (issue) {
      await nav("Issues");
      const row = page.locator(".is-row").filter({ hasText: issue.open });
      await row.waitFor();
      await capture(file + "-issues");
      await row.click();
      await page.getByText(issue.comment, { exact: false }).waitFor();
      await page.getByRole("link", { name: `Open ${issue.title} on ${name}` }).waitFor();
      await capture(file + "-issue");
      await button("Link to thread").click();
      await page.getByLabel("Search threads to link").fill("Improve");
      await page.locator("dialog[open] button").first().click();
      await button("Linked from 1 thread").waitFor();
      if (issue.created) {
        await button("New issue").click();
        const dialog = page.getByRole("dialog", { name: "New issue" });
        await dialog.getByLabel("Title").fill("Add a search shortcut");
        await dialog.getByLabel("Description").fill("Press **Ctrl+K** to search.");
        if (issue.label) {
          await dialog.getByRole("button", { name: "Labels", exact: true }).click();
          await page.locator(".is-pop button").filter({ hasText: issue.label }).click();
          await page.keyboard.press("Escape");
        }
        await capture(file + "-issue-create");
        await dialog.getByRole("button", { name: "Create issue" }).click();
        await dialog.waitFor({ state: "hidden" });
        await page.getByRole("heading", { name: "Add a search shortcut" }).waitFor();
        await page.getByRole("link", { name: `Open ${issue.created} on ${name}` }).waitFor();
        await page.locator(".is-row").filter({ hasText: "Add a search shortcut" }).waitFor();
        await capture(file + "-issue-created");
      }
      await button("Back to workspace").click();
      await page.getByLabel("Thread actions").click();
      await page.getByText(`Issue ${issue.title} · ${issue.open}`).click();
      await page.getByText(issue.comment, { exact: false }).waitFor();
      await button("Linked from 1 thread").click();
      await button("Unlink from Improve project search").click();
      await button("Back to workspace").click();
    }
    console.log(name + " verified.");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await host.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
