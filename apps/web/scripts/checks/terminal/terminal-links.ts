import { chromium } from "playwright";
import { fixture } from "@w-code/testing/fixture";
import { promptIn, terminalPage } from "@w-code/testing/terminalPage";
import { startHost } from "@w-code/server";
import { join } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import assert from "node:assert/strict";
import { repoPath } from "@w-code/testing/repo";

if (process.platform !== "win32") throw Error("The terminal fixture tests Windows PowerShell.");
const shots = process.env.WCB_TERMINAL_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const project = await fixture();
await Bun.write(join(project.root, "docs/my notes.md"), "one\ntwo\nthree\n");
await Bun.write(join(project.profile, "outside.txt"), "not in the workspace");
const web = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("A page") });
const host = startHost({ ...project, assets: repoPath("dist"), terminal: true });
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1550, height: 824 } });
const errors: string[] = [];
context.on("weberror", (error) => errors.push(error.error().message));
context.setDefaultTimeout(7500);
const page = await context.newPage();
const { command, output, find } = terminalPage(() => page);
const position = (text: string) =>
  page.locator(".status-bar").getByRole("button", { name: text, exact: true }).waitFor();
const activeTab = (name: string) => page.locator(".tab.active", { hasText: name }).waitFor();
async function hover(text: string) {
  const { x, y } = await find(text);
  await page.mouse.move(2, 2);
  // xterm ignores a pointer that comes back to the cell it left.
  await page.mouse.move(x - 20, y);
  await page.mouse.move(x, y, { steps: 3 });
  return { x, y };
}
const linked = () => page.locator(".term-session:visible .xterm-cursor-pointer").waitFor();
async function follow(text: string) {
  const { x, y } = await hover(text);
  await linked();
  await page.keyboard.down("Control");
  await page.mouse.click(x, y);
  await page.keyboard.up("Control");
}
async function focusTerminal() {
  await page.locator(".term-session:visible .xterm-screen").click();
  // The editor got the release of Ctrl, and xterm drops inserted text until it sees one.
  await page.keyboard.press("Shift");
}

try {
  await page.goto(host.url);
  await activeTab("search.ts");
  await page.keyboard.press("Control+j");
  await output(promptIn("orbit"));
  await command(
    "Clear-Host; 'src/project.ts:1:18 - error TS1005'; 'at run (' + $PWD + '\\src\\search.ts:12:3)'",
  );
  // The line break tells what a command printed from the command itself.
  await output("search.ts:12:3)\n");
  await follow("project.ts:1:18");
  await activeTab("project.ts");
  await position("1:18");
  if (shots) {
    await hover("project.ts:1:18");
    await linked();
    await page.screenshot({ path: join(shots, "link.png") });
  }
  // A plain click selects and opens nothing.
  const plain = await hover("search.ts:12:3");
  await linked();
  await page.mouse.click(plain.x, plain.y);
  await page.waitForTimeout(200);
  await activeTab("project.ts");
  await follow("search.ts:12:3");
  await activeTab("search.ts");
  await position("12:3");

  // A name is read from the folder the prompt shows, and may hold spaces.
  await focusTerminal();
  await command("cd docs; Clear-Host");
  await output(promptIn("docs"));
  await command("'\"my notes.md\", line 3'");
  await output("line 3\n");
  await follow("my notes.md");
  await activeTab("my notes.md");
  await position("3:1");

  // Files outside the workspace and files that do not exist are plain text.
  await focusTerminal();
  await command("Clear-Host; '../../outside.txt:1 src/gone.ts:4 ' + (Resolve-Path ../../outside.txt)");
  await output("outside.txt\n");
  for (const text of ["../../outside.txt:1", "src/gone.ts:4", "\\outside.txt"]) {
    await hover(text);
    await page.waitForTimeout(250);
    assert.equal(await page.locator(".term-session:visible .xterm-cursor-pointer").count(), 0, text);
  }

  const address = web.url.href;
  await focusTerminal();
  await command(`Clear-Host; 'Local: ${address}.'`);
  await output(`${address}.\n`);
  const opened = context.waitForEvent("page");
  await follow(address);
  const tab = await opened;
  await tab.waitForURL(address);
  assert.equal(await tab.evaluate(() => window.opener), null);
  assert.equal(await tab.evaluate(() => document.referrer), "");
  await tab.close();

  // Links a program marks itself with OSC 8.
  await focusTerminal();
  await command(
    "Clear-Host; $e = [char]27; $f = 'file:///' + ((Resolve-Path ../src/project.ts).Path -replace '\\\\','/') + '#L1C8';" +
      ' "$e]8;;$f$e\\marked$e]8;;$e\\ $e]8;;javascript:alert(1)$e\\script$e]8;;$e\\"',
  );
  await output("marked script");
  await follow("script");
  await follow("marked");
  await activeTab("project.ts");
  await position("1:8");
  assert.equal(context.pages().length, 1);
  assert.deepEqual(errors, []);
  console.log("Verified terminal links to files, folders with spaces, web pages and OSC 8 targets");
} catch (error) {
  await page.screenshot({ path: join(shots ?? project.profile, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await browser.close();
  await web.stop(true);
  await host.close();
  // The shells work in this folder until they are gone.
  await Bun.sleep(700);
  await rm(project.profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}
