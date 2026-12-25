import { chromium, type Page } from "playwright";
import { fixture } from "@w-code/testing/fixture";
import { promptIn } from "@w-code/testing/terminalPage";
import { tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { join } from "node:path";
import { rm, mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
import { repoPath } from "@w-code/testing/repo";

export async function verifyTerminal(page: Page, shots?: string) {
  const title = (name: string) => tip(page, name);
  const rail = page.getByRole("navigation", { name: "Thread Tools" });
  const toggle = rail.getByRole("button", { name: "Thread Terminal", exact: true });
  const thread = (name: string) => page.locator(".threadbar").getByRole("button", { name, exact: true });
  const terminal = page.locator(".term-panel");
  const checkLayout = async (withEditor: boolean) => {
    const drawer = await terminal.boundingBox();
    const chat = await page.locator("main > .right").boundingBox();
    const editorPane = page.locator("main > .editor-pane");
    const editor = (await editorPane.isVisible()) ? await editorPane.boundingBox() : null;
    const sidebar = await page.locator(".sidebar-host").boundingBox();
    const tools = await rail.boundingBox();
    assert.ok(drawer && chat && sidebar && tools);
    assert.equal(!!editor, withEditor);
    assert.equal(drawer.x, sidebar.x + sidebar.width + 6);
    assert.equal(drawer.x, (editor ?? chat).x, "Terminal starts at the left edge of the work area");
    assert.equal(drawer.x + drawer.width, chat.x + chat.width);
    assert.equal(chat.y + chat.height, drawer.y);
    assert.equal(sidebar.y + sidebar.height, drawer.y + drawer.height);
    assert.equal(tools.y + tools.height, drawer.y + drawer.height);
  };
  const shell = page.locator(".term-session:visible .xterm-rows");
  const input = page.locator(".term-session:visible textarea:focus");
  const press = (keys: string) => page.keyboard.press(keys);
  const command = async (line: string) => {
    await input.waitFor();
    await page.keyboard.insertText(line);
    await press("Enter");
  };
  const output = async (text: string) => {
    await page.waitForFunction(
      (text) =>
        Array.from(document.querySelectorAll(".term-session .xterm-rows")).some(
          (el) => el.getClientRects().length && el.textContent?.replaceAll("\u00a0", " ").includes(text),
        ),
      text,
    );
  };
  const capture = async (file: string) => {
    if (!shots) return;
    await mkdir(shots, { recursive: true });
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, file + ".png"), animations: "disabled" });
  };
  await toggle.click();
  await input.waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  await output(promptIn("orbit"));
  await command('function prompt { "PS orbit> " }; $answer = 42; Clear-Host');
  await output("PS orbit>");
  await command("Get-ChildItem src -Name");
  await output("search.ts");
  await command("Get-Content src/project.ts");
  await output("interface Project");
  assert.equal(
    await page.locator(".term-header:visible").evaluate((el: HTMLElement) => el.offsetHeight),
    41,
  );
  assert.equal(
    await page
      .locator(".term-tab[data-active=true]:visible")
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(37, 54, 83)",
  );
  await checkLayout(true);
  await capture("terminal");
  const before = await terminal.boundingBox();
  const bar = page.getByRole("separator", { name: "Resize Terminal" });
  await bar.hover();
  await page.mouse.down();
  await page.mouse.move(before!.x + 100, before!.y - 70, { steps: 5 });
  await page.mouse.up();
  assert.ok((await terminal.boundingBox())!.height > before!.height + 50);
  await press("Control+j");
  await terminal.waitFor({ state: "hidden" });
  await press("Control+j");
  await input.waitFor();
  await press("Control+n");
  await title("Close Local (2)").waitFor();
  await output(promptIn("orbit"));
  await command('function prompt { "PS orbit> " }; $answer = 9; Clear-Host');
  await output("PS orbit>");
  await command("Write-Output ($answer * 100)");
  await output("900");
  await press("Control+Alt+[");
  await output("interface Project");
  await thread("Add keyboard shortcuts").click();
  await terminal.waitFor({ state: "hidden" });
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await press("Control+j");
  await output(promptIn("orbit"));
  await command('function prompt { "PS orbit> " }; Clear-Host');
  await output("PS orbit>");
  await command("Write-Output (11 + 222)");
  await output("233");
  await checkLayout(false);
  await capture("terminal-thread");
  await thread("Improve project search").click();
  await output("interface Project");
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  await checkLayout(true);
  await page.getByRole("button", { name: "Local", exact: true }).click();
  await command("Write-Output ($answer * 100)");
  await output("4200");
  assert.ok(!(await shell.innerText()).includes("233"));
  await press("Control+d");
  await title("Close Local (3)").waitFor();
  await output(promptIn("orbit"));
  await command('function prompt { "PS orbit> " }; Clear-Host');
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll(".term-session .xterm-rows")).filter(
        (el) => el.getClientRects().length && el.textContent?.includes("PS orbit>"),
      ).length === 2,
  );
  await command("Get-ChildItem src | Select-Object Name, Length");
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll(".term-session .xterm-rows")).some(
      (el) =>
        el.getClientRects().length &&
        el.textContent?.includes("Length") &&
        el.textContent.includes("search.ts"),
    ),
  );
  await capture("terminal-split");
  const sash = page.locator(".term-sash:visible");
  const left = page.locator(".term-pane:visible").first();
  const original = await left.boundingBox();
  await sash.hover();
  await page.mouse.down();
  await page.mouse.move(original!.x + original!.width - 65, original!.y + 80, { steps: 4 });
  await page.mouse.up();
  assert.ok((await left.boundingBox())!.width < original!.width - 45);
  await title("More Actions").click();
  await page.getByRole("menuitem", { name: "Clear Terminal" }).waitFor();
  await press("Escape");
  await input.waitFor();
  await press("Control+w");
  await page.getByRole("dialog", { name: "Close terminal “Local (3)”?" }).waitFor();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await input.waitFor();
  await title("Close Local (3)").click();
  await page.getByRole("button", { name: "Close Terminal", exact: true }).click();
  await title("Close Local (3)").waitFor({ state: "detached" });
  await input.waitFor();
  await page.keyboard.type("Start-Sleep -Seconds 15");
  await press("Enter");
  await output("Start-Sleep");
  // The line is on screen before it runs, and only a running command is interrupted.
  await page.waitForTimeout(700);
  await press("Control+c");
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll(".term-session .xterm-rows")).some(
      (el) => el.getClientRects().length && /Start-Sleep.*PS\s+orbit>/s.test(el.textContent ?? ""),
    ),
  );
  await page.keyboard.type("Write-Output (444 + 333)");
  await press("Enter");
  await output("777");
  await title("Terminal Profiles").click();
  await page.getByRole("menuitem", { name: "Command Prompt" }).click();
  await output("Microsoft Windows");
  await command("echo test-cmd");
  await output("test-cmd");
  await command("exit");
  await page.getByText("Process exited with code 0").waitFor();
  await page.getByRole("button", { name: "Relaunch" }).click();
  await output("Microsoft Windows");
  await title("Hide Terminal").click();
  await terminal.waitFor({ state: "hidden" });
  await press("Control+Shift+p");
  await page.getByRole("combobox", { name: "Type a command" }).fill("Toggle Thread Terminal");
  await press("Enter");
  await input.waitFor();
  await press("Control+Shift+d");
  await title("Close Local (4)").waitFor();
  const panes = page.locator(".term-pane:visible");
  assert.ok((await panes.nth(1).boundingBox())!.y > (await panes.nth(0).boundingBox())!.y);
  await title("Hide Terminal").click();
  await terminal.waitFor({ state: "hidden" });
  console.log(
    "Verified Windows PTY, resize, keyboard focus, per-thread state, splits, tabs, profile, exit and relaunch",
  );
}

if (import.meta.main) {
  if (process.platform !== "win32")
    throw Error("The terminal fixture tests Windows PowerShell and cmd.");
  const project = await fixture();
  const host = startHost({ ...project, assets: repoPath("dist"), terminal: true });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
    const errors: string[] = [];
    page.on("pageerror", (error) => {
      errors.push(error.message);
      console.error(error.message);
    });
    page.setDefaultTimeout(7500);
    await page.goto(host.url);
    try {
      await verifyTerminal(page, process.env.WCB_TERMINAL_SHOTS);
    } catch (error) {
      console.error(
        await page
          .locator(".term-panel")
          .innerText({ timeout: 500 })
          .catch(() => "No terminal"),
      );
      throw error;
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await host.close();
    // The shells work in this folder until they are gone.
    await Bun.sleep(700);
    await rm(project.profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
  }
}
