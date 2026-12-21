import { chromium } from "playwright";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "./fixture";
import { startHost } from "../packages/host";
import { runAgentWith } from "../packages/agents";

const project = await fixture();
const host = startHost({
  ...project,
  assets: resolve("dist"),
  run: (input, emit) =>
    runAgentWith(input, emit, [
      process.execPath,
      resolve("packages/agents/fixtures/fake-cli.ts"),
      input.provider,
      input.prompt.endsWith("stop test") ? "hang" : "ok",
    ]),
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 850 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") errors.push(error.message);
  });
  page.setDefaultTimeout(5000);
  await page.route("**/api/init", async (route) => {
    const res = await route.fetch();
    await route.fulfill({
      response: res,
      json: { ...(await res.json()), providers: { codex: true, claude: true } },
    });
  });
  await page.goto(host.url);
  const title = (name: string) => page.getByTitle(name, { exact: true });
  const lines = page.locator(".view-line").first();
  await page.locator('.workbench[data-theme="midnight"]').waitFor();
  // W Code theme-defaults/themes/wc-midnight.json. Check the rendered UI, not just theme IDs.
  for (const [selector, property, expected] of [
    [".workbench", "backgroundColor", "rgb(38, 40, 44)"],
    [".sidebar", "backgroundColor", "rgb(25, 26, 28)"],
    [".right", "backgroundColor", "rgb(25, 26, 28)"],
    [".workbench", "color", "rgb(223, 225, 229)"],
    [".rail .selected", "backgroundColor", "rgb(38, 62, 99)"],
    [".rail .selected", "color", "rgb(117, 170, 255)"],
    ["footer", "color", "rgb(168, 173, 189)"],
  ] as const) {
    const value = await page
      .locator(selector)
      .evaluate((node, key) => getComputedStyle(node)[key], property);
    assert.equal(value, expected, selector + " " + property);
  }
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
  await title("Extensions").click();
  await page.locator('input[type="file"]').setInputFiles(resolve("examples/explain.json"));
  await page.getByText("Explain a file", { exact: true }).waitFor();
  await page.getByText("Run", { exact: true }).click();
  const input = page.getByLabel("Message agent");
  assert((await input.inputValue()).includes("src/search.ts"));
  await title("Select agent and model").click();
  await page.getByLabel("Reasoning effort").selectOption("high");
  await page.keyboard.press("Escape");
  await input.fill("compare test");
  await title("Ask both agents in parallel (read-only)").click();
  await page.locator(".answer").filter({ hasText: "sandbox_mode=read-only" }).waitFor();
  assert((await page.locator(".answer").last().innerText()).includes("model_reasoning_effort"));
  await page.getByText("Compare · compare test", { exact: true }).click();
  await page.locator(".answer").filter({ hasText: "--restricted" }).waitFor();
  await title("Thread actions").click();
  await page.getByText("Copy reply into parent draft", { exact: true }).click();
  assert((await input.inputValue()).includes("--restricted"));
  await input.fill("stop test");
  await title("Send message").click();
  await title("Stop agent").click();
  await page.getByText("Stopped", { exact: true }).waitFor();
  await title("Fork thread with context").click();
  await page.getByText("Go to parent thread", { exact: true }).waitFor();
  await title("Search").click();
  await page.getByPlaceholder("Search files").fill("interface Project");
  await page.getByPlaceholder("Search files").press("Enter");
  await page.locator(".result").first().click();
  await page.locator(".view-lines").getByText("interface", { exact: true }).waitFor();
  await page.waitForTimeout(350);
  await page.reload();
  await page.locator(".view-lines").getByText("interface", { exact: true }).waitFor();
  await title("Extensions").click();
  await page.getByText("Explain a file", { exact: true }).waitFor();
  await Bun.write(join(project.root, "src/project.ts"), "// Agent changed this file\n");
  await title("Explorer").click();
  await title("Refresh").click();
  await page
    .locator(".view-lines")
    .getByText("Agent changed this file", { exact: false })
    .first()
    .waitFor();
  await page.getByRole("button", { name: "New Thread", exact: true }).last().click();
  await page
    .locator(".view-lines")
    .getByText("Agent changed this file", { exact: false })
    .first()
    .waitFor();
  const custom = startHost({ ...project, assets: resolve("examples/frontend"), stateKey: "local-test" });
  try {
    await page.goto(custom.url);
    await page.getByRole("heading", { name: "orbit" }).waitFor();
    await page.getByText("src/", { exact: true }).waitFor();
  } finally {
    custom.close();
  }
  assert.deepEqual(errors, []);
  console.log(
    "Workbench integration passed: buffer recovery, save, extension import, two providers, handoff, stop, fork, search and restore.",
  );
} finally {
  await browser.close();
  host.close();
  await rm(project.profile, { recursive: true, force: true });
}
