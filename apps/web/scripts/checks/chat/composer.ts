// Run after build:web. Writing a prompt: what # and @ offer and what the agent gets for them,
// undo, paste, IME input and drafts. GitHub is answered here and no provider is contacted.
// Screenshots go to the folder given, or artifacts/composer.
import assert from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import type { IssueDetail } from "@w-code/issues/types";
import type { PullDetail, PullFilters } from "@w-code/pulls/model";
import { fixture } from "@w-code/testing/fixture";
import { draftOf } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/composer");
await mkdir(shots, { recursive: true });
const project = await fixture();
const root = await realpath(project.root);
const repository = "northstar/orbit";
const github = "https://github.com/" + repository;
const pull = {
  repository,
  number: 12,
  title: "Trim the query [draft]",
  url: github + "/pull/12",
  state: "open",
  draft: false,
  author: "maya",
  updatedAt: "2026-12-20T10:00:00Z",
  labels: [],
  additions: 8,
  deletions: 3,
  review: null,
  checks: "SUCCESS",
  conflicts: false,
  body: "Trims the query before matching.",
  base: "main",
  head: "trim-query",
  changedFiles: 2,
  events: [],
  threads: [],
} as unknown as PullDetail;
const issue = {
  repository,
  number: 7,
  title: "Search is slow",
  url: github + "/issues/7",
  state: "OPEN",
  author: "kai",
  updatedAt: "2026-12-21T10:00:00Z",
  labels: [],
  assignees: [],
  body: "It takes four seconds with 900 projects.",
  comments: [],
} as unknown as IssueDetail;
const runs: RunInput[] = [];
const options: Parameters<typeof startHost>[0] = {
  database: project.database,
  assets: repoPath("dist"),
  references: {
    pull: async () => pull,
    issue: async () => {
      throw Error("Sign in to GitHub with gh auth login, then retry.");
    },
  },
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "text", value: "Done with turn " + runs.length + "." });
  },
};
let host = startHost(options);
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  const searches: string[] = [];
  await page.route("**/api/pulls", async (route) => {
    const [, filters] = route.request().postDataJSON() as [string, PullFilters];
    searches.push(filters.search);
    await route.fulfill({ json: { repository, rows: [pull], total: 1, next: null } });
  });
  await page.route("**/api/issueList", (route) =>
    route.fulfill({ json: { repository, rows: [issue], next: null } }),
  );
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const providers = { codex: true, claude: true };
    await route.fulfill({ response, json: { ...(await response.json()), providers } });
  });
  await page.goto(host.url);
  const composer = page.getByLabel("Message agent");
  const menu = page.getByRole("listbox", { name: "Suggestions" });
  const chips = composer.locator(".chat-mention");
  const shot = (name: string) => page.screenshot({ path: join(shots, name + ".png") });
  const send = async () => {
    const count = runs.length;
    await page.getByRole("button", { name: "Send message" }).click();
    await page.getByText(`Done with turn ${count + 1}.`, { exact: true }).waitFor();
    return runs[count].prompt;
  };

  // # finds pull requests and issues by number and by word.
  await composer.click();
  await page.keyboard.type("Review #");
  await menu.getByRole("option").nth(1).waitFor();
  assert.deepEqual(await menu.locator(".group").allInnerTexts(), ["Pull requests", "Issues"]);
  await shot("references");
  await page.keyboard.type("7");
  await menu.getByRole("option", { selected: true }).filter({ hasText: "#7" }).waitFor();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  await page.keyboard.press("Backspace");
  await page.keyboard.type("trim");
  await menu.getByRole("option", { selected: true }).filter({ hasText: "#12" }).waitFor();
  await page.keyboard.press("Enter");
  assert.equal(await draftOf(composer), `Review [#12 Trim the query draft](${pull.url}) `);
  assert.deepEqual(await chips.allInnerTexts(), ["#12 Trim the query draft"]);

  // @ finds threads, projects and models next to files.
  await page.keyboard.type("like @keyboard");
  await menu
    .getByRole("option")
    .filter({ hasText: "Add keyboard shortcuts" })
    .waitFor({ state: "detached" });
  await page.keyboard.press("Control+Backspace");
  // A name finds a file in any folder. A folder lists what is in it.
  await page.keyboard.type("project.t");
  const file = menu.getByRole("option", { name: "project.ts src", exact: true });
  await file.waitFor();
  assert.ok(await file.locator("img").getAttribute("src"));
  await shot("files");
  for (const _ of "project.t") await page.keyboard.press("Backspace");
  await page.keyboard.type("src");
  await menu.getByRole("option", { name: "src/", exact: true }).click();
  await file.waitFor();
  while (!(await draftOf(composer)).endsWith("@")) await page.keyboard.press("Backspace");
  await menu.locator(".group").filter({ hasText: "Models" }).waitFor();
  await shot("names");
  await page.keyboard.type("orb");
  await menu.getByRole("option", { selected: true }).filter({ hasText: root }).waitFor();
  await page.keyboard.press("Tab");
  await page.keyboard.type("with @opus:claude");
  await menu.getByRole("option", { selected: true }).filter({ hasText: "Opus" }).waitFor();
  await page.keyboard.press("Enter");
  await shot("chips");
  assert.equal(await chips.count(), 3);

  // A chip goes with one Backspace and comes back with undo.
  const three = await draftOf(composer);
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  assert.equal(await chips.count(), 2);
  await page.keyboard.press("Control+z");
  while ((await draftOf(composer)) !== three) await page.keyboard.press("Control+z");
  assert.equal(await chips.count(), 3);

  const first = await send();
  assert.ok(first.includes("Trims the query before matching."), first);
  assert.ok(first.includes("branch `trim-query` into `main`"));
  assert.ok(first.includes('Referenced project "orbit": `' + root + "`"));
  assert.match(first, /Referenced model "Opus[^"]*": provider `claude`/);
  assert.ok(!first.includes("wcb:"), first);
  assert.deepEqual(runs[0].folders, [root]);
  assert.equal(await draftOf(composer), "");
  await page.locator(".chat-user .chat-mention").nth(2).waitFor();
  await shot("sent");

  // Another thread can mention this one and gets its conversation. A failed lookup still sends.
  await page.getByRole("button", { name: "Add keyboard shortcuts", exact: true }).click();
  await composer.click();
  await page.keyboard.type("Continue @project search");
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Continue @improve");
  await menu.getByRole("option", { selected: true }).filter({ hasText: "Improve" }).waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.type("and #7");
  await menu.getByRole("option", { selected: true }).filter({ hasText: "#7" }).waitFor();
  await page.keyboard.press("Enter");
  const second = await send();
  assert.ok(second.includes('Referenced thread "Improve project search" in project "orbit"'), second);
  assert.ok(second.includes("What happens when the query is empty?"));
  assert.ok(second.includes("assistant: Done with turn 1."));
  assert.ok(second.includes("#7 Search is slow could not be looked up (Sign in to GitHub"));
  assert.ok(second.includes(issue.url));

  // Typing, line breaks, paste, and a copy that keeps a mention.
  await composer.click();
  await page.keyboard.type("one");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("two");
  assert.equal(await draftOf(composer), "one\ntwo");
  await page.evaluate(
    (text) => navigator.clipboard.writeText(text),
    " three\r\nfour " + `[#12 Trim](${pull.url})`,
  );
  await page.keyboard.press("Control+v");
  const pasted = `one\ntwo three\nfour [#12 Trim](${pull.url})`;
  assert.equal(await draftOf(composer), pasted);
  assert.equal(await chips.count(), 1);
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+x");
  assert.equal(await draftOf(composer), "");
  await page.keyboard.press("Control+z");
  assert.equal(await draftOf(composer), pasted);
  await page.keyboard.press("Control+Shift+z");
  assert.equal(await draftOf(composer), "");

  // An IME composes in place, and its Enter does not send.
  const input = await context.newCDPSession(page);
  await page.keyboard.type("say ");
  for (const text of ["k", "か", "かん"])
    await input.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await input.send("Input.insertText", { text: "漢" });
  await page.keyboard.type(" ok");
  assert.equal(await draftOf(composer), "say 漢 ok");
  assert.equal(runs.length, 2);

  // The draft survives another thread, a reload and a new start of the app.
  await page.getByRole("button", { name: "Improve project search", exact: true }).click();
  assert.equal(await draftOf(composer), "");
  await page.getByRole("button", { name: "Add keyboard shortcuts", exact: true }).click();
  assert.equal(await draftOf(composer), "say 漢 ok");
  await page.waitForRequest("**/api/persist").catch(() => {});
  await page.reload();
  assert.equal(await draftOf(composer), "say 漢 ok");
  await host.close();
  host = startHost(options);
  await page.goto(host.url);
  assert.equal(await draftOf(composer), "say 漢 ok");

  assert.deepEqual(errors, []);
  console.log("Composer checks passed. Searches: " + JSON.stringify(searches));
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  console.error(errors);
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
