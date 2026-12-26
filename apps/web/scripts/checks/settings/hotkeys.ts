import { strict as assert } from "node:assert";
import { join } from "node:path";
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { fixture } from "@w-code/testing/fixture";
import { choose } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Changes shortcuts on the Hotkeys page and presses them in the workbench.
const project = await fixture();
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true }));
  const host = startHost({ ...project, assets: repoPath("dist"), terminal: true });
  defer(() => host.close());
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
  const saved = () => page.waitForResponse((r) => r.url().includes("/api/") && r.ok());
  const open = async () => {
    await page.getByLabel("Settings", { exact: true }).click();
    await button("Hotkeys").click();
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
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());

  await open();
  await shot("page");
  const search = dialog.getByLabel("Search hotkeys", { exact: true });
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
  await expression.fill("terminalFocus &&");
  await when.getByRole("alert").waitFor();
  assert.ok(await button("Save").isDisabled());
  await expression.fill("");
  await when.getByRole("button", { name: "Condition", exact: true }).click();
  await choose(when.getByLabel("Condition", { exact: true }), "inputFocus");
  await when.getByRole("button", { name: "Not", exact: true }).click();
  await when.getByRole("button", { name: "Group", exact: true }).click();
  assert.equal(await expression.inputValue(), "!inputFocus && (terminalFocus || !inputFocus)");
  await shot("when");
  await expression.fill("!inputFocus");
  await expression.press("Enter");
  await when.waitFor({ state: "hidden" });
  await save();

  // A second shortcut for a command that keeps its first.
  await button("Add shortcut").click();
  await dialog.getByLabel("Command", { exact: true }).fill("Copy");
  await page.getByRole("option", { name: "Copy", exact: true }).click();
  await dialog.getByLabel("Shortcut for new shortcut", { exact: true }).click();
  await press("Alt+j");
  await shot("add");
  await save();
  await button("Edit shortcut for Copy: Alt+J").waitFor();
  await button("Edit shortcut for Copy: Ctrl+C").waitFor();

  // The same from the command's own row, twice.
  for (const [i, key] of ["k", "l"].entries()) {
    await button("Add another shortcut for Select all").first().click();
    await press("Alt+" + key);
    if (!i) await shot("another");
    await save();
    await button("Edit shortcut for Select all: Alt+" + key.toUpperCase()).waitFor();
  }
  await button("Edit shortcut for Select all: Ctrl+A").waitFor();

  await button("Actions for Save file").click();
  await Promise.all([saved(), page.getByRole("menuitem", { name: "Remove shortcut" }).click()]);
  await button("Edit shortcut for Save file: Unassigned").waitFor();
  await choose(dialog.getByLabel("Filter shortcuts", { exact: true }), "changed");
  assert.equal(await dialog.locator(".key-pill").count(), 9);
  await shot("changed");
  await close();

  await page.reload();
  await editor.waitFor();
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
  assert.equal(await clipboard(), line, "The added shortcut copies");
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
  await button("Hotkeys").click();
  await edit("Cut", "Ctrl+X", "Control+b");
  await dialog.getByText(/Also used by Toggle thread sidebar\./).waitFor();
  await shot("light-conflict");
  await page.setViewportSize({ width: 390, height: 750 });
  await dialog.locator(".key-warning").first().scrollIntoViewIfNeeded();
  await shot("compact");
  const overflow = await dialog.evaluate((el) =>
    [...el.querySelectorAll(".key-row")].some((row) => row.scrollWidth > row.clientWidth),
  );
  assert.equal(overflow, false, "Rows fit a narrow window");
  assert.deepEqual(errors, []);
  console.log("Hotkeys: search, recording, conditions, extra shortcuts, removal and reset passed.");
});
