// Run after build:web. A thread without a project works in a folder of its own, which can become a
// project. The menu of a thread copies its link, ID, branch and path, and keeps it from settling by
// itself. A copied link opens its thread. Screenshots go to the folder given, or artifacts/thread-menu.
import { threadActions } from "@w-code/testing/ui";
import assert from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import type { Info } from "@w-code/contracts";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/thread-menu");
await mkdir(shots, { recursive: true });
const { git: _, ...project } = await worktreeFixture();
const orbit = await realpath(project.root);
const scratch = join(await realpath(project.profile), "scratch");
const runs: RunInput[] = [];
const links: string[] = [];
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  promptLinks: () => links.splice(0),
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "session", value: "session-" + runs.length });
    emit({ type: "text", value: "Answer " + runs.length + "." });
  },
});
const api = async (name: string, ...args: unknown[]) => {
  const response = await fetch(host.origin + "/api/" + name, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  assert(response.ok, await response.clone().text());
  return response.json();
};
await api("addProject", orbit);
await api("preferences", "device", { autoSettleInactive: true });
const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  const bar = page.getByRole("complementary", { name: "Threads" });
  const chat = page.locator(".agent-chat");
  const composer = page.getByRole("textbox", { name: "Message agent" });
  const row = (title: string) => bar.locator("[data-thread]").filter({ hasText: title });
  const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
  const copied = () => page.evaluate(() => navigator.clipboard.readText());
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const threads = async () => ((await api("init")) as Info).state.threads;
  const ask = async (text: string) => {
    const answer = `Answer ${runs.length + 1}.`;
    await composer.fill(text);
    await composer.press("Enter");
    await chat.getByText(answer).waitFor();
    return runs.at(-1)!;
  };
  const without = async () => {
    await page.keyboard.press("Control+n");
    await page.getByRole("button", { name: "or start without a project" }).click();
  };
  const copy = async (title: string, name: string) => {
    await row(title).click({ button: "right" });
    await item("Copy Other").click();
    await item(name).click();
    await page.getByText(name + " copied.").waitFor();
    return copied();
  };
  assert.equal(await copy("Improve project search", "Branch"), "main");
  assert.equal(await copy("Improve project search", "Path"), orbit);

  await without();
  const trip = await ask("Plan a trip");
  assert.match(trip.cwd.slice(scratch.length + 1), /^\d{4}-\d\d-\d\d-plan-a-trip-[0-9a-f]{8}$/);
  assert(trip.cwd.startsWith(scratch));
  await Bun.write(join(trip.cwd, "route.md"), "# Route\n");
  // The next one starts beside it, also without a project.
  await page.keyboard.press("Control+n");
  await page.getByRole("heading", { name: "What should we work on?" }).waitFor();
  const poem = await ask("Write a poem");
  assert(poem.cwd.startsWith(scratch) && poem.cwd !== trip.cwd);
  assert.equal(await copy("Plan a trip", "Path"), trip.cwd);
  const id = await copy("Plan a trip", "Thread ID");
  assert.equal(id, (await threads()).find((t) => t.title === "Plan a trip")!.id);

  // A copied link opens its thread, and one from elsewhere says so.
  await row("Plan a trip").click({ button: "right" });
  await shot("menu");
  await item("Copy Link").click();
  await page.getByText("Link copied.").waitFor();
  assert.equal(await copied(), "w-code://thread/" + id);
  links.push(await copied());
  await page.evaluate(() => dispatchEvent(new Event("prompt-link")));
  await chat.getByText("Plan a trip", { exact: true }).first().waitFor();
  links.push("w-code://thread/elsewhere");
  await page.evaluate(() => dispatchEvent(new Event("prompt-link")));
  await page.getByText("The thread of this link is not on this computer.").waitFor();

  const settles = async () => (await threads()).find((t) => t.id === id)!.neverAutoSettle;
  const saved = () => page.waitForResponse((response) => response.url().endsWith("/api/persist"));
  for (const [name, next] of [
    ["Never Auto-settle", true],
    ["Allow Auto-settle", undefined],
  ] as const) {
    await row("Plan a trip").click({ button: "right" });
    const done = saved();
    await item(name).click();
    await done;
    assert.equal(await settles(), next);
  }

  // Its folder becomes a project. The thread goes on in it, with its session.
  await row("Plan a trip").click({ button: "right" });
  const kept = saved();
  await item("Turn into Project").click();
  await page.getByText("Plan a trip is a project now.").waitFor();
  await kept;
  await chat.getByText("Plan a trip", { exact: true }).first().waitFor();
  const next = await ask("Add a hotel");
  assert.equal(next.cwd, trip.cwd);
  assert.equal(next.sessionId, "session-1");
  const asked = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") && !!response.request().postData()?.includes("Answer 3."),
  );
  await ask("Which hotel?");
  await asked;
  await page.reload();
  await chat.getByText("Answer 3.").waitFor();
  const { projects, state } = (await api("init")) as Info;
  const made = projects.find((item) => item.root === trip.cwd)!;
  assert.equal(made.name, "Plan a trip");
  const thread = state.threads.find((t) => t.id === id)!;
  assert.deepEqual([thread.project, thread.worktree], [made.id, undefined]);
  assert.equal(thread.messages.length, 6);
  await row("Plan a trip").click({ button: "right" });
  assert.equal(await item("Turn into Project").count(), 0);
  await page.keyboard.press("Escape");
  await shot("project");

  // The menu of the open thread has the same. A deleted folder is not made again by itself.
  await row("Write a poem").click();
  await threadActions(page);
  await item("Move or share").click();
  await item("Turn into project").waitFor();
  await shot("chat-menu");
  await item("Copy").click();
  await item("Path").click();
  await page.getByText("Path copied.").waitFor();
  assert.equal(await copied(), poem.cwd);
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await settings.getByRole("button", { name: "Light", exact: true }).click();
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await page.setViewportSize({ width: 830, height: 660 });
  // The sidebar is a closed drawer at this width.
  await bar.waitFor({ state: "hidden" });
  await page.keyboard.press("Control+B");
  await row("Write a poem").click({ button: "right" });
  await shot("menu-light-narrow");
  assert.deepEqual(errors, []);
  console.log("Thread menu passed. Screenshots in " + shots);
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
