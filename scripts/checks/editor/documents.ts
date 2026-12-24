import { chromium } from "playwright";
import { Database } from "bun:sqlite";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "../../fixtures/fixture";
import { zip } from "../../fixtures/zip";
import { startHost } from "../../../packages/host";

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

const host = startHost({ ...project, assets: resolve("dist") });
const api = (method: string, ...args: unknown[]) =>
  fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
assert((await api("preferences", "device", { mode: "system" })).ok);
const browser = await chromium.launch();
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
