// Run after build:web. Moves a thread with a side chat to another project, continues it there and
// deletes it. Screenshots go to the folder given, or artifacts/move-project.
import assert from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import type { Info } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/move-project");
await mkdir(shots, { recursive: true });
const project = await fixture();
const orbit = await realpath(project.root);
const comet = join(await realpath(project.profile), "comet");
await mkdir(comet);
await Bun.write(join(comet, "rocket.ts"), "export const launchWindow = 3;\n");

const runs: RunInput[] = [];
let release = Promise.withResolvers<void>();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "status", value: "running" });
    emit({ type: "session", value: "session-" + runs.length });
    if (input.prompt.endsWith("hold")) await release.promise;
    await Bun.write(join(input.cwd, "turn-" + runs.length + ".txt"), "written");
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
await api("addProject", comet);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  const composer = page.getByRole("textbox", { name: "Message agent" });
  const side = page.getByRole("complementary", { name: "Side chat" });
  const row = page.locator(".threadbar .tb-row", { hasText: "Improve project search" });
  const dialog = page.getByRole("dialog", { name: "Move thread to project" });
  const saved = async () => ((await api("init")) as Info).state.threads;
  const persisted = () => page.waitForResponse((r) => r.url().endsWith("/api/persist"));

  // While it runs, the thread stays where it is.
  await composer.fill("Trim the query, then hold");
  await composer.press("Enter");
  await page.getByRole("button", { name: "Stop agent" }).waitFor();
  await row.click({ button: "right" });
  assert(await page.getByRole("menuitem", { name: "Move to Project…" }).isDisabled());
  await page.keyboard.press("Escape");
  release.resolve();
  await page.locator(".agent-chat").getByText("Answer 1.").waitFor();

  await composer.fill("/side What is a tag?");
  await composer.press("Enter");
  await side.getByText("Answer 2.").waitFor();
  await side.getByRole("button", { name: "Close side chat" }).click();
  await page.keyboard.press("Control+Shift+e");
  await page.getByText("turn-1.txt").first().waitFor();

  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to Project…" }).click();
  await dialog.getByText(orbit).waitFor();
  assert.equal(await dialog.getByRole("radio").count(), 2);
  await dialog.getByRole("radio", { name: /comet/ }).check();
  await page.screenshot({ path: join(shots, "1-dialog.png") });
  await dialog.getByRole("searchbox").fill("nothing");
  await dialog.getByText("No matching projects.").waitFor();
  assert(await dialog.getByRole("button", { name: "Move thread" }).isDisabled());
  await dialog.getByRole("searchbox").fill("COM");
  let persist = persisted();
  await dialog.getByRole("button", { name: "Move thread" }).click();
  await page.getByText("Moved to comet.").waitFor();
  await persist;

  // The conversation is there, and the files are the other project's.
  await page.locator(".agent-chat").getByText("Answer 1.").waitFor();
  await page.keyboard.press("Control+Shift+e");
  await page.getByText("rocket.ts").first().waitFor();
  assert.equal(await page.getByText("turn-1.txt").count(), 0);
  await page.screenshot({ path: join(shots, "2-moved.png") });
  await page.reload();
  await page.locator(".agent-chat").getByText("Answer 1.").waitFor();

  persist = persisted();
  await composer.fill("Go on here");
  await composer.press("Enter");
  await page.locator(".agent-chat").getByText("Answer 3.").waitFor();
  assert.equal(runs[2].cwd, comet);
  assert.equal(runs[2].sessionId, undefined);
  assert.match(runs[2].prompt, /Trim the query[\s\S]*Answer 1\.[\s\S]*Go on here$/);
  assert(await Bun.file(join(orbit, "turn-1.txt")).exists());
  await composer.fill("And once more");
  await composer.press("Enter");
  await page.locator(".agent-chat").getByText("Answer 4.").waitFor();
  assert.equal(runs[3].sessionId, "session-3");
  // Only what was sent here can be rewound here.
  const sent = (text: string) =>
    page
      .locator(".chat-user", { hasText: text })
      .getByRole("button", { name: "Rewind Conversation", includeHidden: true });
  assert.equal(await sent("Go on here").count(), 1);
  assert.equal(await sent("Trim the query").count(), 0);
  await page.screenshot({ path: join(shots, "3-continued.png") });

  await page.getByRole("button", { name: "Side chats" }).click();
  await page.getByRole("menuitemradio", { name: /What is a tag/ }).click();
  await side.getByRole("textbox", { name: "Message side chat" }).fill("And here?");
  await page.keyboard.press("Enter");
  await side.getByText("Answer 5.").waitFor();
  assert.equal(runs[4].cwd, comet);
  await persist;

  // From the command palette, without a project.
  await side.getByRole("button", { name: "Close side chat" }).click();
  await page.keyboard.press("Control+Shift+p");
  await page.getByRole("combobox", { name: "Type a command" }).fill("Move to project");
  await page.keyboard.press("Enter");
  await dialog.getByRole("radio", { name: "No project" }).check();
  const scratchSave = (matches: (threads: unknown[], removed: string[]) => boolean) =>
    page.waitForResponse((r) => {
      if (!r.url().endsWith("/api/persist")) return false;
      const [state, [loaded], , removed] = r.request().postDataJSON();
      return loaded?.endsWith("scratch") && matches(state.threads, removed);
    });
  const arrived = scratchSave((threads) => threads.length > 0);
  await dialog.getByRole("button", { name: "Move thread" }).click();
  await page.getByText("Moved to No project.").waitFor();
  await composer.fill("Last one");
  await composer.press("Enter");
  await page.locator(".agent-chat").getByText("Answer 6.").waitFor();
  assert.equal(dirname(runs[5].cwd), join(await realpath(project.profile), "scratch"));

  // Deleting it takes what was recorded in every folder it worked in.
  const turns = () => {
    using db = new Database(project.database, { readonly: true });
    return db.query<{ scope: string }, []>("SELECT DISTINCT scope FROM turns").all().length;
  };
  assert.equal(turns(), 3);
  await arrived;
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete Thread" }).click();
  const gone = scratchSave((_, removed) => removed.length > 0);
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await row.waitFor({ state: "detached" });
  await gone;
  assert.equal(turns(), 0);
  assert.equal((await saved()).filter((thread) => thread.moved).length, 0);
  assert.deepEqual(errors, []);
  console.log("Moving threads works. Screenshots: " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
