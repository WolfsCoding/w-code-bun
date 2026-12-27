import { chromium } from "playwright";
import { fixture } from "@w-code/testing/fixture";
import { promptIn, terminalPage } from "@w-code/testing/terminalPage";
import { startHost } from "@w-code/server";
import { foundShells } from "@w-code/server/terminal/shells";
import { join } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import assert from "node:assert/strict";
import { repoPath } from "@w-code/testing/repo";

if (process.platform !== "win32") throw Error("The terminal fixture tests Windows PowerShell.");
const shots = process.env.WCB_TERMINAL_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const project = await fixture();
const host = startHost({ ...project, assets: repoPath("dist"), terminal: true });
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1550, height: 824 } });
const errors: string[] = [];
context.on("weberror", (error) => errors.push(error.error().message));
context.setDefaultTimeout(7500);
const page = await context.newPage();
const { command, output, screens } = terminalPage(() => page);
const capture = async (name: string) => {
  if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
};
const button = (name: string) => page.getByRole("button", { name, exact: true });
const field = (label: string, group = "New shell") =>
  page.getByRole("group", { name: group, exact: true }).getByLabel(label, { exact: true });
async function profile(name: string) {
  await button("Terminal Profiles").first().click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
async function choose(name: string) {
  await page.getByLabel("Default shell", { exact: true }).click();
  await page.getByRole("option", { name, exact: true }).click();
}

try {
  await page.goto(host.url);
  await page.locator(".tab.active", { hasText: "search.ts" }).waitFor();
  await page.keyboard.press("Control+,");
  await page.locator(".pref-nav").getByRole("button", {name: "Tools", exact: true}).click();
  await button("Add shell").click();
  await field("Shell name").fill("Command Prompt");
  await field("Shell name").press("Enter");
  await page.getByText("This name is taken.").waitFor();
  await field("Shell name").fill("My shell");
  await field("Shell name").press("Enter");
  await field("Shell path", "My shell").fill("powershell.exe");
  await field("Shell path", "My shell").press("Enter");
  await page.getByText("Enter the full path of the program").waitFor();
  await capture("problem");
  const powershell = join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0/powershell.exe");
  await field("Shell path", "My shell").fill(powershell);
  await field("Shell path", "My shell").press("Enter");
  await field("Shell arguments", "My shell").fill(`-NoProfile -NoExit -Command "'hello ' + 'there'"`);
  await field("Shell arguments", "My shell").press("Enter");
  await choose("My shell");
  // The default follows a new name.
  await field("Shell name", "My shell").fill("Mine");
  await field("Shell name", "My shell").press("Enter");
  await page.getByLabel("Default shell", { exact: true }).getByText("Mine").waitFor();
  await capture("settings");
  await page.keyboard.press("Escape");

  await page.keyboard.press("Control+j");
  await output("hello there");
  await output("orbit>");
  const found = foundShells().map((shell) => shell.name);
  await button("Terminal Profiles").click();
  await page.getByRole("menuitem", { name: "Mine", exact: true }).waitFor();
  assert.deepEqual(await page.getByRole("menuitem").allInnerTexts(), [...found, "Mine"]);
  await capture("profiles");
  await page.keyboard.press("Escape");

  if (found.includes("Git Bash")) {
    await profile("Git Bash");
    await output("$");
    await command('echo "in $(basename "$PWD") with $0"');
    await output("in orbit with");
    await capture("bash");
  } else console.log("Git Bash is not installed, so it was not tested");

  // Everything survives a reload, and a shell that left the settings says so.
  await page.reload();
  await page.locator(".term-tab:visible").first().waitFor();
  await page.keyboard.press("Control+,");
  await page.locator(".pref-nav").getByRole("button", {name: "Tools", exact: true}).click();
  await button("Remove Mine").click();
  await page.getByLabel("Default shell", { exact: true }).getByText("Automatic (PowerShell)").waitFor();
  await page.keyboard.press("Escape");
  await page.locator(".term-tab:visible").getByRole("button", { name: "Local", exact: true }).click();
  await output("hello there");
  await command("exit");
  await button("Relaunch").click();
  await page.getByText("This shell is no longer in Settings").waitFor();
  await capture("removed");
  await button("New Terminal").click();
  await output(promptIn("orbit"));
  assert(!(await screens()).join().includes("hello"));
  assert.deepEqual(errors, []);
  console.log("Verified the default shell, a shell from Settings and Git Bash");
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
