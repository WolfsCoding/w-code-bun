// Run after build:web. Attaching files: what goes into the message, what the host copies, what the
// agent gets, large pastes and restarts. No provider is contacted.
// Screenshots go to the folder given, or artifacts/attachments.
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { fixture } from "@w-code/testing/fixture";
import { draftOf, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/attachments");
await mkdir(shots, { recursive: true });
const project = await fixture();
const copies = join(dirname(project.database), "attachments");
const runs: RunInput[] = [];
const steers: { prompt: string; images?: string[] }[] = [];
let release = () => {};
const { promise: waiting, resolve: waits } = Promise.withResolvers<void>();
const options: Parameters<typeof startHost>[0] = {
  database: project.database,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    runs.push(input);
    if (input.prompt.includes("Wait for me")) {
      input.steering?.((prompt, images) => {
        steers.push({ prompt, images });
        return true;
      });
      const released = new Promise<void>((done) => (release = done));
      waits();
      await released;
      input.steering?.();
    }
    emit({ type: "text", value: "Done with turn " + runs.length + "." });
  },
};
let host = startHost(options);
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 900 },
    permissions: ["clipboard-read", "clipboard-write"],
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
  const chip = (name: string) => tip(chat, "Remove attachment · " + name);
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const attach = async (...files: string[]) => {
    await chat.getByRole("button", { name: "Attach files, folders or secrets" }).click();
    await chat.getByLabel("Choose files").setInputFiles(files);
    await chat.getByText("Attaching…").waitFor({ state: "detached" });
  };
  const persisted = () =>
    page.waitForResponse(
      (response) => response.url().endsWith("/api/persist") && response.status() === 200,
    );
  await page.goto(host.url);
  await box.waitFor();

  // Files as they come from the user's disk.
  const source = join(project.profile, "to attach");
  await mkdir(source, { recursive: true });
  const write = async (name: string, data: string | Uint8Array) => {
    const path = join(source, name);
    await writeFile(path, data);
    return path;
  };
  const picture = async (name: string, width: number, height: number) =>
    write(
      name,
      Buffer.from(
        await page.evaluate(
          async ([width, height]) => {
            const canvas = new OffscreenCanvas(width, height);
            const context = canvas.getContext("2d")!;
            for (let i = 0; i < 12; i++) {
              context.fillStyle = `hsl(${i * 30} 60% 50%)`;
              context.fillRect((i * width) / 12, 0, width / 12, height);
            }
            const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
            let text = "";
            for (const byte of bytes) text += String.fromCharCode(byte);
            return btoa(text);
          },
          [width, height] as const,
        ),
        "base64",
      ),
    );
  const pictures = await Promise.all(
    [1, 2, 3, 4, 5, 6].map((i) => picture(`screen ${i}.png`, 2600, 900)),
  );
  const notes = await write("notes.md", "Search must ignore case.");
  const pdf = await write("report.pdf", Buffer.concat([Buffer.from("%PDF-1.7\n\0"), Buffer.alloc(5e6)]));
  const video = await write("clip.mp4", Buffer.alloc(40 * 1024 * 1024, 7));
  const log = await write("long.log", "Request finished\n".repeat(4000));
  const empty = await write("empty.txt", "");
  const fake = await write("not really.png", Buffer.from("\0not a picture"));

  // More than four images, a file over 2 MB and any type, in one go.
  let saved = persisted();
  await box.fill("Look at these");
  await attach(...pictures, notes, pdf, video, log, empty, fake);
  for (const name of ["screen 6.png", "notes.md", "report.pdf", "clip.mp4", "long.log", "empty.txt"])
    await chip(name).waitFor();
  assert.equal(await chat.locator('.chat-files img[src^="data:"]').count(), 6);
  await chat
    .getByText("Codex gets the paths of report.pdf, clip.mp4 and 2 more and opens them with its tools.")
    .waitFor();
  await shot("draft");
  await saved;
  await page.waitForTimeout(400);

  // A restart keeps them, and the saved state holds small previews, not the files.
  await host.close();
  const db = new Database(project.database, { readonly: true });
  const rows = db.query<{ data: string }, []>("SELECT data FROM projects").all();
  db.close();
  const size = rows.reduce((sum, { data }) => sum + data.length, 0);
  assert(size < 400000, `The saved state takes ${size} characters`);
  host = startHost(options);
  await page.goto(host.url);
  await chip("clip.mp4").waitFor();
  assert.equal(await draftOf(box), "Look at these");
  await box.focus();
  await box.press("Enter");
  await chat.getByText("Done with turn 1.", { exact: true }).waitFor();
  const [first] = runs;
  assert.equal(first.images?.length, 6);
  for (const image of first.images!) {
    assert(image.startsWith(copies), image);
    const [width] = [(await readFile(image)).readUInt32BE(16)];
    assert.equal(width, 2000, "Large images are scaled down");
  }
  assert.match(first.prompt, /Attached file "notes.md":\nSearch must ignore case\./);
  assert.match(first.prompt, /Attached file "empty.txt":/);
  const paths = new Map(
    Array.from(
      first.prompt.matchAll(/^\[Attached (?:file|image) "(.+)" is saved at: (.+)\]$/gm),
      ([, name, path]) => [name, path],
    ),
  );
  assert.equal(paths.size, 10);
  for (const [name, original] of [
    ["report.pdf", pdf],
    ["clip.mp4", video],
    ["long.log", log],
    ["not really.png", fake],
  ])
    assert((await readFile(paths.get(name)!)).equals(await readFile(original)), name);
  await chip("clip.mp4").waitFor({ state: "detached" });
  await shot("sent");

  // Too many files change nothing about the draft.
  await box.fill("Too many");
  const many = await Promise.all(Array.from({ length: 101 }, (_, i) => write(`many ${i}.txt`, "x")));
  await attach(...many);
  await chat.getByText("Attach up to 100 files to one message.").waitFor();
  assert.equal(await chat.locator(".chat-file").count(), 0);
  await attach(...many.slice(0, 100));
  await chip("many 99.txt").waitFor();
  assert.equal(await chat.locator(".chat-file").count(), 100);
  await shot("hundred");
  await box.press("Enter");
  await chat.getByText("Done with turn 2.", { exact: true }).waitFor();

  // A long text becomes a file. Ctrl+Shift+V pastes it into the message anyway.
  const long = "A line of a long log.\n".repeat(2000);
  await box.fill("From the log: ");
  await page.evaluate((text) => navigator.clipboard.writeText(text), long);
  await box.press("Control+v");
  await chip("pasted-text.txt").waitFor();
  await box.press("Control+v");
  await chip("pasted-text-2.txt").waitFor();
  assert.equal(await draftOf(box), "From the log: ");
  await box.press("Control+Shift+v");
  await page.waitForFunction(
    (length) => (document.querySelector(".composer .cm-content") as any).value.length > length,
    long.length,
  );
  assert.equal((await draftOf(box)).trimEnd(), ("From the log: " + long).trimEnd());
  await box.press("Control+z");
  assert.equal(await draftOf(box), "From the log: ");
  await box.press("Enter");
  await chat.getByText("Done with turn 3.", { exact: true }).waitFor();
  const pasted = /"pasted-text.txt" is saved at: (.+)\]/.exec(runs[2].prompt)![1];
  assert.equal(await readFile(pasted, "utf8"), long);

  // An upload goes to the thread it was started in, also while another one is open.
  let hold = () => {};
  const held = new Promise<void>((done) => (hold = done));
  await page.route("**/api/attach?*", async (route) => {
    await held;
    await route.continue();
  });
  const threads = page.locator(".threadbar");
  await box.fill("With a video");
  await chat.getByRole("button", { name: "Attach files, folders or secrets" }).click();
  await chat.getByLabel("Choose files").setInputFiles(video);
  await chat.getByText("Attaching… 0%").waitFor();
  await threads.getByRole("button", { name: "Build the activity feed", exact: true }).click();
  await chat.getByText("Attaching…").waitFor({ state: "detached" });
  hold();
  await threads.getByRole("button", { name: "Improve project search", exact: true }).click();
  await chip("clip.mp4").waitFor();
  assert.equal(await draftOf(box), "With a video");
  await page.unroute("**/api/attach?*");
  await chip("clip.mp4").click();

  // A failed copy says so and keeps the rest.
  await page.route("**/api/attach?*", (route) =>
    route.request().url().includes("report.pdf")
      ? route.fulfill({ status: 400, body: "There is not enough space on the disk." })
      : route.continue(),
  );
  await attach(pdf, notes);
  await chat.getByText("report.pdf: There is not enough space on the disk.").waitFor();
  await chip("notes.md").waitFor();
  assert.equal(await draftOf(box), "With a video");
  await page.unroute("**/api/attach?*");
  await chip("notes.md").click();

  // Claude may use the folder of copies in every turn, so a steer can bring files too.
  await tip(chat, "Select agent and model").click();
  const picker = page.getByRole("dialog", { name: "Choose model" });
  await picker
    .getByRole("toolbar", { name: "Providers" })
    .getByRole("button", { name: /Claude/ })
    .click();
  await picker.getByRole("option").first().click();
  await page.keyboard.press("Escape");
  await box.fill("Wait for me");
  await box.press("Enter");
  await waiting;
  assert(runs.at(-1)!.folders?.includes(copies));
  await attach(pictures[0], pdf);
  await chat.getByText("Claude gets the path of report.pdf and opens it with its tools.").waitFor();
  await box.fill("Use this one");
  await box.press("Enter");
  await chat.getByText("Use this one", { exact: true }).waitFor();
  await chip("report.pdf").waitFor({ state: "detached" });
  await shot("steered");
  assert.equal(steers.length, 1);
  assert.equal(steers[0].images?.length, 1);
  assert.match(steers[0].prompt, /\[Attached file "report.pdf" is saved at: /);
  release();
  await chat.getByText(`Done with turn ${runs.length}.`, { exact: true }).waitFor();
  assert(existsSync(steers[0].images![0]) && (await stat(steers[0].images![0])).size > 0);
  assert.deepEqual(errors, []);
  console.log("Attachment checks passed.");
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
