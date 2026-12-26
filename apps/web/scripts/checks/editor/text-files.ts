import { chromium, type Page } from "playwright";
import { Database } from "bun:sqlite";
import { appendFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";

/**
 * Run after `bun run build:web`. Opens text the editor does not take: large files and older
 * encodings. A first argument is a folder for screenshots.
 */
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await fixture();
const lines = (count: number, line: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => line(i + 1)).join("\n");
const log = lines(40_000, (i) =>
  i === 20_000 ? `long ${"-".repeat(5000)} end` : `10:42:07 INFO  request ${i} took ${i % 900} ms`,
);
const files = {
  "big.log": log,
  // Taller than a browser lays out.
  "huge.log": lines(1_300_000, (i) => `event ${i}`),
  "wrapped.ts": lines(6000, (i) => `export const value${i} = ${i};`),
  "umlaute.ini": Buffer.from("[Gr\xf6\xdfe]\r\nH\xf6he=\xfcber 3 m\r\n", "latin1"),
  "export.reg": Buffer.from(
    "\ufeffWindows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER]\r\n",
    "utf16le",
  ),
  "preise.csv": Buffer.from("K\xe4se;Preis\n\xc4lter;3,50\n", "latin1"),
  "tool.bin": new Uint8Array([77, 90, 0, 0, 1]),
};
await Promise.all(
  Object.entries(files).map(([name, data]) => Bun.write(join(project.root, name), data)),
);
{
  const db = new Database(project.database);
  const row = db.query("SELECT root, data FROM projects").get() as { root: string; data: string };
  const state = JSON.parse(row.data);
  state.wordWrap = true;
  state.threads[0].messages.at(-1).text =
    "See [the slow one](big.log:39000), [the next](big.log:12) and [the end](huge.log:1299990).";
  db.run("UPDATE projects SET data = ? WHERE root = ?", [JSON.stringify(state), row.root]);
  db.close();
}
const host = startHost({ ...project, assets: repoPath("dist") });
const api = (method: string, ...args: unknown[]) =>
  fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
assert((await api("preferences", "device", { mode: "system", wordWrap: true })).ok);
const browser = await chromium.launch({ channel: process.env.WCB_CHANNEL, args: ["--lang=en-US"] });
const context = await browser.newContext({
  viewport: { width: 1550, height: 824 },
  locale: "en-US",
  colorScheme: "dark",
  permissions: ["clipboard-read", "clipboard-write"],
});
context.setDefaultTimeout(8000);
const errors: string[] = [];
context.on("weberror", (error) => errors.push(error.error().message));
const page: Page = await context.newPage();
const capture = async (name: string) => {
  if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
};
async function open(name: string) {
  await page.keyboard.press("Control+p");
  await page.keyboard.insertText(name);
  await page.locator(".wc-pick-row", { hasText: name }).first().waitFor();
  await page.keyboard.press("Enter");
  await page.locator(".tab.active", { hasText: name }).waitFor();
}
const text = (name: string) => page.getByRole("region", { name: "Text of " + name });
const footer = (shown: string | RegExp) => page.locator(".preview-bar", { hasText: shown }).waitFor();
const line = (name: string, at: number) =>
  text(name).locator(".preview-line", { has: page.locator(`[data-line="${at}"]`) });

try {
  await page.goto(host.url);
  await page.locator(".we-source").first().waitFor();

  // A log over the editor's limit. A link opens it at its line, also when it is open already.
  await page.getByRole("button", { name: "the slow one" }).click();
  await line("big.log", 39_000).and(page.locator("[data-target]")).waitFor();
  assert(await line("big.log", 39_000).isVisible());
  await footer(/^Read-only · 40,000 lines · 1\.\d MB · UTF-8$/);
  await capture("large");
  await page.getByRole("button", { name: "the next" }).click();
  await line("big.log", 12).and(page.locator("[data-target]")).waitFor();
  assert((await text("big.log").locator(".preview-line").count()) < 120, "Every row is in the page");
  await page.locator(".tab.active", { hasText: "big.log" }).waitFor();

  // Copying takes the whole file, not only the rows in the page.
  await text("big.log").press("Control+a");
  await page.keyboard.press("Control+c");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), log);

  // The keyboard scrolls, and a change on disk keeps the place.
  await text("big.log").press("Control+End");
  await line("big.log", 40_000).waitFor();
  await appendFile(join(project.root, "big.log"), "\none more");
  await page.keyboard.press("Control+Shift+E");
  await tip(page, "Refresh").click();
  await footer("40,001 lines");
  assert(await line("big.log", 40_000).isVisible(), "The view moved");

  // Older encodings.
  await open("umlaute.ini");
  await footer("Windows-1252");
  await text("umlaute.ini").getByText("Höhe=über 3 m").waitFor();
  await capture("encoding");
  await open("export.reg");
  await footer("UTF-16 LE");
  await text("export.reg").getByText("[HKEY_CURRENT_USER]").waitFor();
  await open("preise.csv");
  await page.getByRole("button", { name: "Show Preview" }).click();
  await page.getByRole("region", { name: "Table preview" }).getByText("Käse").waitFor();

  // Programs stay closed.
  await open("tool.bin");
  await page.getByText("Binary file").waitFor();

  // More lines than fit in one element.
  await tip(page, "Conversation").click();
  await page.getByRole("button", { name: "the end" }).click();
  await line("huge.log", 1_299_990).and(page.locator("[data-target]")).waitFor();
  assert(await line("huge.log", 1_299_990).isVisible());
  await text("huge.log").press("Control+End");
  await line("huge.log", 1_300_000).waitFor();
  const [bottom, view] = await Promise.all([
    line("huge.log", 1_300_000).boundingBox(),
    text("huge.log").boundingBox(),
  ]);
  assert(Math.abs(bottom!.y + bottom!.height - view!.y - view!.height) < 24, "The last line is cut off");
  await text("huge.log").press("Control+Home");
  await line("huge.log", 1).waitFor();

  // A long file in the editor does not wrap, whatever the setting says.
  await open("wrapped.ts");
  await page.getByRole("textbox", { name: "Code editor, wrapped.ts" }).waitFor();
  assert((await page.locator(".we-row").count()) < 120, "Every row is in the page");
  await open("search.ts");
  await page.locator('.we-editor[data-wrap="true"]').waitFor();

  await page.keyboard.press("Control+B");
  await page.keyboard.press("Control+Alt+B");
  await page.setViewportSize({ width: 700, height: 700 });
  await page.emulateMedia({ colorScheme: "light" });
  await open("big.log");
  await line("big.log", 1).waitFor();
  await capture("narrow");
  assert.deepEqual(errors, []);
  console.log("Text file checks passed.");
} catch (error) {
  await capture("failed");
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
