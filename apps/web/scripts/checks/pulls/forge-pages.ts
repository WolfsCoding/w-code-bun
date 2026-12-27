import { Database } from "bun:sqlite";
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { basic, fakeNetwork, memoryStore, type Fake } from "@w-code/forges/fixtures";
import { fakeAzure } from "@w-code/forges/fixtures/azure";
import { fakeBitbucket } from "@w-code/forges/fixtures/bitbucket";
import { fakeForgejo } from "@w-code/forges/fixtures/forgejo";
import { fakeGitcafe } from "@w-code/forges/fixtures/gitcafe";
import { fakeGitlab } from "@w-code/forges/fixtures/gitlab";
import { fakeJira } from "@w-code/forges/fixtures/jira";
import { fakeLinear } from "@w-code/forges/fixtures/linear";
import { fakeOrigin } from "@w-code/forges/fixtures/origin";
import { fakeTanstack } from "@w-code/forges/fixtures/tanstack";
import type { SignIn } from "@w-code/forges/services";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { standIns } from "@w-code/testing/standIns";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web, with a folder for screenshots and the names of services to limit it to. The
// real workbench and host read and create pull requests and issues of fake services. Pushes go to a
// local bare repository, and nothing leaves this computer.
type Service = {
  name: string;
  /** Left out for Cursor Origin, whose CLI has the sign-in. */
  signIn?: SignIn;
  server?: [address: string, authorization: string, answer: Fake];
  cli?: ReturnType<typeof fakeOrigin>;
  origin: string;
  pull?: { open: string; comment: string };
  issue?: {
    /** The team or project to pick, for a tracker that no Git origin names. */
    source?: string;
    open: string;
    name: string;
    comment: string;
    created: string;
    label: string;
    /** What closes it, the state it then shows, and what opens it again. */
    moves: [close: string, closed: string, reopen: string];
  };
};
const services: Service[] = [
  {
    name: "GitLab",
    signIn: { service: "gitlab", address: "https://git.acme.com", token: "glpat-1" },
    server: ["https://git.acme.com", "Bearer glpat-1", fakeGitlab("team/web/orbit")],
    origin: "https://git.acme.com/team/web/orbit.git",
    pull: { open: "Match tags in project search", comment: "Can we also cover empty input?" },
    issue: {
      open: "Focus gets lost after clearing search",
      name: "#12",
      comment: "I can reproduce this with the keyboard alone.",
      created: "#13",
      label: "docs",
      moves: ["Close issue", "Closed", "Reopen issue"],
    },
  },
  {
    name: "Forgejo",
    signIn: { service: "forgejo", address: "https://code.acme.com", token: "f-1" },
    server: ["https://code.acme.com", "token f-1", fakeForgejo("team/orbit")],
    origin: "https://code.acme.com/team/orbit.git",
    pull: { open: "Match tags in project search", comment: "Can we also cover empty input?" },
    issue: {
      open: "Focus gets lost after clearing search",
      name: "#12",
      comment: "I can reproduce this with the keyboard alone.",
      created: "#13",
      label: "docs",
      moves: ["Close issue", "Closed", "Reopen issue"],
    },
  },
  {
    name: "Bitbucket",
    signIn: { service: "bitbucket", email: "sam@acme.com", token: "b-1" },
    server: ["https://api.bitbucket.org", basic("sam@acme.com", "b-1"), fakeBitbucket("team/orbit")],
    origin: "https://sam@bitbucket.org/team/orbit.git",
    pull: { open: "Match tags in project search", comment: "Can we also cover empty input?" },
  },
  {
    name: "Azure DevOps",
    signIn: { service: "azure", address: "acme", token: "a-1" },
    server: ["https://dev.azure.com", basic("", "a-1"), fakeAzure("Web Shop", "orbit")],
    origin: "https://acme@dev.azure.com/acme/Web%20Shop/_git/orbit",
    pull: { open: "Match tags in project search", comment: "Can we also cover empty input?" },
    issue: {
      open: "Focus gets lost after clearing search",
      name: "#12",
      comment: "I can reproduce this with the keyboard alone.",
      created: "#13",
      label: "docs",
      moves: ["Shipped", "Shipped", "Doing"],
    },
  },
  {
    name: "TanStack Source",
    signIn: { service: "tanstack", token: "t-1" },
    server: ["https://source.tanstack.com", "Bearer t-1", fakeTanstack("team/orbit")],
    origin: "https://source.tanstack.com/@team/orbit.git",
    pull: { open: "Match tags in project search", comment: "Can we also cover empty input?" },
    issue: {
      open: "Focus gets lost after clearing search",
      name: "#12",
      comment: "I can reproduce this with the keyboard alone.",
      created: "#13",
      label: "docs",
      moves: ["Close issue", "Closed", "Reopen issue"],
    },
  },
  {
    name: "GitCafe",
    signIn: { service: "gitcafe", token: "c-1" },
    server: ["https://git.cafe", "Bearer c-1", fakeGitcafe("team/orbit")],
    origin: "https://git.cafe/team/orbit.git",
    pull: { open: "Match tags in project search", comment: "Can we also cover empty input?" },
    issue: {
      open: "Focus gets lost after clearing search",
      name: "#12",
      comment: "I can reproduce this with the keyboard alone.",
      created: "#13",
      label: "docs",
      moves: ["Close as not planned", "Not planned", "Reopen issue"],
    },
  },
  {
    name: "Cursor Origin",
    cli: fakeOrigin("team/orbit", null),
    origin: "https://origin.cursor.com/team/orbit.git",
    pull: { open: "Match tags in project search", comment: "Can we also cover empty input?" },
  },
  {
    name: "Linear",
    signIn: { service: "linear", token: "lin-1" },
    server: ["https://api.linear.app", "lin-1", fakeLinear()],
    origin: "https://git.example.com/acme/orbit.git",
    issue: {
      source: "Engineering",
      open: "Search drops the last letter",
      name: "ENG-24",
      comment: "It happens at 60 words a minute.",
      created: "ENG-25",
      label: "Feature",
      moves: ["Done", "Done", "In Review"],
    },
  },
  {
    name: "Jira",
    signIn: { service: "jira", address: "shop", email: "sam@acme.com", token: "j-1" },
    server: ["https://shop.atlassian.net", basic("sam@acme.com", "j-1"), fakeJira("service_desk")],
    origin: "https://git.example.com/acme/orbit.git",
    issue: {
      source: "Web shop",
      open: "Total is wrong with two coupons",
      name: "SHOP-31",
      comment: "Seen on mobile too.",
      created: "SHOP-32",
      label: "mobile",
      moves: ["Done (Resolve)", "Done", "In Progress"],
    },
  },
];

