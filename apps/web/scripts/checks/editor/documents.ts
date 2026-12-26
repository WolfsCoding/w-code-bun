import { chromium } from "playwright";
import { Database } from "bun:sqlite";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { docx, epub, longDocx, odp, ods, odt, pptx, xlsx } from "@w-code/testing/office";
import { zip } from "@w-code/testing/zip";
import { startHost } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";

/**
 * Run after `bun run build:web`. Opens the formats that the browser cannot show by itself.
 * A first argument is a folder for screenshots.
 */
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await fixture();
const file = (path: string) => join(project.root, path);

const db = new Database(file("shop.db"));
db.run("CREATE TABLE orders (id INTEGER PRIMARY KEY, customer TEXT, total REAL, receipt BLOB)");
db.run("CREATE TABLE empty_table (id INTEGER PRIMARY KEY, note TEXT)");
db.run(
  "INSERT INTO orders WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 12000) SELECT i, 'Customer ' || i, i / 4.0, zeroblob(3) FROM n",
);
db.close();
await Bun.write(
  file("release.zip"),
  zip({ "app/readme.txt": "hello", "app/bin/tool.exe": new Uint8Array(200_000), "app/empty/": "" }),
);
await Bun.write(file("broken.zip"), "PK, but nothing else");
await Bun.write(file("flow.mmd"), "flowchart LR\n  Draft --> Review\n  Review --> Done\n");

const documents = {
  "report.docx": docx(),
  "long.docx": longDocx(),
  "orders.xlsx": xlsx(),
  "plan.pptx": pptx(),
  "notes.odt": odt(),
  "budget.ods": ods(),
  "talk.odp": odp(),
  "way.epub": epub(),
  "letter.rtf": String.raw`{\rtf1\ansi Dear {\b reader}\par\pard\qc Goodbye}`,
  // The first bytes of the old Office format, which also wraps files with a password.
  "locked.docx": new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0]),
  "wrong.docx": zip({ "word/document.xml": "<w:document" }),
};
for (const [name, content] of Object.entries(documents)) await Bun.write(file(name), content);

const host = startHost({ ...project, assets: repoPath("dist") });
const api = (method: string, ...args: unknown[]) =>
  fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
assert((await api("preferences", "device", { mode: "system" })).ok);
const browser = await chromium.launch({ channel: process.env.WCB_CHANNEL, args: ["--lang=en-US"] });
const context = await browser.newContext({
  viewport: { width: 1550, height: 824 },
  locale: "en-US",
  colorScheme: "dark",
});
context.setDefaultTimeout(6000);
const errors: string[] = [];
context.on("weberror", (error) => errors.push(error.error().message));
const page = await context.newPage();
const outside: string[] = [];
page.on("request", (request) => {
  if (/^https?:\/\/(?!127\.0\.0\.1:)/.test(request.url())) outside.push(request.url());
});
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
const region = (name: string) => page.getByRole("region", { name, exact: true });
const cell = (text: string) => page.getByRole("cell", { name: text, exact: true });
const note = (text: string | RegExp) => page.locator(".preview-bar", { hasText: text }).waitFor();

