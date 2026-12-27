// Run after build:web. The details of a thread are in a card beside the conversation or a
// popover on smaller screens. Screenshots go to the folder given, or
// artifacts/thread-details.
import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { memorySecrets } from "@w-code/connect/secrets";
import { startHost } from "@w-code/server";
import type { Info, State } from "@w-code/contracts";
import { repoPath } from "@w-code/testing/repo";
import { callOverRequests, inLight, threadActions, tip } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";

const shots = resolve(process.argv[2] ?? "artifacts/thread-details");
await mkdir(shots, { recursive: true });
const { git, ...project } = await worktreeFixture();
const base = "origin/release/a-very-long-comparison-branch-that-cannot-fit-in-the-card";
await Bun.write(join(project.root, "large.ts"), "before\n".repeat(23456));
git("add", "large.ts");
git("commit", "-m", "Before");
git("update-ref", "refs/remotes/" + base, "HEAD");
git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/" + base);
await Bun.write(join(project.root, "large.ts"), "after\n".repeat(12345));
git("add", "large.ts");
git("commit", "-m", "After");
await Bun.write(join(project.root, "README.md"), "# Orbit\n");
await Bun.write(join(project.root, "notes.md"), "# Notes\n\nTry the feed.\n");
const linked = "Add keyboard shortcuts";
{
  using db = new Database(project.database);
  const row = db.query<{ data: string }, []>("SELECT data FROM projects").get()!;
  const state: State = JSON.parse(row.data);
  state.detailsHidden = true; // A saved setting from a version that allowed hiding the card.
  const thread = state.threads.find(({ title }) => title === linked)!;
  const orbit = { repository: "example/orbit" };
  const url = "https://github.com/example/orbit/";
  thread.messages = [{ role: "user", text: "Add shortcuts" }];
  thread.pullRequests = [
    {
      ...orbit,
      number: 42,
      title: "Move with the keys",
      url: url + "pull/42",
      state: "open",
      draft: false,
    },
  ];
  thread.issues = [{ ...orbit, number: 17, title: "Keep focus", url: url + "issues/17" }];
  const child = { ...thread, parent: thread.id, pullRequests: undefined, issues: undefined };
  state.threads.push(
    { ...child, id: crypto.randomUUID(), title: "List the shortcuts", agent: "delegate" },
    { ...child, id: crypto.randomUUID(), title: "Which keys are free?", side: true },
  );
  db.run("UPDATE projects SET data=?", [JSON.stringify(state)]);
}
const opened: string[] = [];
const finish = Promise.withResolvers<void>();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  terminal: true,
  chooseFolder: async () => undefined,
  revealEntry: () => {},
  launcher: {
    editors: () => [{ id: "vscode", label: "VS Code" }],
    open: async (id) => void opened.push(id),
    openDefault: () => !!opened.push("default"),
  },
  remote: {
    profile: project.profile,
    bind: { lan: "127.0.0.1", port: 0 },
    machineSecrets: () => memorySecrets(),
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  },
  run: async (_input, emit) => {
    const subagent = { title: "Check shortcuts", started: Date.now(), steps: [] };
    const step = { id: "reader", name: "Agent", subagent };
    emit({ type: "tool", value: { ...step, status: "running" } });
    await finish.promise;
    emit({
      type: "tool",
      value: { ...step, status: "completed", subagent: { ...subagent, finished: Date.now() } },
    });
    emit({ type: "text", value: "Done." });
  },
});
async function api(method: string, ...args: unknown[]) {
  const reply = await fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  assert(reply.ok, await reply.clone().text());
  return reply.json();
}
const { projects }: Info = await api("init");
await api("updateProject", projects[0].id, {
  actions: [{ id: "test", name: "Test", command: "echo tested", icon: "test" }],
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1900, height: 900 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await callOverRequests(page);
  const local = [3000, 4000, 5173, 6006, 8080].map((port) => ({
    port,
    title: port === 3000 ? "Orbit dashboard" : "Very long title ".repeat(10),
    url: "http://localhost:" + port + "/",
  }));
  await page.route("**/api/devServers", (route) => route.fulfill({ json: local }));
  await page.goto(host.url);
  const card = page.getByRole("complementary", { name: "Thread details" });
  const menu = page.getByRole("menu", { name: "Thread actions" });
  const item = (name: string | RegExp) => menu.getByRole("menuitem", { name });
  const branches = page.getByRole("dialog", { name: /branch/i });
  const toggle = page.getByRole("button", { name: "Toggle thread details panel" });
  const previous = card.getByRole("button", { name: /Previous agents/ });
  const panel = page.locator(".pane[aria-label=Subagents]");
  const openAgents = card.getByRole("button", { name: "Open subagents in panel" });
  const shot = (name: string) => page.screenshot({ path: join(shots, name + ".png") });
  const composer = page.getByRole("textbox", { name: "Message agent" });

  // The editor beside the chat leaves no room.
  await page.locator(".tab").first().waitFor();
  assert.equal(await card.count(), 0);
  await toggle.waitFor();
  assert.equal(await page.getByRole("button", { name: /^(Thread actions|Fork thread with context)$/ }).count(), 0);
  // A new thread has no files open.
  await page.keyboard.press("Control+n");
  await page.locator(".agent-chat.draft").waitFor();
  await card.waitFor();
  assert.equal(await toggle.count(), 0);
  assert((await card.boundingBox())!.y < (await page.locator(".chat-compose").boundingBox())!.y);
  await composer.fill("Hello");
  await composer.press("Enter");
  await card.getByRole("heading", { name: "Lineage · 1 running" }).waitFor();
  await card.getByRole("button", { name: /Check shortcuts/ }).waitFor();
  await shot("running");
  await openAgents.click();
  await panel.getByText("Check shortcuts").waitFor();
  finish.resolve();
  await panel.getByRole("button", { name: "Close subagents" }).click();
  await page.locator(".agent-chat").getByText("Done.").waitFor();
  assert.equal(await previous.getAttribute("aria-expanded"), "false");
  await previous.click();
  await card.getByRole("button", { name: /Check shortcuts/ }).click();
  const timeline = page.getByRole("region", { name: "Subagent: Check shortcuts" });
  await timeline.getByRole("button", { name: "Back" }).click();
  await timeline.waitFor({ state: "detached" });
  await card.waitFor();
  const box = (await card.boundingBox())!;
  const lane = (await page.locator(".agent-chat .composer").boundingBox())!;
  assert(box.x >= lane.x + lane.width);
  await composer.press("Control+f");
  const find = page.getByRole("search", { name: "Find in thread" });
  await find.getByRole("textbox").fill("Hello");
  await find.getByText("1/1", { exact: true }).waitFor();
  const bar = (await find.boundingBox())!;
  assert(bar.x + bar.width <= box.x, "Thread details cover the search bar");
  await shot("wide-find");
  await find.getByRole("button", { name: "Close find" }).click();
  assert(await composer.evaluate((el) => el === document.activeElement));
  const changeLabel = "Changes vs " + base + " 12348 added, 23458 removed";
  const totals = card.getByRole("button", { name: changeLabel });
  const servers = card.getByRole("heading", { name: "Servers" });
  const list = card.getByRole("region", { name: "Servers" });
  const checkFit = async () => {
    assert(await card.evaluate((node) => node.scrollWidth <= node.clientWidth));
    assert(await totals.evaluate((node) => node.scrollWidth <= node.clientWidth));
    assert(
      await totals
        .locator("small")
        .evaluate(
          (node) =>
            node.scrollWidth > node.clientWidth && getComputedStyle(node).textOverflow === "ellipsis",
        ),
    );
  };
  await totals.waitFor();
  await servers.waitFor();
  await checkFit();
  const ports = list.getByRole("button", { name: /localhost:/ });
  assert.equal(await ports.count(), 4);
  assert((await ports.nth(1).boundingBox())!.y >= (await ports.first().boundingBox())!.y + 40);
  await list.getByRole("button", { name: "Show 1 more" }).click();
  assert.equal(await ports.count(), 5);
  await list.getByRole("button", { name: "Show less" }).click();
  await shot("wide");
  await totals.locator("small").hover();
  await page
    .getByRole("tooltip")
    .getByText("vs " + base)
    .waitFor();
  await totals.locator("svg").hover();
  const breakdown = page.getByRole("tooltip");
  await breakdown.getByText("Docs").waitFor();
  await breakdown.getByText("Total").waitFor();
  await shot("changes");
  assert.equal(await toggle.count(), 0);
  await page.keyboard.press("Escape");
  await card.waitFor();

  // The first row is this machine, and lists the ones of W Connect.
  const machine = card.getByRole("button").first();
  const name = (await machine.innerText()).trim();
  await machine.click();
  assert(await page.getByRole("menuitemradio", { name, exact: true }).isChecked());
  await page.getByRole("menuitem", { name: "Add a machine…" }).waitFor();
  await shot("machines");
  await page.keyboard.press("Escape");

  // The card takes the place of the buttons in the header.
  assert.equal(await tip(page, "Open project in…").count(), 0);
  const sent = () => page.waitForResponse((reply) => reply.url().endsWith("/api/openIn"));
  let reply = sent();
  await card.getByRole("button", { name: "Open in VS Code" }).click();
  await reply;
  await card.getByRole("button", { name: "Open in", exact: true }).click();
  await shot("open-in");
  reply = sent();
  await page.getByRole("menuitem", { name: /^File/ }).click();
  await reply;
  assert.deepEqual(opened, ["vscode", "default"]);
  await card.getByRole("button", { name: "Project actions" }).click();
  await page.getByRole("menuitem", { name: "Edit actions…" }).waitFor();
  await page.keyboard.press("Escape");

  await page.locator(".threadbar").getByRole("button", { name: linked, exact: true }).click();
  await card.getByRole("button", { name: "#42: Move with the keys" }).waitFor();
  await card.getByRole("button", { name: /^Issue .*Keep focus/ }).waitFor();
  await previous.click();
  await card.getByRole("button", { name: "List the shortcuts" }).waitFor();
  await card.getByRole("heading", { name: "Side chats" }).waitFor();
  await card.getByRole("button", { name: "Which keys are free?" }).waitFor();
  await shot("links");
  await card.getByRole("button", { name: /^main/ }).click();
  await branches.waitFor();
  await shot("branches");
  await page.keyboard.press("Escape");
  await threadActions(page);
  assert.equal(await item(/^Changes/).count(), 0);
  await item("Fork thread with context").waitFor();
  assert.equal(await item(/(Hide|Show) thread details/).count(), 0);
  await page.keyboard.press("Escape");
  await card.waitFor();

  const changes = card.getByRole("button", { name: /^Changes/ });
  await servers.dragTo(changes);
  assert((await servers.boundingBox())!.y < (await changes.boundingBox())!.y);
  await changes.click({ button: "right" });
  await page.getByRole("menuitemcheckbox", { name: "Servers" }).click();
  await page.keyboard.press("Escape");
  await servers.waitFor({ state: "detached" });
  await changes.click({ button: "right" });
  const reset = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/preferences") &&
      response.request().postData()?.includes('"threadDetails"') === true,
  );
  await page.getByRole("menuitem", { name: "Reset to default" }).click();
  await reset;
  await servers.waitFor();
  await inLight(page, host.url, async () => {
    if (await page.locator(".sidebar-shade").isVisible()) await page.keyboard.press("Control+B");
    assert.equal(await card.count(), 0);
    await toggle.click();
    await totals.waitFor();
    await servers.waitFor();
    await checkFit();
    await previous.click();
    await card.getByRole("button", { name: "List the shortcuts" }).waitFor();
    await shot("popover");
    await openAgents.click();
    const listed = panel.getByRole("button", { name: /List the shortcuts/ });
    await listed.click({ trial: true });
    await panel.getByRole("button", { name: "Close subagents" }).click();
    await toggle.click();
    await card.getByRole("button", { name: /^main/ }).click();
    await branches.waitFor();
    await page.keyboard.press("Escape");
    await toggle.click();
    await card.waitFor();
    await toggle.click();
    await card.waitFor({ state: "detached" });
    await toggle.click();
    await card.waitFor();
    await page.setViewportSize({ width: 1900, height: 900 });
    await toggle.waitFor({ state: "detached" });
    await page.locator(".th-details-lane > .th-details").waitFor();
    await page.setViewportSize({ width: 620, height: 800 });
    await toggle.waitFor();
    assert.equal(await card.count(), 0);
    await toggle.click();
    await card.waitFor();
    await page.keyboard.press("Escape");
    await card.waitFor({ state: "detached" });
    await page.setViewportSize({ width: 360, height: 640 });
    await toggle.click();
    await totals.waitFor();
    await servers.waitFor();
    await checkFit();
    await shot("small");
    await openAgents.click();
    await listed.click({ trial: true });
    await panel.getByRole("button", { name: "Close subagents" }).click();
    await page.setViewportSize({ width: 620, height: 800 });
    await threadActions(page);
    await item(changeLabel).waitFor();
    await item("Open in").hover();
    await page.getByRole("menuitem", { name: "VS Code" }).waitFor();
    await shot("narrow");
    await item("Copy").hover();
    await page.getByRole("menuitem", { name: "Thread ID" }).waitFor();
    await shot("copy");
    await item("More").hover();
    await page.getByRole("menuitem", { name: "Turn history" }).waitFor();
    await item(/^main/).click();
    await branches.waitFor();
    await page.keyboard.press("Escape");
  });
  // Git reads the folder until this answer, and Windows would not remove it before.
  const read = page.waitForEvent("requestfinished", (request) =>
    request.url().endsWith("/api/publishState"),
  );
  await card.getByRole("button", { name: /^Changes/ }).click();
  await page.getByText("notes.md").first().waitFor();
  await read;
  assert.deepEqual(errors, []);
  console.log("Verified thread details, change totals, agent timelines and the narrow popover.");
} finally {
  finish.resolve();
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
