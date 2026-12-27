// Run after build:web. Recalling sent prompts with the arrow keys and putting drafts into the
// stash. No provider is contacted. Screenshots go to the folder given, or artifacts/stash.
import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { fixture } from "@w-code/testing/fixture";
import { draftOf, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/stash");
await mkdir(shots, { recursive: true });
const project = await fixture();
const runs: RunInput[] = [];
const options: Parameters<typeof startHost>[0] = {
  database: project.database,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "text", value: "Done with turn " + runs.length + "." });
  },
};
let host = startHost(options);
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1450, height: 900 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const providers = { codex: true, claude: true };
    await route.fulfill({ response, json: { ...(await response.json()), providers } });
  });
  const box = page.getByLabel("Message agent");
  const chat = page.locator(".agent-chat");
  const chip = (name: string) => tip(chat, "Remove attachment · " + name);
  const tab = chat.getByRole("button", { name: /^Stashed prompts: / });
  const list = chat.getByRole("list", { name: "Stashed prompts" });
  const rows = () => list.getByRole("listitem").locator(".fill").allInnerTexts();
  const threads = page.locator(".threadbar");
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const is = async (text: string) => assert.equal(await draftOf(box), text);
  await page.goto(host.url);
  await box.waitFor();
  await box.focus();

  // The arrows walk through what was sent and leave a draft alone.
  const [first, second] = [
    "Can you make search ignore case and extra spaces? Include tags in the results too.",
    "What happens when the query is empty?",
  ];
  await box.press("ArrowUp");
  await is(second);
  await box.press("ArrowUp");
  // The older prompt wraps, so the cursor first goes up through its lines.
  while ((await draftOf(box)) !== first) await box.press("ArrowUp");
  await shot("recalled");
  await box.press("ArrowDown");
  await is(second);
  await box.press("ArrowDown");
  await is("");
  await box.press("ArrowDown");
  await is("");
  await box.press("ArrowUp");
  await box.press("!");
  await is(second + "!");
  await box.press("ArrowUp");
  await box.press("ArrowUp");
  await is(second + "!");
  await box.press("Control+z");
  await is(second);
  await box.press("Control+z");
  await is("");
  await box.fill("one\ntwo");
  await box.press("ArrowUp");
  await box.press("ArrowUp");
  await is("one\ntwo");

  // Ctrl+S puts a draft with its files aside, and in the empty box takes the only one back.
  const pdf = join(project.profile, "report.pdf");
  await writeFile(pdf, Buffer.from("%PDF-1.7\n\0report"));
  await chat.getByRole("button", { name: "Attach files, folders or secrets" }).click();
  await chat.getByLabel("Choose files").setInputFiles(pdf);
  await chip("report.pdf").waitFor();
  await box.fill("Read the report");
  await box.press("Control+s");
  await is("");
  assert.equal(await chip("report.pdf").count(), 0);
  await tab.getByText("1", { exact: true }).waitFor();
  await shot("stashed");
  await box.press("Control+s");
  await is("Read the report");
  await chip("report.pdf").waitFor();
  assert.equal(await tab.count(), 0);
  await box.press("Control+s");

  // With several of them it opens the list. The list works from the message box.
  for (const text of ["Second idea", "Third idea\nwith more lines"]) {
    await box.fill(text);
    await box.press("Control+s");
    await is("");
  }
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") && !!response.request().postData()?.includes("Third idea"),
  );
  await saved.catch(() => {});
  await host.close();
  host = startHost(options);
  await page.goto(host.url);
  await tab.getByText("3", { exact: true }).waitFor();
  await threads.getByRole("button", { name: "Refine dark mode", exact: true }).click();
  await box.press("Control+s");
  assert.deepEqual(await rows(), ["Third idea with more lines", "Second idea", "Read the report"]);
  await shot("stash");
  await box.press("Escape");
  await list.waitFor({ state: "detached" });
  await tab.click();
  await box.press("ArrowDown");
  await box.press("Control+Backspace");
  assert.deepEqual(await rows(), ["Third idea with more lines", "Read the report"]);
  await box.press("Enter");
  await list.waitFor({ state: "detached" });
  await is("Read the report");
  await chip("report.pdf").waitFor();

  // Taking one back joins a draft. The files arrive in the thread they were taken to.
  await tab.click();
  await list.getByRole("button", { name: "Restore stashed prompt: Third idea with more lines" }).click();
  await is("Read the report\n\nThird idea\nwith more lines");
  assert.equal(await tab.count(), 0);
  await box.press("Enter");
  await chat.getByText("Done with turn 1.", { exact: true }).waitFor();
  const copy = /Attached file "report.pdf" is saved at: (.+)\]/.exec(runs[0].prompt)![1];
  assert((await readFile(copy)).equals(await readFile(pdf)));
  await threads.getByRole("button", { name: "Improve project search", exact: true }).click();
  await is("");

  // Typing closes the list, and an empty stash says what it is for.
  await box.press("Control+s");
  await list.getByText("Nothing stashed yet.").waitFor();
  assert.deepEqual(await list.locator("kbd").allInnerTexts(), ["Ctrl", "S"]);
  await box.press("a");
  await list.waitFor({ state: "detached" });
  await is("a");

  // In the code editor Ctrl+S still saves the file and leaves the draft where it is.
  await page.locator(".we-input").first().focus();
  await page.keyboard.type("// edited ");
  const write = page.waitForResponse((response) => response.url().endsWith("/api/save"));
  await page.keyboard.press("Control+s");
  await write;
  await is("a");
  assert.equal(await tab.count(), 0);
  assert.deepEqual(errors, []);
  console.log("Stash and recall checks passed.");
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
