// Run after build:web. What reaches the message box without a click into it: characters, pasted
// text and links, and dropped threads and files. Then quotes around a selection and
// the languages of a code block. No provider is contacted.
// Screenshots go to the folder given, or artifacts/type-and-drop.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { draftOf, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/type-and-drop");
await mkdir(shots, { recursive: true });
const project = await fixture();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async () => {},
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  const input = page.getByLabel("Message agent");
  const menu = page.getByRole("listbox", { name: "Suggestions" });
  const row = (title: string) => page.locator(".threadbar [data-thread]").filter({ hasText: title });
  const shot = (name: string) => page.screenshot({ path: join(shots, name + ".png") });
  const blur = () => page.evaluate(() => (document.activeElement as HTMLElement).blur());
  const focused = () => input.evaluate((node) => node === document.activeElement);
  const clipboard = (text: string) => page.evaluate((text) => navigator.clipboard.writeText(text), text);
  async function empty() {
    await input.press("Control+a");
    await input.press("Delete");
  }
  await row("Improve project search").locator(".tb-open").click();

  // A character goes into the message, one behind a dialog does not.
  await blur();
  await page.keyboard.type("Compare ");
  assert.equal(await draftOf(input), "Compare ");
  await tip(page, "Settings").click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.waitFor();
  await blur();
  await page.keyboard.press("x");
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });
  assert.equal(await draftOf(input), "Compare ");

  // Neither do Space and shortcuts.
  await blur();
  await page.keyboard.press("Space");
  await page.keyboard.press("Control+c");
  assert.equal(await focused(), false);
  await clipboard("these two:");
  await page.keyboard.press("Control+v");
  assert.equal(await draftOf(input), "Compare these two:");

  // The link of a thread becomes a mention, unless it is pasted as text.
  await empty();
  const other = row("Refine dark mode");
  const id = await other.getAttribute("data-thread");
  const link = "w-code://thread/" + id;
  await clipboard(link);
  await blur();
  await page.keyboard.press("Control+v");
  const mention = await draftOf(input);
  assert.match(mention, /^\[@?Refine dark mode\]\(.+\) $/);
  await shot("thread-link");
  await empty();
  await page.keyboard.press("Control+Shift+v");
  assert.equal(await draftOf(input), link);
  await empty();

  // Dropped things go behind what is there.
  await input.fill("Like");
  await other.locator(".tb-open").dragTo(input);
  assert.equal(await draftOf(input), "Like " + mention);
  assert.equal(await focused(), true);
  await empty();
  await row("Improve project search").locator(".tb-open").dragTo(input);
  assert.equal(await draftOf(input), "");
  // The files take the place of the thread, but not of its side chat.
  await page.getByRole("button", { name: "Ask in a side chat" }).click();
  const side = page.getByLabel("Message side chat");
  await side.waitFor();
  await page.keyboard.press("Control+Shift+E");
  await page.locator('[data-item-path="src/search.ts"]').first().dragTo(side);
  assert.equal(await draftOf(side), "[search.ts](src/search.ts) ");
  await page.getByRole("button", { name: "Close side chat" }).click();
  await row("Improve project search").locator(".tb-open").click();

  // Quotes and brackets go around a selection.
  for (const [open, around] of Object.entries({ '"': '"word"', "(": "(word)", "„": "„word“" })) {
    await input.fill("word");
    await input.press("Control+a");
    await page.keyboard.type(open);
    assert.equal(await draftOf(input), around);
  }

  // A code block offers its languages, and Enter without a choice starts a plain one.
  await empty();
  await page.keyboard.type("```");
  await menu.getByRole("option", { name: "Plain text", selected: true }).waitFor();
  await shot("languages");
  await page.keyboard.press("Enter");
  assert.equal(await draftOf(input), "```\n");
  await empty();
  await page.keyboard.type("```type");
  await menu.getByRole("option", { name: "TypeScript typescript", selected: true }).waitFor();
  await page.keyboard.press("Enter");
  await page.keyboard.type("let a = 1;");
  await page.keyboard.press("Enter");
  await page.keyboard.type("```");
  assert.equal(await draftOf(input), "```typescript\nlet a = 1;\n```");
  assert.equal(await menu.count(), 0);
  await shot("code");
  // A short name stays as it was typed, and one that is not listed is fine too.
  for (const name of ["ts", "mermaid"]) {
    await empty();
    await page.keyboard.type("```" + name);
    await page.keyboard.press("Enter");
    assert.equal(await draftOf(input), "```" + name + "\n");
  }
  assert.deepEqual(errors, []);
  console.log("Typing and dropping verified. Screenshots in " + shots);
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  console.log(errors);
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
    () => {},
  );
}
