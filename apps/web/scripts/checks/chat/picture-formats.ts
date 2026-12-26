// Run after build:web. HEIC, AVIF and BMP pictures reach the agent as ones it can see, under the
// page's own policy. One that will not open goes as a file. No provider is contacted.
// Give another HEIC photo as the second argument to convert that one too.
// Screenshots go to the folder given, or artifacts/picture-formats.
import assert from "node:assert/strict";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { chromium } from "playwright";
import type { RunInput } from "@w-code/agents";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/picture-formats");
const photo = process.argv[3];
await mkdir(shots, { recursive: true });
const project = await fixture();
const ran = Promise.withResolvers<RunInput>();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    ran.resolve(input);
    emit({ type: "text", value: "Done." });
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
  page.setDefaultTimeout(30000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) errors.push(message.text());
  });
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const providers = { codex: true, claude: true };
    await route.fulfill({ response, json: { ...(await response.json()), providers } });
  });
  const chat = page.locator(".agent-chat");
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  await page.goto(host.url);
  await page.getByLabel("Message agent").waitFor();

  const at = (name: string) => join(project.profile, name);
  // Four by two pixels, all of them blue.
  const bitmap = Buffer.alloc(54 + 24);
  bitmap.write("BM");
  bitmap.writeUInt32LE(bitmap.length, 2);
  bitmap.writeUInt32LE(54, 10);
  bitmap.writeUInt32LE(40, 14);
  bitmap.writeInt32LE(4, 18);
  bitmap.writeInt32LE(2, 22);
  bitmap.writeUInt16LE(1, 26);
  bitmap.writeUInt16LE(24, 28);
  for (let i = 54; i < bitmap.length; i += 3) bitmap[i] = 255;
  const avif =
    "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADybWV0YQAAAAAAAAAoaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAGxpYmF2aWYAAAAADnBpdG0AAAAAAAEAAAAeaWxvYwAAAABEAAABAAEAAAABAAABGgAAAB0AAAAoaWluZgAAAAAAAQAAABppbmZlAgAAAAABAABhdjAxQ29sb3IAAAAAamlwcnAAAABLaXBjbwAAABRpc3BlAAAAAAAAAAIAAAACAAAAEHBpeGkAAAAAAwgICAAAAAxhdjFDgQ0MAAAAABNjb2xybmNseAACAAIAAYAAAAAXaXBtYQAAAAAAAAABAAEEAQKDBAAAACVtZGF0EgAKCBgANogQEAwgMg8f8D///8WfhwB8+ErK42A=";
  await Promise.all([
    copyFile(repoPath("packages/testing/src/photo.heic"), at("IMG_1.HEIC")),
    writeFile(at("blue.bmp"), bitmap),
    writeFile(at("tiny.avif"), Buffer.from(avif, "base64")),
    writeFile(at("broken.heic"), Buffer.alloc(50000, "\0ftypheic")),
    photo && copyFile(photo, at(basename(photo))),
  ]);
  const names = ["IMG_1.HEIC", "blue.bmp", "tiny.avif", "broken.heic"];
  if (photo) names.push(basename(photo));
  const started = performance.now();
  await chat.getByRole("button", { name: "Attach files, folders or secrets" }).click();
  await chat.getByLabel("Choose files").setInputFiles(names.map(at));
  const sent = ["IMG_1.jpg", "blue.webp", "tiny.webp"];
  if (photo) sent.push(basename(photo).replace(/\.hei[cf]$/i, ".jpg"));
  for (const name of [...sent, "broken.heic"]) await tip(chat, "Remove attachment · " + name).waitFor();
  await chat.getByText("Attaching…").waitFor({ state: "detached" });
  if (photo) console.log(`Converted in ${Math.round(performance.now() - started)} ms`);
  await shot("draft");

  await chat.getByRole("button", { name: sent.at(-1)!, exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector<HTMLImageElement>(".chat-viewer img")?.naturalWidth,
  );
  await shot("opened");
  await page.keyboard.press("Escape");

  await page.getByLabel("Message agent").fill("What is this?");
  await page.keyboard.press("Enter");
  const input = await ran.promise;
  assert.deepEqual(
    input.images?.map((path) => basename(path)),
    sent,
  );
  const files = await Promise.all(input.images!.map((path) => readFile(path)));
  assert.equal(files[0].toString("hex", 0, 3), "ffd8ff");
  assert.equal(files[1].toString("latin1", 8, 12), "WEBP");
  assert.equal(files[2].toString("latin1", 8, 12), "WEBP");
  assert.match(input.prompt, /broken\.heic/);

  const seen = await page.evaluate(
    (pictures) =>
      Promise.all(
        pictures.map(async (data) => {
          const bytes = Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0));
          const image = await createImageBitmap(new Blob([bytes]));
          const canvas = new OffscreenCanvas(image.width, image.height);
          const context = canvas.getContext("2d")!;
          context.drawImage(image, 0, 0);
          return [image.width, image.height, ...context.getImageData(0, 0, 1, 1).data];
        }),
      ),
    files.map((file) => file.toString("base64")),
  );
  console.log(JSON.stringify(seen));
  assert.deepEqual(seen[1].slice(0, 2), [4, 2]);
  assert.ok(seen[1][4] > 240 && seen[1][2] < 15, "the bitmap keeps its color");
  assert.deepEqual(errors, []);
  console.log("HEIC, AVIF and BMP pictures reach the agent.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
