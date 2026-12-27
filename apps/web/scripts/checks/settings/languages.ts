// Run after build:web. Every text in Settings can be translated, every language fits the pages and
// a search finds settings by their translated and their English name.
// WCB_LANGUAGE_SHOTS=<folder> also saves screenshots.
import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import type { Messages } from "../../../src/i18n";
import { services } from "@w-code/forges/services";
import { startHost } from "@w-code/server";
import { conditions } from "@w-code/preferences/keymap";
import { builtIns } from "@w-code/themes/builtin";
import { languages, type Language } from "@w-code/preferences/languages";
import { fixture } from "@w-code/testing/fixture";
import { readMessages, sourceTexts } from "../../i18n";
import { choose } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  terminal: true,
  run: async () => {},
  agentStatus: async () => ({ codex: { installed: true }, claude: { installed: true } }),
});
const shots = process.env.WCB_LANGUAGE_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const translated = Object.keys(languages).filter((id) => id !== "en") as Exclude<Language, "en">[];
const messages = Object.fromEntries(
  await Promise.all(translated.map(async (id) => [id, await readMessages(id)] as const)),
);

/** Every text in brackets, so one that nobody passed to `t` stands out. */
const mark = (text: string) => `⟦${text.replace(/\{\w+\}/g, "⟧$&⟦")}⟧`;
const { texts } = await sourceTexts();
const marked: Messages = Object.fromEntries(
  [...texts].map(([key, { one }]) => [
    key,
    one === undefined ? mark(key) : { one: mark(key), other: mark(key) },
  ]),
);
/** Names, data, keys and samples, which are the same in every language. */
const untranslated = [
  /^[^\p{L}]*$/u,
  /^(W Code( Bun)?|W Connect|T3 Code|Codex|Claude( Code)?|Git(Hub)?( CLI)?|SQLite|orbit|MCP)$/,
  new RegExp(
    `^(${Object.values(services)
      .map(({ name }) => name)
      .join("|")}|Cursor Origin)$`,
  ),
  /^(Antigravity|Kiro|fx|OpenCode|Grok Build)$/,
  // Themes to search for.
  /^(Dracula|Catppuccin|Nord|Tokyo Night)$/,
  /^(Ctrl|Shift|Alt|Tab|Enter|Escape|Space|Backspace|Delete|Home|End|Page ?(Up|Down)|F\d+|[A-Z])$/i,
  new RegExp(`^(${Object.values(languages).join("|")})$`),
  // Condition names, model ids, paths, fonts, licenses and the initials of a project.
  new RegExp(
    `^!?(${Object.keys(conditions).join("|")})( && !?(${Object.keys(conditions).join("|")}))*$`,
  ),
  new RegExp(`^(${builtIns.map((theme) => theme.name).join("|")})$`),
  /^(gpt|claude)-[\w.-]+$/,
  /orbit$/,
  /^(\d+ px|[\d.]+ [KMGT]?B|Inter|Consolas, .*|OT)$/,
  // What the fields of a dialog suggest, and an hour.
  /^(\{ "version": 1|(codex|grok)$|~\/\.(codex|grok)$|\.composer \{|notes$|npx$|release-notes$|SKILL\.md$|npm run |\*\.ts: |threadRunning && |\d\d Uhr$)/,
  /^(Code - OSS|Icons - Maintained|LunIcons|xterm\.js( fit addon)?)$/,
];

const browser = await chromium.launch();
const failures: string[] = [];
async function open(language: Language) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    colorScheme: "dark",
    locale: "en-US",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => failures.push(`${language}: ${error.message}`));
  // The signed-in GitHub account belongs to whoever runs this.
  await page.route("**/api/sourceControl", (route) =>
    route.fulfill({ json: { git: "2.50.0", gh: "2.0.0", account: "example" } }),
  );
  // This host starts no programs, so it doesn't list agents to download either.
  await page.route("**/api/registryAgents", (route) => route.fulfill({ json: [] }));
  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  return page;
}
/** Opens every page of Settings in turn. */
async function pages(page: Page, visit: (name: string) => Promise<void>) {
  const items = page.locator(".pref-nav [role=group] button");
  const count = await items.count();
  assert.ok(count > 12, "the pages of Settings");
  for (let i = 0; i < count; i++) {
    await items.nth(i).click();
    await page.evaluate(() => document.fonts.ready);
    const advanced = page.locator(".pref-advanced[aria-expanded=false]");
    while (await advanced.count()) await advanced.first().click();
    await visit(String(i + 1).padStart(2, "0"));
  }
}
const shot = async (page: Page, name: string) => {
  if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
};

