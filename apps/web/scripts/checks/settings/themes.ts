import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { library, parseColor } from "@w-code/themes";
import { fixture } from "@w-code/testing/fixture";
import { promptIn } from "@w-code/testing/terminalPage";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. WCB_THEME_SHOTS=<folder> also saves screenshots.
const project = await fixture();
const host = startHost({ ...project, assets: repoPath("dist"), terminal: true, run: async () => {} });
const browser = await chromium.launch();
const shots = process.env.WCB_THEME_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const rgb = (hex: string) => {
  const { r, g, b } = parseColor(hex)!;
  return `rgb(${r}, ${g}, ${b})`;
};
const builtIn = (id: string) => library({}).find((theme) => theme.id === id)!;
const vsCode = `{
  // VS Code writes comments and trailing commas.
  "name": "Harbor Night",
  "type": "dark",
  "colors": {
    "editor.background": "#101820",
    "editor.foreground": "#d8e4ec",
    "sideBar.background": "#0c1218",
    "button.background": "#2f9bd8",
    "terminal.background": "#0a0f14",
    "terminal.ansiGreen": "#7ee0a2",
  },
  "tokenColors": [
    { "scope": ["keyword", "storage.type"], "settings": { "foreground": "#ff9e64" } },
    { "scope": "string", "settings": { "foreground": "#9ece6a" } },
  ],
}`;
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 }, colorScheme: "dark" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const prompt = page.locator(".term-session .xterm-rows").filter({ hasText: promptIn("orbit") });
  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  await page
    .getByRole("navigation", { name: "Thread Tools" })
    .getByRole("button", { name: "Thread Terminal", exact: true })
    .click();
  await prompt.waitFor();

  const settings = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => settings.getByRole("button", { name, exact: true });
  const field = (name: string) => page.getByRole("textbox", { name, exact: true });
  const status = (text: string) => settings.getByRole("status").filter({ hasText: text }).waitFor();
  const shot = async (name: string) => {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  async function openThemes() {
    await page.getByLabel("Settings", { exact: true }).click();
    await button("Appearance").click();
  }
  async function closeSettings() {
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
  }
  // Colors as painted, on each kind of surface a theme has to reach.
  async function painted(expected: Partial<Record<keyof typeof surfaces, string>>) {
    for (const [name, color] of Object.entries(expected)) {
      const [selector, property] = surfaces[name as keyof typeof surfaces];
      await page
        .waitForFunction(
          ([selector, property, color]) => {
            const node = document.querySelector(selector);
            return !!node && getComputedStyle(node).getPropertyValue(property) === color;
          },
          [selector, property, rgb(color)],
        )
        .catch(async () => {
          const actual = await page
            .locator(selector)
            .first()
            .evaluate((el, property) => getComputedStyle(el).getPropertyValue(property), property);
          assert.equal(actual, rgb(color), name);
        });
    }
  }
  const surfaces = {
    frame: [".workbench", "background-color"],
    editor: [".we-editor", "background-color"],
    keyword: [".we-keyword", "color"],
    sidebar: [".threadbar", "background-color"],
    chat: [".right", "background-color"],
    terminal: [".term-session .xterm-viewport", "background-color"],
  } as const;
  const surfacesOf = (colors: (typeof grove)["colors"]) => ({
    frame: colors.chrome,
    editor: colors.canvas,
    sidebar: colors.sidebar,
    chat: colors.canvas,
    terminal: colors.terminalBackground,
  });
  const grove = builtIn("grove").dark!;
  const ocean = builtIn("ocean").light!;

  assert.equal(await page.locator(".workbench").getAttribute("data-theme"), "midnight");
  assert.equal(await page.locator(".workbench").getAttribute("data-palette"), null);
  await shot("workbench-midnight");

  // A built-in theme, with the other half left alone.
  await openThemes();
  assert.equal(await button("Use W Midnight dark mode").getAttribute("aria-pressed"), "true");
  await shot("section-midnight");
  await button("Use Grove dark mode").click();
  assert.equal(await button("Use Grove dark mode").getAttribute("aria-pressed"), "true");
  assert.equal(await button("Use W Code Light light mode").getAttribute("aria-pressed"), "true");
  await painted(surfacesOf(grove.colors));
  await shot("section-grove");

  // Escape drops a draft and puts the chosen theme back, with settings still open.
  await button("Create theme").click();
  await field("Background").fill("#402040");
  await painted({ editor: "#402040", chat: "#402040" });
  await page.keyboard.press("Escape");
  await painted(surfacesOf(grove.colors));
  assert(await button("Create theme").evaluate((el) => el === document.activeElement));

  // A custom theme from two colors, then one color set by hand.
  await button("Create theme").click();
  await field("Name").fill("Rosewood");
  await field("Background").fill("#1c1214");
  await field("Accent").fill("#e0607c");
  await shot("editor-simple");
  // The picker offers the editor's own colors. Escape closes only the picker and undoes the pick.
  const picker = page.getByRole("dialog", { name: "Background color" });
  await page.getByRole("button", { name: "Background color", exact: true }).click();
  await shot("editor-picker");
  await picker.getByRole("button", { name: "#e0607c", exact: true }).click();
  await painted({ editor: "#e0607c" });
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "detached" });
  await painted({ editor: "#1c1214" });
  assert.equal(await field("Accent").inputValue(), "#e0607c");
  await page.getByRole("checkbox", { name: "Set each color" }).check();
  // Enter keeps the color and leaves the form open.
  await page.getByRole("button", { name: "Sidebar background color", exact: true }).click();
  await field("Sidebar background hex").fill("2a1418");
  await page.keyboard.press("Enter");
  assert.equal(await field("Sidebar background").inputValue(), "#2a1418");
  await field("Accent").fill("not a color");
  assert.equal(await field("Accent").getAttribute("aria-invalid"), "true");
  await shot("editor-advanced");
  await page
    .getByRole("dialog", { name: "Create theme" })
    .getByRole("button", { name: "Create theme" })
    .click();
  await status("Rosewood added. It is now your dark theme.");
  await painted({ editor: "#1c1214", sidebar: "#2a1418", terminal: "#1c1214" });

  // A VS Code file, down to its code and terminal colors.
  await button("Add theme").click();
  await page
    .getByLabel("Theme file", { exact: true })
    .setInputFiles({ name: "harbor.json", mimeType: "application/json", buffer: Buffer.from(vsCode) });
  await page
    .getByRole("dialog", { name: "Add a theme" })
    .getByRole("button", { name: "Add theme" })
    .click();
  await status("Harbor Night added. It is now your dark theme.");
  const harbor = {
    editor: "#101820",
    keyword: "#ff9e64",
    sidebar: "#0c1218",
    chat: "#101820",
    terminal: "#0a0f14",
  };
  await painted(harbor);

  // The same name again offers to update or keep both.
  await button("Add theme").click();
  await field("Theme JSON").fill(vsCode);
  await page
    .getByRole("dialog", { name: "Add a theme" })
    .getByRole("button", { name: "Add theme" })
    .click();
  await shot("import-conflict");
  await page.getByRole("button", { name: "Keep both", exact: true }).click();
  await status("Harbor Night 2 added");
  await button("Remove Harbor Night 2").click();
  await shot("remove");
  await page.getByRole("button", { name: "Remove theme", exact: true }).click();
  await status("Harbor Night 2 removed.");
  assert.equal(await button("Use W Midnight dark mode").getAttribute("aria-pressed"), "true");

  // Different themes for light and dark, following the system.
  await button("Use Harbor Night dark mode").click();
  await button("Use Ocean light mode").click();
  // Writes are serialized, so this one landing means the earlier ones did too.
  await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/preferences") &&
        response.request().postDataJSON()?.[1]?.mode === "system" &&
        response.ok(),
    ),
    button("System").click(),
  ]);
  await painted(harbor);
  await shot("section-harbor");
  await page.emulateMedia({ colorScheme: "light" });
  await painted(surfacesOf(ocean.colors));
  await shot("section-ocean-light");

  const [file] = await Promise.all([page.waitForEvent("download"), button("Export Rosewood").click()]);
  assert.equal(file.suggestedFilename(), "rosewood.json");
  const exported = JSON.parse(await Bun.file(await file.path()).text());
  assert.equal(exported.colors.sidebar, "#2a1418");

  await closeSettings();
  await page.reload();
  // The shell and its open panel outlive the page.
  await prompt.waitFor();
  await painted(surfacesOf(ocean.colors));
  await page.emulateMedia({ colorScheme: "dark" });
  await painted(harbor);
  await openThemes();
  for (const name of ["Use Harbor Night dark mode", "Use Ocean light mode", "System"])
    assert.equal(await button(name).getAttribute("aria-pressed"), "true", name);
  await button("Edit Rosewood").waitFor();

  // Restoring defaults resets the choice and keeps the themes.
  await button("General").click();
  await button("Restore defaults").click();
  await settings.getByRole("alertdialog").getByRole("button", { name: "Restore defaults" }).click();
  await page.locator('.workbench[data-theme="midnight"]:not([data-palette])').waitFor();
  await button("Appearance").click();
  await button("Edit Rosewood").waitFor();

  if (shots)
    for (const [name, half] of [
      ["Harbor Night", "dark"],
      ["Rosewood", "dark"],
      ["Grove", "dark"],
      ["T3 Chat", "dark"],
      ["Ember", "dark"],
      ["Dark 2026", "dark"],
      ["T3 Code", "light"],
      ["Ocean", "light"],
      ["W Code Light", "light"],
    ]) {
      await button(half === "light" ? "Light" : "Dark").click();
      await button(`Use ${name} ${half} mode`).click();
      await closeSettings();
      await shot(`workbench-${name.toLowerCase().replaceAll(" ", "-")}`);
      await openThemes();
    }
  await page.setViewportSize({ width: 390, height: 750 });
  await shot("section-compact");
  assert(await settings.locator(".pref-scroll").evaluate((el) => el.scrollWidth === el.clientWidth));
  await closeSettings();
  assert.deepEqual(errors, []);
  console.log(
    "Themes passed: built-in, custom, VS Code import, separate light and dark, reload, export, remove and restore.",
  );
} finally {
  await browser.close();
  await host.close();
  // The shell works in this folder until it is gone.
  await Bun.sleep(700);
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
