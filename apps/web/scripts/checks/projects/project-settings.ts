// Run after build:web. Names two projects, gives them icons, pins, archives, restores and
// removes them. Screenshots go to the folder given, or artifacts/project-settings.
import { chromium, type Locator } from "playwright";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture, keepProjectOrder } from "@w-code/testing/fixture";
import { choose, draftOf, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/project-settings");
await mkdir(shots, { recursive: true });
const saved = await fixture();
keepProjectOrder(saved);
const orbit = await realpath(saved.root);
const comet = join(await realpath(saved.profile), "comet");
await mkdir(join(comet, "assets"), { recursive: true });
const picture = (color: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="8" fill="${color}"/></svg>`;
await Bun.write(join(comet, "favicon.svg"), picture("#f59e0b"));
await Bun.write(join(comet, "assets/badge.svg"), picture("#10b981"));
await Bun.write(join(comet, "README.md"), "# Comet\n");
const host = startHost({
  database: saved.database,
  assets: repoPath("dist"),
  terminal: true,
  run: async (input, emit) => {
    emit({ type: "text", value: "Comparing the two folders." });
    if (input.prompt.endsWith("hold"))
      await new Promise((done) => input.signal.addEventListener("abort", done, { once: true }));
    input.signal.throwIfAborted();
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1450, height: 850 },
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const json = { ...(await response.json()), providers: { codex: true, claude: true } };
    await route.fulfill({ response, json });
  });
  await page.goto(host.url);
  const bar = page.locator(".threadbar");
  const footer = page.locator("footer");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const setting = (name: string) => dialog.getByRole("button", { name, exact: true });
  // The list of pages has an Archive of its own.
  const archive = dialog
    .getByLabel("Settings content")
    .getByRole("button", { name: "Archive", exact: true });
  const name = dialog.getByLabel("Project name", { exact: true });
  const picker = page.getByRole("dialog", { name: "Choose project icon", exact: true });
  const scopeButton = bar.getByRole("button", { name: /^Projects/ });
  const scopeMenu = page.getByRole("dialog", { name: "Projects", exact: true });
  // An empty list shows a second button of that name, which has no label.
  const create = bar.getByLabel("New Thread", { exact: true });
  const threadPicker = page.getByRole("dialog", { name: "New thread in", exact: true });
  const rows = page.locator('[role="listbox"][aria-label="Projects"] [role="option"]');
  const names = () => rows.locator("span.clip").allTextContents();
  const shot = async (title: string) => {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, title + ".png"), animations: "disabled" });
  };
  async function openProjects() {
    if (!(await dialog.isVisible())) await page.keyboard.press("Control+,");
    await setting("Projects").click();
  }
  const row = (name: string) => dialog.locator(".pj-pick").getByText(name, { exact: true });
  const scope = dialog.getByRole("combobox", { name: "Project scope" });
  const everyProject = () => choose(scope, "device");
  async function closeSettings() {
    await setting("Close").click();
    await dialog.waitFor({ state: "detached" });
  }
  const reload = async () => {
    await page.reload();
    await bar.locator("[data-thread], .tb-new").first().waitFor();
  };

  // Comet has a favicon and orbit has none, so one shows its image and the other its letters.
  await bar.locator("[data-thread]").first().waitFor();
  await page.keyboard.press("Control+o");
  const folder = page.getByRole("combobox", { name: "Add project", exact: true });
  await folder.fill(comet);
  await folder.press("Enter");
  await footer.getByRole("button", { name: "comet", exact: true }).waitFor();
  await footer.locator('.pj-icon[data-kind="image"]').waitFor();
  assert.equal(await bar.locator(".pj-icon", { hasText: "OT" }).count(), 5, "orbit's letters");

  // The name and icon of orbit change everywhere at once.
  await openProjects();
  await shot("projects");
  await row("orbit").click();
  await name.fill("  ");
  await name.press("Enter");
  await dialog.getByText("Project title cannot be empty").waitFor();
  await name.fill("Orbit Search");
  await name.press("Enter");
  await setting("Choose a project icon").click();
  await shot("icon-picker");
  await picker.getByLabel("Search icons").fill("rocket");
  await picker.getByRole("button", { name: "Rocket", exact: true }).click();
  await picker.getByRole("button", { name: "Teal", exact: true }).click();
  await picker.getByRole("button", { name: "Save icon" }).click();
  await picker.waitFor({ state: "detached" });
  await dialog.getByText("rocket · teal", { exact: true }).waitFor();
  await shot("project-panel");
  // Escape closes the picker and leaves Settings open.
  await setting("Choose a project icon").click();
  await picker.getByRole("button", { name: "Emoji", exact: true }).click();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "detached" });
  assert(await dialog.isVisible());
  await everyProject();

  await row("comet").click();
  await setting("Choose a project icon file").click();
  await page.getByRole("combobox", { name: "Choose project icon file" }).fill("badge");
  await page.getByRole("option", { name: /badge\.svg/ }).waitFor();
  await shot("icon-file");
  await page.keyboard.press("Enter");
  await dialog.getByText("assets/badge.svg").waitFor();
  await closeSettings();

  for (const step of ["before", "after"]) {
    if (step === "after") await reload();
    const glyphs = bar.locator('[data-thread] .pj-icon[data-kind="glyph"][data-color="teal"]');
    await glyphs.first().waitFor();
    assert.equal(await glyphs.count(), 5, step + " reload: thread rows");
    assert.equal(await bar.locator(".tb-heading > .clip", { hasText: "Orbit Search" }).count(), 5);
    await scopeButton.click();
    await scopeMenu.waitFor();
    assert.deepEqual(await names(), ["Add project", "All projects", "Orbit Search", "comet"]);
    assert.equal(await scopeMenu.locator('.pj-icon[data-kind="glyph"]').count(), 1);
    const image = scopeMenu.locator(".pj-icon img");
    assert.equal(atob((await image.getAttribute("src"))!.split(",")[1]), picture("#10b981"));
    await page.keyboard.press("Escape");
    await create.click();
    await threadPicker.waitFor();
    assert.equal(await threadPicker.locator('.pj-icon[data-kind="glyph"]').count(), 1);
    await page.keyboard.press("Escape");
    await threadPicker.waitFor({ state: "detached" });
    await bar.getByRole("button", { name: "Improve project search", exact: true }).click();
    await footer.getByRole("button", { name: "Orbit Search", exact: true }).waitFor();
    await footer.locator('.pj-icon[data-kind="glyph"]').waitFor();
    await page.locator('.chat-head .pj-icon[data-kind="glyph"]').waitFor();
    if (step === "after") await shot("workbench");
  }
  await page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { name: "Usage", exact: true })
    .click();
  const usage = page.getByRole("dialog", { name: "Usage", exact: true });
  await usage.getByRole("button", { name: "Tokens", exact: true }).click();
  await usage.getByRole("combobox", { name: "Project", exact: true }).click();
  const option = page.getByRole("option", { name: "Orbit Search", exact: true });
  await option.locator('.pj-icon[data-kind="glyph"]').waitFor();
  await page.keyboard.press("Escape");
  await option.waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await usage.waitFor({ state: "detached" });

  // A pin from the popup's row moves the project up the next time the popup opens.
  const pinned = (menu: Locator) => menu.locator(".tb-pick-pin[data-pinned]");
  await scopeButton.click();
  await rows.filter({ hasText: "comet" }).hover();
  await scopeMenu.locator('[data-tip="Pin comet"]').click();
  await pinned(scopeMenu).waitFor();
  assert.deepEqual(await names(), ["Add project", "All projects", "Orbit Search", "comet"]);
  await shot("scope-popup");
  await page.keyboard.press("Escape");
  await scopeButton.click();
  assert.deepEqual(await names(), ["Add project", "All projects", "comet", "Orbit Search"]);
  await page.keyboard.press("Escape");
  await reload();
  await scopeButton.click();
  assert.deepEqual(await names(), ["Add project", "All projects", "comet", "Orbit Search"]);
  await page.keyboard.press("Escape");
  // The sidebar's folders follow. The selected thread's project still leads New thread in.
  await bar.getByRole("button", { name: "Improve project search", exact: true }).click();
  await bar.locator(".tb-list").click({ button: "right", position: { x: 100, y: 450 } });
  await page.getByText("Project Folders").click();
  assert.deepEqual(await bar.locator(".tb-group .tb-toggle > .clip").allTextContents(), [
    "comet",
    "Orbit Search",
  ]);
  await bar.locator(".tb-list").click({ button: "right", position: { x: 100, y: 450 } });
  await page.getByText("Project Folders").click();
  await create.click();
  assert.match((await names())[0], /^Orbit Search/);
  assert.equal(await threadPicker.locator('[data-tip^="Project settings for "]').count(), 0);
  // The thread pin shortcut pins the highlighted project, not the selected thread.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Control+Alt+Shift+p");
  await pinned(threadPicker).waitFor({ state: "detached" });
  await page.keyboard.press("Control+Alt+Shift+p");
  await pinned(threadPicker).waitFor();
  await shot("thread-popup");
  await page.keyboard.press("Escape");
  assert.equal(await bar.locator("[data-thread] .lunicon-pin").count(), 1, "the thread's own pin");

  // Only the project filter has a gear. Both pickers support right-click and keyboard shortcuts.
  const comets = rows.filter({ hasText: "comet" });
  for (const [button, menu] of [
    [scopeButton, scopeMenu],
    [create, threadPicker],
  ] as const) {
    const open = async (name: string, act: () => Promise<void>) => {
      await button.click();
      await menu.waitFor();
      await act();
      await dialog.locator(`[aria-label="Project name"][value="${name}"]`).waitFor();
      assert.equal(await menu.count(), 0);
      await closeSettings();
    };
    if (menu === scopeMenu) {
      await open("comet", async () => {
        await comets.hover();
        await menu.locator('[data-tip="Project settings for comet"]').click();
      });
    }
    await open("comet", () => comets.click({ button: "right" }));
    await page.keyboard.press("Escape");
    for (const key of ["ContextMenu", "Shift+F10"])
      await open("Orbit Search", async () => {
        await page.keyboard.type("orbit");
        await page.keyboard.press(key);
      });
  }
  // Ctrl and a number start a thread in the project of that row, as the picker shows it.
  await create.click();
  assert.deepEqual(await threadPicker.locator('[role="option"]:has(.pj-icon) kbd').allTextContents(), [
    ...["Ctrl", "1"],
    ...["Ctrl", "2"],
  ]);
  await page.keyboard.press("Control+9");
  assert(await threadPicker.isVisible());
  await page.keyboard.press("Control+2");
  await threadPicker.waitFor({ state: "detached" });
  await footer.getByRole("button", { name: "comet", exact: true }).waitFor();
  await page.getByText(/^What should we build in/).waitFor();

  // The Projects page lists both.
  await openProjects();
  const listed = () => dialog.locator(".pj-pick strong").allTextContents();
  assert.deepEqual(await listed(), ["comet", "Orbit Search"]);
  assert.deepEqual(await dialog.locator(".pj-pick small").allTextContents(), [comet, orbit]);
  await row("comet").click();
  const pin = (on: boolean) => dialog.locator(`[aria-label="Pin project"][aria-checked="${on}"]`);
  await pin(true).click();
  await pin(false).waitFor();

  // The project stays picked on other pages, and what is set there shows in the panel too.
  await choose(scope, orbit);
  await dialog.locator('[aria-label="Project name"][value="Orbit Search"]').waitFor();
  await choose(dialog.getByRole("combobox", { name: "Default workspace" }), "worktree");
  await setting("Reset Workspace").waitFor();
  await setting("Overridden for this project. Show where this value comes from").click();
  await page.getByRole("dialog", { name: "Where Workspace comes from" }).waitFor();
  await shot("inheritance");
  await page.keyboard.press("Escape");
  const model = dialog.locator("#pref-project-model");
  const defaultModel = model.getByRole("button", { name: /^Default model:/ });
  const automatic = await defaultModel.getAttribute("aria-label");
  await defaultModel.click();
  const models = page.getByRole("dialog", { name: "Choose model" });
  await models.getByRole("button", { name: "Claude Code", exact: true }).click();
  await shot("model-picker");
  await models.getByRole("option").first().click();
  assert.notEqual(await defaultModel.getAttribute("aria-label"), automatic);
  await choose(model.getByRole("combobox", { name: "Reasoning effort" }), "high");
  await shot("new-threads");
  await setting("Reset Model").click();
  await model.getByRole("button", { name: automatic!, exact: true }).waitFor();
  const start = dialog.locator("#pref-threadStart");
  await setting("Threads").click();
  assert.equal((await scope.innerText()).trim(), "Orbit Search");
  await start.getByText("New worktree", { exact: true }).waitFor();
  await setting("Reset Workspace").click();
  await setting("Reset Workspace").waitFor({ state: "detached" });

  // Resetting puts back the automatic icon.
  await setting("Projects").click();
  await setting("Reset Project icon").click();
  await dialog.getByText("Automatic", { exact: true }).waitFor();

  // Removing asks first. The name returns with the folder.
  await setting("Remove project").click();
  const confirm = page.getByRole("alertdialog");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await setting("Remove project").click();
  await confirm.getByRole("button", { name: "Remove project" }).click();
  await row("comet").waitFor();
  assert.deepEqual(await listed(), ["comet"]);
  await setting("Add project").click();
  await folder.fill(orbit);
  await folder.press("Enter");
  await row("Orbit Search").waitFor();
  await closeSettings();

  // Archiving waits for running threads, and says so on the page.
  const thread = bar.getByRole("button", { name: "Improve project search", exact: true });
  const orbits = bar.locator(".tb-heading > .clip", { hasText: "Orbit Search" });
  await thread.click();
  await page.getByLabel("Message agent").fill("please hold");
  await page.keyboard.press("Enter");
  await page.getByText("Comparing the two folders.").waitFor();
  await openProjects();
  await row("Orbit Search").click();
  await archive.click();
  await dialog.getByText("Stop the running threads in Orbit Search first.").waitFor();
  await closeSettings();
  await page.getByRole("button", { name: "Stop agent", exact: true }).click();
  await page.getByText("Stopped", { exact: true }).waitFor();
  // Unsaved text in an editor is part of what is kept.
  await page.locator(".tab").filter({ hasText: "project.ts" }).locator("button").first().click();
  const editor = page.getByRole("textbox", { name: /Code editor/ });
  await editor.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("// kept");

  // An archived project leaves the sidebar, both popups and New Thread, also after a reload.
  await openProjects();
  await row("Orbit Search").click();
  await archive.click();
  await setting("Unarchive").waitFor();
  await shot("project-panel-archived");
  await everyProject();
  await row("Archived · " + orbit).waitFor();
  await shot("projects-archived");
  // The other pages have nothing to set for it.
  await row("Orbit Search").click();
  await setting("Threads").click();
  assert.equal((await scope.innerText()).trim(), "All projects");
  await closeSettings();
  for (const step of ["before", "after"]) {
    if (step === "after") await reload();
    assert.equal(await orbits.count(), 0, step + " reload: thread rows");
    await scopeButton.click();
    await scopeMenu.waitFor();
    assert.deepEqual(await names(), ["Add project", "All projects", "comet"]);
    await page.keyboard.press("Escape");
    // One project is left, so New Thread asks for none.
    await create.click();
    await page.getByText(/^What should we build in/).waitFor();
    assert.equal(await threadPicker.count(), 0);
    await footer.getByRole("button", { name: "comet", exact: true }).waitFor();
  }

  // Restoring brings back the threads, the conversation and the unsaved text.
  await openProjects();
  await row("Orbit Search").click();
  await setting("Unarchive").click();
  await archive.waitFor();
  await closeSettings();
  await footer.getByRole("button", { name: "comet", exact: true }).waitFor();
  assert.equal(await orbits.count(), 5);
  for (const step of ["before", "after"]) {
    if (step === "after") await reload();
    await thread.click();
    await page.getByText("What happens when the query is empty?", { exact: true }).waitFor();
    await page.getByText("Comparing the two folders.").waitFor();
    await page.locator(".tab").filter({ hasText: "project.ts" }).locator("button").first().click();
    await page.locator(".tab").filter({ hasText: "project.ts" }).locator(".dot").waitFor();
    assert.match(await editor.inputValue(), /^\/\/ kept/);
  }

  // An action is added in the panel, and runs in a terminal of the thread, in the thread's folder.
  const action = page.getByRole("dialog", { name: /^(Add|Edit) Action$/ });
  const field = (name: string) => action.getByLabel(name, { exact: true });
  const head = page.locator(".chat-head");
  const terminals = page.locator(".term-tabs");
  const command = `cd . && bun -e "await Bun.write('where.txt', process.cwd()); console.log('ran'.toUpperCase())"`;
  const ran = page
    .locator(".term-session .xterm-rows")
    .getByText("RAN", { exact: true })
    .filter({ visible: true });
  async function runs(act: () => Promise<void>, root: string) {
    await rm(join(root, "where.txt"), { force: true });
    await act();
    await ran.waitFor({ timeout: 20_000 });
    assert.equal(await Bun.file(join(root, "where.txt")).text(), root);
    // Out of the shell, which keeps every shortcut to itself.
    await page.getByLabel("Message agent").click();
  }
  await head.getByRole("button", { name: "Add project action", exact: true }).click();
  await setting("Add").click();
  await action.getByRole("button", { name: "Save action" }).click();
  await action.getByText("Name is required.").waitFor();
  await field("Name").fill("Where am I");
  await setting("Choose icon").click();
  const icons = page.getByRole("dialog", { name: "Choose icon", exact: true });
  await icons.getByRole("button", { name: "Play", exact: true, pressed: true }).waitFor();
  await shot("action-icons");
  await icons.getByRole("button", { name: "Debug", exact: true }).click();
  await icons.waitFor({ state: "detached" });
  await field("Command").fill(command);
  await field("Keybinding").press("Control+p");
  await action.getByRole("button", { name: "Save action" }).click();
  await action.getByText("Ctrl+P is already assigned to Go to file.").waitFor();
  // The app and its text fields keep their own shortcuts.
  for (const [keys, shown] of [
    ["Control+v", "Ctrl+V"],
    ["Control+j", "Ctrl+J"],
    ["Control+Shift+h", "Ctrl+Shift+H"],
  ]) {
    await field("Keybinding").press(keys);
    await action.getByRole("button", { name: "Save action" }).click();
    await action.getByText(shown + " is built in and cannot be assigned.").waitFor();
  }
  await field("Keybinding").press("Control+Alt+w");
  await shot("action-editor");
  await action.getByRole("button", { name: "Save action" }).click();
  await action.waitFor({ state: "detached" });
  await setting("Edit Where am I").waitFor();
  await setting("Add").click();
  await field("Name").fill("Spare");
  await field("Command").fill("exit");
  await field("Name").press("Enter");
  await setting("Edit Spare").waitFor();
  await shot("project-actions");
  await closeSettings();
  await runs(() => head.getByRole("button", { name: "Run Where am I", exact: true }).click(), orbit);
  await terminals.getByText("Where am I", { exact: true }).waitFor();
  await shot("action-terminal");
  await reload();
  await thread.click();
  await page.getByLabel("Message agent").click();
  // An open popup keeps its keys. A tooltip under the pointer does not.
  await create.click();
  await threadPicker.waitFor();
  await page.keyboard.press("Control+Alt+w");
  await page.keyboard.press("Escape");
  await threadPicker.waitFor({ state: "detached" });
  // The one from before the reload is still there.
  assert.equal(await terminals.getByText("Where am I", { exact: true }).count(), 1);
  await head.getByRole("button", { name: "Run Where am I", exact: true }).hover();
  await page.locator(".wc-tooltip:popover-open").waitFor();
  await runs(() => page.keyboard.press("Control+Alt+w"), orbit);
  await head.getByRole("button", { name: "Project actions", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Project actions", exact: true });
  await shot("actions-menu");
  await runs(() => menu.getByRole("menuitem", { name: /^Where am I/ }).click(), orbit);
  assert.equal(await terminals.getByText("Where am I", { exact: true }).count(), 3);

  // The other project has its own actions.
  await create.click();
  await threadPicker.waitFor();
  await page.keyboard.type("comet");
  await page.keyboard.press("Enter");
  await head.getByRole("button", { name: "Add project action", exact: true }).click();
  await setting("Add").click();
  await field("Name").fill("Here");
  await field("Command").fill(command);
  await field("Name").press("Enter");
  await setting("Edit Here").waitFor();
  await closeSettings();
  await runs(() => head.getByRole("button", { name: "Run Here", exact: true }).click(), comet);

  // A shortcut saved before the editor refused it, or one that types text, leaves the text field alone.
  const own = { id: "all", name: "Everything", command: "exit", icon: "play", shortcut: "Ctrl+A" };
  const plain = { ...own, id: "plain", name: "Plain", shortcut: "N" };
  const update = await fetch(host.origin + "/api/updateProject", {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify([comet, { actions: [own, plain] }]),
  });
  assert(update.ok);
  await reload();
  await head.getByRole("button", { name: "Run Everything", exact: true }).waitFor();
  const composer = page.getByLabel("Message agent");
  await composer.fill("old");
  await composer.press("Control+a");
  await page.keyboard.type("new");
  assert.equal(await draftOf(composer), "new");
  await composer.fill("");
  assert.equal(await terminals.getByText("Plain", { exact: true }).count(), 0);
  await head.getByRole("button", { name: "Run Everything", exact: true }).focus();
  await page.keyboard.press("n");
  await terminals.getByText("Plain", { exact: true }).waitFor();
  await composer.click();

  // Deleting asks first, and leaves the editor open until it is confirmed.
  await openProjects();
  await row("Orbit Search").click();
  await setting("Edit Spare").click();
  await action.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete action" }).click();
  await setting("Edit Spare").waitFor({ state: "detached" });
  await setting("Edit Where am I").waitFor();

  // A default action is in every project without actions of its own. Changing one there makes the
  // list the project's own, and it can go back to the defaults.
  await everyProject();
  await setting("Add").click();
  await field("Name").fill("Everywhere");
  await field("Command").fill("exit");
  await field("Name").press("Enter");
  await setting("Edit Everywhere").waitFor();
  await shot("default-actions");
  // The projects with a list of their own are named, and lead to their page.
  await dialog.getByLabel(/^Set on the environment · 2 project overrides\./).click();
  const sources = page.getByRole("dialog", { name: "Where Default actions comes from" });
  await shot("default-actions-overrides");
  await sources.getByRole("button", { name: "comet", exact: true }).click();
  await setting("Edit Everything").waitFor();
  await everyProject();
  await row("comet").click();
  await setting("Edit Everything").waitFor();
  assert.equal(await setting("Edit Everywhere").count(), 0);
  const toDefaults = setting("Reset Add action");
  await toDefaults.click();
  await setting("Edit Everywhere").click();
  await action.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete action" }).click();
  await dialog.getByText("No actions configured.").waitFor();
  await toDefaults.click();
  await setting("Edit Everywhere").waitFor();
  await everyProject();
  await setting("Edit Everywhere").waitFor();
  await closeSettings();
  await head.getByRole("button", { name: "Run Everywhere", exact: true }).waitFor();

  // The same pages in a light theme.
  await openProjects();
  await setting("Appearance").click();
  await setting("Light").click();
  await page.locator('.workbench[data-theme="light"]').waitFor();
  await openProjects();
  await shot("light-projects");
  await row("Orbit Search").click();
  await shot("light-project-panel");
  await setting("Edit Where am I").click();
  await shot("light-action-editor");
  await page.keyboard.press("Escape");
  await setting("Choose a project icon").click();
  await shot("light-icon-picker");
  await page.keyboard.press("Escape");
  await closeSettings();
  await scopeButton.click();
  await rows.filter({ hasText: "comet" }).hover();
  await shot("light-scope-popup");
  await page.keyboard.press("Escape");
  await create.click();
  await shot("light-thread-popup");
  await page.keyboard.press("Escape");

  assert.deepEqual(errors, []);
  console.log("Project settings passed. Screenshots: " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(saved.profile, { recursive: true, force: true }).catch(() => {});
}
