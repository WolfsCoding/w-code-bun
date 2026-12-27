// Run after build:web. The optional argument is a directory for review screenshots.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }));
  const host = startHost({ ...project, assets: repoPath("dist") });
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  page.setDefaultTimeout(5000);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  async function checkContrast(light = false) {
    // Sample text on solid and translucent surfaces. Check syntax on unselected lines.
    const ratios = await page.evaluate((light) => {
      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      function paint(color: string) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3), (v) => {
          const c = v / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.05 + 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      const syntax = light
        ? ["keyword", "variable", "function", "type", "flow", "bracket0", "bracket1"].map(
            (name) => ".we-row:not(.we-active) .we-" + name,
          )
        : [];
      return [
        ".tb-time",
        ".tb-subheading",
        ".wc-thread-tools button.selected",
        ".chat-effort",
        ".tb-search input",
        ".tb-search input::placeholder",
        ".wc-pages button",
        ".chat-file-ref",
        ".chat-agent .chat-meta button",
        ...syntax,
      ].map((selector) => {
        const [target, pseudo] = selector.split("::");
        const nodes = Array.from(document.querySelectorAll<HTMLElement>(target)).filter(
          (el) => el.offsetWidth,
        );
        const minimum = Math.min(
          ...nodes.map((el) => {
            const colors: string[] = [];
            for (let node: HTMLElement | null = el; node; node = node.parentElement)
              colors.unshift(getComputedStyle(node).backgroundColor);
            paint("white");
            const background = colors.map(paint).at(-1)!;
            const foreground = paint(getComputedStyle(el, pseudo && "::" + pseudo).color);
            return Math.max(background / foreground, foreground / background);
          }),
        );
        return { selector, minimum };
      });
    }, light);
    console.log(ratios.map(({ selector, minimum }) => selector + " " + minimum.toFixed(2)).join(", "));
    for (const { selector, minimum } of ratios)
      assert(Number.isFinite(minimum) && minimum >= 4.5, selector);
  }
  const shot = async (name: string) => {
    if (!process.argv[2]) return;
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(process.argv[2], name + ".png"), animations: "disabled" });
  };
  await page.goto(host.url);
  await page.locator(".we-input").waitFor();
  await page.keyboard.press("Control+g");
  await page.getByRole("textbox", { name: "Go to line" }).pressSequentially("14:15");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await shot("workbench");
  assert.equal(await page.locator(".wc-commands, .chat-shortcuts, .chat-window").count(), 0);
  const icons = page.locator(
    ".wc-thread-tools button, .tb-header button, .wc-pages button, .chat-head > button, .chat-meta button, .chat-limit-ring",
  );
  for (const icon of await icons.all()) {
    assert.equal((await icon.innerText()).trim(), "");
    assert(await icon.getAttribute("aria-label"));
  }
  assert.equal(
    await page.locator(".tb-search").evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  const active = page.locator(".wc-thread-tools .selected");
  assert.equal((await active.locator("svg").boundingBox())?.width, 24);
  assert(
    await active.evaluate((el) => {
      const marker = getComputedStyle(el, "::before");
      const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius);
      return (
        parseFloat(marker.height) > 0 && parseFloat(marker.top) > radius && marker.top === marker.bottom
      );
    }),
  );
  await checkContrast();
  const input = page.getByLabel("Message agent");
  const prompt = "Can you add a test for mixed-case tags?";
  await input.fill(prompt);
  assert(await button("Send message").isEnabled());
  await shot("draft");
  // File mentions trigger the host's Git ignore check.
  assert.equal(Bun.spawnSync(["git", "init", "-q"], { cwd: project.root }).exitCode, 0);
  await input.press("End");
  await page.keyboard.insertText(" @");
  await page.locator(".chat-suggestions").waitFor();
  assert.equal(await input.innerText(), prompt + " @");
  await input.press("Escape");
  await input.fill("");
  const sidebar = page.locator(".sidebar-host");
  const wrap = button("Wrap lines in this editor");
  await page.setViewportSize({ width: 1060, height: 690 });
  await sidebar.waitFor({ state: "hidden" });
  await page.locator('.we-editor[data-wrap="true"]').waitFor();
  await shot("compact");
  const width = (await page.locator(".editor-pane").boundingBox())!.width;
  assert(width >= 440);
  assert.equal(await page.locator(".tab:visible").count(), 2);
  assert.equal(await page.locator(".chat-permission").count(), 0);
  await wrap.click();
  await page.locator('.we-editor[data-wrap="false"]').waitFor();
  await wrap.click();
  await page.locator('.we-editor[data-wrap="true"]').waitFor();
  await page.keyboard.press("Control+b");
  const search = sidebar.getByRole("searchbox");
  assert(await search.evaluate((el) => el === document.activeElement));
  await shot("drawer");
  await search.fill("Organize project");
  assert.equal(await sidebar.locator(".thread").count(), 1);
  await search.press("Escape");
  await sidebar.waitFor();
  assert.equal(await search.inputValue(), "");
  assert(await search.evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Escape");
  await sidebar.waitFor({ state: "hidden" });
  assert(await page.locator(".wc-hamburger").evaluate((el) => document.activeElement === el));
  await page.keyboard.press("Control+b");
  await sidebar.waitFor();
  await button("Close threads").click();
  await sidebar.waitFor({ state: "hidden" });
  await page.keyboard.press("Control+b");
  await sidebar.locator(".current .tb-open").click();
  await sidebar.waitFor({ state: "hidden" });
  await page.locator(".chat-file-ref").click({ button: "right" });
  await page.getByRole("menu", { name: "File actions" }).waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+p");
  await page.getByRole("combobox", { name: "Type a command" }).waitFor();
  await page.keyboard.press("Escape");
  for (const width of [850, 980, 1160, 1280, 1366]) {
    await page.setViewportSize({ width, height: 768 });
    await sidebar.waitFor({ state: width < 1160 ? "hidden" : "visible" });
    await page.waitForFunction(() => document.querySelector(".editor-pane")!.clientWidth >= 440);
    for (const selector of [".wc-titlebar", ".compose-tools", ".chat-head"]) {
      assert(
        await page.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        selector + " overflow at " + width,
      );
    }
  }
  await sidebar.getByRole("button", { name: "New Thread", exact: true }).click();
  await page.mouse.move(0, 0);
  await page.locator(".chat-intro").waitFor();
  await shot("new");
  assert.equal(await page.locator(".composer .chat-permission").count(), 0);
  assert(await page.locator(".chat-context .chat-permission").isVisible());
  const links = page.locator(".chat-intro .tb-draft-project");
  assert.equal(await links.count(), 2);
  for (const link of await links.all()) {
    assert(
      await link.evaluate(
        (el) =>
          getComputedStyle(el).color === getComputedStyle(el.parentElement!).color &&
          getComputedStyle(el).textDecorationLine === "none",
      ),
    );
    await link.hover();
    assert.equal(await link.evaluate((el) => getComputedStyle(el).textDecorationLine), "underline");
  }
  await page.mouse.move(0, 0);
  assert(await button("Thread Files").isEnabled());
  await page.keyboard.press("Control+Shift+e");
  const src = page.locator('.explorer:visible [data-item-path="src/"]');
  await src.waitFor();
  if ((await src.getAttribute("aria-expanded")) !== "true") await src.click();
  await page.locator('.explorer:visible [data-item-path="src/project.ts"]').waitFor();
  await page.locator('.explorer:visible [data-item-path="src/project.ts"]').click();
  await page.locator(".tab.active").getByText("project.ts").waitFor();
  await shot("files");
  await button("Conversation").click();
  await input.locator(".cm-placeholder").waitFor();
  assert(await button("Send message").isDisabled());
  await page.keyboard.press("Control+,");
  await page.getByRole("dialog", { name: "Settings" }).waitFor();
  await shot("settings");
  await button("Appearance").click();
  await button("Light").click();
  await page.locator('.workbench[data-theme="light"]').waitFor();
  await page.keyboard.press("Escape");
  await sidebar.locator(".thread").first().locator(".tb-open").click();
  await page.locator('.we-editor[data-theme="light"]').waitFor();
  await page.mouse.move(0, 0);
  await shot("light");
  await checkContrast(true);
  await page.setViewportSize({ width: 775, height: 412 });
  await sidebar.waitFor({ state: "hidden" });
  await shot("small");
  assert(await input.isVisible());
  assert(await page.locator(".compose-tools").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  assert.deepEqual(errors, []);
  console.log("Workbench UX passed. Compact editor width", width);
});
