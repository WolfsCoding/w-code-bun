import { strict as assert } from "node:assert";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { fixture } from "@w-code/testing/fixture";
import { choose } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Changes shortcuts on the Keybindings page and presses them in the workbench.
const project = await fixture();
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true }));
  const host = startHost({ ...project, assets: repoPath("dist"), terminal: true });
  defer(() => host.close());
  const { origin, hash } = new URL(host.url);
  const headers = { origin, authorization: "Bearer " + hash.slice(1) };
  const defaultActions = [
    { id: "check", name: "Check project", command: "bun test", icon: "test", shortcut: "F5" },
  ];
  const seeded = await fetch(origin + "/api/preferences", {
    method: "POST",
    headers,
    body: JSON.stringify(["device", { defaultActions }]),
  });
  assert.ok(seeded.ok);
  const browser = await chromium.launch();
  defer(() => browser.close());
  const context = await browser.newContext({
    viewport: { width: 1550, height: 900 },
    colorScheme: "dark",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(4000);
  await page.goto(host.url);
  const editor = page.locator(".we-input").first();
  await editor.waitFor();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const press = (key: string) => page.keyboard.press(key);
  const shot = async (name: string) => {
    if (!process.env.WCB_SETTINGS_SHOTS) return;
    await page.screenshot({
      path: join(process.env.WCB_SETTINGS_SHOTS, "hotkeys-" + name + ".png"),
      animations: "disabled",
    });
  };
  const saved = () =>
    page.waitForResponse(
      (r) => r.url().endsWith("/api/preferences") && r.request().postDataJSON()?.[1]?.bindings && r.ok(),
    );
  const open = async () => {
    await page.getByLabel("Settings", { exact: true }).click();
    await button("Keybindings").click();
  };
  const close = async () => {
    await page.mouse.click(10, 300);
    await dialog.waitFor({ state: "hidden" });
  };
  const edit = async (title: string, from: string, ...keys: string[]) => {
    await button(`Edit shortcut for ${title}: ${from}`).click();
    await press(keys[0]);
    if (keys[1]) {
      await button("Add second key").click();
      await press(keys[1]);
    }
  };
  const save = () => Promise.all([saved(), button("Save").click()]);
  const text = () => editor.inputValue();

  await open();
  await shot("page");
  const scope = dialog.getByLabel("Project scope", { exact: true });
  await scope.click();
  await page.getByRole("option", { name: "orbit", exact: true }).click();
  assert.ok(await button("Add keybinding").isDisabled());
  await dialog.getByText("Environment-wide setting. Select All projects to change it.").waitFor();
  await choose(scope, "device");
  const search = dialog.getByRole("searchbox", { name: "Search keybindings" });
  await search.fill("script.check");
  await edit("Check project", "F5", "Alt+F5");
  await button("Edit when clause for Check project").click();
  await dialog.getByLabel("When expression").fill("threadOpen");
  await dialog.getByLabel("When expression").press("Enter");
  await button("Save").click();
  await button("Edit shortcut for Check project: Alt+F5").waitFor();
  await search.fill("");
  await edit("New thread", "Ctrl+N", "Control+Alt+j");
  await save();
  await button("Edit shortcut for New thread: Ctrl+Shift+O").waitFor();
  await button("Actions for New thread").first().click();
  await Promise.all([saved(), page.getByRole("menuitem", { name: "Reset to default" }).click()]);
  await button("Edit shortcut for New thread: Ctrl+N").waitFor();
  await button("Open keybindings.json").click();
  const json = dialog.getByRole("textbox", { name: "keybindings.json", exact: true });
  await json.fill('{"unknown":"Ctrl+K"}');
  await button("Save").click();
  await dialog.getByRole("alert").waitFor();
  await json.fill('{"nextTurn":"Ctrl+F9"}');
  await save();
  await button("Edit shortcut for Next turn: Ctrl+F9").waitFor();
  await Promise.all([saved(), button("Reset all").click()]);
  await search.fill("unassigned");
  await button("Edit shortcut for Next turn: Unassigned").waitFor();
  await search.fill("no-such-command");
  await dialog.getByText("No keybindings match your search.").waitFor();
  await search.fill("strg+x");
  await button("Edit shortcut for Cut: Ctrl+X").waitFor();
  await search.fill("");
  await button("Search by pressing a shortcut").click();
  await press("Control+v");
  assert.equal(await dialog.locator(".key-pill").count(), 2, "Paste, and Paste in the terminal");
  await button("Edit shortcut for Paste: Ctrl+V").waitFor();
  await search.press("Escape");

  await edit("Cut", "Ctrl+X", "Control+j");
  await save();
  await edit("Paste", "Ctrl+V", "Control+k", "Control+v");
  await save();
  await button("Edit shortcut for Paste: Ctrl+K Ctrl+V").waitFor();

  // A condition built in the editor, then typed.
  await button("Edit when clause for Toggle thread sidebar").click();
  const when = page.getByRole("dialog", { name: "When", exact: true });
  const expression = when.getByLabel("When expression", { exact: true });
  await expression.fill("terminalFocus");
  await expression.fill("terminalFocus &&");
  await when.getByRole("alert").waitFor();
  assert.ok(await button("Save").isDisabled());
  await expression.press("Escape");
  await button("Edit when clause for Toggle thread sidebar").click();
  assert.equal(await expression.inputValue(), "terminalFocus");
  await expression.fill("unknownCondition");
  await when.getByLabel("Unknown condition: unknownCondition").first().waitFor();
  await expression.fill("");
  await when.getByRole("button", { name: "Condition", exact: true }).first().click();
  await choose(when.getByLabel("Condition", { exact: true }), "inputFocus");
  await when.getByRole("button", { name: "Negate inputFocus", exact: true }).click();
  await when.getByRole("button", { name: "Group", exact: true }).click();
  assert.equal(await expression.inputValue(), "!inputFocus && (terminalFocus || !terminalFocus)");
  await shot("when");
  await expression.fill("!inputFocus");
  await expression.press("Enter");
  await when.waitFor({ state: "hidden" });
  await save();

  // A second shortcut for a command that keeps its first.
  await button("Add keybinding").click();
  await shot("picker");
  await dialog.getByRole("combobox", { name: "Search", exact: true }).fill("Copy");
  await page.getByRole("option", { name: "Copy", exact: true }).click();
  await dialog.getByLabel("Keybinding for Copy", { exact: true }).click();
  await press("Alt+j");
  await shot("add");
  await save();
  await button("Edit shortcut for Copy: Alt+J").waitFor();
  await button("Edit shortcut for Copy: Ctrl+C").waitFor();

  // The same from the command's own row, twice.
  for (const [i, key] of ["k", "l"].entries()) {
    await button("Actions for Select all").first().click();
    await page.getByRole("menuitem", { name: "Add another shortcut" }).click();
    await press("Alt+" + key);
    if (!i) await shot("another");
    await save();
    await button("Edit shortcut for Select all: Alt+" + key.toUpperCase()).waitFor();
  }
  await button("Edit shortcut for Select all: Ctrl+A").waitFor();

  await button("Actions for Save file").click();
  await Promise.all([saved(), page.getByRole("menuitem", { name: "Unassign" }).click()]);
  await button("Edit shortcut for Save file: Unassigned").waitFor();
  await edit("Save file", "Unassigned", "Control+Alt+j");
  await press("Escape");
  await button("Edit shortcut for Save file: Unassigned").waitFor();
  await edit("Save file", "Unassigned", "Control+Alt+j");
  await save();
  await button("Edit shortcut for Save file: Ctrl+Alt+J").waitFor();
  assert.equal(
    await button("Edit when clause for Save file").innerText(),
    "!terminalFocus && !composerFocus",
  );
  await search.fill("custom");
  await dialog.locator(".key-copy small").first().waitFor();
  assert.equal(await dialog.locator(".key-copy small").count(), 7);
  await shot("changed");
  await close();

  await page.reload();
  await editor.waitFor();
  await open();
  await button("Edit shortcut for Check project: Alt+F5").waitFor();
  assert.equal(await button("Edit when clause for Check project").innerText(), "threadOpen");
  await close();
  await editor.click();
  await press("Control+Home");
  const before = await text();
  for (const key of ["Control+a", "Alt+k", "Alt+l"]) {
    await press("Control+Home");
    await press(key);
    const selected = await editor.evaluate(
      (el: HTMLTextAreaElement) => el.selectionEnd - el.selectionStart,
    );
    assert.equal(selected, before.length, key + " selects all");
  }
  await press("Control+Home");
  await press("Shift+End");
  const line = before.split("\n")[0];
  await press("Alt+j");
  await page.waitForFunction(async (expected) => (await navigator.clipboard.readText()) === expected, line);
  await press("Control+x");
  assert.equal(await text(), before, "Ctrl+X no longer cuts");
  await press("Control+j");
  assert.equal(await text(), before.slice(line.length), "The new shortcut cuts");
  await press("Control+v");
  assert.equal(await text(), before.slice(line.length), "Ctrl+V no longer pastes");
  await press("Control+k");
  await press("Control+v");
  await page.waitForFunction(
    (value) => document.querySelector<HTMLTextAreaElement>(".we-input")?.value === value,
    before,
  );
  await press("Control+z");
  assert.equal(await text(), before.slice(line.length), "Ctrl+Z still undoes");
  await press("Control+y");
  assert.equal(await text(), before, "Ctrl+Y still redoes");

  const sidebar = page.locator(".threadbar");
  await press("Control+b");
  assert.ok(await sidebar.isVisible(), "The condition keeps Ctrl+B out of text fields");
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await press("Control+b");
  await sidebar.waitFor({ state: "hidden" });
  await press("Control+b");
  await sidebar.waitFor();

  await open();
  await Promise.all([saved(), button("Reset all").click()]);
  await button("Edit shortcut for Cut: Ctrl+X").waitFor();
  await close();
  await editor.click();
  await press("Control+Home");
  await press("Shift+End");
  await press("Control+x");
  assert.equal(await text(), before.slice(line.length), "Reset gives Ctrl+X back");
  await press("Control+v");
  assert.equal(await text(), before, "Reset gives Ctrl+V back");

  // A German keyboard types "/" with Shift+7.
  await editor.evaluate((el) =>
    el.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "/",
        code: "Digit7",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  assert.equal((await text()).split("\n")[0], "// " + line, "Ctrl+Shift+7 comments");

  await open();
  await button("Appearance").click();
  await button("Light").click();
  await button("Keybindings").click();
  await edit("Cut", "Ctrl+X", "Control+b");
  await dialog.getByLabel(/Conflicts with Toggle thread sidebar\./).waitFor();
  await shot("light-conflict");
  await page.setViewportSize({ width: 390, height: 750 });
  await dialog.locator(".key-warning").first().scrollIntoViewIfNeeded();
  await shot("compact");
  const overflow = await dialog.evaluate((el) =>
    [...el.querySelectorAll(".key-row")].some((row) => row.scrollWidth > row.clientWidth),
  );
  assert.equal(overflow, false, "Rows fit a narrow window");
  assert.deepEqual(errors, []);
  console.log("Keybindings search, recording, conditions, scripts, JSON, removal and reset passed.");
});
