import { strict as assert } from "node:assert";
import { basename, delimiter, join } from "node:path";
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { withoutClis } from "@w-code/agents/fixtures/source";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { defaults } from "@w-code/preferences";
import { fixture } from "@w-code/testing/fixture";
import { everyPage } from "./settings-pages";
import { choose } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. No personal workspace, provider invocations or native dialogs.
const project = await fixture();
const opened: string[] = [];
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true }));
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    // A desktop shell has a folder dialog. Only then is the custom frontend offered.
    chooseFolder: async () => undefined,
    openFrontend: async (root) => {
      opened.push(basename(root));
      return true;
    },
    customFrontend: {
      saved: "C:/fork/dist",
      choose: async () => opened.push("use") > 0,
      restore: () => void opened.push("restore"),
    },
  });
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  // Settings asks each CLI for its sign-in. The ones of this computer stay out of it.
  withoutClis(project.profile);
  const tools = join(project.profile, "tools");
  for (const name of ["claude", "codex"]) await fakeProgram(tools, name, name, "account");
  process.env.PATH = tools + delimiter + process.env.PATH;
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 }, colorScheme: "dark" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(4000);
  await page.goto(host.url);
  const editor = page.locator(".we-input").first();
  await editor.waitFor();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const press = (key: string) => page.keyboard.press(key);
  const label = (name: string) => dialog.getByLabel(name, { exact: true });
  const editorSize = defaults.fontSize + 1;
  const chatSize = defaults.chatFontSize + 2;
  async function checkFonts(code: number, chat: number) {
    for (const [selector, size] of [
      [".we-input", code],
      [".we-code", code],
      [".chat-agent .answer p", chat],
    ] as const) {
      const actual = await page
        .locator(selector)
        .first()
        .evaluate((el) => getComputedStyle(el).fontSize);
      assert.equal(actual, size + "px", selector);
    }
  }
  async function checkSizes(code: number, chat: number) {
    assert.equal(await label("Monospace font size").getAttribute("value"), String(code));
    assert.equal(await label("Interface font size").getAttribute("value"), String(chat));
  }
  async function checkTheme(theme: "light" | "midnight") {
    const color = theme === "light" ? "rgb(255, 255, 255)" : "rgb(25, 26, 28)";
    await page
      .locator(`.workbench[data-theme="${theme}"] .we-editor[data-theme="${theme}"]`)
      .first()
      .waitFor();
    for (const selector of [".we-editor", ".right"]) {
      const actual = await page
        .locator(selector)
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.equal(actual, color, selector);
    }
  }
  const shot = async (name: string) => {
    if (!process.env.WCB_SETTINGS_SHOTS) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: join(process.env.WCB_SETTINGS_SHOTS, name + ".png"),
      animations: "disabled",
    });
  };
  await checkTheme("midnight");
  await checkFonts(defaults.fontSize, defaults.chatFontSize);
  await page.getByLabel("Settings", { exact: true }).click();
  await dialog.waitFor();
  await shot("settings");
  await button("General").focus();
  await press("ArrowDown");
  assert(await button("Appearance").evaluate((el) => el === document.activeElement));
  assert.equal(await button("General").getAttribute("aria-current"), "page");
  await button("Navigation entries").click();
  await label("Issues").uncheck();
  await press("Escape");
  assert.equal(await button("Navigation entries").innerText(), "2 of 3 on");
  await page.mouse.click(10, 300);
  await dialog.waitFor({ state: "hidden" });
  await press("Control+,");
  assert.equal(await button("Navigation entries").innerText(), "2 of 3 on");
  await button("Maintenance").click();
  await button("View diagnostics").click();
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/openFrontend")),
    button("Open in new window…").click(),
  ]);
  await dialog.getByText("Not available at the last start: C:/fork/dist").waitFor();
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/useFrontend")),
    button("Use custom frontend…").click(),
  ]);
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/restoreFrontend")),
    button("Reset Custom frontend").click(),
  ]);
  assert.deepEqual(opened, ["orbit", "use", "restore"]);
  await shot("frontend");
  await button("Appearance").click();
  await checkSizes(defaults.fontSize, defaults.chatFontSize);
  await button("Light").click();
  await checkTheme("light");
  await button("System").click();
  await checkTheme("midnight");
  await page.emulateMedia({ colorScheme: "light" });
  await checkTheme("light");
  await button("Dark").click();
  await checkTheme("midnight");
  await label("Word wrap").click();
  await choose(label("Monospace font size"), String(editorSize));
  await choose(label("Interface font size"), String(chatSize));
  await checkFonts(editorSize, chatSize);
  assert.equal(await editor.getAttribute("wrap"), "soft");
  await dialog.locator(".pref-scroll").evaluate((el) => (el.scrollTop = 0));
  await press("Control+f");
  const search = dialog.getByRole("combobox", { name: "Search settings" });
  await search.fill("model");
  await press("ArrowDown");
  await shot("search");
  await search.fill("codex");
  await press("Enter");
  await label("Codex default model").waitFor();
  await press("Escape");
  // The scope lists every project. This profile has one.
  const scope = async (name: "All projects" | "orbit") => {
    await label("Project scope").click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  await scope("orbit");
  await label("Codex default model").fill("--invalid");
  await label("Codex default model").press("Enter");
  await dialog.getByRole("alert").waitFor();
  await label("Codex default model").fill("demo-model");
  await label("Codex default model").press("Enter");
  await shot("providers");
  await scope("All projects");
  assert.equal(await label("Codex default model").inputValue(), "");
  await scope("orbit");
  assert.equal(await label("Codex default model").inputValue(), "demo-model");
  await button("Keybindings").click();
  assert.ok(await button("Add keybinding").isDisabled());
  await scope("All projects");
  await button("Edit shortcut for New thread: Ctrl+N").click();
  await press("Control+b");
  await dialog.getByLabel(/Conflicts with Toggle thread sidebar\./).waitFor();
  await label("Keybinding for New thread").click();
  await press("Control+Shift+j");
  await button("Save").click();
  await button("Edit shortcut for New thread: Ctrl+Shift+J").waitFor();
  await shot("hotkeys");
  await button("Appearance").click();
  // Preference writes are serialized. Wait for the final update before discarding this page.
  await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/preferences") &&
        response.request().postDataJSON()?.[1]?.mode === "light" &&
        response.ok(),
    ),
    button("Light").click(),
  ]);
  await press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.reload();
  await editor.waitFor();
  await checkTheme("light");
  await checkFonts(editorSize, chatSize);
  assert.equal(await editor.getAttribute("wrap"), "soft");
  await shot("restored-workbench");
  await editor.focus();
  await press("Control+Shift+j");
  await page.getByText("demo-model", { exact: true }).first().waitFor();
  await page.getByRole("button", { name: "Improve project search", exact: true }).click();
  await press("Control+,");
  await button("Appearance").click();
  assert.equal(await label("Word wrap").getAttribute("aria-checked"), "true");
  await checkSizes(editorSize, chatSize);
  assert.equal(await button("Light").getAttribute("aria-pressed"), "true");
  await button("General").click();
  await button("Restore defaults").click();
  const confirm = dialog.getByRole("alertdialog", { name: "Restore defaults" });
  assert.match(await confirm.innerText(), /Colors & themes.*Interface font/s);
  await confirm.getByRole("button", { name: "Restore defaults" }).click();
  await checkTheme("midnight");
  await checkFonts(defaults.fontSize, defaults.chatFontSize);
  assert.equal(await editor.getAttribute("wrap"), "off");
  assert.equal(await button("Navigation entries").innerText(), "3 of 3 on");
  await button("Providers").click();
  await scope("orbit");
  assert.equal(await label("Codex default model").inputValue(), "demo-model");
  await dialog.locator("#pref-codexModel").getByRole("button", { name: /^Reset / }).click();
  assert.equal(await label("Codex default model").inputValue(), "");
  await button("Keybindings").click();
  await scope("All projects");
  await button("Edit shortcut for New thread: Ctrl+Shift+J").waitFor();
  await button("Actions for New thread").first().click();
  await dialog.getByRole("menuitem", { name: "Reset to default" }).click();
  await button("Edit shortcut for New thread: Ctrl+N").waitFor();
  assert.equal(await button("Edit shortcut for New thread: Ctrl+Shift+J").count(), 0);
  await button("Appearance").click();
  await checkSizes(defaults.fontSize, defaults.chatFontSize);
  await page.setViewportSize({ width: 390, height: 750 });
  await shot("compact");
  await press("/");
  await search.fill("word wrap");
  await press("Enter");
  assert.equal(await label("Word wrap").getAttribute("aria-checked"), "false");
  assert(await dialog.locator(".pref-scroll").evaluate((el) => el.scrollWidth === el.clientWidth));
  await press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  await everyPage(browser, process.env.WCB_SETTINGS_SHOTS);
  console.log(
    "Every page, settings, search, custom frontend callback, appearance, scopes, hotkeys, new threads, persistence, restore and compact layout passed.",
  );
});