const [shots, ...names] = process.argv.slice(2);
if (shots) await mkdir(shots, { recursive: true });
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
const browser = await chromium.launch();
const clis = await mkdtemp(join(tmpdir(), "wcb-clis-"));
await standIns(clis);

async function prove({ name, signIn, server, cli, origin, pull, issue }: Service) {
  const project = await fixture();
  const { root, profile } = project;
  // The fake origins must never reach the network, even when automatic fetch is on by default.
  const prefs = new Database(project.database);
  prefs.run("CREATE TABLE IF NOT EXISTS preferences(scope TEXT PRIMARY KEY, data TEXT NOT NULL)");
  prefs.run("INSERT INTO preferences VALUES ('device',?)", [JSON.stringify({ gitFetchSeconds: 0 })]);
  prefs.close();
  const gitIn = (cwd: string, ...args: string[]) => {
    const proc = Bun.spawnSync(["git", ...args], { cwd, env });
    if (proc.exitCode) throw Error(proc.stderr.toString());
    return proc.stdout.toString().trim();
  };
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
    "http.proxy": "http://127.0.0.1:1",
    "credential.interactive": "false",
  }))
    git("config", key, value);
  git("remote", "add", "origin", origin);
  git("config", "remote.origin.pushurl", bare);
  git("add", ".");
  git("commit", "-m", "Start the project");
  git("push", "--quiet", "origin", "main");
  git("switch", "--quiet", "-c", "trim");
  await Bun.write(join(root, "src/trim.ts"), "export const trim = (text: string) => text.trim();\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "Trim the query");

  const servers = server ? { [server[0]]: { authorization: server[1], answer: server[2] } } : {};
  const { request, sent } = fakeNetwork(servers);
  const { secrets } = memoryStore();
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    forges: { secrets, request, origin: cli?.cli ?? (async () => undefined) },
  });
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const capture = async (step: string) => {
    if (!shots) return;
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    const file = name.toLowerCase().replaceAll(" ", "-") + "-" + step + ".png";
    await page.screenshot({ path: join(shots, file), animations: "disabled" });
  };
  try {
    page.setDefaultTimeout(9000);
    const errors: string[] = [];
    page.on("pageerror", (error) => {
      if (error.message !== "Canceled") errors.push(error.message);
    });
    const nav = (name: string) =>
      page.getByRole("navigation", { name: "Pages" }).getByRole("button", { name, exact: true }).click();
    const pulls = page.locator(".pulls");
    const detailTitle = (text: string) => pulls.locator(".pr-detail h2").filter({ hasText: text });
    const open = async () => {
      await (page.url() === "about:blank" ? page.goto(host.url) : page.reload());
      await button("Settings").first().waitFor();
    };

    // Before signing in, the page says where to do it and sends nothing.
    await open();
    await nav(pull ? "Pull Requests" : "Issues");
    const where = cli ? "origin auth login" : "in Settings, Source control & issues";
    await page.getByText(where, { exact: false }).first().waitFor();
    await capture("signed-out");
    assert.equal(sent.length, 0);
    if (cli) {
      await page.keyboard.press("Control+,");
      await button("Source control & issues").click();
      const row = page.locator("#pref-cursor-origin");
      await row.getByText("Cursor Origin is not authenticated").waitFor();
      cli.account.email = "sam@acme.com";
      await button("Rescan Git and hosting integrations").click();
      await row.getByLabel("Toggle source control account visibility").click();
      await row.getByText("sam@acme.com").waitFor();
      await row.scrollIntoViewIfNeeded();
      await capture("settings");
    }
    if (signIn)
      await page.evaluate(async (input) => {
        const answer = await fetch("/api/signInForge", {
          method: "POST",
          headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
          body: JSON.stringify([input]),
        });
        if (!answer.ok) throw Error(await answer.text());
      }, signIn);
    await open();

    if (pull) {
      await nav("Pull Requests");
      const row = pulls.locator(".pr-row").filter({ hasText: pull.open });
      await row.waitFor();
      await capture("pulls");
      await row.click();
      await detailTitle(pull.open).waitFor();
      await pulls.locator(".pr-run").first().waitFor();
      await capture("pull");
      await page.getByText("Timeline", { exact: true }).click();
      await pulls.getByRole("button", { name: /^Resolved · \d/ }).click();
      await pulls.locator(".pr-comment").filter({ hasText: pull.comment }).waitFor();
      await capture("pull-timeline");
      await page.getByText("Code", { exact: true }).click();
      await pulls.getByRole("button", { name: "Expand all files" }).click();
      await pulls.locator('.patch-line[data-sign="+"]').first().waitFor();
      await capture("pull-code");

      // Create one from the Changes panel, and find it in the list.
      await open();
      await tip(page, "Source Control").first().click();
      await button("Create Pull Request").click();
      const dialog = page.getByRole("dialog", { name: "Create pull request" });
      assert.equal(await dialog.getByLabel("Title", { exact: true }).inputValue(), "Trim the query");
      await capture("pull-create");
      await dialog.getByRole("button", { name: "Push & create" }).click();
      await page.getByText("Pull request created", { exact: true }).waitFor();
      assert.equal(gitIn(bare, "rev-parse", "trim"), git("rev-parse", "HEAD"));
      await button("Open pull request").click();
      await detailTitle("Trim the query").waitFor();
      await pulls.locator(".pr-row").filter({ hasText: "Trim the query" }).waitFor();
      await capture("pull-created");
      await nav("Back");
    }

    if (issue) {
      await nav("Issues");
      if (issue.source) {
        await button("Choose where issues come from").click();
        const choice = page.locator(".is-pop button").filter({ hasText: issue.source });
        await choice.waitFor();
        await capture("issue-sources");
        await choice.click();
      }
      const row = page.locator(".is-row").filter({ hasText: issue.open });
      await row.waitFor();
      await capture("issues");
      await row.click();
      await page.getByText(issue.comment, { exact: false }).waitFor();
      await page.getByRole("link", { name: `Open ${issue.name} on ${name}` }).waitFor();
      await capture("issue");

      const detail = page.locator(".is-detail");
      const pop = page.locator(".is-pop:popover-open");
      const said = detail.locator("article").filter({ hasText: "Fixed on the branch." });
      await page.getByLabel("Add a comment").fill("Fixed on the **branch**.");
      if (name === "Jira") await capture("issue-comment");
      await page.getByLabel("Add a comment").press("Control+Enter");
      await said.waitFor();
      assert.equal(await said.getByText("Internal note").count(), name === "Jira" ? 1 : 0);
      if (name === "Jira") {
        await button("Reply to customer").click();
        await page.getByLabel("Add a comment").fill("We found it.");
        await button("Comment").click();
        const reply = detail.locator("article").filter({ hasText: "We found it." });
        await reply.waitFor();
        assert.equal(await reply.getByText("Internal note").count(), 0);
        // The next one is internal again.
        await button("Internal note").and(page.locator("[aria-pressed=true]")).waitFor();
      }
      await button("Edit description").click();
      await page.getByRole("textbox", { name: "Description" }).fill("It is **clear** now.");
      await button("Save").click();
      await page.getByText("It is clear now.").waitFor();
      await button("Change labels").click();
      await pop.getByRole("button", { name: issue.label }).click();
      await detail.locator(".is-prop > div > .is-label").filter({ hasText: issue.label }).waitFor();
      await button("Change assignees").click();
      await pop.locator("[aria-pressed=true]").click();
      await detail.locator(".is-prop > div > .is-actor").waitFor({ state: "detached" });
      const [close, closed, reopen] = issue.moves;
      await page.getByRole("button", { name: /^Issue state, / }).click();
      await pop.getByRole("button", { name: close, exact: true }).waitFor();
      await capture("issue-state");
      await pop.getByRole("button", { name: close, exact: true }).click();
      await button("Issue state, " + closed).click();
      await pop.getByRole("button", { name: reopen, exact: true }).click();
      await page.getByRole("button", { name: /^Issue state, / }).waitFor();
      await row.waitFor();
      await capture("issue-changed");
      await button("Link to thread").click();
      await page.getByLabel("Search threads to link").fill("Improve");
      await page.locator("dialog[open] button").first().click();
      await button("Linked from 1 thread").waitFor();
      await button("New issue").click();
      const dialog = page.getByRole("dialog", { name: "New issue" });
      await dialog.getByLabel("Title").fill("Add a search shortcut");
      await dialog.getByLabel("Description").fill("Press **Ctrl+K** to search.");
      await dialog.getByRole("button", { name: "Labels", exact: true }).click();
      await page.locator(".is-pop button").filter({ hasText: issue.label }).click();
      await page.keyboard.press("Escape");
      await capture("issue-create");
      await dialog.getByRole("button", { name: "Create issue" }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.getByRole("heading", { name: "Add a search shortcut" }).waitFor();
      await page.getByRole("link", { name: `Open ${issue.created} on ${name}` }).waitFor();
      await page.locator(".is-row").filter({ hasText: "Add a search shortcut" }).waitFor();
      await capture("issue-created");
      // The thread leads back to the issue, also after the page was closed.
      await nav("Back");
      await open();
      await page.getByLabel("Thread actions").click();
      await page.getByText(`Issue ${issue.name}: ${issue.open}`).click();
      await page.getByRole("heading", { name: issue.open }).waitFor();
      await row.waitFor();
    }
    assert.deepEqual(errors, []);
    assert.deepEqual([...new Set(sent.map((item) => item.origin))], Object.keys(servers));
    console.log(name + " verified.");
  } catch (error) {
    await capture("failed");
    throw error;
  } finally {
    await page.close();
    await host.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}
const queue = services.filter(({ name }) => !names.length || names.includes(name));
const failures: unknown[] = [];
await Promise.all(
  Array.from({ length: 3 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift())
      await prove(next).catch((error) => failures.push(next?.name, error));
  }),
);
await browser.close();
await rm(clis, { recursive: true, force: true }).catch(console.warn);
if (failures.length) {
  console.error(...failures);
  process.exit(1);
}
