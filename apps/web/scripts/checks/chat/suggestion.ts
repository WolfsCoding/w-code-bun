// Run after build:web. The suggested next prompt: when it is asked for, what is sent, how it is
// used or dismissed, and the setting. The model is answered here and no provider is contacted.
// Screenshots go to the folder given, or artifacts/suggestion.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { TextRequest } from "@w-code/agents/textGeneration";
import { fixture } from "@w-code/testing/fixture";
import { draftOf } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/suggestion");
await mkdir(shots, { recursive: true });
const project = await fixture();
const calls: TextRequest[] = [];
let turns = 0;
let answer = "Now add a test for tags with spaces";
let release = () => {};
const { promise: waiting, resolve: waits } = Promise.withResolvers<void>();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async ({ prompt }, emit) => {
    if (prompt.endsWith("Wait for me"))
      await new Promise<void>((done) => {
        release = done;
        waits();
      });
    if (prompt.endsWith("Fail please")) throw Error("The model is overloaded");
    emit({ type: "text", value: `Done with turn ${++turns}.` });
  },
  async generate<Key extends string>(request: TextRequest<Key>) {
    calls.push(request);
    if (answer === "error") throw Error("Not signed in");
    request.spent?.({ input: 900, output: 12 });
    return Object.fromEntries(request.keys.map((key) => [key, answer])) as Record<Key, string>;
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 } });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  const box = page.getByLabel("Message agent");
  const chat = page.locator(".agent-chat");
  const hint = chat.locator(".cm-placeholder");
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const is = async (text: string) => assert.equal(await draftOf(box), text);
  const asked = () => page.waitForResponse((response) => response.url().endsWith("/api/suggestPrompt"));
  const send = async (text: string) => {
    await box.fill(text);
    await box.press("Enter");
  };
  await page.goto(host.url);
  await box.waitFor();
  assert.match(await hint.innerText(), /^Ask anything/);

  await send("Trim the query");
  await hint.getByText(answer).waitFor();
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /user: Trim the query\n\nassistant: Done with turn 1\.$/);
  assert.match((await box.getAttribute("aria-placeholder"))!, /Press Tab to use it/);
  await is("");
  await shot("suggested");

  // Tab puts it in, undo takes it out again, and Escape drops it for good.
  await box.press("Tab");
  await is(answer);
  await box.press("Control+z");
  await is("");
  await box.press("ArrowRight");
  await is(answer);
  await box.press("Control+z");
  await box.press("Escape");
  await hint.getByText("Ask anything").waitFor();
  assert(await box.evaluate((node) => node === document.activeElement));

  // Typing hides it, and what is typed is what is sent.
  let done = asked();
  await send("Next");
  await done;
  await hint.getByText(answer).waitFor();
  await box.press("N");
  await is("N");
  assert.equal(await hint.count(), 0);
  await box.press("Tab");
  await is("N");
  await box.fill("");

  // Nothing is asked for while the user already writes, after a failure, or with a queue.
  const before = calls.length;
  await send("Wait for me");
  await chat.getByRole("button", { name: "Stop agent" }).waitFor();
  await box.fill("Meanwhile");
  await waiting;
  release();
  await chat.getByText("Done with turn 3.", { exact: true }).waitFor();
  await page.locator(".submit[aria-label='Stop agent']").waitFor({ state: "detached" });
  await send("Fail please");
  await chat.getByText("The model is overloaded").waitFor();
  assert.equal(calls.length, before);

  // No answer, or a failed call, leaves the usual placeholder and says nothing.
  for (const nothing of [" - ", "error"]) {
    answer = nothing;
    done = asked();
    await send("Again");
    await done;
    await hint.getByText("Ask anything").waitFor();
    assert.equal(await chat.getByRole("alert").count(), 0);
  }

  // Turned off, no call is made.
  answer = "Now add a test";
  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Threads", exact: true }).last().click();
  const toggle = page.getByRole("switch", { name: "Suggest next prompt" });
  assert(await toggle.isChecked());
  await toggle.click();
  await toggle.scrollIntoViewIfNeeded();
  await shot("setting");
  await page.keyboard.press("Escape");
  const count = calls.length;
  await send("Last one");
  await chat.getByText("Done with turn 6.", { exact: true }).waitFor();
  await page.locator(".submit[aria-label='Stop agent']").waitFor({ state: "detached" });
  // A request would have left with the end of the turn, before this one.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
  assert.equal(calls.length, count);
  assert.deepEqual(errors, []);
  console.log("Suggestion checks passed.");
} catch (error) {
  if (errors.length) console.error("Page errors:", errors);
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failed.png") });
  throw error;
} finally {
  release();
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
