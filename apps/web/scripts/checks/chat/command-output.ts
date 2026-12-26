// Run after build:web. What a command prints shows in its row while it runs, in color and at its
// end, and stays there when the command ends, is stopped, or the window reloads. A scripted agent
// stands in for the CLI. Screenshots go to the folder given, or artifacts/command-output.
import { chromium, type Locator } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { lightMode } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import type { AgentEvent } from "@w-code/agents";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/command-output");
await mkdir(shots, { recursive: true });
const project = await fixture();
let emit: (event: AgentEvent) => void = () => {};
let turn = Promise.withResolvers<void>();
const print = (value: string) => emit({ type: "output", step: "tests", value });
const command = { id: "tests", name: "Command", detail: "bun test --watch=false" };
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (input, send) => {
    emit = send;
    turn = Promise.withResolvers();
    turn.promise.catch(() => {});
    input.signal.addEventListener("abort", () => turn.reject(Error("Stopped")), { once: true });
    send({ type: "session", value: "s" });
    send({ type: "status", value: "running" });
    send({ type: "tool", value: { ...command, status: "running" } });
    await turn.promise;
    send({ type: "status", value: "done" });
  },
});
const green = (text: string) => `\x1b[32m${text}\x1b[0m`;
const pass = (n: number) => `${green("✓")} search ignores case ${n} \x1b[2m[0.${n}ms]\x1b[0m\n`;

const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1450, height: 900 },
    colorScheme: "dark",
    locale: "en-US",
  });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const output = chat.getByRole("region", { name: "Command output" }).last();
  const has = (text: string) => output.filter({ hasText: text }).waitFor();
  const atEnd = (box: Locator) =>
    box.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 8);
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  async function send(text: string) {
    await input.fill(text);
    await input.press("Enter");
  }
  /** Opens the row of the command, inside its group while it is live. */
  async function open() {
    const group = chat.locator(".chat-tool-group").last();
    await group.locator("> summary").click();
    await group.locator(".chat-step > summary").last().click();
  }

  await page.locator(".threadbar").getByRole("button", { name: "Improve project search" }).click();
  await send("Run the tests");
  await chat.locator(".chat-tool-group").last().waitFor();
  await open();
  await chat.getByText("No output yet", { exact: true }).waitFor();
  print("\x1b[1mbun test\x1b[0m v1.4.3\n");
  await has("bun test v1.4.3");

  // Lines arrive in color, and the row follows the end.
  for (let n = 1; n <= 40; n++) print(pass(n));
  print("\x1b[31m✗ search reads tags\x1b[0m\n\x1b[41;97m FAIL \x1b[0m src/search.test.ts\n");
  await has("src/search.test.ts");
  assert.ok(await atEnd(output), "The row follows the end");
  const color = (text: string) =>
    output
      .locator("span")
      .filter({ hasText: text })
      .first()
      .evaluate((el) => getComputedStyle(el).color);
  const colors = [await color("✓"), await color("✗")];
  assert.equal(new Set([...colors, await output.evaluate((el) => getComputedStyle(el).color)]).size, 3);
  assert.ok(!(await output.innerText()).includes("\x1b"));
  await shot("running-dark");

  // A progress line is one line, however often it is written.
  for (const percent of [10, 55, 100]) print(`\rBundling ${percent}%`);
  await has("Bundling 100%");
  assert.ok(!(await output.innerText()).includes("Bundling 10%"));
  // Who scrolled up to read keeps the place.
  await output.evaluate((el) => (el.scrollTop = 40));
  await output.evaluate(() => new Promise(requestAnimationFrame));
  print("\nMore while reading\n");
  await has("More while reading");
  assert.equal(await output.evaluate((el) => el.scrollTop), 40);

  // A reload finds everything printed so far.
  await page.reload();
  await chat.locator(".chat-tool-group").last().waitFor();
  await open();
  await has("More while reading");
  assert.ok((await output.innerText()).startsWith("bun test v1.4.3"));

  // The page of a command that prints a lot stops growing.
  for (let round = 1; round <= 6; round++) {
    print(Array.from({ length: 1000 }, (_, i) => pass(round * 10000 + i)).join(""));
    await has(`search ignores case ${round * 10000 + 999} `);
  }
  await chat.getByText("Earlier output is not shown").waitFor();
  assert.ok((await output.innerText()).length < 2 * 64 * 1024);
  assert.ok(await atEnd(output));

  // The command ends with far more than its step holds. The open row keeps all of it.
  const many = Array.from({ length: 1500 }, (_, i) => pass(i + 100)).join("");
  print(many);
  const clipped = "start\n…\nend";
  emit({ type: "tool", value: { ...command, status: "completed", exitCode: 0, output: clipped } });
  await has("search ignores case 1599");
  assert.ok(await atEnd(output));
  emit({ type: "text", value: "All tests pass but one.", startsMessage: true });
  turn.resolve();
  await chat.getByRole("button", { name: "Stop agent", exact: true }).waitFor({ state: "detached" });
  // Folded away with the turn, it loads what the host kept.
  await chat.locator(".chat-work").last().locator("> summary").click();
  const ended = chat.locator(".chat-step").last();
  await ended.locator("> summary").click();
  assert.equal(await output.count(), 0);
  await ended.getByRole("button", { name: "Show command output" }).click();
  await has("search ignores case 1599");
  await ended.getByText("Earlier output is not shown").waitFor();
  assert.ok((await output.innerText()).length > 30000);
  await shot("ended-dark");

  // A stopped command keeps what it printed.
  await send("Again");
  await chat.locator(".chat-user").filter({ hasText: "Again" }).waitFor();
  await chat.locator('.chat-tool-group > summary[data-live="true"]').waitFor();
  print(pass(1) + "\x1b[33mwaiting for the database\x1b[0m\n");
  await lightMode(page);
  await chat.locator('.chat-tool-group > summary[data-live="true"]').waitFor();
  await open();
  await has("waiting for the database");
  print("\x1b[31mred \x1b[32mgreen \x1b[33myellow \x1b[36mcyan \x1b[37mwhite \x1b[7minverse\x1b[0m\n");
  await has("inverse");
  assert.ok(
    await output.evaluate(
      (el) =>
        el.getBoundingClientRect().bottom <= el.closest(".chat-log")!.getBoundingClientRect().bottom,
    ),
    "The output is in view",
  );
  await shot("running-light");
  await page.setViewportSize({ width: 480, height: 800 });
  await page.keyboard.press("Control+b");
  await output.scrollIntoViewIfNeeded();
  await shot("running-narrow");
  assert.ok(
    await output.evaluate((el) => el.scrollWidth <= el.clientWidth),
    "Long lines wrap in a narrow window",
  );
  await page.setViewportSize({ width: 1450, height: 900 });
  await chat.getByRole("button", { name: "Stop agent", exact: true }).click();
  await chat.locator(".chat-stopped").waitFor();
  const stopped = chat.locator('.chat-step[data-status="interrupted"]').last();
  if (!(await stopped.isVisible())) await chat.locator(".chat-tool-group > summary").last().click();
  await stopped.locator("> summary").click();
  await stopped.getByRole("button", { name: "Show command output" }).click();
  await has("waiting for the database");
  await shot("stopped-light");
  assert.deepEqual(errors, []);
  console.log("Command output checked. Screenshots in " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
