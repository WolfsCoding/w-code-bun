// Run after build:web. The title bar selects one, several or all projects, its branch follows the
// selected thread only, and without a thread the chat starts one with or without a project.
import assert from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { runAgentWith } from "@w-code/agents";
import { startHost } from "@w-code/server";
import type { AddedProject, State } from "@w-code/contracts";
import { fixture, keepProjectOrder } from "@w-code/testing/fixture";
import { draftOf, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve("artifacts/new-thread");
await mkdir(shots, { recursive: true });
const project = await fixture();
keepProjectOrder(project);
const profile = await realpath(project.profile);
const [orbit, comet, nova] = ["orbit", "comet", "nova"].map((name) => join(profile, name));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
for (const [root, branch] of [
  [orbit, "main"],
  [comet, "launch"],
  [nova, "flare"],
]) {
  await mkdir(root, { recursive: true });
  await Bun.write(join(root, "README.md"), "# Read me\n");
  for (const args of [
    ["init", "-qb", branch],
    ["add", "."],
    ["commit", "-qm", "Fixture"],
  ]) {
    const settings = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
    const result = Bun.spawnSync(["git", ...settings, "-c", "commit.gpgSign=false", ...args], {
      cwd: root,
      env,
    });
    assert.equal(result.exitCode, 0, result.stderr.toString());
  }
}
const runs: { cwd: string; prompt: string }[] = [];
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run(input, emit) {
    runs.push({ cwd: input.cwd, prompt: input.prompt });
    const cli = repoPath("packages/agents/src/fixtures/fake-cli.ts");
    return runAgentWith(input, emit, [process.execPath, cli, input.provider, "ok"]);
  },
});
for (const root of [comet, nova]) {
  const added = await fetch(host.origin + "/api/addProject", {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify([root]),
  });
  assert.equal(((await added.json()) as AddedProject).project.root, root);
}
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 850 } });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const info = { ...(await response.json()), providers: { codex: true, claude: true } };
    await route.fulfill({ response, json: info });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const bar = page.locator(".threadbar");
  const button = page.locator(".wc-project:not(.wc-branch)");
  const branch = page.locator(".wc-branch");
  const picker = page.getByRole("dialog", { name: "Projects", exact: true });
  const option = (name: string) => picker.getByRole("option", { name: new RegExp("^" + name) });
  const selected = async () =>
    (await picker.locator('[role="option"][aria-selected="true"] .clip').allInnerTexts())
      .map((name) => name.trim())
      .sort();
  // A new thread can browse its project even before it appears in the sidebar.
  const tools = page.getByRole("navigation", { name: "Thread Tools" });
  const unselected = async (hasWorkspace = false) => {
    assert.equal(await branch.count(), 0);
    for (const name of ["Thread Files", "Search in Files", "Git Changes"])
      assert.equal(
        await tools.getByRole("button", { name, exact: true }).isEnabled(),
        hasWorkspace,
        name,
      );
    if (hasWorkspace) return;
    for (const keys of ["Control+Shift+e", "Control+Shift+f", "Control+Shift+g"])
      await page.keyboard.press(keys);
    assert.equal(await page.locator(".panel-view:visible").count(), 0);
    await composer.waitFor();
  };
  const heading = (text: string) => page.locator(".chat-intro h1").getByText(text, { exact: true });
  const composer = page.getByLabel("Message agent");
  const named = (name: string) => page.locator(`.wc-project[aria-label="${name}"]`).waitFor();
  const onBranch = (name: string) => branch.getByText(name, { exact: true }).waitFor();
  const shot = async (name: string) => {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const saved = (holds: (state: State) => boolean) =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/persist") && holds(response.request().postDataJSON()[0]),
    );
  const send = async (text: string) => {
    await composer.fill(text);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await page.locator(".answer").filter({ hasText: text }).waitFor();
  };
  await onBranch("main");
  await named("All projects");

  // A click selects one project, Shift+click adds others and keeps the popup open.
  await button.click();
  assert.deepEqual(await selected(), ["All projects"]);
  await option("orbit").click();
  await picker.waitFor({ state: "detached" });
  await named("Project: orbit");
  await onBranch("main");
  await button.click();
  assert.deepEqual(await selected(), ["orbit"]);
  await option("comet").click({ modifiers: ["Shift"] });
  await named("Projects: orbit, comet");
  assert.deepEqual(await selected(), ["comet", "orbit"]);
  await button.getByText("+1", { exact: true }).waitFor();
  await onBranch("main");
  await option("nova").click({ modifiers: ["Shift"] });
  await named("Projects: orbit, comet, nova");
  // The badge sits on the icon and does not replace it.
  const icon = (await option("comet").locator(".pj-icon").boundingBox())!;
  const badge = (await option("comet").locator(".tb-pick-badge").boundingBox())!;
  assert.deepEqual([icon.width, badge.width], [16, 12]);
  assert(badge.x > icon.x && badge.y > icon.y);
  await shot("1-several-projects");

  // All of them are back at once, and the thread stays.
  await option("All projects").click();
  await picker.waitFor({ state: "detached" });
  await named("All projects");
  await onBranch("main");
  await button.click();
  assert.deepEqual(await selected(), ["All projects"]);
  await page.screenshot({ path: join(shots, "1-all-projects.png"), animations: "disabled" });

  // Without the thread's project no thread is selected, so there is no branch.
  await option("comet").click({ modifiers: ["Shift"] });
  await option("nova").click({ modifiers: ["Shift"] });
  await named("Projects: comet, nova");
  await heading("What should we work on?").waitFor();
  await page.keyboard.press("Escape");
  await unselected();
  await shot("2-no-project");
  await button.click();
  const narrowed = saved((state) => state.projectScope?.length === 1 && state.current === null);
  await option("nova").click({ modifiers: ["Shift"] });
  await page.keyboard.press("Escape");
  await heading("What should we build in comet?").waitFor();
  await unselected();
  assert.equal(await bar.locator("[data-thread]").count(), 0);
  await narrowed;
  await page.reload();
  await heading("What should we build in comet?").waitFor();
  assert.equal(await branch.count(), 0);
  await shot("3-project-without-thread");

  // The first letter puts the thread on the list and the composer keeps the focus.
  await composer.click();
  await page.keyboard.type("comet launch check");
  assert.equal(await draftOf(composer), "comet launch check");
  assert(await composer.evaluate((field) => field === document.activeElement));
  await onBranch("launch");
  await page.keyboard.press("Enter");
  await page.locator(".answer").filter({ hasText: "comet launch check" }).waitFor();
  assert.equal(runs.at(-1)?.cwd, comet);
  await onBranch("launch");

  assert(await tools.getByRole("button", { name: "Thread Files", exact: true }).isEnabled());

  // Picking one project drops the others, and every project is back with "All projects".
  await button.click();
  await option("orbit").click({ modifiers: ["Shift"] });
  await named("Projects: orbit, comet");
  await option("orbit").click();
  await picker.waitFor({ state: "detached" });
  await named("Project: orbit");
  await onBranch("main");
  await button.click();
  await option("All projects").click();
  await bar.locator("[data-thread]").filter({ hasText: "comet launch check" }).waitFor();
  await onBranch("main");

  // The branch follows the thread, not the project picked before.
  await bar.locator("[data-thread] .tb-open").filter({ hasText: "comet launch check" }).click();
  await onBranch("launch");
  await named("All projects");

  // The sidebar does not list a new thread before something is typed, so none is selected. An
  // open panel closes with it and returns to the thread it belongs to.
  await tools.getByRole("button", { name: "Thread Files", exact: true }).click();
  await page.locator(".panel-view:visible").waitFor();
  const opened = saved(
    ({ threads, current }) =>
      threads.find((thread) => thread.id === current)?.messages.length === 0 &&
      threads.some((thread) => thread.title === "comet launch check"),
  );
  await page.keyboard.press("Control+n");
  await heading("What should we build in comet?").waitFor();
  assert.equal(await bar.locator('[aria-current="true"], .tb-row.current').count(), 0);
  await unselected(true);
  await shot("3-new-thread");
  await opened;
  await page.reload();
  await heading("What should we build in comet?").waitFor();
  await unselected(true);

  // It can start without a project, and takes the message along.
  await composer.fill("plan a trip");
  await onBranch("launch");
  const away = page.getByRole("button", { name: "or start without a project" });
  // While a file is attached it stays, or the file would miss it.
  const attached = Promise.withResolvers<void>();
  await page.route("**/api/attach?*", async (route) => {
    await attached.promise;
    await route.continue();
  });
  await page.getByRole("button", { name: "Attach files, folders or secrets" }).click();
  await page
    .getByLabel("Choose files")
    .setInputFiles({ name: "map.bin", mimeType: "", buffer: Buffer.from("\0map") });
  await page.getByText("Attaching…").waitFor();
  await away.click();
  await page.getByText("Wait for the files to finish attaching before moving this message.").waitFor();
  attached.resolve();
  await page.getByText("Attaching…").waitFor({ state: "detached" });
  await away.click();
  await heading("What should we work on?").waitFor();
  await tip(page, "Remove attachment · map.bin").click();
  assert.equal(await draftOf(composer), "plan a trip");
  assert.equal(await branch.count(), 0);
  const answered = saved(({ threads }) =>
    threads.some((thread) => thread.title === "plan a trip" && thread.messages.at(-1)?.finishedAt),
  );
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.locator(".answer").filter({ hasText: "plan a trip" }).waitFor();
  await answered;
  assert.match(runs.at(-1)!.cwd, /scratch.\d{4}-\d\d-\d\d-plan-a-trip-[0-9a-f]{8}$/);
  assert.equal(await branch.count(), 0);
  await shot("4-thread-without-project");
  await page.reload();
  await page.locator(".answer").filter({ hasText: "plan a trip" }).waitFor();

  // Deleting it leaves no thread. The next one is a thread of its own.
  await bar.locator("[data-thread]").filter({ hasText: "plan a trip" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete Thread" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await heading("What should we work on?").waitFor();
  assert.equal(await branch.count(), 0);
  await send("first idea");
  await bar.locator("[data-thread]").filter({ hasText: "first idea" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete Thread" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await heading("What should we work on?").waitFor();

  // Picking a project in the heading starts there.
  await page.getByRole("button", { name: "No project", exact: true }).click();
  await page.getByRole("option", { name: "nova", exact: true }).click();
  await heading("What should we build in nova?").waitFor();
  await unselected(true);
  await send("nova flare check");
  await onBranch("flare");
  assert.equal(runs.at(-1)?.cwd, nova);

  await page.setViewportSize({ width: 620, height: 700 });
  await page.keyboard.press("Control+n");
  await heading("What should we build in nova?").waitFor();
  await shot("5-narrow");

  // The dialog belongs to the window even when the threadbar is a drawer.
  await page.setViewportSize({ width: 390, height: 640 });
  await page.keyboard.press("Control+b");
  const create = bar.getByLabel("New Thread", { exact: true });
  const choose = page.getByRole("dialog", { name: "New thread in" });
  await create.click();
  await choose.waitFor();
  assert(
    await choose.evaluate((node) => node.matches(":modal") && node.scrollWidth <= node.clientWidth),
  );
  await shot("6-new-thread-dialog");
  // Clip a project at each edge. Hover highlights the row without moving it.
  await page.setViewportSize({ width: 390, height: 290 });
  const list = choose.getByRole("listbox");
  const edges = (top: boolean, bottom: boolean) =>
    page.waitForFunction(
      ([top, bottom]) => {
        const node = document.querySelector(".tb-thread-picker [role=listbox]")!;
        const shown = (edge: string) => getComputedStyle(node, edge).content !== "none";
        return shown("::before") === top && shown("::after") === bottom;
      },
      [top, bottom],
    );
  await edges(false, true);
  const box = (await list.boundingBox())!;
  const offset = await list.evaluate((node) => (node.scrollTop = 42));
  await edges(true, true);
  for (const y of [box.height - 5, 5]) {
    await page.mouse.move(box.x + 54, box.y + y);
    await list.locator('[data-active]:hover').waitFor();
    assert.equal(await list.evaluate((node) => node.scrollTop), offset);
  }
  await shot("7-scroll-edges");
  await page.keyboard.press("ArrowUp");
  await edges(true, false);
  await choose.getByRole("combobox").fill("nova");
  await edges(false, false);
  await page.setViewportSize({ width: 390, height: 640 });
  await page.keyboard.press("Escape");
  assert(await create.evaluate((button) => button === document.activeElement));
  await create.click();
  await choose.getByRole("option", { name: /^No project/ }).click();
  await choose.waitFor({ state: "detached" });
  await bar.waitFor({ state: "hidden" });
  await heading("What should we work on?").waitFor();
  assert.deepEqual(errors, []);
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
console.log("New thread passed. Screenshots: " + shots);
