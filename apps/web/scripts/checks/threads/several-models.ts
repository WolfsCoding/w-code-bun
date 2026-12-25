// Run after build:web. Sends one prompt to three models in a Git project and in one without.
// Screenshots go to the folder given, or artifacts/several-models.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { draftOf } from "@w-code/testing/ui";
import { fixture } from "@w-code/testing/fixture";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/several-models");
await mkdir(shots, { recursive: true });
const browser = await chromium.launch();

async function check(repository?: Awaited<ReturnType<typeof worktreeFixture>>) {
  const project = repository ?? (await fixture());
  const runs: RunInput[] = [];
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    run: async (input, emit) => {
      runs.push(input);
      emit({ type: "status", value: "running" });
      await Bun.write(join(input.cwd, "answer.txt"), input.model!);
      emit({ type: "text", value: "Tests by " + input.model + "." });
    },
  });
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  try {
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(host.url);
    const composer = page.getByRole("textbox", { name: "Message agent" });
    const trigger = page.locator("button.model");
    const model = (name: string) => page.getByRole("option", { name });

    // A thread with messages takes one model.
    await trigger.click();
    await model("GPT-6.2 Sol").click({ modifiers: ["Shift"] });
    assert.equal(await page.getByRole("option", { selected: true }).count(), 1);
    await page.keyboard.press("Escape");

    await page.keyboard.press("Control+n");
    await page.locator(".agent-chat.draft").waitFor();
    await composer.fill("Add tests for search");
    await trigger.click();
    await model("GPT-6.3 Astra").click();
    await model("GPT-6.2 Sol").click({ modifiers: ["Shift"] });
    await page.getByRole("button", { name: "Claude Code", exact: true }).click();
    await model("Opus 5.5").click({ modifiers: ["Shift"] });
    await model("Fable 5.2").click({ modifiers: ["Shift"] });
    await model("Fable 5.2").click({ modifiers: ["Shift"] });
    await trigger.getByText("3 models").waitFor();
    if (repository) await page.screenshot({ path: join(shots, "1-picker.png") });
    await page.keyboard.press("Escape");
    await composer.press("Enter");
    await page.getByText("Started 3 threads.").waitFor();
    assert.equal(await draftOf(composer), "");
    const rows = page.locator(".threadbar .tb-row", { hasText: "Add tests for search" });
    await rows.nth(2).waitFor();
    assert.equal(await rows.count(), 3);
    await page.waitForFunction(() => document.querySelectorAll('[data-status="Done"]').length === 3);
    await page.screenshot({ path: join(shots, repository ? "2-threads.png" : "3-no-git.png") });

    assert.deepEqual(runs.map((run) => run.model).sort(), [
      "claude-opus-5-5",
      "gpt-6.2-sol",
      "gpt-6.3-astra",
    ]);
    const folders = new Set(runs.map((run) => run.cwd));
    if (repository) {
      assert.equal(folders.size, 3);
      assert(!existsSync(join(project.root, "answer.txt")));
      for (const { cwd, model } of runs)
        assert.equal(await Bun.file(join(cwd, "answer.txt")).text(), model);
      const branches = repository.git("branch", "--list", "add-tests-*", "--format=%(refname:short)");
      assert.deepEqual(branches.split("\n"), [
        "add-tests-for-search-claude-opus-5-5",
        "add-tests-for-search-gpt-6-2-sol",
        "add-tests-for-search-gpt-6-3-astra",
      ]);
      await rows.first().locator(".tb-open").click();
      await page.locator("p", { hasText: /^Tests by / }).waitFor();
    } else assert.equal(folders.size, 1);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    await host.close();
    // The project and its worktrees are in the profile folder too.
    await rm(project.profile, { recursive: true, force: true });
  }
}
try {
  await check(await worktreeFixture());
  await check();
  console.log("Several models work. Screenshots: " + shots);
} finally {
  await browser.close();
}