try {
  await page.goto(host.url);
  await page.locator(".we-source").first().waitFor();

  // A database shows its tables, a long one in part.
  await open("shop.db");
  await cell("Customer 1").waitFor();
  await cell("[blob: 3 bytes]").first().waitFor();
  await note("10,000 rows · 4 columns · The table is longer. These are its first rows.");
  await capture("sqlite");
  await region("Preview of orders").press("Control+End");
  await cell("Customer 10000").waitFor();
  await page.getByRole("tab", { name: "empty_table" }).click();
  await note("0 rows · 2 columns");

  // An archive lists its files.
  await open("release.zip");
  await cell("app/bin/tool.exe").waitFor();
  await cell("195 KB").waitFor();
  await note(/^2 files$/);
  await capture("archive");
  await open("broken.zip");
  await page.getByText("This file is damaged or not a ZIP archive.").waitFor();

  // Word: headings, marks, lists, tables, pictures and notes, and nothing it could run or load.
  await open("report.docx");
  const text = region("Document preview");
  await text.getByRole("heading", { name: "Quarterly report", level: 1 }).waitFor();
  await text.locator("strong", { hasText: "up again" }).waitFor();
  assert.deepEqual(await text.locator("[data-item] > span").allTextContents(), [
    "1.",
    "1.a)",
    "2.",
    "1",
  ]);
  await cell("North").waitFor();
  await text.getByText("The small print").waitFor();
  const drawn = (scope: typeof text) =>
    scope
      .locator("img[src^='blob:']")
      .evaluate((image: HTMLImageElement) => image.decode().then(() => image.naturalWidth));
  assert.equal(await drawn(text), 2);
  await text.getByText("Picture in a format that cannot be shown").nth(1).waitFor();
  assert.equal(await text.getByRole("link").count(), 1);
  assert.equal(await text.getByText("deleted words").count(), 0);
  await text.getByText("<img src=x onerror=alert(1)>").waitFor();
  await note("Text and images. Layout and embedded objects may differ from the original.");
  await capture("word");
  const started = performance.now();
  await open("long.docx");
  await text.getByText("Paragraph 1", { exact: true }).waitFor();
  assert(performance.now() - started < 4000, "A long document took too long to open");
  await text.getByRole("button", { name: "Show more of this long document" }).click();
  await text.getByText("Paragraph 2000", { exact: true }).waitFor();

  // Excel: the shown form of dates and numbers, on the rows and columns of the sheet.
  await open("orders.xlsx");
  await cell("2006-11-24").waitFor();
  await cell("1,234.50").waitFor();
  await cell("Rich text").waitFor();
  await cell("TRUE").waitFor();
  await page.getByRole("rowheader", { name: "12", exact: true }).waitFor();
  await note("12 rows · 3 columns · Cell values only.");
  await capture("excel");
  await page.getByRole("tab", { name: "Notes (hidden)" }).click();
  await page.getByText("This sheet is empty.").waitFor();

  // PowerPoint: slides in the order of the show, each with its title first.
  await open("plan.pptx");
  await text.getByRole("heading", { name: "Plan for spring" }).waitFor();
  assert.deepEqual(
    (await text.locator("article > *").allTextContents()).filter((part) => part),
    ["Slide 1", "Plan for spring", "•Ship the preview", "Slide 2", "No text or pictures on this slide."],
  );
  assert.equal(await drawn(text), 2);
  await capture("powerpoint");

  // OpenDocument, with the same three kinds.
  await open("notes.odt");
  await text.getByRole("heading", { name: "Meeting notes" }).waitFor();
  await text.locator("strong", { hasText: "agreed" }).waitFor();
  assert.deepEqual(await text.locator("[data-item] > span").allTextContents(), ["i.", "ii."]);
  assert.equal(await drawn(text), 2);
  assert.equal(await text.getByText("Hidden title").count(), 0);
  await open("budget.ods");
  await cell("same").nth(1).waitFor();
  await note(/^1 row · 2 columns · Cell values only\. Charts, images, and formatting are not shown\.$/);
  await open("talk.odp");
  await text.getByRole("heading", { name: "Welcome aboard" }).waitFor();
  assert.equal(await text.getByText(/Speaker notes|Slide comment/).count(), 0);

  await open("letter.rtf");
  await text.locator("strong", { hasText: "reader" }).waitFor();
  await note("Text only. Pictures and layout are not shown.");
  await open("locked.docx");
  await page.getByText("This file is protected with a password or in an older Office format.").waitFor();
  await open("wrong.docx");
  await page.getByText("This file is damaged and cannot be shown.").waitFor();

  // EPUB: chapters by name, links between them, and none of the scripts, frames and forms in it.
  await open("way.epub");
  const book = region("Book preview");
  await book.getByRole("heading", { name: "One" }).waitFor();
  assert.equal(await drawn(book), 2);
  assert.equal(await book.locator("script, style, iframe, form, button, [style], [onerror]").count(), 0);
  assert.equal(await book.locator("#root").count(), 0);
  await note("The Long Way");
  await capture("epub");
  await book.getByText("Trap").click();
  assert.equal(await page.evaluate(() => "hacked" in window), false);
  await book.getByText("Go on").click();
  await book.getByText("Home at last.").waitFor();
  assert(await page.getByRole("button", { name: "Next chapter" }).isDisabled());
  await page.getByRole("button", { name: "Previous chapter" }).click();
  await book.getByRole("heading", { name: "One" }).waitFor();

  // A Mermaid file opens as text and switches to its drawing.
  await open("flow.mmd");
  await page.getByRole("textbox", { name: "Code editor, flow.mmd" }).waitFor();
  await page.getByRole("button", { name: "Show Preview" }).click();
  await page.locator(".preview-diagram svg", { hasText: "Review" }).waitFor();
  await capture("mermaid");

  await page.keyboard.press("Control+B");
  await page.keyboard.press("Control+Alt+B");
  await page.setViewportSize({ width: 700, height: 700 });
  await page.emulateMedia({ colorScheme: "light" });
  await capture("mermaid-light");
  await open("shop.db");
  await cell("Customer 1").waitFor();
  await capture("sqlite-light");
  await open("report.docx");
  await cell("North").waitFor();
  await capture("word-light");
  await open("orders.xlsx");
  await cell("1,234.50").waitFor();
  await capture("excel-light");
  await open("way.epub");
  await book.getByRole("heading", { name: "One" }).waitFor();
  await capture("epub-light");
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  console.log("Document checks passed.");
} catch (error) {
  await capture("failed");
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
