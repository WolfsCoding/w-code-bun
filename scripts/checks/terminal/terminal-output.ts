// Run after build:web. Reading the output of a terminal: finding text in it. No agent CLI is
// started. Screenshots go to WCB_TERMINAL_SHOTS.
import { chromium } from "playwright";
import { fixture } from "../../fixtures/fixture";
import { terminalPage } from "../../fixtures/terminalPage";
import { startHost } from "../../../packages/host";
import { join, resolve } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import assert from "node:assert/strict";

if (process.platform !== "win32") throw Error("The terminal fixture tests Windows PowerShell.");
const shots = process.env.WCB_TERMINAL_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const project = await fixture();
const host = startHost({
  ...project,
  assets: resolve("dist"),
  terminal: true,
  run: async (_, emit) => emit({ type: "text", value: "Done." }),
});
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1550, height: 824 } });
const errors: string[] = [];
context.on("weberror", (error) => errors.push(error.error().message));
context.setDefaultTimeout(7500);
const page = await context.newPage();
const { command, output, screens } = terminalPage(() => page);
const press = (keys: string) => page.keyboard.press(keys);
const focused = () => page.locator(".term-session:visible textarea:focus").waitFor();
const shot = async (name: string) => {
  if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
};
async function theme(colorScheme: "light" | "dark") {
  await page.emulateMedia({ colorScheme });
  await page
    .locator(`.workbench[data-theme="${colorScheme === "light" ? "light" : "midnight"}"]`)
    .waitFor();
}
const bar = page.getByRole("search", { name: "Find in terminal" });
const query = bar.getByRole("textbox");
const count = (text: string) => bar.locator("small").getByText(text, { exact: true }).waitFor();
/** Waits until this many pieces of the screen are marked. xterm draws them in the next frame. */
const marked = (pieces: number) =>
  page.waitForFunction(
    (pieces) =>
      [...document.querySelectorAll(".term-session .xterm-selection div")].filter(
        (el) => el.clientWidth && el.clientHeight,
      ).length === pieces,
    pieces,
  );

try {
  await page.goto(host.url);
  await page.locator(".tab.active", { hasText: "search.ts" }).waitFor();
  await press("Control+,");
  await page.getByRole("button", { name: "Appearance", exact: true }).click();
  await page.getByRole("button", { name: "System", exact: true }).click();
  await press("Escape");
  await theme("dark");
  await press("Control+j");
  await output("orbit");
  await command(
    'function prompt { \'PS> \' }; Clear-Host; 1..300 | % { if ($_ % 100) { "line $_" } else { "Needle $_" } }',
  );
  await output("Needle 300\n");

  // The newest match comes first, and the steps go around.
  await press("Control+Shift+f");
  await query.fill("needle");
  await count("3/3");
  await marked(1);
  await output("Needle 300");
  await shot("find");
  await press("Shift+Enter");
  await count("2/3");
  await output("Needle 200");
  await marked(1);
  await bar.getByRole("button", { name: "Previous match" }).click();
  await count("1/3");
  await output("Needle 100");
  await shot("find-scrolled");
  await bar.getByRole("button", { name: "Previous match" }).click();
  await count("3/3");
  await output("Needle 300");
  await query.press("Enter");
  await count("1/3");
  await output("Needle 100");

  // The keys for the other searches stay in the bar, and what was typed is ready to be replaced.
  for (const keys of ["Control+f", "Control+Shift+f"]) {
    await query.press("End");
    await press(keys);
    assert.equal(await query.evaluate((el: HTMLInputElement) => el.selectionStart), 0);
  }
  assert.equal(await page.getByRole("search").count(), 1);
  await query.fill("nothing like it");
  await count("0/0");
  await marked(0);
  assert.ok(await bar.getByRole("button", { name: "Next match" }).isDisabled());
  await shot("find-nothing");

  // Closing leaves nothing selected, so Ctrl+C interrupts again.
  await query.fill("needle 200");
  await count("1/1");
  await press("Escape");
  await bar.waitFor({ state: "detached" });
  await focused();
  await marked(0);
  await command("'fallen ' + 'asleep'; Start-Sleep 60");
  await output("fallen asleep\n");
  await press("Control+c");
  await output("asleep\nPS>");
  await command("'back ' + 'again'");
  await output("back again\n");

  // Output that comes in while the bar is open is found with the next step.
  await command("Clear-Host; 'one hit'; Start-Sleep -Milliseconds 1500; 'two ' + 'hits'");
  await output("one hit\n");
  await press("Control+Shift+f");
  await query.fill("hit");
  await output("two hits\n");
  await query.press("Enter");
  await bar
    .locator("small")
    .getByText(/\/[23]$/)
    .waitFor();

  // Each terminal has its own bar, and one is enough for its menu to open.
  await press("Escape");
  await page.getByRole("button", { name: "More Actions" }).click();
  await page.getByRole("menuitem", { name: "Find" }).click();
  await query.fill("two hits");
  await count("1/1");
  await theme("light");
  await shot("find-light");
  await theme("dark");
  await press("Control+b");
  await page.setViewportSize({ width: 420, height: 800 });
  await shot("find-narrow");
  await page.setViewportSize({ width: 1550, height: 824 });
  await press("Control+b");
  await press("Escape");
  await focused();

  assert.deepEqual(errors, []);
  console.log("Verified find in the terminal");
} catch (error) {
  await page.screenshot({ path: join(shots ?? project.profile, "failure.png") }).catch(() => {});
  console.error((await screens().catch(() => [])).join("\n---\n"));
  throw error;
} finally {
  await browser.close();
  await host.close();
  // The shells work in this folder until they are gone.
  await Bun.sleep(700);
  await rm(project.profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}
