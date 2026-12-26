// Run after build:web. Imports made-up Claude Code and Codex conversations as threads and
// continues one. Screenshots go to the folder given, or artifacts/import-threads.
import assert from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { runAgentWith, type RunInput } from "@w-code/agents";
import type { Info, Thread } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { ids, savedConversations } from "@w-code/testing/savedConversations";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/import-threads");
await mkdir(shots, { recursive: true });
const project = await fixture();
const orbit = await realpath(project.root);
const comet = join(await realpath(project.profile), "comet");
await mkdir(comet);
await Bun.write(join(comet, "README.md"), "# Comet\n");
const homes = await savedConversations(join(project.profile, "homes"), orbit, comet);
const original = await Bun.file(join(homes.claude, "projects/1", ids.search + ".jsonl")).text();

const runs: RunInput[] = [];
const options = {
  database: project.database,
  assets: repoPath("dist"),
  sessions: homes,
  run: (input: RunInput, emit: Parameters<typeof runAgentWith>[1]) => {
    runs.push(input);
    return runAgentWith(input, emit, [
      process.execPath,
      repoPath("packages/agents/src/fixtures/fake-cli.ts"),
      input.provider,
      "ok",
    ]);
  },
};
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true }));
  let host = startHost(options);
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  await page.getByText("An empty query returns the first ten projects").waitFor();
  const init = async () => {
    const response = await fetch(host.origin + "/api/init", {
      method: "POST",
      headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
      body: "[]",
    });
    return ((await response.json()) as Info).state.threads;
  };

  const openDialog = async () => {
    await page.keyboard.press("Control+Shift+p");
    await page.getByRole("combobox", { name: "Type a command" }).fill("Import Conv");
    await page.getByRole("option", { name: "Import Conversations" }).click();
    return page.getByRole("dialog", { name: "Import conversations" });
  };
  let dialog = await openDialog();
  await dialog.getByText("Case-insensitive project search").waitFor();
  assert.equal(await dialog.getByText("Subagent work").count(), 0);
  assert(await dialog.getByLabel("Plan the old release").isDisabled());
  await page.screenshot({ path: join(shots, "1-list.png") });

  await dialog.getByLabel("Search conversations").fill("comet launch");
  assert.equal(await dialog.locator(".th-import-row").count(), 1);
  await dialog.getByLabel("Search conversations").fill("");
  await dialog.getByLabel("Case-insensitive project search").check();
  await dialog.getByRole("checkbox", { name: comet }).check();
  await page.screenshot({ path: join(shots, "2-chosen.png") });
  await dialog.getByRole("button", { name: "Import 3 conversations" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.getByText("Imported 3 conversations.").waitFor();

  const conversation = page.locator("aside").filter({ hasText: "Search now ignores case." }).last();
  await conversation.getByText("Yes, tags match too.").waitFor();
  assert.equal(await page.getByText("Taken back by a rewind").count(), 0);
  await page.screenshot({ path: join(shots, "3-imported.png") });

  // The first message copies the saved session, the second one resumes the copy.
  const composer = page.getByLabel("Message agent").last();
  await composer.fill("Add a test for that");
  await composer.press("Enter");
  await page
    .locator("p")
    .getByText(/^args=.*--fork-session/)
    .waitFor();
  assert.deepEqual([runs[0].sessionId, runs[0].forkSession, runs[0].cwd], [ids.search, true, orbit]);
  assert.equal(runs[0].prompt, "Add a test for that");
  await composer.fill("And run it");
  await composer.press("Enter");
  await page
    .locator("p")
    .getByText(/^args=.*prompt=And run it/)
    .waitFor();
  assert.deepEqual([runs[1].sessionId, runs[1].forkSession], ["sess-1", false]);
  await page.screenshot({ path: join(shots, "4-continued.png") });

  dialog = await openDialog();
  await dialog.getByText("Case-insensitive project search").waitFor();
  assert(await dialog.getByLabel("Case-insensitive project search").isDisabled());
  assert(await dialog.getByLabel("Fix launch tests").isDisabled());
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  // Everything is there again after a restart, and the saved file was never written.
  let saved: Thread[] = [];
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    saved = await init();
    if (saved.filter((thread) => thread.imported).length === 3) break;
    await Bun.sleep(50);
  }
  await page.close();
  await host.close();
  host = startHost(options);
  saved = await init();
  const search = saved.find((thread) => thread.imported === ids.search)!;
  assert.deepEqual(
    [search.sessionId, search.forkSession, search.messages.length],
    ["sess-1", undefined, 8],
  );
  const tests = saved.find((thread) => thread.imported === ids.tests)!;
  assert.deepEqual([tests.project, tests.sessionId, tests.forkSession], [comet, ids.tests, true]);
  assert.equal(await Bun.file(join(homes.claude, "projects/1", ids.search + ".jsonl")).text(), original);
  assert.deepEqual(errors, []);
  console.log("Imported threads work. Screenshots: " + shots);
});
