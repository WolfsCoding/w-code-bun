// Run after build:web. An agent reads the themes, writes one and switches between them while the
// workbench is open. The agent is scripted and no CLI runs. An argument names the screenshot folder.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { library, parseColor } from "@w-code/themes";
import { scriptedAgent } from "@w-code/testing/agentFixture";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/theme-tools");
await mkdir(shots, { recursive: true });
const project = await fixture();
const agent = scriptedAgent();
const host = startHost({ ...project, assets: repoPath("dist"), run: agent.run });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme: "dark" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const input = page.getByRole("textbox", { name: /message/i }).first();
  async function send(...lines: string[]) {
    await input.fill(lines.join("\n"));
    await tip(page, "Send message").click();
  }
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const painted = (hex: string) => {
    const { r, g, b } = parseColor(hex)!;
    return page.waitForFunction(
      (color) => getComputedStyle(document.querySelector(".we-editor")!).backgroundColor === color,
      `rgb(${r}, ${g}, ${b})`,
    );
  };
  await page.locator(".we-input").first().waitFor();

  // The page takes the new theme by itself, without focus or a reload.
  const theme = JSON.stringify({
    ...{ version: 1, name: "Harbor", appearance: "dark", canvas: "#101820", accent: "#2f9bd8" },
    colors: { canvas: "#101820", accent: "#2f9bd8" },
    css: ".composer { border-radius: 0 !important; }",
  });
  await send("CALL read_theme", `CALL set_theme ${JSON.stringify({ theme })}`, "SAY Harbor is on.");
  await painted("#101820");
  await page.getByText("Harbor is on.").last().waitFor();
  assert.equal(agent.answers[0].isError, false, agent.answers[0].text);
  assert.equal(JSON.parse(agent.answers[0].text).current.dark, "midnight");
  assert.match(agent.answers[1].text, /The theme's CSS is off/);
  const radius = () =>
    page.locator(".composer").evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
  assert.notEqual(await radius(), "0px");
  await shot("written");

  const ocean = library({}).find((item) => item.id === "ocean")!;
  await send('CALL set_theme {"id":"ocean","mode":"light"}', "SAY Ocean is on.");
  await painted(ocean.light!.colors.canvas);
  await page.getByText("Ocean is on.").last().waitFor();
  await shot("switched");

  // Settings shows the same, with the style sheet left to the user.
  await page.getByLabel("Settings", { exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  const pressed = (name: string) =>
    settings.getByRole("button", { name, exact: true }).getAttribute("aria-pressed");
  assert.equal(await pressed("Use Ocean light mode"), "true");
  assert.equal(await pressed("Light"), "true");
  await settings.getByRole("button", { name: "Use Harbor dark mode" }).click();
  await settings.getByRole("button", { name: "Dark", exact: true }).click();
  const css = settings.getByRole("switch", { name: "Custom CSS" });
  assert.equal(await css.getAttribute("aria-checked"), "false");
  await page.keyboard.press("Escape");

  // In Supervised the user is asked, and a no changes nothing.
  await settings.waitFor({ state: "hidden" });
  await page.keyboard.press("Control+Shift+A");
  await page.getByRole("menuitemradio", { name: "Supervised" }).click();
  await send('CALL set_theme {"id":"ember"}', "SAY Asked.");
  const card = page.getByRole("group", { name: "Approval required" });
  await card.getByText("ember").waitFor();
  await shot("asked");
  await card.getByRole("button", { name: "Decline" }).click();
  await page.getByText("Asked.").last().waitFor();
  assert.match(agent.answers.at(-1)!.text, /declined/);
  await painted("#101820");
  assert.deepEqual(errors, []);
  console.log("Theme tools passed: read, write, switch, ask first and leave CSS to the user.");
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
