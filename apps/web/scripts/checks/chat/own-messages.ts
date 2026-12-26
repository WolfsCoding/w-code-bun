// Run after build:web. What the user wrote reads as Markdown: line breaks, HTML, mentions, links to
// files, the fold and find in thread. Quotes lead back to their reply. No provider is contacted.
// Screenshots go to the folder given, or artifacts/own-messages.
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { draftOf } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/own-messages");
await mkdir(shots, { recursive: true });
const project = await fixture();
{
  const db = new Database(project.database);
  const { data } = db.query("SELECT data FROM projects").get() as { data: string };
  const state = JSON.parse(data);
  state.threads[1].messages = Array.from({ length: 122 }, (_, i) =>
    i % 2 ? { role: "assistant", text: `Reply ${(i - 1) / 2}` } : { role: "user", text: `Ask ${i / 2}` },
  );
  state.threads[1].messages[1].text =
    "The first reply about keys.\n\n- Use **bold** keys\n- Keep `Ctrl+K` free";
  db.run("UPDATE projects SET data = ?", [JSON.stringify(state)]);
  db.close();
}
const prompts: string[] = [];
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async ({ prompt }, emit) => {
    prompts.push(prompt);
    emit({ type: "text", value: `Done with turn ${prompts.length}.` });
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1450, height: 900 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const providers = { codex: true, claude: true };
    await route.fulfill({ response, json: { ...(await response.json()), providers } });
  });
  const box = page.getByLabel("Message agent");
  const chat = page.locator(".agent-chat");
  const last = chat.locator(".chat-user .chat-bubble").last();
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const theme = (name: string) =>
    page.evaluate(
      (name) => (document.querySelector<HTMLElement>(".workbench")!.dataset.theme = name),
      name,
    );
  const send = async (text: string) => {
    await box.fill(text);
    await box.press("Enter");
    await chat.getByText(`Done with turn ${prompts.length + 1}.`, { exact: true }).waitFor();
  };
  await page.goto(host.url);
  await box.waitFor();

  const message = [
    "Two things about **search**:",
    "it is `slow` and",
    "it misses <Button> tags.",
    "",
    "- [ ] Look at [the source](src/search.ts:12)",
    "- [x] Ask [@Refine dark mode](wcb:thread/none) and [#12 Fix it](https://github.com/a/b/pull/12)",
    "",
    "```ts",
    "const a = 1;",
    "```",
    "> It costs $5",
  ].join("\n");
  await send(message);
  assert.equal(await last.locator("strong").innerText(), "search");
  assert.equal(await last.locator("p").first().locator("br").count(), 2);
  await last.getByText("it misses <Button> tags.").waitFor();
  assert.equal(await last.getByRole("checkbox").count(), 2);
  assert.equal(await last.locator(".chat-code").count(), 1);
  assert.equal(await last.locator("blockquote").innerText(), "It costs $5");
  assert.deepEqual(await last.locator(".chat-mention").allInnerTexts(), [
    "@Refine dark mode",
    "#12 Fix it",
  ]);
  await last.getByRole("button", { name: "Show full message" }).click();
  await shot("message");
  await theme("light");
  await shot("message-light");
  await page.setViewportSize({ width: 540, height: 760 });
  await page.keyboard.press("Control+b");
  await last.scrollIntoViewIfNeeded();
  await shot("message-narrow");
  await page.keyboard.press("Control+b");
  await page.setViewportSize({ width: 1450, height: 900 });
  await theme("midnight");

  // The agent and the draft get the text as it was typed.
  assert.ok(prompts[0].includes("it is `slow` and\nit misses <Button> tags."));
  await chat.getByRole("button", { name: "Use in draft" }).last().click();
  assert.equal(await draftOf(box), message);
  await box.fill("");

  // A link to a file opens it, and find counts each match once.
  await last.getByRole("button", { name: "the source" }).click();
  await page.locator(".chat-viewer header").getByText("search.ts").waitFor();
  await page.keyboard.press("Escape");
  await box.click();
  await page.keyboard.press("Control+f");
  await page.getByRole("textbox", { name: "Find in thread" }).fill("it misses <Button>");
  await page.getByRole("search", { name: "Find in thread" }).getByText("1/1").waitFor();
  await page.keyboard.press("Escape");

  // A quote from the start of a long thread is a chip in the message box.
  const open = (title: string) =>
    page.locator(".threadbar").getByRole("button", { name: title, exact: true }).click();
  const source = chat.getByText("The first reply about keys.", { exact: true });
  const inView = () =>
    page.waitForFunction(() => {
      const marked = CSS.highlights.get("chat-quoted");
      if (!marked) return false;
      const [range] = marked as unknown as Iterable<Range>;
      const log = document.querySelector(".chat-log")!.getBoundingClientRect();
      const { top, bottom } = range.getBoundingClientRect();
      return top >= log.top && bottom <= log.bottom && range.toString().endsWith("Ctrl+K free");
    });
  await open("Add keyboard shortcuts");
  await chat.getByText("Reply 60", { exact: true }).waitFor();
  assert.equal(await source.count(), 0);
  await chat.getByRole("button", { name: "Load earlier messages" }).click();
  await source.scrollIntoViewIfNeeded();
  await source.evaluate((first) => {
    const items = first.closest(".chat-markdown")!.querySelectorAll("li");
    getSelection()!.setBaseAndExtent(first, 0, items[1], items[1].childNodes.length);
  });
  await chat.getByRole("button", { name: "Quote selection in message" }).click();
  const chip = box.locator(".chat-mention");
  assert.equal(await chip.innerText(), "“The first reply about keys. Use bold keys Keep Ctrl+K free”");
  await page.keyboard.type("Is **this** right?");
  await shot("quote-draft");
  await chat.getByRole("button", { name: "Scroll to bottom" }).click();
  await chip.click();
  await inView();
  await shot("quote-source");

  // The agent reads the quote itself. The sent chip still finds its source after a reload.
  await box.press("Enter");
  await chat.getByText(`Done with turn 2.`, { exact: true }).waitFor();
  assert.ok(
    prompts[1].endsWith(
      "> The first reply about keys.\n>\n> Use bold keys\n> Keep Ctrl+K free\n\nIs **this** right?",
    ),
    prompts[1].slice(-300),
  );
  await page.reload();
  const sent = last.getByRole("button", { name: "“The first reply about keys." });
  await sent.waitFor();
  assert.equal(await source.count(), 0);
  await shot("quote-sent");
  await sent.click();
  await inView();

  // In another thread there is nothing to go to.
  await open("Improve project search");
  await box.fill("[“The first reply”](wcb:quote/1/The%20first%20reply) ");
  await chip.click();
  await chat.getByText("The quoted reply is not in this thread.").waitFor();
  assert.deepEqual(errors, []);
  console.log("Own messages read as Markdown, and quotes lead to their source.");
} catch (error) {
  if (errors.length) console.error("Page errors:", errors);
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failed.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
