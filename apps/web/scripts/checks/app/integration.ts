import { chromium } from "playwright";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { draftOf, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { runAgentWith } from "@w-code/agents";
import { repoPath } from "@w-code/testing/repo";
import { withCleanup } from "../cleanup";

await withCleanup(async (defer) => {
  const project = await fixture();
  defer(() => rm(project.profile, { recursive: true, force: true }));
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    run: (input, emit) =>
      runAgentWith(input, emit, [
        process.execPath,
        repoPath("packages/agents/src/fixtures/fake-cli.ts"),
        input.provider,
        input.prompt.endsWith("stop test") ? "hang" : "ok",
      ]),
  });
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1450, height: 850 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
  });
  page.setDefaultTimeout(5000);
  await page.route("**/api/init", async (route) => {
    const res = await route.fetch();
    await route.fulfill({
      response: res,
      json: { ...(await res.json()), providers: { codex: true, claude: true } },
    });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const title = (name: string) => tip(page, name);
  const lines = page.getByRole("textbox", { name: /Code editor/ });
  await page.locator('.workbench[data-theme="midnight"]').waitFor();
  // Compare rendered colors to W Midnight and wc-threads, including interactive states.
  async function checkStyle(selector: string, property: string, expected: string) {
    const value = await page
      .locator(selector)
      .first()
      .evaluate((node, key) => getComputedStyle(node).getPropertyValue(key), property);
    assert.equal(value, expected, selector + " " + property);
  }
  async function checkMixedColor(selector: string, property: string, expected: number[]) {
    const rgba = await page
      .locator(selector)
      .first()
      .evaluate((node, key) => {
        // CSS color-mix() can serialize to different color spaces across webviews.
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.fillStyle = getComputedStyle(node).getPropertyValue(key);
        ctx.fillRect(0, 0, 1, 1);
        return Array.from(ctx.getImageData(0, 0, 1, 1).data);
      }, property);
    assert(
      // Compare premultiplied bytes. A 9% opacity edge has only 24 channel levels.
      rgba.every((value, i) =>
        i === 3
          ? Math.abs(value - expected[3]) <= 1
          : Math.abs(value * rgba[3] - expected[i] * expected[3]) <= 255,
      ),
      selector + " " + property + " " + rgba,
    );
  }
  for (const [selector, property, expected] of [
    [".workbench", "background-color", "rgb(38, 40, 44)"],
    [".sidebar", "background-color", "rgb(25, 26, 28)"],
    [".right", "background-color", "rgb(25, 26, 28)"],
    [".workbench", "color", "rgb(223, 225, 229)"],
    [".rail", "background-color", "rgb(38, 40, 44)"],
    [".rail .selected", "background-color", "rgb(71, 73, 77)"],
    [".rail .selected", "color", "rgb(223, 225, 229)"],
    [".chat-log", "font-size", "14px"],
    [".composer .cm-content", "font-size", "15px"],
    [".composer", "border-radius", "15px"],
    [".tab.active", "background-color", "rgb(37, 54, 83)"],
  ] as const) {
    await checkStyle(selector, property, expected);
  }
  await checkMixedColor(".composer", "background-color", [43, 45, 48, 204]);
  await checkMixedColor("footer", "color", [193, 196, 207, 255]);
  await checkMixedColor(".thread.current", "background-color", [255, 255, 255, 28]);
  await checkMixedColor(".submit:disabled", "background-color", [223, 225, 229, 43]);
  await checkMixedColor(".thread .meta", "color", [223, 225, 229, 255]);
  await checkMixedColor(".tab.active", "border-top-color", [117, 170, 255, 97]);
  await checkMixedColor(".chat-bubble", "background-color", [50, 58, 69, 255]);
  await checkStyle(".chat-bubble", "border-radius", "12px 12px 3px");
  await checkStyle(".chat-bubble", "padding", "8px 11px");
  await checkStyle(".chat-bubble", "max-width", "92%");
  await checkStyle(".subject", "font-weight", "500");
  await page.locator(".thread:not(.current)").first().hover();
  await checkStyle(".thread:not(.current):hover", "background-color", "rgba(255, 255, 255, 0.08)");
  await page.locator(".tab:not(.active)").first().hover();
  await checkStyle(".tab:not(.active):hover", "background-color", "rgb(48, 50, 55)");
  await page.locator(".tab.active").hover();
  await checkStyle(".tab.active", "background-color", "rgb(44, 65, 101)");
  const composer = page.getByLabel("Message agent");
  await composer.fill("Draft for visual verification");
  await checkStyle(".submit:enabled", "background-color", "rgb(53, 116, 204)");
  await checkMixedColor(".composer:focus-within", "border-top-color", [117, 170, 255, 255]);
  await checkStyle(".submit:enabled", "color", "rgb(255, 255, 255)");
  await page.locator(".submit:enabled").hover();
  await checkStyle(".submit:enabled", "background-color", "rgb(47, 102, 180)");
  await composer.fill("");
  await lines.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("// unsaved");
  await page.locator(".dot").waitFor();
  await page.waitForTimeout(330);
  await page.reload();
  await page.locator(".dot").waitFor();
  await page.keyboard.press("Control+s");
  await page.locator(".dot").waitFor({ state: "detached" });
  assert((await Bun.file(join(project.root, "src/search.ts")).text()).startsWith("// unsaved"));
  await page.keyboard.press("Control+Shift+x");
  await page.locator('input[type="file"]').setInputFiles(repoPath("examples/explain.json"));
  await page.getByText("Explain a file", { exact: true }).waitFor();
  await page.getByText("Run", { exact: true }).click();
  const input = page.getByLabel("Message agent");
  assert((await draftOf(input)).includes("src/search.ts"));
  await title("Select agent and model").click();
  await page.getByRole("radio", { name: "High", exact: true }).click();
  await page.keyboard.press("Escape");
  await input.fill("codex test");
  await title("Send message").click();
  await page.locator(".answer").filter({ hasText: "sandboxPolicy" }).waitFor();
  assert((await page.locator(".answer").last().innerText()).includes('"effort"'));
  await title("Fork thread with context").click();
  await page.getByText("Go to parent thread", { exact: true }).waitFor();
  await title("Select agent and model").click();
  await title("Claude Code").click();
  await page.getByRole("option").first().click();
  await page.keyboard.press("Escape");
  await input.fill("claude test");
  await title("Send message").click();
  await page.locator(".answer").filter({ hasText: "--permission-mode" }).waitFor();
  await title("Thread actions").click();
  await page.getByRole("menuitem", { name: "Copy", exact: true }).click();
  await page.getByText("Reply into parent draft", { exact: true }).click();
  assert((await draftOf(input)).includes("--permission-mode"));
  await input.fill("stop test");
  await title("Send message").click();
  await title("Stop agent").click();
  await page.getByText("Stopped", { exact: true }).waitFor();
  await title("Fork thread with context").click();
  await page.getByText("Go to parent thread", { exact: true }).waitFor();
  await title("Search").click();
  await page.getByLabel("Search in orbit").fill("interface Project");
  await page.getByLabel("Search in orbit").press("Enter");
  await page.locator(".result").first().click();
  await page.locator(".we-source").getByText("interface", { exact: true }).waitFor();
  await page.waitForTimeout(350);
  await page.reload();
  await page.locator(".we-source").getByText("interface", { exact: true }).waitFor();
  await page.keyboard.press("Control+Shift+x");
  await page.getByText("Explain a file", { exact: true }).waitFor();
  await Bun.write(join(project.root, "src/project.ts"), "// Agent changed this file\n");
  await title("Explorer").click();
  await title("Refresh").click();
  await page
    .locator(".we-source")
    .getByText("Agent changed this file", { exact: false })
    .first()
    .waitFor();
  // The Explorer of the next thread starts with the folders that are open here.
  await page.locator('.explorer:visible [data-item-path="src/project.ts"]').waitFor();
  // A new thread starts with the chat alone, also when a file was opened in the last unused one.
  const tabs = page.locator(".tab");
  assert((await tabs.count()) > 0);
  const create = page.locator(".threadbar").getByRole("button", { name: "New Thread", exact: true });
  await create.click();
  await page.getByText("What should we build in orbit?").waitFor();
  assert.equal(await tabs.count(), 0);
  assert(await title("Explorer").isEnabled());
  await title("Explorer").click();
  const src = page.locator('.explorer:visible [data-item-path="src/"]');
  if ((await src.getAttribute("aria-expanded")) !== "true") await src.click();
  await page.locator('.explorer:visible [data-item-path="src/project.ts"]').click();
  await tabs.waitFor();
  await title("Conversation").click();
  await composer.fill("");
  await create.click();
  await tabs.waitFor({ state: "detached" });
  const custom = startHost({
    ...project,
    assets: repoPath("examples/frontend"),
    frontend: "local-test",
  });
  defer(() => custom.close());
  await page.goto(custom.url);
  await page.getByRole("heading", { name: "orbit" }).waitFor();
  await page.getByText("src/", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});
console.log(
  "Workbench integration passed: buffer recovery, save, extension import, two providers, handoff, stop, fork, search and restore.",
);
