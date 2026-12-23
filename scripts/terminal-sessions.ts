import { chromium } from "playwright";
import { fixture } from "./fixture";
import { tip } from "./ui";
import { startHost } from "../packages/host";
import { join, resolve } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import assert from "node:assert/strict";

if (process.platform !== "win32") throw Error("The terminal fixture tests Windows PowerShell and cmd.");
const shots = process.env.WCB_TERMINAL_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const project = await fixture();
const host = startHost({ ...project, assets: resolve("dist"), terminal: true });
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1550, height: 824 } });
const errors: string[] = [];
context.on("weberror", (error) => errors.push(error.error().message));
context.setDefaultTimeout(7500);
let page = await context.newPage();
const capture = async (name: string) => {
  if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
};
const press = (keys: string) => page.keyboard.press(keys);
const focused = () => page.locator(".term-session:visible textarea:focus").waitFor();
const command = async (line: string) => {
  await focused();
  await page.keyboard.insertText(line);
  await press("Enter");
};
/** The text of the shells on screen, a string each. */
const screens = () =>
  page
    .locator(".term-session:visible .xterm-rows")
    .evaluateAll((all) => all.map((el) => (el as HTMLElement).innerText.replaceAll("\u00a0", " ")));
async function output(text: string, times = 1) {
  const deadline = Date.now() + 7500;
  while ((await screens()).filter((screen) => screen.includes(text)).length !== times) {
    if (Date.now() > deadline)
      throw Error(`Expected ${times} × ${text} in:\n${(await screens()).join("\n---\n")}`);
    await page.waitForTimeout(50);
  }
}
const tab = (name: string) =>
  page.locator(".term-tab:visible").getByRole("button", { name, exact: true });
const thread = (name: string) => page.locator(".threadbar").getByRole("button", { name, exact: true });

try {
  await page.goto(host.url);
  await page
    .getByRole("navigation", { name: "Thread Tools" })
    .getByRole("button", { name: "Thread Terminal", exact: true })
    .click();
  await output("orbit>");
  await command(
    "$kept = 'first'; Write-Host ('co' + 'lored') -ForegroundColor Red; 1..60 | % { \"line $_\" }",
  );
  await output("line 60");
  await press("Control+d");
  await output("orbit>", 2);
  await command("$kept = 'second'; 'split' + 'shell'");
  await output("splitshell");
  await press("Control+n");
  await tab("Local (3)").waitFor();
  await output("orbit>", 2);
  await command("$kept = 'third'; 'hidden' + 'tab'");
  await output("hiddentab");
  await tab("Local (2)").click();
  await output("splitshell");
  await thread("Add keyboard shortcuts").click();
  await press("Control+j");
  await output("orbit>");
  await command('1..40 | % { Start-Sleep -Milliseconds 100; "tick $_" }');
  await output("tick 2");
  // Wait for the arrangement to reach the host.
  await page.waitForTimeout(300);

  await page.reload();
  await output("tick 3");
  await output("tick 40");
  await capture("reload-thread");
  await thread("Improve project search").click();
  await output("line 60");
  await output("splitshell");
  assert.equal(await page.locator(".term-pane:visible").count(), 2, "The split returns");
  assert.deepEqual(await page.locator(".term-tab:visible").allInnerTexts(), [
    "Local",
    "Local (2)",
    "Local (3)",
  ]);
  await capture("reload-split");
  await tab("Local (3)").click();
  await output("hiddentab");
  await command('"kept $kept"');
  await output("kept third");
  await tab("Local").click();
  await command('"kept $kept"');
  await output("kept first");
  await press("Control+Shift+Home");
  await output("colored");
  await capture("reload-scrollback");
  await press("Control+Shift+End");

  // An exited shell keeps its output and its message.
  await command("'last' + ' words'; exit 3");
  await page.getByText("Process exited with code 3").waitFor();
  await page.reload();
  await output("last words");
  await page.getByText("Process exited with code 3").waitFor();
  await page.getByRole("button", { name: "Relaunch" }).click();
  await output("orbit>", 1);

  // A second window takes the shells over, and the first can take them back.
  const other = await context.newPage();
  await other.goto(host.url);
  await other.getByText("hiddentab").first().waitFor();
  await page.getByText("Terminal opened in another window").first().waitFor();
  await capture("taken");
  await page.getByRole("button", { name: "Reconnect" }).last().click();
  await other.getByText("Terminal opened in another window").first().waitFor();
  await page.close();
  page = other;

  // Closing a tab ends its shell for good.
  await page.reload();
  await output("hiddentab");
  await tab("Local (3)").click();
  await focused();
  await press("Control+w");
  await page.getByRole("button", { name: "Close Terminal", exact: true }).click();
  await tab("Local (3)").waitFor({ state: "detached" });
  await page.reload();
  await tab("Local (2)").waitFor();
  assert.equal(await tab("Local (3)").count(), 0);
  const sessions = async () =>
    page.evaluate(async () => {
      const response = await fetch("/api/init", {
        method: "POST",
        headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
        body: "[]",
      });
      return (await response.json()).terminals.sessions.length as number;
    });
  assert.equal(await sessions(), 3);

  await tip(page, "Hide Terminal").click();
  await page.waitForTimeout(300);
  await page.reload();
  await page.getByRole("button", { name: "Thread Terminal", exact: true }).first().waitFor();
  assert.equal(await page.locator(".term-panel:visible").count(), 0, "A hidden panel stays hidden");
  assert.deepEqual(errors, []);
  console.log("Verified terminals across a reload, a second window, an exit and closing");
} catch (error) {
  await page.screenshot({ path: join(shots ?? project.profile, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await browser.close();
  await host.close();
  // The shells work in this folder until they are gone.
  await Bun.sleep(700);
  await rm(project.profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}
