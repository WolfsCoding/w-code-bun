import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import type { Launcher } from "@w-code/launch";
import { repoPath } from "@w-code/testing/repo";

/** Run after `bun run build:web`. No app is started: the launcher only notes what it is asked. */
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await fixture();
await Bun.write(join(project.root, "run.js"), "// Windows would run this\n");
await Bun.write(join(project.root, "photo.bin"), new Uint8Array([0, 1, 2]));

let opened: unknown[] = [];
let editors = [
  { id: "vscode", label: "VS Code" },
  { id: "webstorm", label: "WebStorm" },
];
const launcher: Launcher = {
  editors: () => editors,
  async open(id, path, root, place) {
    if (id === "webstorm" && path.endsWith("project.ts")) throw Error("WebStorm could not be started.");
    opened.push([id, path.slice(project.root.length), place]);
  },
  openDefault(path) {
    opened.push(["default", path.slice(project.root.length)]);
    return true;
  },
};
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  chooseFolder: async () => undefined,
  revealEntry: () => {},
  launcher,
});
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
context.setDefaultTimeout(5000);
const errors: string[] = [];
context.on("weberror", (error) => errors.push(error.error().message));
const page = await context.newPage();
const sent = () => page.waitForResponse((reply) => reply.url().endsWith("/api/openIn"));
const capture = async (name: string) => {
  if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
};
const item = (name: string | RegExp) => page.getByRole("menuitem", { name });
async function pick(name: string | RegExp) {
  const reply = sent();
  await item(name).click();
  const status = (await reply).status();
  const [last] = opened.slice(-1);
  opened = [];
  return status === 200 ? last : status;
}

try {
  await page.goto(host.url);
  await page.locator(".we-source").getByText("searchProjects", { exact: true }).first().waitFor();

  // The project, from the top of the chat.
  await tip(page, "Open project in…").click();
  assert.deepEqual(await page.getByRole("menuitem").allTextContents(), [
    "VS Code",
    "WebStorm",
    "File Explorer",
  ]);
  await capture("project");
  assert.deepEqual(await pick("File Explorer"), ["default", ""]);

  // The open file, at the cursor. The editor picked here is the first one from then on.
  await page.getByRole("textbox", { name: "Code editor, src/search.ts" }).click();
  await page.keyboard.press("Control+Home");
  for (let i = 0; i < 4; i++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  const file = tip(page, "Open file in…");
  await file.click();
  await capture("file");
  assert.deepEqual(await pick("WebStorm"), [
    "webstorm",
    resolve("/src/search.ts").slice(2),
    { line: 5, column: 2 },
  ]);
  await file.click();
  assert.match((await page.getByRole("menuitem").allTextContents())[0], /^WebStorm/);
  assert.match(String(await pick("Default app")), /^default,.src.search\.ts$/);

  // The palette, and a shortcut once one is set.
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.insertText("another app");
  await capture("palette");
  const command = sent();
  await page.keyboard.press("Enter");
  await command;
  assert.equal((opened.at(-1) as string[])[0], "webstorm");
  opened = [];

  // The explorer: files, programs and folders.
  await page.keyboard.press("Control+Shift+E");
  const tree = page.locator(".explorer:visible");
  const row = (path: string) => tree.locator(`[data-item-path="${path}"]`).first();
  await tree.locator('[data-item-path="src/search.ts"][aria-selected="true"]').first().waitFor();
  await row("run.js").click({ button: "right" });
  await capture("explorer");
  await item("Open with…").click();
  assert.deepEqual(await page.getByRole("menuitem").allTextContents(), ["WebStorm", "VS Code"]);
  await capture("open-with");
  assert.equal(String(await pick("VS Code")), "vscode," + resolve("/run.js").slice(2) + ",");
  await row("src/").click({ button: "right" });
  const webstorm = item("Open in WebStorm");
  assert.equal(await webstorm.evaluate((button) => button.matches(":focus")), false);
  await item("New file").hover();
  assert.equal(await webstorm.evaluate((button) => button.matches(":focus, :hover")), false);
  await page.keyboard.press("Home");
  assert.equal(await webstorm.evaluate((button) => button.matches(":focus")), true);
  assert.equal(String(await pick("Open in WebStorm")), "webstorm," + resolve("/src").slice(2) + ",");
  await row("src/project.ts").click({ button: "right" });
  assert.equal(await pick("Open in WebStorm"), 400);
  await page.locator(".notice", { hasText: "WebStorm could not be started." }).click();

  // A file the editor cannot show can still go elsewhere.
  await row("photo.bin").dblclick();
  await page.getByText("Binary file").waitFor();
  await file.click();
  assert.match(String(await pick("Default app")), /^default,.photo\.bin$/);

  // The host refuses what the page does not offer.
  const ask = (...args: unknown[]) =>
    api("openIn", project.root, ...args).then((reply) => (reply.ok ? "opened" : reply.text()));
  assert.equal(await ask("run.js", "default"), "Opening this file would run it.");
  assert.match(await ask("../state.sqlite", "default"), /Invalid workspace path/);
  assert.match(await ask("src/search.ts", "vscode", { line: "1 & calc" }), /Invalid position/);
  assert.deepEqual(opened, []);

  // An editor that was removed is gone the next time the menu opens.
  editors = [];
  await page.keyboard.press("Control+B");
  await page.keyboard.press("Control+Alt+B");
  await page.setViewportSize({ width: 700, height: 700 });
  await page.emulateMedia({ colorScheme: "light" });
  await tip(page, "Open file in…").click();
  await item("WebStorm").waitFor({ state: "detached" });
  await capture("narrow");
  assert.deepEqual(errors, []);
  console.log("Open-in checks passed.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
