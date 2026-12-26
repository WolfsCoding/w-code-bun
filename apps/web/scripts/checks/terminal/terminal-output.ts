// Run after build:web. The output of a terminal: finding text in it, adding it to the chat and
// going back to the latest. No agent CLI is started. Screenshots go to WCB_TERMINAL_SHOTS.
import { chromium } from "playwright";
import { fixture } from "@w-code/testing/fixture";
import { terminalPage } from "@w-code/testing/terminalPage";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { tip } from "@w-code/testing/ui";
import { join } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import assert from "node:assert/strict";
import { repoPath } from "@w-code/testing/repo";

if (process.platform !== "win32") throw Error("The terminal fixture tests Windows PowerShell.");
const shots = process.env.WCB_TERMINAL_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const project = await fixture();
const runs: RunInput[] = [];
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  terminal: true,
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "text", value: "Got it." });
  },
});
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1550, height: 824 },
  permissions: ["clipboard-read", "clipboard-write"],
});
const errors: string[] = [];
context.on("weberror", (error) => errors.push(error.error().message));
context.setDefaultTimeout(7500);
const page = await context.newPage();
const { command, output, screens, find } = terminalPage(() => page);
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
/** Opens the menu of the output, on some text of it. */
async function menu(text: string, item: string) {
  const { x, y } = await find(text);
  await page.mouse.click(x, y, { button: "right" });
  return page.getByRole("menuitem", { name: item });
}
const chat = page.locator(".agent-chat");
const chip = (name: string) => tip(chat, "Remove attachment · " + name);
const chips = () => chat.locator(".chat-files button").count();
/** Selects from the start of one text to the end of another by dragging. */
async function drag(from: string, to: string) {
  const start = await find(from);
  const end = await find(to);
  const { x } = (await page.locator(".term-session:visible .xterm-screen").boundingBox())!;
  await page.mouse.move(x + 1, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.mouse.move(end.x + 200, end.y);
  await page.mouse.up();
}

try {
  await page.addInitScript(() => {
    const sockets: WebSocket[] = [];
    const Original = WebSocket;
    Object.assign(window, {
      sockets,
      WebSocket: class extends Original {
        constructor(...args: ConstructorParameters<typeof WebSocket>) {
          super(...args);
          sockets.push(this);
        }
      },
    });
  });
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const providers = { codex: true, claude: true };
    await route.fulfill({ response, json: { ...(await response.json()), providers } });
  });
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

  // The arrow shows only while the output is scrolled up, which new output does not change.
  const latest = page.getByRole("button", { name: "Jump to latest output" });
  await command(
    'Clear-Host; 1..200 | % { "row $_" }; Start-Sleep -Milliseconds 1500; 201..300 | % { "row $_" }',
  );
  await output("row 200\n");
  assert.equal(await latest.count(), 0);
  await page.locator(".term-session:visible .xterm-screen").hover();
  await page.mouse.wheel(0, -600);
  await latest.waitFor();
  // The scrollbar moves up as output is added below.
  const slider = page.locator(".term-session:visible .scrollbar.vertical .slider");
  const top = (await slider.boundingBox())!.y;
  await page.waitForFunction((top) => {
    const slider = document.querySelector(".term-session .scrollbar.vertical .slider")!;
    return slider.getBoundingClientRect().top < top - 10;
  }, top);
  assert.ok(!(await screens())[0].includes("row 300"));
  await shot("latest");
  await theme("light");
  await shot("latest-light");
  await theme("dark");
  await latest.click();
  await output("row 300\n");
  await latest.waitFor({ state: "detached" });
  await focused();
  await press("Control+Shift+Home");
  await latest.waitFor();
  await (await menu("row 1", "Jump to Latest")).click();
  await latest.waitFor({ state: "detached" });

  // Without a selection there is nothing to add or copy.
  await command("Clear-Host; 'FAIL src/search.ts'; '  expected 3'; '  received 2'; 'Ran 1 test'");
  await output("Ran 1 test\n");
  assert.ok(await (await menu("expected", "Add to Chat")).isDisabled());
  assert.ok(await page.getByRole("menuitem", { name: "Copy" }).isDisabled());
  await press("Escape");
  await focused();

  // The selected lines go into the message, and the shell keeps the focus.
  await drag("FAIL", "received 2");
  const add = await menu("received", "Add to Chat");
  await add.waitFor();
  await shot("menu");
  await theme("light");
  await shot("menu-light");
  await theme("dark");
  await add.click();
  await chip("Terminal Local lines 1-3.txt").waitFor();
  await page.getByText("Added to your next message.").waitFor();
  await focused();
  await marked(0);
  await shot("added");

  // Copy and Paste.
  await drag("Ran", "Ran 1 test");
  await (await menu("Ran", "Copy")).click();
  await focused();
  await command("Clear-Host");
  await output("PS>");
  await (await menu("PS>", "Paste")).click();
  await output("PS> Ran 1 test");
  await press("Escape");

  // More than fits into a message becomes a file for the agent, and its text stays out of the page.
  await command("Clear-Host; 1..900 | % { \"row $_ \" + 'x' * 60 }");
  await output("row 900 ");
  await (await menu("row 900", "Select All")).click();
  await (await menu("row 900", "Add to Chat")).click();
  const long = chat.locator(".chat-files").getByText(/^Terminal Local lines 1-90\d\.txt$/);
  await long.waitFor();
  assert.equal(await chips(), 2);

  // The agent gets both.
  await chat.getByLabel("Message agent").fill("Why does this fail?");
  await chat.getByLabel("Message agent").press("Enter");
  await chat.getByText("Got it.").waitFor();
  const { prompt } = runs[0];
  assert.ok(
    prompt.includes(
      'Attached file "Terminal Local lines 1-3.txt":\nFAIL src/search.ts\n  expected 3\n  received 2',
    ),
    prompt,
  );
  const [, saved] = /\[Attached file "Terminal Local lines 1-90\d\.txt" is saved at: (.+)\]/.exec(
    prompt,
  )!;
  assert.match(await Bun.file(saved).text(), /^row 1 x+\n[^]*\nrow 900 x+\n/);
  assert.ok(!prompt.includes("row 500"));
  assert.equal(await chips(), 0);

  // A program that reads the mouse gets the right click, unless Shift is held.
  await page.locator(".term-session:visible .xterm-screen").click();
  await command("Clear-Host; 'mouse ' + 'on'");
  await output("mouse on\n");
  // ConPTY keeps this sequence to itself, so it arrives as another system would send it.
  await page.evaluate(() => {
    const { sockets } = window as unknown as { sockets: WebSocket[] };
    const socket = sockets.find(({ url }) => url.endsWith("/api/terminal"))!;
    const data = new TextEncoder().encode("\x1b[?1000h").buffer;
    socket.onmessage!(new MessageEvent("message", { data }));
  });
  await page.locator(".term-session .xterm.enable-mouse-events").waitFor();
  const { x, y } = await find("mouse on");
  await page.mouse.click(x, y, { button: "right" });
  assert.equal(await page.getByRole("menu").count(), 0);
  await page.keyboard.down("Shift");
  await page.mouse.click(x, y, { button: "right" });
  await page.keyboard.up("Shift");
  await page.getByRole("menuitem", { name: "Paste" }).waitFor();
  await press("Escape");

  // A settled thread takes no messages. Its terminal still finds and scrolls.
  await page.locator(".threadbar").getByRole("button", { name: "Refine dark mode" }).click();
  await page.locator(".threadbar").getByRole("button", { name: "Refine dark mode" }).press("Control+j");
  await output("orbit");
  await focused();
  await command("function prompt { 'PS> ' }; Clear-Host; 1..60 | % { \"row $_\" }");
  await output("row 60\n");
  await chat.getByLabel("Message agent").click();
  await press("Control+Shift+s");
  await page.locator(".term-session:visible .xterm-screen").click();
  await focused();
  await press("Control+Shift+a");
  assert.ok(await (await menu("row 60", "Add to Chat")).isDisabled());
  await page.getByRole("menuitem", { name: "Copy" }).click();
  // Once the shell has ended, its output can still be read.
  await command("exit");
  await page.getByText("Process exited with code 0").waitFor();
  await press("Control+Shift+Home");
  await latest.waitFor();
  await shot("latest-exited");
  await press("Control+Shift+f");
  await query.fill("row 60");
  await count("1/1");
  await latest.waitFor({ state: "detached" });

  assert.deepEqual(errors, []);
  console.log("Verified find, the menu of the output and adding it to the chat");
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
