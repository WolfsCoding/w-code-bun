// Run after build:web. Finds a theme in Settings, previews its variants and adds two of them.
// Open VSX is a local stand-in, and no agent CLI runs. An argument names the screenshot folder.
import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright";
import { startHost } from "@w-code/server";
import { parseColor } from "@w-code/themes";
import { scriptedAgent } from "@w-code/testing/agentFixture";
import { fixture } from "@w-code/testing/fixture";
import { openVsxFixture } from "@w-code/testing/openVsxFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/open-vsx");
await mkdir(shots, { recursive: true });
const theme = (background: string, text: string, button: string, keyword: string) => ({
  colors: {
    "editor.background": background,
    "editor.foreground": text,
    "button.background": button,
  },
  tokenColors: [{ scope: "keyword", settings: { foreground: keyword } }],
  // What a theme file for this app could carry, and an extension must not.
  css: "* { display: none !important }",
});
const files = {
  "themes/night.json": theme("#101820", "#d8e4ec", "#2f9bd8", "#ff9e64"),
  "themes/dusk.json": { include: "./night.json", colors: { "editor.background": "#2a1c30" } },
  "themes/day.json": theme("#fbf7ef", "#2b2b2b", "#b4552d", "#8a3ffc"),
};
const themes = [
  { label: "Harbor Night", uiTheme: "vs-dark", path: "./themes/night.json" },
  { label: "Harbor Dusk", uiTheme: "vs-dark", path: "./themes/dusk.json" },
  { label: "Harbor Day", uiTheme: "vs", path: "./themes/day.json" },
];
const long = "A calm theme for long evenings by the water, with soft contrast in every panel. ";
const registry = openVsxFixture([
  { id: "harbor.theme-harbor", title: "Harbor", downloads: 492844, themes, files, description: long },
  {
    ...{ id: "tidewater-studio.harbor-lights-pro", title: "Harbor Lights Pro with a very long name" },
    ...{ downloads: 1, themes, files, description: long.repeat(4) },
  },
  { id: "broken.harbor-broken", title: "Harbor Broken", themes },
  { id: "icons.harbor-icons", title: "Harbor Icons" },
]);
const project = await fixture();
const host = startHost({
  ...{ ...project, assets: repoPath("dist"), run: scriptedAgent().run },
  themeRegistry: registry.origin,
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 860 }, colorScheme: "dark" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const dialog = page.getByRole("dialog", { name: "Add a theme" });
  const search = dialog.getByRole("textbox", { name: "Search themes on Open VSX" });
  const panel = page.getByRole("dialog", { name: "Harbor", exact: true });
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const painted = (hex: string) => {
    const { r, g, b } = parseColor(hex)!;
    return page.waitForFunction(
      (color) => getComputedStyle(document.querySelector(".we-editor")!).backgroundColor === color,
      `rgb(${r}, ${g}, ${b})`,
    );
  };
  const fits = async (at: Page, selector: string) =>
    assert(
      await at.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth),
      selector + " scrolls sideways",
    );

  await page.getByLabel("Settings", { exact: true }).click();
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await settings.getByRole("button", { name: "Add theme", exact: true }).click();
  await shot("start");
  assert.equal(registry.asked.length, 0, "Nothing is asked before the user searches.");

  await search.fill("harbor");
  await dialog.getByRole("status").getByText("3 results").waitFor();
  const names = () => dialog.locator(".theme-found h3").allTextContents();
  assert.deepEqual(await names(), [
    "Harbor",
    "Harbor Lights Pro with a very long name",
    "Harbor Broken",
  ]);
  await dialog.getByText("493K downloads").waitFor();
  await dialog.getByText("1 download", { exact: false }).last().waitFor();
  await shot("results-dark");
  await dialog.getByRole("combobox", { name: "Sort themes" }).click();
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/searchThemes")),
    page.getByRole("option", { name: "Newest" }).click(),
  ]);
  assert(registry.asked.some((url) => url.includes("sortBy=timestamp")));

  // An extension without a readable theme, and a download that was changed on the way.
  await dialog.getByRole("button", { name: "Preview Harbor Broken" }).click();
  await dialog.getByText("That extension has no color theme this app can read.").waitFor();
  registry.damage(true);
  await dialog.getByRole("button", { name: "Preview Harbor", exact: true }).click();
  await dialog.getByText("That download is damaged. Try again.").waitFor();
  await shot("damaged");
  registry.damage(false);

  // Each variant paints the workbench. Going back keeps the results and drops the colors.
  await dialog.getByRole("button", { name: "Preview Harbor", exact: true }).click();
  await panel.waitFor();
  await painted("#101820");
  await shot("preview-dark");
  await panel.getByRole("button", { name: "Harbor Day" }).click();
  await painted("#fbf7ef");
  await shot("preview-light");
  await page.keyboard.press("Escape");
  await dialog.waitFor();
  assert.equal(await search.inputValue(), "harbor");
  assert.equal((await names()).length, 3);
  await page.locator('.workbench[data-theme="midnight"]:not([data-palette])').waitFor();

  await dialog.getByRole("button", { name: "Preview Harbor", exact: true }).click();
  await panel.getByRole("button", { name: "Harbor Dusk" }).click();
  await panel.getByRole("button", { name: "Add theme" }).click();
  await settings
    .getByRole("status")
    .filter({ hasText: "Harbor Dusk added. It is now your dark theme." })
    .waitFor();
  await painted("#2a1c30");
  assert.equal(await page.getByText("Custom CSS", { exact: true }).count(), 0);
  await shot("added");

  // The same theme again asks first.
  await settings.getByRole("button", { name: "Add theme", exact: true }).click();
  await search.fill("harbor");
  await dialog.getByRole("button", { name: "Preview Harbor", exact: true }).click();
  await panel.getByRole("button", { name: "Harbor Dusk" }).click();
  await panel.getByRole("button", { name: "Add theme" }).click();
  await panel.getByText("You already have a theme called “Harbor Dusk”.").waitFor();
  await shot("conflict");
  await panel.getByRole("button", { name: "Keep both" }).click();
  await settings.getByRole("status").filter({ hasText: "Harbor Dusk 2 added." }).waitFor();

  // Escape empties the search before it closes the dialog.
  await settings.getByRole("button", { name: "Light", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 750 });
  await settings.getByRole("button", { name: "Add theme", exact: true }).click();
  await shot("start-narrow");
  await search.fill("harbor");
  await dialog.getByRole("status").getByText("3 results").waitFor();
  await fits(page, ".theme-import");
  await shot("results-light-narrow");
  await dialog.getByRole("button", { name: "Preview Harbor", exact: true }).click();
  await panel.waitFor();
  await fits(page, ".theme-variants");
  await shot("preview-narrow");
  await page.keyboard.press("Escape");
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  await dialog.getByRole("textbox", { name: "Theme JSON" }).waitFor();
  await search.fill("no such theme");
  await dialog.getByText("No open-source themes found. Try a broader search.").waitFor();
  registry.stop();
  await search.fill("harbor");
  await dialog.getByText("Could not reach Open VSX.").waitFor();
  await shot("offline-narrow");
  await search.press("Escape");
  await search.press("Escape");
  await dialog.waitFor({ state: "detached" });

  await page.reload();
  await page.setViewportSize({ width: 1450, height: 860 });
  await page.getByLabel("Settings", { exact: true }).click();
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await settings.getByRole("button", { name: "Edit Harbor Dusk", exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log("Themes from Open VSX passed: search, sort, preview, add, conflict and failures.");
} finally {
  await browser.close();
  await host.close();
  registry.stop();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
