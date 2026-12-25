import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { basic, fakeNetwork, memoryStore, type Fake } from "../../../packages/forges/fixtures";
import { fakeAzure } from "../../../packages/forges/fixtures/azure";
import { fakeBitbucket } from "../../../packages/forges/fixtures/bitbucket";
import { fakeForgejo } from "../../../packages/forges/fixtures/forgejo";
import { fakeGitlab } from "../../../packages/forges/fixtures/gitlab";
import type { SignIn } from "../../../packages/forges/services";
import { startHost } from "../../../packages/host";
import { fixture } from "../../fixtures/fixture";
import { standIns } from "../../fixtures/standIns";
import { tip } from "../../fixtures/ui";

// Run after build:web, with a folder for screenshots and the names of services to limit it to. The
// real workbench and host review, edit, close and merge pull requests of fake services.
type Service = {
  name: string;
  signIn: SignIn;
  server: [address: string, authorization: string, answer: Fake];
  origin: string;
  /** What the service lacks, which the page then must not offer. */
  lacks: ("Reply" | "Resolve" | "Convert to draft" | "Reopen" | "Edit labels")[];
  /** What it says about the pull request that cannot be merged. */
  blocked: string;
  /** It can wait for something, so auto-merge is offered. */
  autoMerge?: true;
  /** Of the diff: one with a conversation, one that was removed and one that did not change. */
  lines?: { talk: number; removed: number; kept: number };
};
const services: Service[] = [
  {
    name: "GitLab",
    signIn: { service: "gitlab", address: "https://git.acme.com", token: "glpat-1" },
    server: ["https://git.acme.com", "Bearer glpat-1", fakeGitlab("team/web/orbit")],
    origin: "https://git.acme.com/team/web/orbit.git",
    lacks: [],
    blocked: "It has conflicts with the base branch.",
  },
  {
    name: "Forgejo",
    signIn: { service: "forgejo", address: "https://code.acme.com", token: "f-1" },
    server: ["https://code.acme.com", "token f-1", fakeForgejo("team/orbit")],
    origin: "https://code.acme.com/team/orbit.git",
    lacks: ["Reply", "Resolve"],
    blocked: "It may have conflicts with the base branch.",
    autoMerge: true,
  },
  {
    name: "Bitbucket",
    signIn: { service: "bitbucket", email: "sam@acme.com", token: "b-1" },
    server: ["https://api.bitbucket.org", basic("sam@acme.com", "b-1"), fakeBitbucket("team/orbit")],
    origin: "https://bitbucket.org/team/orbit.git",
    lacks: ["Convert to draft", "Reopen", "Edit labels"],
    blocked: "It has conflicts with the base branch.",
  },
  {
    name: "Azure DevOps",
    signIn: { service: "azure", address: "acme", token: "a-1" },
    server: ["https://dev.azure.com", basic("", "a-1"), fakeAzure("Web Shop", "orbit")],
    origin: "https://acme@dev.azure.com/acme/Web%20Shop/_git/orbit",
    lacks: ["Edit labels"],
    blocked: "It has conflicts with the base branch.",
    autoMerge: true,
    lines: { talk: 3, removed: 2, kept: 5 },
  },
];

const [shots, ...names] = process.argv.slice(2);
if (shots) await mkdir(shots, { recursive: true });
const browser = await chromium.launch();
const clis = await mkdtemp(join(tmpdir(), "wcb-clis-"));
await standIns(clis);

