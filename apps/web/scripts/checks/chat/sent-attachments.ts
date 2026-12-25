// Run after build:web. Opening attachments: from the draft, from a sent message and after a
// restart, saving them, and what a missing copy says. No provider is contacted.
// Screenshots go to the folder given, or artifacts/sent-attachments.
import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/sent-attachments");
await mkdir(shots, { recursive: true });
const project = await fixture();
const options: Parameters<typeof startHost>[0] = {
  database: project.database,
  assets: repoPath("dist"),
  run: async (_, emit) => emit({ type: "text", value: "Done." }),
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
  const draft = chat.locator(".chat-files");
  const viewer = page.locator(".chat-viewer");
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const theme = (name: string) =>
    page.evaluate(
      (name) => (document.querySelector<HTMLElement>(".workbench")!.dataset.theme = name),
      name,
    );
  const attach = async (...files: string[]) => {
    await chat.getByRole("button", { name: "Attach files, folders or secrets" }).click();
    await chat.getByLabel("Choose files").setInputFiles(files);
    await chat.getByText("Attaching…").waitFor({ state: "detached" });
  };
  const naturalWidth = (width: number) =>
    page.waitForFunction(
      (width) => document.querySelector<HTMLImageElement>(".chat-viewer img")?.naturalWidth === width,
      width,
    );
  await page.goto(host.url);
  await box.waitFor();

  const source = join(project.profile, "to attach");
  await mkdir(source, { recursive: true });
  const write = async (name: string, data: string | Uint8Array) => {
    const path = join(source, name);
    await writeFile(path, data);
    return path;
  };
  const [wide, tall, clip] = await page.evaluate(async () => {
    const encode = async (blob: Blob) => {
      let text = "";
      for (const byte of new Uint8Array(await blob.arrayBuffer())) text += String.fromCharCode(byte);
      return btoa(text);
    };
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d")!;
    const paint = (width: number, height: number, hue: number) => {
      canvas.width = width;
      canvas.height = height;
      for (let i = 0; i < 8; i++) {
        context.fillStyle = `hsl(${hue + i * 14} 55% ${30 + i * 5}%)`;
        context.fillRect((i * width) / 8, 0, width / 8 + 1, height);
      }
    };
    const picture = async (...size: [number, number, number]) => {
      paint(...size);
      return encode(await new Promise<Blob>((done) => canvas.toBlob((blob) => done(blob!))));
    };
    const pictures = [await picture(1600, 900, 200), await picture(500, 1100, 20)];
    paint(320, 180, 100);
    const recorder = new MediaRecorder(canvas.captureStream(0), { mimeType: "video/webm" });
    const parts: Blob[] = [];
    recorder.ondataavailable = ({ data }) => parts.push(data);
    const stopped = new Promise((done) => (recorder.onstop = done));
    const [track] = recorder.stream.getVideoTracks() as CanvasCaptureMediaStreamTrack[];
    recorder.start();
    for (let i = 0; i < 12; i++) {
      context.fillRect(i * 20, 60, 20, 40);
      track.requestFrame();
      await new Promise(requestAnimationFrame);
    }
    recorder.stop();
    await stopped;
    return [...pictures, await encode(new Blob(parts))];
  });
  const image = await write("board.png", Buffer.from(wide, "base64"));
  const other = await write("phone.png", Buffer.from(tall, "base64"));
  const video = await write("demo.webm", Buffer.from(clip, "base64"));
  const notes = await write("notes.md", "# Search\n\nIt must ignore **case**.");
  const code = await write("rank.ts", "export const rank = (hits: number) => hits * 2;\n");
  const data = await write("data.bin", Buffer.from("\0\u0001binary"));
  const log = await write("server.log", "Request finished\n".repeat(3000));

  // A click opens a file of the draft and leaves it there.
  await attach(image, other, video, notes, code, data, log);
  await box.fill("Here is everything");
  assert.equal(await draft.locator(".picture").count(), 3);
  await draft.getByRole("button", { name: "board.png", exact: true }).click();
  await naturalWidth(1600);
  await viewer.getByText("1 / 7").waitFor();
  await shot("draft-picture");
  await page.keyboard.press("ArrowRight");
  await naturalWidth(500);
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction(
    () => (document.querySelector<HTMLVideoElement>(".chat-viewer video")?.readyState ?? 0) >= 2,
  );
  await shot("draft-video");
  await viewer.getByLabel("Next attachment").click();
  await viewer.getByRole("heading", { name: "Search" }).waitFor();
  await shot("draft-markdown");
  await viewer.getByLabel("Next attachment").click();
  await viewer.getByText("export const rank").waitFor();
  await shot("draft-code");
  await viewer.getByLabel("Next attachment").click();
  await viewer.getByText("There is no preview for this file.").waitFor();
  await viewer.getByLabel("Next attachment").click();
  await viewer.getByText("Request finished").first().waitFor();
  await viewer.getByLabel("Next attachment").click();
  await naturalWidth(1600);
  await page.keyboard.press("Escape");
  await viewer.waitFor({ state: "detached" });
  await tip(chat, "Remove attachment · data.bin").waitFor();
  await shot("draft");

  // The sent message shows them, and the last files behind a click.
  await box.press("Enter");
  await chat.getByText("Done.", { exact: true }).waitFor();
  const sent = chat.locator(".chat-sent");
  await sent.locator("img.whole:not([hidden])").nth(1).waitFor();
  assert.equal(await sent.locator(".chat-sent-pictures button").count(), 3);
  assert.equal(await sent.locator(".chat-sent-file").count(), 4);
  await shot("sent");

  // It saves the file itself.
  const download = async (name: string, original: string) => {
    await sent.getByRole("button", { name: "Open " + name }).click();
    const [saved] = await Promise.all([
      page.waitForEvent("download"),
      viewer.getByLabel("Download").click(),
    ]);
    assert.equal(saved.suggestedFilename(), name);
    assert((await readFile((await saved.path())!)).equals(await readFile(original)), name);
    await viewer.getByLabel("Close").click();
  };
  await download("data.bin", data);
  await download("demo.webm", video);
  await download("rank.ts", code);

  // A lone picture keeps its shape.
  await attach(other);
  await box.fill("And this one");
  await box.press("Enter");
  await chat.getByText("Done.", { exact: true }).nth(1).waitFor();
  const alone = sent.last().getByRole("button", { name: "Open phone.png" });
  await sent.last().locator("img.whole:not([hidden])").waitFor();
  const { width, height } = (await alone.boundingBox())!;
  assert.ok(Math.abs(width / height - 500 / 1100) < 0.02, `It is ${width} × ${height}`);
  await shot("alone");
  await theme("light");
  await shot("alone-light");
  await alone.click();
  await naturalWidth(500);
  await shot("viewer-light");
  await viewer.getByLabel("Close").click();
  await page.setViewportSize({ width: 540, height: 760 });
  await page.keyboard.press("Control+b");
  await sent.first().scrollIntoViewIfNeeded();
  await shot("narrow-light");
  await theme("midnight");
  await shot("narrow");
  await page.keyboard.press("Control+b");
  await page.setViewportSize({ width: 1450, height: 900 });

  // They are still there after a restart. A copy that was deleted says so.
  await host.close();
  await rm(join(dirname(project.database), "attachments"), { recursive: true });
  host = startHost(options);
  await page.goto(host.url);
  await sent.first().getByRole("button", { name: "Open rank.ts" }).click();
  await viewer.getByText("export const rank").waitFor();
  await viewer.getByLabel("Close").click();
  await sent.first().getByRole("button", { name: "Open data.bin" }).click();
  await viewer.getByText("This file is gone. Its copy was deleted.").waitFor();
  await shot("gone");
  await viewer.getByLabel("Close").click();
  assert.deepEqual(errors, []);
  console.log("Sent attachment checks passed.");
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
