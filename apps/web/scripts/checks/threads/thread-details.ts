// Run after build:web. The details of a thread are in a card beside the conversation, and in the
// thread's menu where the card has no room or is hidden. Screenshots go to the folder given, or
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
import { inLight, tip } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";

const shots = resolve(process.argv[2] ?? "artifacts/thread-details");
await mkdir(shots, { recursive: true });
const { git: _, ...project } = await worktreeFixture();
await Bun.write(join(project.root, "README.md"), "# Orbit\n");
await Bun.write(join(project.root, "notes.md"), "# Notes\n\nTry the feed.\n");
const linked = "Add keyboard shortcuts";
{
  using db = new Database(project.database);
  const row = db.query<{ data: string }, []>("SELECT data FROM projects").get()!;
  const state: State = JSON.parse(row.data);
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
  run: async (_input, emit) => emit({ type: "text", value: "Done." }),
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
  await page.goto(host.url);
  const card = page.getByRole("complementary", { name: "Thread details" });
  const menu = page.getByRole("menu", { name: "Thread actions" });
  const item = (name: string | RegExp) => menu.getByRole("menuitem", { name });
  const branches = page.getByRole("dialog", { name: /branch/i });
  const actions = tip(page, "Thread actions");
  const shot = (name: string) => page.screenshot({ path: join(shots, name + ".png") });
  const composer = page.getByRole("textbox", { name: "Message agent" });

  // The editor beside the chat leaves no room.
  await page.locator(".tab").first().waitFor();
  assert.equal(await card.count(), 0);
  // A new thread has no files open.
  await page.keyboard.press("Control+n");
  await page.locator(".agent-chat.draft").waitFor();
  assert.equal(await card.count(), 0);
  await composer.fill("Hello");
  await composer.press("Enter");
  await page.locator(".agent-chat").getByText("Done.").waitFor();
  await card.waitFor();
  const box = (await card.boundingBox())!;
  const lane = (await page.locator(".agent-chat .composer").boundingBox())!;
  assert(box.x >= lane.x + lane.width);
  const counts = "3 added, 2 removed";
  await card.getByRole("button", { name: "Changes Uncommitted " + counts }).waitFor();
  await shot("wide");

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
  await card.getByRole("button", { name: "List the shortcuts" }).waitFor();
  await card.getByRole("button", { name: "Which keys are free?" }).waitFor();
  await shot("links");
  await card.getByRole("button", { name: /^main/ }).click();
  await branches.waitFor();
  await shot("branches");
  await page.keyboard.press("Escape");
  await actions.click();
  assert.equal(await item(/^Changes/).count(), 0);
  await item("Hide thread details").click();
  await card.waitFor({ state: "detached" });
  await actions.click();
  await item(/^Changes/).waitFor();
  await item("Show thread details").click();
  await card.waitFor();

  const servers = card.getByRole("button", { name: "Servers" });
  const changes = card.getByRole("button", { name: /^Changes/ });
  await servers.dragTo(changes);
  assert((await servers.boundingBox())!.y < (await changes.boundingBox())!.y);
  await changes.click({ button: "right" });
  await page.getByRole("menuitemcheckbox", { name: "Servers" }).click();
  await page.keyboard.press("Escape");
  await servers.waitFor({ state: "detached" });
  await changes.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Reset to default" }).click();
  await servers.waitFor();
  await inLight(page, host.url, async () => {
    if (await page.locator(".sidebar-shade").isVisible()) await page.keyboard.press("Control+B");
    assert.equal(await card.count(), 0);
    await actions.click();
    await item("Changes " + counts).waitFor();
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
  console.log("The details were beside the conversation, and in the menu without room for them.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
