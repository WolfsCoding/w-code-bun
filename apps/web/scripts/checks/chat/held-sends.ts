// Run after build:web. Files without text, sending while files are still being attached, also from
// another thread, taking that back, and dropping a folder. No provider is contacted.
// Screenshots go to the folder given, or artifacts/held-sends.
import assert from "node:assert/strict";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { draftOf, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/held-sends");
await mkdir(shots, { recursive: true });
const project = await fixture();
const prompts: string[] = [];
let release = () => {};
const fromAfar = Promise.withResolvers<void>();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async ({ prompt }, emit) => {
    prompts.push(prompt);
    if (prompt.includes("From afar")) fromAfar.resolve();
    const turn = prompts.length;
    if (prompt.endsWith("Hold on")) await new Promise<void>((done) => (release = done));
    emit({ type: "text", value: `Done with turn ${turn}.` });
  },
});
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
  // Every copy waits until `arrive` is called.
  let arrive = () => {};
  let arrived = Promise.resolve();
  await page.route("**/api/attach?*", async (route) => {
    await arrived;
    await route.continue();
  });
  const slowly = () => (arrived = new Promise<void>((done) => (arrive = done)));
  const box = page.getByLabel("Message agent");
  const chat = page.locator(".agent-chat");
  const held = chat.locator(".chat-notice", { hasText: "Sending once" });
  const send = chat.locator(".submit").first();
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const choose = async (...names: string[]) => {
    await chat.getByRole("button", { name: "Attach files, folders or secrets" }).click();
    await chat.getByLabel("Choose files").setInputFiles(
      names.map((name) => ({
        name,
        mimeType: "application/octet-stream",
        buffer: Buffer.from("\0" + name),
      })),
    );
  };
  const done = (turn: number) => chat.getByText(`Done with turn ${turn}.`, { exact: true }).waitFor();
  const open = (title: string) =>
    page.locator(".threadbar").getByRole("button", { name: title, exact: true }).click();
  await page.goto(host.url);
  await box.waitFor();

  // Files alone are a message.
  assert(await send.isDisabled());
  await choose("data.bin");
  await tip(chat, "Remove attachment · data.bin").waitFor();
  await send.click();
  await done(1);
  assert.match(prompts[0], /attached one or more files without additional text/);
  assert.match(prompts[0], /"data.bin" is saved at: /);
  const sent = chat.locator(".chat-user").last();
  await sent.getByRole("button", { name: "Open data.bin" }).waitFor();
  assert.equal(await sent.locator(".chat-bubble").isVisible(), false);
  await shot("files-only");

  // In the queue they go by their names.
  await box.fill("Hold on");
  await box.press("Enter");
  await tip(chat, "Stop agent").waitFor();
  await choose("one.bin", "two.bin");
  await tip(chat, "Remove attachment · two.bin").waitFor();
  await box.press("Control+Enter");
  await chat.locator(".chat-queue").getByText("one.bin, two.bin").waitFor();
  release();
  await done(3);
  assert.match(prompts[2], /"two.bin" is saved at: /);

  // A message sent early goes out with its files.
  slowly();
  await box.fill("Look at both");
  await choose("a.bin", "b.bin");
  await chat.getByText("Attaching…").waitFor();
  await box.press("Enter");
  await held.getByText("Sending once 2 files are ready").waitFor();
  assert.equal(await draftOf(box), "Look at both");
  await shot("held");
  arrive();
  await done(4);
  assert.match(prompts[3], /Look at both[\s\S]*"a.bin"[\s\S]*"b.bin"/);
  assert.equal(await draftOf(box), "");

  // Files pasted in the meantime join the others, and the message waits for them too.
  slowly();
  await box.fill("Look at all");
  await choose("first.bin");
  await chat.getByText("Attaching…").waitFor();
  await box.evaluate((node) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["\0second"], "second.bin"));
    node.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  });
  await box.press("Enter");
  await held.getByText("Sending once 2 files are ready").waitFor();
  arrive();
  await done(5);
  assert.match(prompts[4], /Look at all[\s\S]*"first.bin"[\s\S]*"second.bin"/);

  // Escape, Cancel and typing take it back.
  for (const back of [
    () => box.press("Escape"),
    () => held.getByRole("button", { name: "Cancel" }).click(),
    () => box.press("!"),
  ]) {
    slowly();
    await box.fill("Not yet");
    await choose("c.bin");
    await chat.getByText("Attaching…").waitFor();
    await box.press("Enter");
    await held.waitFor();
    await back();
    await held.waitFor({ state: "detached" });
    arrive();
    await tip(chat, "Remove attachment · c.bin").click();
  }
  assert.equal(await draftOf(box), "Not yet!");
  assert.equal(prompts.length, 5);

  // It goes out although another thread is open by then.
  slowly();
  await box.fill("From afar");
  await choose("d.bin");
  await box.press("Enter");
  await held.waitFor();
  await open("Build the activity feed");
  await held.waitFor({ state: "detached" });
  arrive();
  await fromAfar.promise;
  assert.match(prompts[5], /From afar[\s\S]*"d.bin"/);
  await open("Improve project search");
  await done(6);
  assert.equal(await draftOf(box), "");

  // A copy that fails sends nothing.
  await box.fill("With a broken file");
  slowly();
  await page.unroute("**/api/attach?*");
  await page.route("**/api/attach?*", async (route) => {
    await arrived;
    await route.fulfill({ status: 400, body: "There is not enough space on the disk." });
  });
  await choose("e.bin");
  await box.press("Enter");
  await held.waitFor();
  arrive();
  await chat.getByText("e.bin: There is not enough space on the disk.").waitFor();
  await held.waitFor({ state: "detached" });
  assert.equal(await draftOf(box), "With a broken file");
  assert.equal(prompts.length, 6);

  // A dropped folder asks where it is. A file dropped with it is attached.
  const folder = join(await realpath(project.profile), "assets");
  await mkdir(folder);
  const notes = join(project.profile, "notes.md");
  await writeFile(notes, "Dropped");
  const { x, y, width, height } = (await box.boundingBox())!;
  const session = await context.newCDPSession(page);
  for (const type of ["dragEnter", "dragOver", "drop"] as const)
    await session.send("Input.dispatchDragEvent", {
      type,
      x: x + width / 2,
      y: y + height / 2,
      data: { items: [], files: [folder, notes], dragOperationsMask: 1 },
    });
  const dialog = page.getByRole("dialog", { name: "Where is “assets”?" });
  await dialog.waitFor();
  await shot("dropped-folder");
  await dialog.getByRole("combobox").or(dialog.getByRole("textbox")).first().fill(folder);
  await page.keyboard.press("Enter");
  await tip(chat, "Remove attachment · " + folder).waitFor();
  await tip(chat, "Remove attachment · notes.md").waitFor();
  assert.deepEqual(errors, []);
  console.log("Held sends, files without text and dropped folders verified.");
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
