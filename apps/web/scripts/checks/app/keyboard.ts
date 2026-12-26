// Run after build:web. The workbench without a mouse: F6 goes around its areas, the thread list folds
// and renames, Escape stops the agent, and the commands for effort, theme, panel and threads without a
// project have shortcuts. The agent is the fake CLI, so no provider is contacted.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { chromium } from "playwright";
import { runAgentWith } from "@w-code/agents";
import { startHost } from "@w-code/server";
import type { Thread } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/keyboard");
await mkdir(shots, { recursive: true });
const project = await fixture();
const db = new Database(project.database);
const row = db.query<{ root: string; data: string }, []>("SELECT root, data FROM projects").get()!;
const saved: { threads: Thread[] } = JSON.parse(row.data);
for (const [i, thread] of saved.threads.entries()) {
  if (!thread.messages.length)
    thread.messages = [
      { role: "user", text: "Where were we?" },
      { role: "assistant", text: "Ready to go on." },
    ];
  if (i > 2) thread.group = { id: "later", name: "Later" };
}
db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(saved), row.root]);
db.close();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  terminal: true,
  run: (input, emit) =>
    runAgentWith(input, emit, [
      process.execPath,
      repoPath("packages/agents/src/fixtures/fake-cli.ts"),
      input.provider,
      "hang",
    ]),
});
const bound = await fetch(host.origin + "/api/preferences", {
  method: "POST",
  headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
  body: JSON.stringify(["device", { bindings: { toggleRead: "Ctrl+Alt+U" } }]),
});
assert(bound.ok);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 850 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const info = { ...(await response.json()), providers: { codex: true, claude: true } };
    await route.fulfill({ response, json: info });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const press = (key: string) => page.keyboard.press(key);
  const composer = page.getByLabel("Message agent");
  const list = page.locator(".threadbar");
  const focus = page.locator(":focus");
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const area = () =>
    page.evaluate(() =>
      document.activeElement
        ?.closest(
          ".threadbar, .editor-pane, .panel-view, .chat-log, .composer, .term-panel, .pref-nav, .pref-main",
        )
        ?.className.split(" ")
        .find((name) =>
          /threadbar|editor-pane|panel-view|chat-log|composer|term-panel|pref-/.test(name),
        ),
    );
  const around = async (key: string, times: number) => {
    const seen: (string | undefined)[] = [];
    for (let i = 0; i < times; i++) {
      await press(key);
      seen.push(await area());
    }
    return seen;
  };
  await list.locator(".tb-open").first().waitFor();
  await page.locator(".we-input").waitFor();

  // Around the window and back. Each area keeps the control that had the focus.
  await composer.focus();
  assert.deepEqual(await around("F6", 4), ["threadbar", "editor-pane", "chat-log", "composer"]);
  assert.deepEqual(await around("Shift+F6", 1), ["chat-log"]);
  await shot("conversation-focus");
  await press("Control+Shift+F6");
  assert.equal(await area(), "editor-pane");
  await press("F6");
  await press("F6");
  await press("F6");
  assert.equal(await focus.getAttribute("aria-current"), "page");
  await press("ArrowDown");
  const second = await focus.getAttribute("aria-label");
  assert.deepEqual(await around("F6", 4), ["editor-pane", "chat-log", "composer", "threadbar"]);
  assert.equal(await focus.getAttribute("aria-label"), second);

  // The thread list. Left and Right fold a group, and F2 renames.
  const heading = list.getByRole("button", { name: /^Later/ });
  await press("End");
  assert.match((await focus.textContent()) ?? "", /Settled/);
  await heading.focus();
  assert.equal(await heading.getAttribute("aria-expanded"), "true");
  await press("ArrowDown");
  const member = await focus.getAttribute("aria-label");
  assert(["Refine dark mode", "Organize project tags"].includes(member!));
  await press("ArrowLeft");
  assert(await heading.evaluate((node) => node === document.activeElement));
  await press("ArrowLeft");
  assert.equal(await heading.getAttribute("aria-expanded"), "false");
  await shot("folded");
  await press("ArrowRight");
  assert.equal(await heading.getAttribute("aria-expanded"), "true");
  await press("ArrowDown");
  await press("F2");
  await list.getByLabel("Thread title").fill("Darker dark mode");
  await press("Enter");
  await list.locator('.tb-open:focus[aria-label="Darker dark mode"]').waitFor();
  await press("F2");
  await list.getByLabel("Thread title").fill("Not this");
  await press("Escape");
  await list.locator('.tb-open:focus[aria-label="Darker dark mode"]').waitFor();
  const unread = list.locator('.tb-row:has([aria-label="Darker dark mode"])');
  const before = await unread.innerHTML();
  await press("Control+Alt+u");
  await page.waitForFunction(
    ([html]) =>
      document.querySelector('.tb-row:has([aria-label="Darker dark mode"])')?.innerHTML !== html,
    [before],
  );
  await shot("list");

  // Escape stops the agent from an empty message box, not from one with text or another part.
  const stop = page.getByRole("button", { name: "Stop agent", exact: true });
  await composer.fill("Look around");
  await press("Enter");
  await stop.first().waitFor();
  await stop.first().hover();
  await page.getByRole("tooltip").getByText("Esc", { exact: true }).waitFor();
  await composer.fill("Wait");
  await press("Escape");
  await list.locator(".tb-open").first().focus();
  await press("Escape");
  await stop.first().waitFor();
  await composer.fill("");
  await press("Control+Shift+P");
  await page.getByRole("dialog", { name: "Type a command" }).waitFor();
  await press("Escape");
  await page.getByRole("dialog", { name: "Type a command" }).waitFor({ state: "detached" });
  await stop.first().waitFor();
  await composer.focus();
  await press("Escape");
  await stop.first().waitFor({ state: "detached" });

  // Effort, by place on the keyboard.
  const effort = (level: string) => page.locator(".model").getByText(level, { exact: true }).waitFor();
  await press("Control+Shift+Comma");
  await effort("Low");
  await press("Control+Shift+Period");
  await effort("Medium");

  // The side panel over the editor. Opening a file brings the editor back.
  const editor = page.locator(".editor-pane");
  await press("Control+Alt+Shift+b");
  await editor.waitFor({ state: "hidden" });
  await shot("maximized-chat");
  await press("Control+Alt+Shift+b");
  await editor.waitFor();
  await press("Control+Shift+E");
  await press("Control+Alt+Shift+b");
  await editor.waitFor({ state: "hidden" });
  await shot("maximized-explorer");
  await page.locator(".explorer").getByText("project.ts").first().click();
  await editor.waitFor();
  await press("Control+Alt+Shift+b");
  await press("Control+j");
  await page.locator(".term-panel").waitFor();
  await editor.waitFor({ state: "hidden" });
  await shot("maximized-terminal");
  await page.locator(".xterm-helper-textarea").first().waitFor({ state: "attached" });
  await page.locator(".term-panel .xterm-helper-textarea").first().focus();
  await press("F6");
  assert.equal(await area(), "threadbar");
  await press("Shift+F6");
  assert.equal(await area(), "term-panel");
  await press("Control+j");
  await press("Control+Alt+Shift+b");
  await editor.waitFor();

  // Appearance and theme.
  const workbench = page.locator(".workbench");
  assert.equal(await workbench.getAttribute("data-theme"), "midnight");
  await press("Control+Alt+Shift+a");
  await page.getByText("Appearance: System").waitFor();
  await press("Control+Alt+Shift+a");
  await page.getByText("Appearance: Light").waitFor();
  await page.locator('.workbench[data-theme="light"]').waitFor();
  await press("Control+Alt+a");
  const themes = page.getByRole("dialog", { name: "Change theme" });
  await themes.getByText("Current", { exact: true }).waitFor();
  await shot("themes-light");
  await press("Escape");
  await themes.waitFor({ state: "detached" });
  await page.setViewportSize({ width: 900, height: 700 });
  await press("Control+Alt+Shift+b");
  await shot("narrow-light");
  await press("Control+Alt+Shift+b");
  await page.setViewportSize({ width: 1450, height: 850 });

  // Settings have two areas of their own.
  await press("Control+Comma");
  await page.getByRole("dialog", { name: "Settings" }).waitFor();
  assert.deepEqual((await around("F6", 2)).sort(), ["pref-main", "pref-nav"]);
  if ((await area()) === "pref-main") await press("F6");
  assert.equal(await focus.getAttribute("aria-current"), "page");
  await shot("settings");
  await press("Escape");

  await press("Control+Alt+n");
  await page.getByText("start without a project").waitFor({ state: "detached" });
  await shot("without-project");

  assert.deepEqual(errors, []);
  console.log("Keyboard check passed. Screenshots: " + shots);
} catch (error) {
  for (const page of browser.contexts().flatMap((context) => context.pages()))
    await page.screenshot({ path: join(shots, "failed.png") }).catch(() => {});
  throw error;
} finally {
  await browser.close();
  await host.close();
  // The shell works in this folder until it is gone.
  await Bun.sleep(700);
  await rm(project.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