try {
  const first = await open("en");
  await first.keyboard.press("Control+,");
  const dialog = first.locator(".pref-modal");
  await dialog.getByRole("button", { name: "General", exact: true }).click();
  await first.route("**/i18n/de.json", (route) => route.fulfill({ json: marked }));
  await choose(dialog.getByLabel("Language", { exact: true }), "de");
  await dialog.getByText(mark("General")).first().waitFor();
  const leftovers = new Set<string>();
  const collect = async (name: string, inside = dialog) => {
    const texts = await inside.evaluate((root) => {
      const found: string[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement!;
        // Code, keys and the diagnostics report are the same everywhere, and so is the code editor.
        if (!parent.closest("code, pre, kbd, script, style, [translate=no], .we-editor"))
          found.push(node.textContent!.trim());
      }
      for (const el of root.querySelectorAll(":not(.we-editor, .we-editor *)"))
        for (const name of ["aria-label", "data-tip", "placeholder", "title", "alt"]) {
          const value = el.getAttribute(name)?.trim();
          if (value && value !== "true") found.push(value);
        }
      return found;
    });
    for (const text of texts)
      if (!text.includes("⟦") && !text.includes("⟧") && !untranslated.some((rule) => rule.test(text)))
        leftovers.add(`${name}: ${text}`);
  };
  await pages(first, (name) => collect(name));
  for (const [page, opener] of [
    ["Appearance", "Add theme"],
    ["Appearance", "Create theme"],
    ["Providers", "Add provider"],
    ["Tools", "Add server…"],
    ["Tools", "New skill…"],
    ["Scheduled tasks", "New task"],
  ]) {
    await dialog.getByRole("button", { name: mark(page), exact: true }).click();
    await dialog
      .getByRole("button", { name: mark(opener), exact: true })
      .first()
      .click();
    const inner = first.locator("dialog[open]:not(.pref-modal), [role=dialog]:not(.pref-modal)").last();
    await inner.waitFor();
    await collect(opener, inner);
    await first.keyboard.press("Escape");
    await inner.waitFor({ state: "detached" });
  }
  await first.context().close();
  if (leftovers.size) failures.push("Not translated:\n  " + [...leftovers].join("\n  "));

  // The choice is a preference of the profile, so one language is shown at a time.
  for (const id of translated) {
    const page = await open(id);
    await page.keyboard.press("Control+,");
    const dialog = page.locator(".pref-modal");
    await dialog.locator(".pref-nav [role=group] button").first().click();
    await choose(dialog.locator("#pref-language [role=combobox]"), id);
    await page.waitForFunction((id) => document.documentElement.lang === id, id);
    await pages(page, async (name) => {
      const wide = await dialog.evaluate((root) =>
        [...root.querySelectorAll<HTMLElement>("*")]
          .filter(
            (el) =>
              el.scrollWidth > el.clientWidth + 1 &&
              el.clientWidth > 0 &&
              getComputedStyle(el).overflowX !== "visible" &&
              getComputedStyle(el).textOverflow !== "ellipsis" &&
              !el.matches("input, textarea, .pref-hidden, .theme-circle"),
          )
          .map((el) => el.className || el.tagName),
      );
      if (wide.length) failures.push(`${id} ${name}: wider than its place: ${wide.join(", ")}`);
      await shot(page, `${id}-${name}`);
    });
    for (const query of [messages[id]["Reduce motion"] as string, "Reduce motion"]) {
      await page.keyboard.press("Control+f");
      await dialog.locator(".pref-nav input").fill(query);
      const result = dialog
        .getByRole("option")
        .filter({ hasText: messages[id]["Reduce motion"] as string });
      await result.first().waitFor();
      await dialog.locator(".pref-nav input").fill("");
    }
    await page.context().close();
  }
  assert.deepEqual(failures, []);
  console.log(`Settings is translated in ${translated.length} languages.`);
} catch (error) {
  if (failures.length) console.error(failures.join("\n"));
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