async function prove({ name, signIn, server, origin, lacks, blocked, autoMerge, lines }: Service) {
  const { talk: talkedAbout, removed, kept } = lines ?? { talk: 8, removed: 7, kept: 9 };
  const project = await fixture();
  const git = (...args: string[]) =>
    assert.equal(Bun.spawnSync(["git", ...args], { cwd: project.root }).exitCode, 0, args.join(" "));
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", origin);
  const { request, sent } = fakeNetwork({
    [server[0]]: { authorization: server[1], answer: server[2] },
  });
  const host = startHost({
    ...project,
    assets: resolve("dist"),
    forges: { secrets: memoryStore().secrets, request, origin: async () => undefined },
  });
  const page = await browser.newPage({
    viewport: { width: 1550, height: 900 },
    colorScheme: "dark",
  });
  const shot = async (step: string) => {
    if (!shots) return;
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    const file = name.toLowerCase().replaceAll(" ", "-") + "-" + step + ".png";
    await page.screenshot({ path: join(shots, file), animations: "disabled" });
  };
  try {
    page.setDefaultTimeout(6000);
    const errors: string[] = [];
    page.on("pageerror", (error) => {
      if (error.message !== "Canceled") errors.push(error.message);
    });
    const detail = page.locator(".pr-detail");
    const actions = detail.locator(".pr-actions");
    const field = (name: string) => page.getByRole("textbox", { name, exact: true });
    const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const button = (name: string) => actions.getByRole("button", { name, exact: true });
    const tab = (name: string) =>
      detail
        .getByRole("group", { name: "Pull request tabs" })
        .getByRole("button", { name, exact: true })
        .click();
    const menu = async (title: string, item: string) => {
      await tip(actions, title).click();
      await page.locator(".pr-menu:popover-open").getByText(item, { exact: true }).click();
    };
    const show = async (title: string | RegExp) => {
      const row = page.locator(".pr-row").filter({ hasText: title });
      const more = page.getByRole("button", { name: "Load More", exact: true });
      await row.or(more).first().waitFor();
      if (!(await row.count())) await more.click();
      await row.click();
      await detail.locator("h2").filter({ hasText: title }).waitFor();
    };
    const question = page.getByRole("alertdialog");
    const answer = (name: string) => question.getByRole("button", { name, exact: true }).click();
    const offers = (what: Service["lacks"][number]) => !lacks.includes(what);

    await page.goto(host.url);
    await page.getByRole("button", { name: "Settings", exact: true }).first().waitFor();
    const call = (method: string, ...input: unknown[]) =>
      page.evaluate(
        async ([method, input]) => {
          const answer = await fetch("/api/" + method, {
            method: "POST",
            headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
            body: JSON.stringify(input),
          });
          if (!answer.ok) throw Error(await answer.text());
        },
        [method, input] as const,
      );
    await call("signInForge", signIn);
    // Follows the color scheme of the browser, which is switched below.
    await call("preferences", "device", { mode: "system" });
    await page.reload();
    await page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("button", { name: "Pull Requests", exact: true })
      .click();
    const title = "Match tags in project search";
    await show(title);
    const merges = button("Create a merge commit").or(button("Auto-merge"));
    await merges.waitFor();
    await shot("detail");
    if (autoMerge) {
      if (await button("Auto-merge").count()) await button("Auto-merge").click();
      else await menu("Merge options", "Turn on auto-merge…");
      await answer("Turn on auto-merge");
      await actions.getByText("Auto-merge is on").waitFor();
      await shot("auto-merge");
      await button("Turn off auto-merge").click();
      await merges.waitFor();
    }

    // Comment, and answer the conversation on a line.
    await tab("Timeline");
    await field("Leave a comment").fill("I will look **today**.");
    await press("Comment");
    await detail.locator(".pr-markdown strong", { hasText: "today" }).waitFor();
    assert.equal(await field("Leave a comment").inputValue(), "");
    const talk = detail.getByRole("region", { name: "Conversation on src/search.ts:" + talkedAbout });
    await talk.getByRole("button", { name: /^Resolved · \d/ }).click();
    if (offers("Reply")) {
      await talk.getByRole("button", { name: "Reply" }).click();
      await field("Reply to this conversation").fill("Empty input is covered now.");
      await talk.getByRole("button", { name: "Reply" }).click();
      await talk.getByText("Empty input is covered now.").waitFor();
    } else assert.equal(await talk.getByRole("button", { name: "Reply" }).count(), 0);
    if (offers("Resolve")) {
      await talk.getByRole("button", { name: "Unresolve" }).click();
      await talk.getByText(/^Open · \d/).waitFor();
      await talk.getByRole("button", { name: "Resolve", exact: true }).click();
      await talk.getByText(/^Resolved · \d/).waitFor();
    } else assert.equal(await talk.getByRole("button", { name: "Unresolve" }).count(), 0);
    await shot("timeline");

    // A review with a comment on either side of the diff.
    await tab("Code");
    await detail.getByRole("button", { name: "Comment on removed line " + removed }).click();
    await field("Comment on line " + removed).fill("Keep the old name.");
    await press("Add to review");
    await detail.getByRole("button", { name: "Comment on line " + kept, exact: true }).click();
    await field("Comment on line " + kept).fill("This can be null.");
    await press("Add to review");
    await detail.getByRole("region", { name: "Pending comment on src/search.ts:" + kept }).waitFor();
    await button("Review · 2").click();
    await field("Review summary").fill("Good work.");
    await page.getByRole("radio", { name: "Approve" }).check();
    await shot("review");
    await press("Submit review");
    await page.getByRole("dialog", { name: "Review #41" }).waitFor({ state: "detached" });
    for (const line of [removed, kept])
      await detail.getByRole("region", { name: "Conversation on src/search.ts:" + line }).waitFor();
    await button("Review").waitFor();
    await shot("reviewed");
    await tab("Timeline");
    await detail.getByText("Good work.").waitFor();

    // The text, and the state.
    await tab("Summary");
    await tip(detail, "Edit title and description").click();
    await field("Title").fill("Match tags when searching");
    await field("Description").fill("Search now also matches **tags**.");
    await press("Save");
    await detail.locator("h2").filter({ hasText: "Match tags when searching" }).waitFor();
    if (offers("Edit labels")) {
      await tip(detail, "Edit labels").click();
      const labels = page.locator(".pr-menu:popover-open");
      await labels.getByRole("checkbox", { name: "docs" }).click();
      await labels
        .getByRole("checkbox", { name: "docs" })
        .and(page.locator("[aria-checked=true]"))
        .waitFor();
      await shot("labels");
      await page.keyboard.press("Escape");
    } else assert.equal(await tip(detail, "Edit labels").count(), 0);
    if (offers("Convert to draft")) {
      await menu("More pull request actions", "Convert to draft");
      await button("Ready for review").click();
      await button("Ready for review").waitFor({ state: "detached" });
    }

    // Light and narrow, with the dialog that closes it.
    await page.emulateMedia({ colorScheme: "light" });
    await shot("light");
    await page.setViewportSize({ width: 700, height: 900 });
    await menu("More pull request actions", "Close pull request…");
    await shot("narrow-close");
    if (offers("Reopen")) {
      await answer("Close pull request");
      await button("Reopen").click();
      await button("Reopen").waitFor({ state: "detached" });
    } else {
      await question.getByText(name + " cannot reopen it", { exact: false }).waitFor();
      await answer("Cancel");
    }
    await page.emulateMedia({ colorScheme: "dark" });
    await page.setViewportSize({ width: 1550, height: 900 });

    // The service's own reason for a refusal stays in the dialog. Then a merge that works.
    await show(/^Rename the "?activity"? feed/);
    await detail.getByText(blocked, { exact: false }).waitFor();
    await menu("Merge options", "Squash and merge");
    await button("Squash and merge").click();
    await answer("Merge");
    await question.getByRole("alert").waitFor();
    await shot("merge-refused");
    await answer("Cancel");
    await show("Match tags when searching");
    await menu("Merge options", "Squash and merge");
    await button("Squash and merge").click();
    await shot("merge");
    await answer("Merge");
    await page
      .locator(".pr-row")
      .filter({ hasText: "Match tags when searching" })
      .getByLabel("Merged")
      .waitFor();
    await actions.getByRole("button").first().waitFor({ state: "detached" });
    await shot("merged");

    assert.deepEqual(errors, []);
    assert.deepEqual([...new Set(sent.map((item) => item.origin))], [server[0]]);
    console.log(name + " verified.");
  } catch (error) {
    await shot("failed");
    throw error;
  } finally {
    await page.close();
    await host.close();
    await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
  }
}
const failures: unknown[] = [];
await Promise.all(
  services
    .filter(({ name }) => !names.length || names.includes(name))
    .map((service) => prove(service).catch((error) => failures.push(service.name, error))),
);
await browser.close();
await rm(clis, { recursive: true, force: true }).catch(console.warn);
if (failures.length) {
  console.error(...failures);
  process.exit(1);
}
