// Run after build:web. Exercise the settings and the surfaces they control in a disposable project.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { State } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
import { callOverRequests, choose, tip } from "@w-code/testing/ui";
import { withCleanup } from "../cleanup";

await withCleanup(async (defer) => {
  const project = await fixture();
  defer(() => rm(project.profile, { recursive: true, force: true, maxRetries: 3 }));
  assert.equal(Bun.spawnSync(["git", "init", "-q"], { cwd: project.root }).exitCode, 0);
  const url = "https://github.com/example/orbit/pull/42";
  {
    using db = new Database(project.database);
    const state: State = JSON.parse(
      db.query<{ data: string }, []>("SELECT data FROM projects").get()!.data,
    );
    state.threads[0].messages.at(-1)!.text = "[Review #42](" + url + ")";
    state.threads[1].messages = [{ role: "user", text: "Check the pull request." }];
    state.threads[1].pullRequests = [
      { repository: "example/orbit", number: 42, url, title: "Test link", state: "open", draft: false },
    ];
    db.run("UPDATE projects SET data=?", [JSON.stringify(state)]);
  }
  const spawn = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    run: async (_, emit) => {
      const step = {
        id: "reader",
        name: "Agent",
        subagent: { title: "Review search", started: Date.now(), steps: [] },
      };
      emit({ type: "tool", value: { ...step, status: "running" } });
      await spawn.promise;
      const second = {
        id: "writer",
        name: "Agent",
        subagent: { title: "Write tests", started: Date.now(), steps: [] },
      };
      emit({ type: "tool", value: { ...second, status: "running" } });
      await finish.promise;
      emit({ type: "tool", value: { ...step, status: "completed" } });
      emit({ type: "tool", value: { ...second, status: "completed" } });
      await Bun.write(join(project.root, "src/new.ts"), "export {};\n".repeat(50));
      emit({ type: "text", value: "Wrote fifty lines." });
    },
  });
  defer(() => host.close());
  defer(async () => finish.resolve());
  defer(async () => spawn.resolve());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(12000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await callOverRequests(page);
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), providers: { codex: true } } });
  });
  await page.route("**/api/pull", (route) => route.fulfill({ status: 404, body: "Offline fixture" }));
  await page.context().route(url, (route) => route.fulfill({ body: "Git host" }));
  await page.goto(host.url);
  const input = page.getByLabel("Message agent", { exact: true });
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const row = (id: string) => dialog.locator("#pref-" + id);
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const settings = async () => {
    await input.waitFor();
    await page.keyboard.press("Control+,");
    await button("Diffs & pull requests").click();
  };
  await settings();
  assert.deepEqual(
    await dialog
      .locator(".pref-page .pref-row")
      .evaluateAll((rows) => rows.map((row) => row.id.slice(5))),
    ["diffLayout", "hideWhitespace", "diffFiles", "diffColors", "proactivePanels", "openPullsInApp"],
  );
  if (process.argv[2]) await dialog.screenshot({ path: process.argv[2], animations: "disabled" });
  const layout = row("diffLayout").getByRole("combobox");
  assert.equal(await layout.innerText(), "Stacked");
  assert.equal(await row("diffFiles").getByRole("combobox").innerText(), "Collapsed");
  await layout.click();
  assert.deepEqual(await page.getByRole("option").allTextContents(), ["Stacked", "Split"]);
  await page.keyboard.press("Escape");
  await choose(layout, "split");
  await button("Reset diff layout to default").click();
  assert.equal(await layout.innerText(), "Stacked");
  await choose(layout, "split");
  const whitespace = row("hideWhitespace").getByRole("switch");
  assert.equal(await whitespace.getAttribute("aria-checked"), "true");
  await whitespace.click();
  await button("Reset diff whitespace changes to default").click();
  assert.equal(await whitespace.getAttribute("aria-checked"), "true");
  const colors = row("diffColors").getByRole("combobox");
  assert.equal(await colors.innerText(), "Red & green");
  await choose(colors, "orange-blue");
  await page.locator('.workbench[data-diff-colors="orange-blue"]').waitFor();
  await row("diffColors").getByRole("button", { name: /Reset/ }).click();
  assert.equal(await colors.innerText(), "Red & green");
  const proactive = row("proactivePanels").getByRole("switch");
  assert.equal(await proactive.getAttribute("aria-checked"), "false");
  const inApp = row("openPullsInApp").getByRole("switch");
  assert.equal(await inApp.getAttribute("aria-checked"), "true");
  await inApp.click();
  await button("Close").click();
  const link = page.getByRole("link", { name: "Review #42" });
  const popup = page.waitForEvent("popup");
  await link.click();
  const external = await popup;
  assert.equal(external.url(), url);
  await external.close();
  await settings();
  await inApp.click();
  await proactive.click();
  await button("Close").click();
  await input.fill("Run the review.");
  await tip(page, "Send message").click();
  const agents = page.locator(".pane[aria-label=Subagents]");
  await agents.getByText("Review search").waitFor();
  await agents.getByRole("button", { name: "Close subagents" }).click();
  await agents.waitFor({ state: "detached" });
  await input.focus();
  spawn.resolve();
  await agents.getByText("Write tests").waitFor();
  assert.ok(await input.evaluate((node) => node === document.activeElement));
  await input.focus();
  finish.resolve();
  await agents.waitFor({ state: "detached" });
  const diff = page.getByRole("region", { name: "Turn history" });
  await diff.waitFor();
  assert.ok(await input.evaluate((node) => node === document.activeElement));
  await diff.getByRole("button", { name: "Expand all files" }).click();
  await diff.locator(".patch-code.split").waitFor();
  await diff.getByRole("button", { name: "Close diff" }).click();
  await input.fill("Keep the review closed");
  assert.equal(await diff.count(), 0);
  await link.click();
  await page.getByRole("region", { name: "Pull request detail" }).waitFor();
  await page.reload();
  await diff.waitFor();
  await page
    .locator(".threadbar")
    .getByRole("button", { name: "Add keyboard shortcuts", exact: true })
    .click();
  const linked = page.getByRole("region", { name: "Linked pull requests" });
  await linked.getByRole("button", { name: "Close pull request" }).click();
  await input.fill("Keep this closed too");
  assert.equal(await linked.count(), 0);
  assert.deepEqual(errors, []);
});
console.log("Diff settings, automatic panels, dismissal and persistence passed.");
