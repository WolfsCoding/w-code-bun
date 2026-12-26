// Run after build:web. Markdown in the message box: how it looks, when markers show, lists, code
// blocks, wrapping, undo, IME input and the setting. No provider is contacted.
// Screenshots go to the folder given, or artifacts/markdown.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { fixture } from "@w-code/testing/fixture";
import { draftOf } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/markdown");
await mkdir(shots, { recursive: true });
const project = await fixture();
const runs: RunInput[] = [];
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "text", value: "Done with turn " + runs.length + "." });
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  const box = page.getByLabel("Message agent");
  const chat = page.locator(".agent-chat");
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const is = async (text: string) => assert.equal(await draftOf(box), text);
  /** What is on screen, line by line. */
  const seen = () => box.locator(".cm-line").evaluateAll((lines) => lines.map((l) => l.textContent));
  await page.goto(host.url);
  await box.waitFor();
  await box.focus();

  // Markers hide once the cursor leaves the text they style, and the draft keeps them.
  await page.keyboard.type("Make it **really** fast, use `search()` not _this_ in src/*.ts or lib/*");
  await is("Make it **really** fast, use `search()` not _this_ in src/*.ts or lib/*");
  assert.deepEqual(await seen(), ["Make it really fast, use search() not this in src/*.ts or lib/*"]);
  assert.equal(await box.locator(".chat-md-bold").innerText(), "really");
  assert.equal(await box.locator(".chat-md-italic").count(), 1);
  await page.keyboard.press("Home");
  for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowRight");
  assert.match((await seen())[0]!, /\*\*really\*\*/);
  await page.keyboard.press("End");
  assert.doesNotMatch((await seen())[0]!, /\*\*/);

  // Lists and tasks go on with Shift+Enter and end with an empty item.
  await box.fill("");
  await page.keyboard.type("# Plan");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("- trim the query");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.type("also tags");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.type("[ ] test it");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("1. first");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("second");
  const plan = "# Plan\n- trim the query\n  - also tags\n- [ ] test it\n1. first\n2. second";
  await is(plan);
  await box.locator(".chat-md-open").click();
  await is(plan.replace("[ ]", "[x]"));
  await page.keyboard.press("Control+z");
  await is(plan);
  await shot("list");

  // Enter makes lines in a code block, and sends again once the block is left.
  await box.fill("");
  await page.keyboard.type("Why does this fail?");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("```ts");
  await page.keyboard.press("Enter");
  await page.keyboard.type("if (query) {");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.type("run(**query);");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.type("}");
  await page.keyboard.press("Enter");
  await page.keyboard.type("```");
  await page.keyboard.press("Enter");
  await page.keyboard.type("> It worked before");
  const code = "Why does this fail?\n```ts\nif (query) {\n  run(**query);\n}\n```\n> It worked before";
  await is(code);
  assert.equal(await box.locator(".chat-md-block").count(), 5);
  assert.equal(await box.locator(".chat-md-bold").count(), 0);
  await shot("code");
  assert.equal(runs.length, 0);
  await page.keyboard.press("Enter");
  await chat.getByText("Done with turn 1.", { exact: true }).waitFor();
  assert(runs[0].prompt.endsWith(code), runs[0].prompt);

  // A pasted block does not hold Enter back.
  const pasted = "Explain\n```\nconst a = 1;\n```";
  await page.evaluate((text) => navigator.clipboard.writeText(text), pasted);
  await page.keyboard.press("Control+v");
  await page.waitForFunction(() => document.querySelectorAll(".chat-md-block").length === 3);
  await page.keyboard.press("Enter");
  await chat.getByText("Done with turn 2.", { exact: true }).waitFor();

  // A marker typed over a selection goes around it, as one undo step.
  await page.keyboard.type("very fast");
  await page.keyboard.press("Control+a");
  await page.keyboard.type("**");
  await is("**very fast**");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await is("very fast");

  // IME input inside styled text.
  await box.fill("**now** ");
  const client = await context.newCDPSession(page);
  await client.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
  await client.send("Input.imeSetComposition", { text: "にほ", selectionStart: 2, selectionEnd: 2 });
  await client.send("Input.insertText", { text: "日本" });
  await is("**now** 日本");
  // Home stops in front of the first letter in view.
  await page.keyboard.press("Home");
  for (let i = 0; i < 2; i++) await page.keyboard.press("ArrowRight");
  await client.send("Input.imeSetComposition", { text: "か", selectionStart: 1, selectionEnd: 1 });
  await client.send("Input.insertText", { text: "画" });
  await is("**no画w** 日本");

  // Without the setting it is plain text, and Tab and Enter do what they do in any text field.
  const changed = page.waitForResponse((response) => response.url().endsWith("/api/setPreferences"));
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Chat", exact: true }).click();
  await page.getByRole("switch", { name: "Rich text composer" }).click();
  await changed.catch(() => {});
  await shot("setting");
  await page.keyboard.press("Escape");
  await box.fill("- **one**");
  assert.deepEqual(await seen(), ["- **one**"]);
  await page.keyboard.press("Shift+Enter");
  await is("- **one**\n");
  assert.deepEqual(errors, []);
  console.log("Markdown checks passed.");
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
  await rm(project.profile, { recursive: true, force: true });
}
