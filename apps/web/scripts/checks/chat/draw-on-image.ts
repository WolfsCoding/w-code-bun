// Run after build:web. Drawing on a picture of the draft: every tool, undo, cancelling, and that the
// agent gets the drawn picture. No provider is contacted.
// Screenshots go to the folder given, or artifacts/draw-on-image.
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import type { RunInput } from "@w-code/agents";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/draw-on-image");
await mkdir(shots, { recursive: true });
const project = await fixture();
{
  // A SnapShot waits in another thread. It has no copy on the host.
  const picture = await readFile(repoPath("docs/images/composer.png"), "base64");
  const db = new Database(project.database);
  const { data } = db.query("SELECT data FROM projects").get() as { data: string };
  const state = JSON.parse(data);
  state.threads[1].attachments = [
    {
      name: "Notes",
      image: "data:image/png;base64," + picture,
      source: {
        capturedAt: Date.now(),
        app: "Notes",
        title: "Plan",
        size: { width: 10, height: 10 },
        text: { root: { role: "document", name: "Ship on Friday" }, truncated: false },
      },
    },
  ];
  db.run("UPDATE projects SET data = ?", [JSON.stringify(state)]);
  db.close();
}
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
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const providers = { codex: true, claude: true };
    await route.fulfill({ response, json: { ...(await response.json()), providers } });
  });
  const box = page.getByLabel("Message agent");
  const chat = page.locator(".agent-chat");
  const viewer = page.locator(".chat-viewer");
  const sheet = viewer.locator("svg[data-tool]");
  const marks = sheet.locator("g");
  const button = (name: string) => viewer.getByRole("button", { name, exact: true });
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  await page.goto(host.url);
  await box.waitFor();

  // A page to mark, twice as wide as it is high, and a JPEG.
  const pictures = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d")!;
    canvas.width = 2000;
    canvas.height = 1000;
    context.fillStyle = "#e8ecf1";
    context.fillRect(0, 0, 2000, 1000);
    context.fillStyle = "#9fb0c3";
    for (let i = 0; i < 6; i++) context.fillRect(200, 150 + i * 120, 700 + ((i * 370) % 900), 60);
    return ["image/png", "image/jpeg"].map((type) => canvas.toDataURL(type).split(",")[1]);
  });
  const files = [join(project.profile, "page.png"), join(project.profile, "photo.jpg")];
  await Promise.all(files.map((file, i) => writeFile(file, Buffer.from(pictures[i], "base64"))));
  await chat.getByRole("button", { name: "Attach files, folders or secrets" }).click();
  await chat.getByLabel("Choose files").setInputFiles(files);
  await tip(chat, "Remove attachment · photo.jpg").waitFor();

  /** Drags across the picture, in parts of its width and height. */
  const drag = async (...points: [number, number][]) => {
    const { x, y, width, height } = (await sheet.boundingBox())!;
    const [first, ...rest] = points.map(([px, py]) => [x + px * width, y + py * height] as const);
    await page.mouse.move(...first);
    await page.mouse.down();
    for (const point of rest) await page.mouse.move(...point, { steps: 6 });
    await page.mouse.up();
  };
  const click = (px: number, py: number) => drag([px, py]);

  await chat.getByRole("button", { name: "page.png", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector<HTMLImageElement>(".chat-viewer img")?.naturalWidth === 2000,
  );
  const before = (await viewer.locator("img").boundingBox())!;
  await button("Draw on image").click();
  await sheet.waitFor();
  const during = (await sheet.boundingBox())!;
  for (const side of ["x", "y", "width", "height"] as const)
    assert.ok(
      Math.abs(before[side] - during[side]) < 1.5,
      `The picture moved: ${JSON.stringify([before, during])}`,
    );

  // Every tool, by its button or its key.
  await viewer.getByRole("radio", { name: "Red" }).click();
  await drag([0.1, 0.2], [0.3, 0.2], [0.5, 0.2]);
  await page.keyboard.press("a");
  await viewer.getByRole("radio", { name: "Green" }).click();
  await drag([0.8, 0.8], [0.6, 0.5]);
  await page.keyboard.press("t");
  await click(0.55, 0.1);
  await viewer.getByRole("textbox", { name: "Text label" }).pressSequentially("Dates here");
  await shot("label");
  await page.keyboard.press("Enter");
  assert.equal(await marks.count(), 3);
  assert.equal(await sheet.locator("text").textContent(), "Dates here");

  // Escape gives up the label alone, undo takes back what came last, and the eraser what it hits.
  await click(0.2, 0.9);
  await viewer.getByRole("textbox", { name: "Text label" }).pressSequentially("Never mind");
  await page.keyboard.press("Escape");
  assert.equal(await marks.count(), 3);
  await button("Draw freehand (D)").click();
  await drag([0.1, 0.6], [0.4, 0.7]);
  await drag([0.1, 0.8], [0.4, 0.9]);
  assert.equal(await marks.count(), 5);
  await page.keyboard.press("Control+z");
  assert.equal(await marks.count(), 4);
  await page.keyboard.press("e");
  await click(0.7, 0.4);
  assert.equal(await marks.count(), 4);
  await click(0.25, 0.65);
  assert.equal(await marks.count(), 3);
  await shot("drawn");
  await page.evaluate(
    () => (document.querySelector<HTMLElement>(".workbench")!.dataset.theme = "light"),
  );
  await shot("drawn-light");
  await page.setViewportSize({ width: 480, height: 760 });
  await shot("drawn-narrow");
  await page.setViewportSize({ width: 1450, height: 900 });
  await page.evaluate(
    () => (document.querySelector<HTMLElement>(".workbench")!.dataset.theme = "midnight"),
  );
  await button("Done").click();
  await button("Draw on image").waitFor();
  await shot("saved");

  // Cancelling leaves the picture alone, and a click beside the drawing does not cancel.
  await page.keyboard.press("ArrowRight");
  await viewer.getByText("2 / 2").waitFor();
  await button("Draw on image").click();
  await sheet.waitFor();
  await drag([0.1, 0.1], [0.9, 0.9]);
  await page.mouse.click(4, 450);
  assert.equal(await marks.count(), 1);
  await page.keyboard.press("Escape");
  await sheet.waitFor({ state: "detached" });
  await button("Close").click();
  await viewer.waitFor({ state: "detached" });

  await box.fill("Move the dates");
  await box.press("Enter");
  const { images = [] } = await ran.promise;
  await chat.getByText("Done.", { exact: true }).waitFor();
  assert.equal(images.length, 2);
  assert.match(images[0], /page\.png$/);
  assert.ok((await readFile(images[1])).equals(Buffer.from(pictures[1], "base64")));
  assert.ok((await readFile(files[0])).equals(Buffer.from(pictures[0], "base64")));
  const sent = "data:image/png;base64," + (await readFile(images[0])).toString("base64");
  const seen = await page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const at = (x: number, y: number) =>
      [...context.getImageData(x * canvas.width, y * canvas.height, 1, 1).data].slice(0, 3);
    const label = context.getImageData(0.55 * canvas.width, 0.1 * canvas.height, 200, 40).data;
    return {
      size: [canvas.width, canvas.height],
      stroke: at(0.3, 0.2),
      arrow: at(0.7, 0.65),
      erased: at(0.25, 0.65),
      label: label.some((value, i) => i % 4 === 0 && value === 0x22 && label[i + 1] === 0xc5),
    };
  }, sent);
  assert.deepEqual(seen.size, [2000, 1000]);
  assert.deepEqual(seen.stroke, [0xef, 0x44, 0x44]);
  assert.deepEqual(seen.arrow, [0x22, 0xc5, 0x5e]);
  assert.notDeepEqual(seen.erased, [0x22, 0xc5, 0x5e]);
  assert.ok(seen.label);

  // What was sent stays as it is.
  await chat.locator(".chat-sent").getByRole("button", { name: "Open page.png" }).click();
  await button("Download").waitFor();
  assert.equal(await button("Draw on image").count(), 0);
  await button("Close").click();

  // A SnapShot keeps the text of its app.
  await page
    .locator(".threadbar")
    .getByRole("button", { name: "Add keyboard shortcuts", exact: true })
    .click();
  const snapShot = page.locator(".chat-snapshot-view");
  await chat.getByRole("button", { name: "SnapShot of Notes – Plan" }).click();
  const whole = (await snapShot.locator("img").getAttribute("src"))!;
  await tip(snapShot, "Draw on image").click();
  await sheet.waitFor();
  await drag([0.2, 0.2], [0.8, 0.8]);
  await button("Done").click();
  await snapShot.getByText("Ship on Friday").waitFor();
  await page.waitForFunction((before) => {
    const { src, naturalWidth } = document.querySelector<HTMLImageElement>(".chat-snapshot-view > img")!;
    return src !== before && !src.startsWith("data:") && naturalWidth > 160;
  }, whole);
  await shot("snapshot");
  assert.deepEqual(errors, []);
  console.log("Drawing on pictures verified.");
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
