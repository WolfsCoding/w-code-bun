// Run after "bun run build:web". Set WCB_THREADBAR_SHOTS for optional captures of the Orbit fixture.
import assert from "node:assert/strict";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { createThread } from "../../../src/app/state";
import type { State } from "@w-code/contracts";
import type { PullPage } from "@w-code/pulls/model";
import type { IssuePage } from "@w-code/issues/types";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
const finish = Promise.withResolvers<void>();
const fail = Promise.withResolvers<void>();
const retry = Promise.withResolvers<void>();
const commandPrompt = "Read notes and ask before running tests";
const retryPrompt = "Run the checks again";
const stopPrompt = "Keep checking until I stop";
const maskedPrompt = "Report a provider error that looks like a stop";
const assertion = "Fixture assertion failed";
const questionPrompt = "Review the update";
const question = "Which fields should match?";
let questionRuns = 0;
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async ({ prompt, signal, ask }, emit) => {
    emit({ type: "status", value: "running" });
    if (prompt.endsWith(questionPrompt)) {
      questionRuns++;
      const answer = await ask!({
        id: "fields",
        name: "AskUserQuestion",
        detail: "",
        questions: [{ question, options: [{ label: "Names and tags" }, { label: "Names only" }] }],
      });
      if (signal.aborted) return;
      assert.equal(answer.answers?.[question], "Names and tags");
      const decision = await ask!({ id: "edit", name: "Edit", detail: "src/search.ts" });
      assert(decision.allow);
      const edit = await ask!({
        id: "replacement",
        name: "Edit",
        detail: JSON.stringify({
          file_path: "src/search.ts",
          old_string: "if (!term) {",
          new_string: "if (term.length === 0) {",
        }),
      });
      assert(edit.allow);
      emit({ type: "text", value: "Search options confirmed." });
      return;
    }
    const command = { id: "test", name: "Command", detail: "bun test" };
    if (prompt.endsWith(commandPrompt)) {
      emit({
        type: "tool",
        value: { id: "read", name: "Read", detail: "notes.md", status: "completed" },
      });
      emit({ type: "tool", value: { ...command, status: "failed", exitCode: 1, output: assertion } });
      await fail.promise;
      throw Error(assertion);
    }
    if (prompt.endsWith(maskedPrompt)) {
      emit({ type: "text", value: "Checking the provider." });
      throw Error("Stopped");
    }
    if (prompt.endsWith(stopPrompt)) {
      emit({ type: "tool", value: { ...command, status: "running" } });
      if (!signal.aborted)
        await new Promise<void>((done) =>
          signal.addEventListener("abort", () => done(), { once: true }),
        );
      return;
    }
    if (prompt.endsWith(retryPrompt)) {
      await retry.promise;
      emit({ type: "text", value: "All checks passed." });
      return;
    }
    await finish.promise;
    emit({ type: "text", value: "All keyboard tests passed." });
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") errors.push(error.message);
  });
  page.setDefaultTimeout(4000);
  const shots = process.env.WCB_THREADBAR_SHOTS;
  const shot = async (name: string) => {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  let scenario: "empty" | "sample" | "saved" | "reference" = "empty";
  let original: State | undefined;
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    original ??= structuredClone(data.state as State);
    if (scenario !== "saved") data.state = structuredClone(original);
    const state: State = data.state;
    const [main, second, third, fourth, fifth] = state.threads;
    if (scenario === "empty") {
      state.threads = [];
      state.current = null;
      // Started without a folder, so no thread is made for one.
      delete data.startProject;
    } else if (scenario === "reference") {
      main.title = "Can you make search ignore case and extra spaces? Include tags in the results too.";
      main.unread = true;
      main.pinned = false;
      state.threads = [main];
    } else if (scenario === "sample") {
      // The drag check below needs the renamed thread first in creation order.
      state.threads.forEach((thread, index) => {
        thread.createdAt = Date.now() - index * 1000;
      });
      second.provider = "claude";
      third.draft = "Please add timeline filters";
      fourth.messages = [{ role: "error", text: "The color test failed" }];
      fourth.unread = true;
      fifth.unread = true;
      const settled = Array.from({ length: 14 }, (_, i) => ({
        ...createThread("codex", main),
        title: "Release checklist " + (i + 1),
        settled: true,
        settledAt: Date.now() - (i + 1) * 3600000,
      }));
      state.threads.push(...settled);
    }
    await route.fulfill({ response, json: { ...data, providers: { codex: true, claude: true } } });
  });
  // The host keeps threads this page was not shown. Its next save deletes the ones named here.
  let hidden: string[] = [];
  await page.route("**/api/persist", (route) => {
    const [state, projects, partial, removed = []] = route.request().postDataJSON();
    const postData = JSON.stringify([state, projects, partial, [...removed, ...hidden]]);
    hidden = [];
    return route.continue({ postData });
  });
  const bar = page.locator(".threadbar");
  const repository = "example/orbit";
  const shared = { repository, author: "maya", updatedAt: new Date().toISOString(), labels: [] };
  const pullTitle = "Improve keyboard navigation in search";
  const issueTitle = "Preserve focus after switching projects";
  const pulls: PullPage = {
    service: "GitHub",
    repository,
    total: 1,
    next: null,
    rows: [
      {
        ...shared,
        number: 42,
        title: pullTitle,
        url: "https://github.com/example/orbit/pull/42",
        state: "open",
        draft: false,
        additions: 12,
        deletions: 3,
        review: null,
        checks: null,
        conflicts: false,
      },
    ],
  };
  const issues: IssuePage = {
    service: "GitHub",
    creates: false,
    repository,
    next: null,
    rows: [
      {
        ...shared,
        number: 17,
        title: issueTitle,
        url: "https://github.com/example/orbit/issues/17",
        state: "OPEN",
        stateReason: null,
        createdAt: shared.updatedAt,
        closedAt: null,
        assignees: [],
        commentCount: 0,
      },
    ],
  };
  // Exercise the real page callbacks without contacting GitHub.
  await page.route(/\/api\/(pull|issue)/, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/pulls") return route.fulfill({ json: pulls });
    if (path === "/api/issueList") return route.fulfill({ json: issues });
    errors.push("Unexpected forge call " + path);
    return route.abort();
  });
  const search = bar.getByRole("searchbox");
  const row = (name: string) => bar.getByRole("button", { name, exact: true });
  const link = (name: string) =>
    page.getByRole("navigation", { name: "Pages" }).getByRole("button", { name, exact: true });
  const option = (name: string) =>
    bar.getByText(name, { exact: true }).and(bar.locator(".tb-menu button"));
  const current = bar.locator(".current .tb-title");
  const first = "Improve project search",
    second = "Add keyboard shortcuts",
    third = "Build the activity feed";
  const restart = async () => {
    await page.reload();
    await bar.waitFor();
    await bar.locator(".current").waitFor();
    await page.evaluate(() => document.fonts.ready);
  };
  await page.goto(host.url);
  await page.getByText("What should we build in orbit?").waitFor();
  await shot("empty");
  await bar.locator(".tb-new").filter({ hasText: "New Thread" }).click();
  await page.getByLabel("Message agent").and(page.locator(":focus")).waitFor();
  scenario = "reference";
  await restart();
  await shot("matched");
  scenario = "sample";
  await restart();
  scenario = "saved";
  await shot("workbench");
  const style = (selector: string, property: string) =>
    bar
      .locator(selector)
      .first()
      .evaluate((el, key) => getComputedStyle(el).getPropertyValue(key), property);
  assert.notEqual(
    await style(".current", "background-color"),
    await style(".thread:not(.current)", "background-color"),
  );
  assert.equal(
    await bar.locator(".current").evaluate((node) => getComputedStyle(node, "::after").width),
    "3px",
  );
  assert.equal(await style(".current .tb-title", "font-weight"), "500");
  assert.equal(await style(".current .tb-title", "font-size"), "14px");
  assert.equal(await style(".current", "height"), "54px");
  assert.equal(await style(".tb-heading", "line-height"), "20px");
  assert.equal(await style(".tb-search input", "font-size"), "13px");
  assert(await bar.locator(".tb-list").evaluate((node) => node.scrollWidth === node.clientWidth));
  assert.equal(await bar.getByLabel("Unsent draft").count(), 1);
  assert.equal(await bar.locator('[data-status="Done"]').count(), 1);
  assert.equal(await bar.locator('[data-status="Failed"]').count(), 1);
  await row(second).hover();
  assert.equal(await style(".tb-row:hover", "background-color"), "rgba(255, 255, 255, 0.08)");
  assert.equal(await style(".tb-row:hover .tb-tools", "opacity"), "1");
  await shot("hover");
  await row(second).click({ button: "right" });
  await shot("context");
  await option("Pin").click();
  assert.equal(await bar.locator('[data-section="Pinned"]').count(), 2);
  await bar.getByText("Undo").click();
  assert.equal(await bar.locator('[data-section="Pinned"]').count(), 1);
  await row(second).click({ modifiers: ["Control"] });
  await row(third).click({ modifiers: ["Shift"] });
  assert.equal(await bar.locator(".tb-selected").count(), 2);
  await row(third).click({ button: "right" });
  await option("Settle").click();
  assert.equal(await bar.locator(".tb-toggle").textContent(), "Settled16");
  await page.keyboard.press("Control+z");
  await row(second).waitFor();
  await search.fill("checklist");
  assert.equal(await bar.locator(".tb-open").count(), 10);
  await bar.getByText("Show 4 more").click();
  assert.equal(await bar.locator(".tb-open").count(), 14);
  await shot("long-list");
  await row("Release checklist 1").click({ button: "right" });
  await option("Archive Thread").click();
  await row("Release checklist 1").waitFor({ state: "detached" });
  assert.equal(await bar.locator(".tb-toggle", { hasText: "Archived" }).count(), 0);
  await bar.getByText("Undo").click();
  await row("Release checklist 1").waitFor();
  await search.fill("no results for this");
  await bar.getByText("No matching threads").waitFor();
  await search.fill("timeline filters");
  await search.press("ArrowDown");
  assert(await row(third).evaluate((el) => el === document.activeElement));
  await search.press("Escape");
  await search.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  assert(await row(second).evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Enter");
  await page.getByLabel("Message agent").fill("Run keyboard tests");
  await page.getByLabel("Send message", { exact: true }).click();
  await bar.locator('[data-status="Working"]').waitFor();
  assert.equal(await style('.tb-time[data-status="Working"]', "color"), "rgb(117, 170, 255)");
  assert.equal(await style(".tb-time .tb-spin", "color"), "rgb(117, 170, 255)");
  const bottomSections = bar.locator(".tb-space ~ .tb-section > .row > .tb-toggle > .clip");
  assert.deepEqual((await bottomSections.allTextContents()).slice(-2), ["Working", "Settled"]);
  await shot("working-open");
  await row(first).click();
  await page.mouse.move(600, 150);
  await shot("working");
  finish.resolve();
  await bar.locator('[data-status="Done"]').nth(1).waitFor();
  const year = bar.getByRole("img", { name: "1 message in the past year" });
  await year.waitFor();
  assert.equal(await bar.locator(".tb-activity summary, .tb-scale").count(), 0);
  const today = year.locator("div").first().locator("span").last();
  assert.equal(await today.getAttribute("data-level"), "4");
  assert.match((await today.getAttribute("data-tip"))!, /^1 message on /);
  await bar.getByText("1 Thread · 1 week", { exact: true }).waitFor();
  await row(second).hover();
  await bar.locator(".tb-row:hover").getByLabel("Snooze Thread").click();
  await option("In 1 hour").click();
  await bar.getByText("Snoozed", { exact: true }).first().waitFor();
  await bar.locator(".tb-toggle").filter({ hasText: "Snoozed" }).click();
  await row(second).hover();
  await bar.locator(".tb-row:hover").getByLabel("Wake Thread").click();
  await row(second).click({ button: "right" });
  await option("Rename Thread").click();
  const rename = bar.getByLabel("Thread title");
  await rename.fill("Keyboard navigation");
  await rename.press("Enter");
  await row("Keyboard navigation").waitFor();
  await row("Keyboard navigation").click({ button: "right" });
  await option("Rename Thread").click();
  await rename.fill("Keyboard shortcuts");
  // Clicking elsewhere keeps what was typed.
  await bar.getByRole("searchbox").first().click();
  const renamed = "Keyboard shortcuts";
  await row(renamed).waitFor();
  await bar.locator(".tb-list").click({ button: "right", position: { x: 100, y: 450 } });
  await option("Sort by Creation Date").click();
  // The drop targets for Pinned and Active appear when dragging starts.
  await row(third).hover();
  await page.mouse.down();
  const source = (await row(third).boundingBox())!;
  await page.mouse.move(source.x + 20, source.y + 8, { steps: 5 });
  await bar.locator(".tb-zone").first().waitFor();
  const destination = (await row(renamed).boundingBox())!;
  await page.mouse.move(destination.x + 40, destination.y + 3, { steps: 8 });
  const persisted = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      response
        .request()
        .postDataJSON()[0]
        .threads.some((t: State["threads"][number]) => t.title === third && t.order === 0),
  );
  await page.mouse.up();
  assert.equal(await bar.locator('[data-section="Active"] .tb-title').first().innerText(), third);
  assert((await persisted).ok());
  await restart();
  assert.equal(await bar.locator('[data-section="Active"] .tb-title').first().innerText(), third);
  await bar.locator(".tb-list").click({ button: "right", position: { x: 100, y: 450 } });
  await option("Project Folders").click();
  await bar.locator(".tb-members").waitFor();
  await shot("folders");
  await bar.locator(".tb-group .tb-toggle").click();
  assert.equal(await row(third).count(), 0);
  await bar.locator(".tb-group .tb-toggle").click();
  await page.keyboard.press("Control+Shift+]");
  assert.equal(await current.innerText(), third);
  await page.keyboard.press("Control+Shift+p");
  assert.equal(await bar.locator(".current").getAttribute("data-section"), "Active");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Alt+Shift+p");
  assert.equal(await bar.locator(".current").getAttribute("data-section"), "Pinned");
  await page.keyboard.press("Control+Shift+s");
  assert.equal(await bar.locator(".current").getAttribute("data-section"), "Settled");
  await page.keyboard.press("Control+z");
  await page.setViewportSize({ width: 830, height: 660 });
  await bar.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Toggle thread sidebar", exact: true }).click();
  await search.fill("orbit");
  await shot("narrow-search");
  assert(await bar.evaluate((node) => node.scrollWidth === node.clientWidth));
  assert(await bar.locator(".tb-list").evaluate((node) => node.scrollWidth === node.clientWidth));
  await search.press("Escape");
  const pullRow = page.locator(".pr-row").getByText(pullTitle, { exact: true });
  const issueRow = page.locator(".is-row").getByText(issueTitle, { exact: true });
  // Both forge pages dismiss the overlay sidebar at <= 850px.
  await link("Pull Requests").click();
  await pullRow.waitFor();
  await bar.waitFor({ state: "hidden" });
  await shot("narrow-pulls");
  await page.keyboard.press("Control+b");
  assert.equal(await link("Issues").count(), 0);
  await link("Back").click();
  await link("Issues").click();
  await issueRow.waitFor();
  await pullRow.waitFor({ state: "detached" });
  await bar.waitFor({ state: "hidden" });
  await issueRow.click({ trial: true });
  await shot("narrow-issues");
  await page.keyboard.press("Control+b");
  await link("Back").click();

  await page.setViewportSize({ width: 1550, height: 824 });
  await bar.waitFor();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const setActivity = async (visible: boolean) => {
    await page.keyboard.press("Control+,");
    const toggle = settings.locator("#pref-showActivity").getByRole("switch");
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), String(!visible));
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/preferences") &&
        response.request().postDataJSON()[1]?.showActivity === visible,
    );
    await toggle.click();
    assert((await saved).ok());
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
    await bar.locator(".tb-activity").waitFor({ state: visible ? "visible" : "detached" });
  };
  await bar.locator(".tb-activity").waitFor();
  await setActivity(false);
  await restart();
  assert.equal(await bar.locator(".tb-activity").count(), 0);
  await setActivity(true);
  const toggleLink = async (name: string, visible: boolean) => {
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/preferences") &&
        response.request().postDataJSON()[1]?.hiddenNavigationEntries !== undefined,
    );
    await settings.getByRole("checkbox", { name, exact: true }).setChecked(visible);
    assert((await saved).ok());
  };
  const openLinks = async () => {
    await page.keyboard.press("Control+,");
    await settings.getByRole("button", { name: "Navigation entries", exact: true }).click();
  };
  const closeLinks = async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
  };
  await openLinks();
  await toggleLink("Issues", false);
  await closeLinks();
  assert.equal(await link("Issues").count(), 0);
  await link("Pull Requests").waitFor();
  await restart();
  assert.equal(await link("Issues").count(), 0);
  await link("Pull Requests").waitFor();
  await shot("hidden-issues");
  await openLinks();
  await toggleLink("Pull requests", false);
  await closeLinks();
  assert.equal(await link("Issues").count(), 0);
  assert.equal(await link("Pull Requests").count(), 0);
  await openLinks();
  await toggleLink("Issues", true);
  await closeLinks();
  await link("Issues").waitFor();
  assert.equal(await link("Pull Requests").count(), 0);
  await openLinks();
  await toggleLink("Pull requests", true);
  await closeLinks();
  await link("Pull Requests").click();
  await pullRow.waitFor();
  await shot("pulls");
  await link("Back").click();
  await link("Issues").click();
  await issueRow.waitFor();
  await pullRow.waitFor({ state: "detached" });
  await bar.waitFor();
  await shot("issues");

  scenario = "reference";
  await page.setViewportSize({ width: 1550, height: 1440 });
  await restart();
  const input = page.getByLabel("Message agent");
  const send = async (prompt: string) => {
    await input.fill(prompt);
    await input.press("Enter");
  };
  const badge = (label: string) => bar.locator(`.current .tb-time[data-status="${label}"]`);
  const timestamp = bar.locator(".current .tb-time:not([data-status])");
  await send(commandPrompt);
  await page.locator(".chat-tool-group > summary").filter({ hasText: "Thinking" }).click();
  const failedTool = page.locator(".chat-step > summary").filter({ hasText: "Exit 1" });
  await failedTool.waitFor();
  await badge("Working").waitFor();
  await shot("failed-tool-waiting");
  const savedFailure = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      response
        .request()
        .postDataJSON()[0]
        .threads.some(
          (t: State["threads"][number]) => t.unread && t.messages.at(-1)?.text === assertion,
        ),
  );
  fail.resolve();
  await page.locator(".chat-error.failed").getByText(assertion, { exact: true }).waitFor();
  await failedTool.click();
  const command = page.locator('.chat-step[data-status="failed"]');
  assert.deepEqual(await command.locator("pre").allInnerTexts(), ["bun test"]);
  await badge("Failed").waitFor();
  await page.mouse.move(600, 150);
  await shot("single-failed-detail");
  await command.getByRole("button", { name: "Show command output" }).click();
  await command.locator("pre").filter({ hasText: assertion }).waitFor();
  await badge("Failed").waitFor();
  assert((await savedFailure).ok());
  scenario = "saved";
  await restart();
  await badge("Failed").waitFor();
  const activeRow = bar.locator(".current .tb-open");
  await activeRow.click({ button: "right" });
  await option("Mark as Read").click();
  await timestamp.waitFor();
  await bar.getByRole("button", { name: "Undo", exact: true }).click();
  await badge("Failed").waitFor();
  await page.mouse.move(600, 150);
  await send(retryPrompt);
  await badge("Working").waitFor();
  await shot("retry-working");
  retry.resolve();
  await badge("Done").waitFor();
  await shot("retry-done");
  await activeRow.click();
  await page.mouse.move(600, 150);
  await timestamp.waitFor();
  await send(maskedPrompt);
  await page.locator(".chat-error.failed").getByText("Stopped", { exact: true }).waitFor();
  await badge("Failed").waitFor();
  await shot("provider-stopped");
  await send(stopPrompt);
  await badge("Working").waitFor();
  // Turns the page has not saved yet come back from the journal after a reload. Save them first.
  const savedStop = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      response
        .request()
        .postDataJSON()[0]
        .threads.some((t: State["threads"][number]) => t.messages.some((m) => m.stoppedByUser)),
  );
  await page.getByLabel("Stop agent", { exact: true }).click();
  await page.getByText("Stopped by user", { exact: true }).waitFor();
  await timestamp.waitFor();
  await shot("user-stopped");
  assert((await savedStop).ok());

  scenario = "reference";
  await page.setViewportSize({ width: 1550, height: 824 });
  await restart();
  scenario = "saved";
  hidden = original!.threads.slice(1).map(({ id }) => id);
  const active = bar.locator(".tb-row.current");
  const originalRow = await active.boundingBox();
  assert.ok(originalRow && originalRow.width === 305 && originalRow.height >= 36);
  const questions = page.getByRole("group", { name: "Agent questions" });
  const approval = page.getByRole("group", { name: "Approval required" });
  const checkAttention = async (label: "Input" | "Approval") => {
    await badge(label).waitFor();
    assert.equal(await active.getAttribute("data-section"), "Active");
    assert.deepEqual(await active.boundingBox(), originalRow);
    assert.equal(await bar.locator('[data-section="Working"]').count(), 0);
    if (label === "Input") assert.equal(await style(".current .tb-time", "color"), "rgb(173, 128, 215)");
  };
  // The reset conversation replaces the saved one once the page has saved it. Reload after that.
  const adopted = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      response
        .request()
        .postDataJSON()[0]
        .threads.some((t: State["threads"][number]) =>
          t.messages.some((m) => m.role === "user" && m.text.endsWith(questionPrompt)),
        ),
  );
  await send(questionPrompt);
  await questions.waitFor();
  await checkAttention("Input");
  await shot("question");
  assert((await adopted).ok());
  await restart();
  await questions.waitFor();
  await checkAttention("Input");
  await shot("question-reload");
  await questions.getByRole("radio", { name: "Names and tags" }).click();
  await questions.getByRole("button", { name: "Submit answers" }).click();
  await approval.waitFor();
  await checkAttention("Approval");
  await restart();
  await approval.waitFor();
  await checkAttention("Approval");
  assert.equal(questionRuns, 1);
  await shot("approval-reload");
  await approval.getByRole("button", { name: "Approve", exact: true }).click();
  await approval.locator(".chat-proposal").waitFor();
  assert.equal(
    (await approval.locator(".chat-proposal").textContent())?.trim(),
    "- if (!term) {\n+ if (term.length === 0) {",
  );
  await approval.getByRole("button", { name: "Open current file" }).click();
  await page.locator(".tab.active").getByText("search.ts").waitFor();
  await shot("edit-preview");
  await approval.getByRole("button", { name: "Approve", exact: true }).click();
  await badge("Done").waitFor();
  await send(questionPrompt);
  await questions.waitFor();
  await checkAttention("Input");
  await page.getByLabel("Stop agent", { exact: true }).click();
  await page.getByText("Stopped by user", { exact: true }).waitFor();
  await timestamp.waitFor();
  assert.deepEqual(await active.boundingBox(), originalRow);
  await shot("question-stopped");
  assert.deepEqual(errors, []);
  console.log(
    "Threadbar passed: W Midnight, empty, search, focus, multi-select, undo, snooze, live status, rename, drag, persistence, project folders, shortcuts, navigation settings, narrow and desktop PR to Issues navigation, provider failure, retry, user stop, questions and approval across reloads.",
  );
} finally {
  finish.resolve();
  fail.resolve();
  retry.resolve();
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}
