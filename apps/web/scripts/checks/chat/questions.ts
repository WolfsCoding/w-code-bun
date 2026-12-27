// Run after build:web. An agent's questions in the running workbench: one at a time, by mouse and by
// keys, with previews, long answers and files, and what stays of them in the timeline.
import { chromium } from "playwright";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import type { AgentReply } from "@w-code/agents";
import type { AgentQuestion } from "@w-code/agents/requests";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/questions");
await mkdir(shots, { recursive: true });
const project = await fixture();
const questions: AgentQuestion[] = [
  {
    header: "Layout",
    question: "Where should the **tags** go? See `src/search.ts`.",
    options: [
      {
        label: "Beside the name",
        description: "One line per project. Long names are cut.",
        preview: "```\n┌ Orbit   [maps] [ui] ┐\n├ Atlas   [data]      ┤\n└─────────────────────┘\n```",
      },
      {
        label: "Below the name",
        description: "Two lines per project, so nothing is cut.",
        preview: "Orbit\n  [maps] [ui]",
      },
    ],
  },
  {
    header: "Fields",
    question: "Search which fields?",
    multiSelect: true,
    options: [
      { label: "Names", description: "Match project names" },
      { label: "Tags", description: "Match project tags" },
    ],
  },
  { header: "Notes", question: "Anything else?" },
];
const replies: AgentReply[] = [];
let asks = 0;
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async ({ ask, signal }, emit) => {
    emit({ type: "status", value: "running" });
    emit({
      type: "tool",
      value: { id: "read" + asks, name: "Read", detail: "src/search.ts", status: "completed" },
    });
    const reply = await ask!({ id: "ask" + asks++, name: "Question", detail: "", questions });
    if (signal.aborted) return;
    replies.push(reply);
    emit({
      type: "tool",
      value: { id: "edit" + asks, name: "Glob", detail: "*.ts", status: "completed" },
    });
    emit({ type: "text", startsMessage: true, value: reply.allow ? "Got it." : "Going on without." });
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme: "dark" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const chat = page.locator(".agent-chat");
  const input = page.getByRole("textbox", { name: /message/i }).first();
  const card = page.getByRole("group", { name: "Agent questions" });
  const button = (name: string) => card.getByRole("button", { name, exact: true });
  const option = (name: string) => card.locator(".chat-option").filter({ hasText: name });
  const answer = card.getByRole("textbox");
  const count = (text: string) => card.getByText(text, { exact: true });
  const capture = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  async function captureAll(name: string) {
    await capture(name + "-dark");
    const theme = (value: string) =>
      page.evaluate((value) => {
        document.querySelector<HTMLElement>(".workbench")!.dataset.theme = value;
      }, value);
    const before = await page.locator(".workbench").first().getAttribute("data-theme");
    await theme("light");
    await capture(name + "-light");
    await theme(before!);
    await page.setViewportSize({ width: 420, height: 800 });
    await page.locator(".sidebar-host").waitFor({ state: "hidden" });
    await capture(name + "-narrow");
    await page.setViewportSize({ width: 1450, height: 900 });
  }
  async function send(text: string) {
    await input.fill(text);
    await tip(page, "Send message").click();
    await count("1/3").waitFor();
  }
  const over = (text: string, nth = 0) => chat.getByText(text, { exact: true }).nth(nth).waitFor();

  // The first question is alone, with its descriptions and previews in sight.
  await send("Improve the list");
  await count("Two lines per project, so nothing is cut.").waitFor();
  await card.getByText("┌ Orbit   [maps] [ui] ┐").waitFor();
  assert.equal(await card.locator(".chat-question strong").textContent(), "tags");
  const sketch = await card.locator(".chat-preview").nth(1).innerText();
  assert.equal(sketch.replaceAll("\u00a0", " ").trimEnd(), "Orbit\n  [maps] [ui]");
  assert.equal(await count("Search which fields?").count(), 0);
  assert(await button("Next").isDisabled());
  await captureAll("first");

  // By keys only: a digit picks and goes on, digits toggle where several are allowed.
  await page.keyboard.press("2");
  await count("2/3").waitFor();
  await page.keyboard.press("1");
  await page.keyboard.press("2");
  await page.keyboard.press("1");
  assert.equal(await option("Names").getAttribute("aria-checked"), "false");
  assert.equal(await option("Tags").getAttribute("aria-checked"), "true");
  // A digit types in the answer box, where Alt picks.
  await answer.focus();
  await page.keyboard.type("Top 3");
  assert.equal(await answer.inputValue(), "Top 3");
  await option("Names").locator("kbd").getByText("Alt", { exact: true }).waitFor();
  assert.deepEqual(await option("Names").locator("kbd").allInnerTexts(), ["Alt", "1"]);
  await page.keyboard.press("Alt+1");
  assert.equal(await option("Names").getAttribute("aria-checked"), "true");
  assert.equal(await answer.inputValue(), "Top 3");
  await captureAll("second");
  await page.keyboard.press("Enter");
  await count("3/3").waitFor();

  // Going back keeps every answer, and so does another thread in between.
  await button("Back").click();
  assert.equal(await answer.inputValue(), "Top 3");
  await button("Back").click();
  assert.equal(await option("Below the name").getAttribute("aria-checked"), "true");
  await button("Next").click();
  await button("Next").click();
  await answer.fill("Keep it fast.");
  await answer.press("Shift+Enter");
  await page.keyboard.type("Search runs on every key.");
  const rows = (title: string) => page.locator(".threadbar [data-thread]").filter({ hasText: title });
  await rows("Refine dark mode").locator(".tb-open").click();
  await card.waitFor({ state: "detached" });
  await rows("Improve project search").locator(".tb-open").click();
  await count("3/3").waitFor();
  assert.equal(await answer.inputValue(), "Keep it fast.\nSearch runs on every key.");

  // Files from the picker and the clipboard. A picture is copied, a short text goes along as it is.
  const png = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(40, 30);
    canvas.getContext("2d")!.fillRect(0, 0, 40, 30);
    return [...new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())];
  });
  const chooser = page.waitForEvent("filechooser");
  await tip(card, "Attach files").click();
  await (
    await chooser
  ).setFiles([
    { name: "sketch.png", mimeType: "image/png", buffer: Buffer.from(png) },
    { name: "limits.txt", mimeType: "text/plain", buffer: Buffer.from("At most 50 projects.") },
  ]);
  await tip(card, "Remove attachment · limits.txt").waitFor();
  await answer.evaluate((box) => {
    const data = new DataTransfer();
    data.items.add(new File(["pasted"], "pasted.md", { type: "text/markdown" }));
    box.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await tip(card, "Remove attachment · pasted.md").click();
  await tip(card, "Remove attachment · pasted.md").waitFor({ state: "detached" });
  await captureAll("files");
  await button("Submit answers").click();
  await over("Got it.");
  await tip(page, "Stop agent").waitFor({ state: "detached" });
  const { answers = {} } = replies[0];
  assert.equal(answers[questions[0].question], "Below the name");
  assert.deepEqual(answers[questions[1].question].split(", ").sort(), ["Names", "Tags", "Top 3"]);
  const notes = answers["Anything else?"];
  assert(notes.startsWith("Keep it fast.\nSearch runs on every key.\n\n"));
  assert(notes.endsWith('Attached file "limits.txt":\nAt most 50 projects.'));
  const copy = JSON.parse(`"${/saved at: (.*)\]/.exec(notes)![1].replaceAll("\\", "\\\\")}"`);
  assert.deepEqual([...(await readFile(copy))], png);

  // The answered questions stay in sight between the folded work, also after a reload.
  const kept = chat.getByLabel("Answered questions");
  await kept.getByText("Anything else?").waitFor();
  assert.equal(await kept.locator("dt strong").textContent(), "tags");
  assert.equal(await kept.count(), 1);
  assert.equal(await chat.getByText(/^Worked/).count(), 2);
  assert.deepEqual((await kept.locator("dd").allTextContents()).slice(-3), [
    "Keep it fast.\nSearch runs on every key.",
    "sketch.png",
    "limits.txt",
  ]);
  await captureAll("answered");
  await page.waitForTimeout(400);
  await page.reload();
  await kept.getByText("Anything else?").waitFor();

  // Skip keeps the questions and says so. Keys do nothing in another field.
  await send("Once more");
  const search = page.locator(".threadbar input").first();
  if (await search.count()) {
    await search.focus();
    await page.keyboard.type("2");
    assert.equal(await count("1/3").count(), 1);
    await search.fill("");
  }
  await option("Beside the name").click();
  await count("2/3").waitFor();
  await button("Skip").click();
  await over("Going on without.");
  assert.equal(replies[1].allow, false);
  assert.equal(await kept.nth(1).getByText("Skipped", { exact: true }).count(), 3);
  await capture("skipped");
  assert.deepEqual(errors, []);
  console.log("Questions verified. Screenshots in " + shots);
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  console.log(replies, errors);
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
    () => {},
  );
}
