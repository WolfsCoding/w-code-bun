// Run after build:web. Files stay with a message that is edited: in the queue, after its turn ended
// meanwhile, after a restart, and with Edit from Here. No provider is contacted.
// Screenshots go to the folder given, or artifacts/edit-attachments.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { draftOf, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/edit-attachments");
await mkdir(shots, { recursive: true });
const project = await fixture();
const prompts: string[] = [];
let release = () => {};
const options: Parameters<typeof startHost>[0] = {
  database: project.database,
  assets: repoPath("dist"),
  run: async ({ prompt, signal }, emit) => {
    prompts.push(prompt);
    const turn = prompts.length;
    // Earlier messages come first in the prompt.
    if (/Hold on( again)?$/.test(prompt))
      await new Promise<void>((done) => {
        release = done;
        signal.addEventListener("abort", () => done());
      });
    emit({ type: "text", value: `Done with turn ${turn}.` });
  },
};
let host = startHost(options);
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 900 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const providers = { codex: true, claude: true };
    await route.fulfill({ response, json: { ...(await response.json()), providers } });
  });
  const box = page.getByLabel("Message agent");
  const chat = page.locator(".agent-chat");
  const queue = chat.locator(".chat-queue");
  const banner = chat.locator(".chat-notice", { hasText: "Editing a queued message" });
  const names = () => chat.locator(".chat-file").allInnerTexts();
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const file = (name: string, text: string) => ({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(text),
  });
  const attach = async (...files: ReturnType<typeof file>[]) => {
    await chat.getByRole("button", { name: "Attach files, folders or secrets" }).click();
    await chat.getByLabel("Choose files").setInputFiles(files);
    await tip(chat, "Remove attachment · " + files.at(-1)!.name).waitFor();
  };
  const done = (turn: number) => chat.getByText(`Done with turn ${turn}.`, { exact: true }).waitFor();
  await page.goto(host.url);
  await box.fill("Hold on");
  await box.press("Enter");
  await tip(chat, "Stop agent").waitFor();

  // A queued message comes back with its files, and the draft waits.
  await attach(file("rules.md", "Ignore case"));
  await box.fill("Follow the rules");
  await box.press("Control+Enter");
  await queue.getByText("1 queued").waitFor();
  await attach(file("later.md", "Later"));
  await box.fill("My next idea");
  await tip(queue, "Edit follow-up").click();
  await banner.waitFor();
  assert.equal(await draftOf(box), "Follow the rules");
  assert.deepEqual(await names(), ["rules.md"]);
  await shot("editing");
  await banner.getByRole("button", { name: "Cancel" }).click();
  await banner.waitFor({ state: "detached" });
  assert.equal(await draftOf(box), "My next idea");
  assert.deepEqual(await names(), ["later.md"]);

  // The turn ends during the edit. Saving sends the message, not the one from before.
  await tip(queue, "Edit follow-up").click();
  await box.fill("Follow the new rules");
  await attach(file("more.md", "And extra spaces"));
  release();
  await done(1);
  assert.equal(prompts.length, 1, "The queue waits for the edit");
  await box.press("Enter");
  await done(2);
  assert.match(prompts[1], /Follow the new rules/);
  assert.match(prompts[1], /Ignore case[\s\S]*And extra spaces/);
  assert(!prompts[1].includes("Follow the rules"));
  assert.equal(await draftOf(box), "My next idea");
  assert.deepEqual(await names(), ["later.md"]);
  await queue.waitFor({ state: "detached" });

  // An edit survives a restart, and so does the draft put aside.
  await tip(chat, "Remove attachment · later.md").click();
  await box.fill("Hold on again");
  await box.press("Enter");
  await tip(chat, "Stop agent").waitFor();
  await attach(file("third.md", "Third"));
  await box.fill("Then the third");
  await box.press("Control+Enter");
  await box.fill("Aside");
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      !!response.request().postData()?.includes("Then the changed third"),
  );
  await tip(queue, "Edit follow-up").click();
  await box.fill("Then the changed third");
  await saved;
  await host.close();
  host = startHost(options);
  await page.goto(host.url);
  await banner.waitFor();
  assert.equal(await draftOf(box), "Then the changed third");
  await box.press("Enter");
  await banner.waitFor({ state: "detached" });
  assert.equal(await draftOf(box), "Aside");
  await queue.getByText("Then the changed third").waitFor();
  await tip(queue, "Remove follow-up").click();

  // Edit from Here brings the files back too.
  await box.fill("");
  const second = chat.locator(".chat-user", { hasText: "Follow the new rules" });
  await second.hover();
  await second.getByLabel("Edit from Here").click();
  await page.getByText("The message returns to your draft without sending it.").waitFor();
  await page.getByRole("button", { name: "Rewind and Keep Files" }).click();
  await second.waitFor({ state: "detached" });
  assert.equal(await draftOf(box), "Follow the new rules");
  assert.deepEqual(await names(), ["rules.md", "more.md"]);
  await shot("edit-from-here");
  assert.deepEqual(errors, []);
  console.log("Edited messages keep their files.");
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
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
