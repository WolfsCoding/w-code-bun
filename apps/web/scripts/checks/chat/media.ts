// Sound, video and folding sections in agent replies: they play, contact no other site unasked and
// open like the rest of the chat. Screenshots go to the first argument or artifacts/media.
import { chromium, type Page } from "playwright";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost, type HostOptions } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/media");
await mkdir(shots, { recursive: true });
const project = await fixture();
const root = await realpath(project.root);

const samples = 8000;
const wav = Buffer.alloc(44 + samples, 128);
wav.write("RIFF");
wav.writeUInt32LE(36 + samples, 4);
wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24);
wav.writeUInt32LE(8000, 28);
wav.writeUInt16LE(1, 32);
wav.writeUInt16LE(8, 34);
wav.write("data", 36);
wav.writeUInt32LE(samples, 40);
await Bun.write(join(root, "docs/tone.wav"), wav);

/** Stands in for another site. */
const asked: (string | null)[] = [];
const site = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    // The host itself asks ports of this computer for pages to preview.
    if (req.url.includes("far.wav")) asked.push(req.headers.get("referer"));
    return new Response(wav, { headers: { "Content-Type": "audio/wav" } });
  },
});

const parts = [
  "The recording is done.\n\n![The new flow](docs/film.webm)\n\n![](../outside.wav)\n\n",
  `![Far away](${site.url}far.wav?key=1) ![Gone](docs/gone.mp4)\n\n[![Linked](docs/film.webm)](https://example.com)\n\n`,
  "<details>\n<summary><b>1. How</b> to `run` it</summary>\n\nStart it, then wait for the **needle**.\n\n```sh\nbun test\n```\n\n",
  "<details>\n\n- nested item\n\n</details>\n\n</details>\n\n<details open>\n<summary>Results</summary>\nAll *four* pass.\n</details>\n\nThat is all.",
];
const steps = parts.map(() => Promise.withResolvers<void>());
const run: HostOptions["run"] = async (_, emit) => {
  for (const [index, value] of parts.entries()) {
    await steps[index].promise;
    emit({ type: "text", value });
  }
};

const browser = await chromium.launch();
const studio = await browser.newContext({
  recordVideo: { dir: join(project.profile, "film"), size: { width: 640, height: 360 } },
});
const scene = await studio.newPage();
for (const color of ["teal", "orange", "purple"])
  await scene.evaluate(async (color) => {
    document.body.style.background = color;
    for (let i = 0; i < 12; i++) await new Promise(requestAnimationFrame);
  }, color);
await studio.close();
await scene.video()!.saveAs(join(root, "docs/film.webm"));
await Bun.write(join(root, "../outside.wav"), wav);

const host = startHost({ database: project.database, assets: repoPath("dist"), run });
const errors: string[] = [];
try {
  const page: Page = await browser.newPage({
    viewport: { width: 1450, height: 1000 },
    locale: "en-US",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  // A missing file and the suggestions this host cannot write are answered with an error.
  page.on("console", (line) => {
    if (line.type() === "error" && !/status of 400/.test(line.text())) errors.push(line.text());
  });
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), providers: { codex: true, claude: true } },
    });
  });
  await page.goto(host.url);
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const input = page.getByLabel("Message agent");
  await input.fill("Record the new flow");
  await input.press("Enter");
  const reply = page.locator(".agent-chat .answer").last();

  steps[0].resolve();
  const film = reply.locator("video").first();
  await film.waitFor();
  await page.waitForFunction(
    () => document.querySelector<HTMLVideoElement>(".answer video")?.readyState,
  );
  await film.evaluate((element) => element.setAttribute("data-first", ""));
  steps[1].resolve();
  await reply.getByRole("button", { name: "Video unavailable" }).waitFor();
  steps[2].resolve();
  const how = reply.locator("details").first();
  await how.waitFor();
  steps[3].resolve();
  await reply.getByText("That is all.").waitFor();
  await page.getByRole("button", { name: "Stop agent" }).waitFor({ state: "detached" });
  // The player was not made anew while the rest streamed in.
  assert.equal(await reply.locator("video").count(), 1);
  assert.equal(await film.getAttribute("data-first"), "");

  // A video in a link is the link's text, and a file outside the project plays under its name.
  assert.equal(await reply.getByRole("link", { name: "Linked" }).locator("video").count(), 0);
  const outside = reply.getByLabel("outside.wav");
  for (const player of [film, outside])
    await player.evaluate(async (element: HTMLMediaElement) => {
      element.muted = true;
      const ended = new Promise((resolve) => (element.onended = resolve));
      await element.play();
      await ended;
    });

  // Another site hears nothing until the user presses play, and then not from where.
  assert.deepEqual(asked, []);
  await reply.getByLabel("Far away").evaluate(async (element: HTMLMediaElement) => {
    element.muted = true;
    await element.play();
  });
  assert.ok(asked.length);
  assert.ok(asked.every((referer) => referer === null));

  // The name below a player is a link to the file, with its menu.
  await reply.getByRole("button", { name: "The new flow" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy relative path" }).waitFor();
  await page.keyboard.press("Escape");

  // A file that is there on the next try plays.
  await Bun.write(join(root, "docs/gone.mp4"), Bun.file(join(root, "docs/film.webm")));
  await reply.getByRole("button", { name: "Video unavailable" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".answer video").length === 2);
  await shot("players");

  assert.deepEqual(
    await reply
      .locator("details")
      .evaluateAll((all) =>
        all.map((one) => [
          (one as HTMLDetailsElement).open,
          one.querySelector("summary")!.textContent!.trim(),
        ]),
      ),
    [
      [false, "1. How to run it"],
      [false, "Details"],
      [true, "Results"],
    ],
  );
  assert.ok(await reply.getByText("All four pass.").isVisible());
  const title = how.locator("summary").first();
  const top = async () => (await title.boundingBox())!.y;
  await title.scrollIntoViewIfNeeded();
  const before = await top();
  await title.click();
  await how.getByText("Start it, then wait").waitFor();
  assert.ok(Math.abs((await top()) - before) < 2, "Opening a section moved it.");
  await how.locator("details summary").click();
  await how.getByText("nested item").waitFor();
  await shot("sections");
  await page.evaluate(() => {
    document.querySelector<HTMLElement>(".workbench")!.dataset.theme = "light";
  });
  await shot("sections-light");
  await film.scrollIntoViewIfNeeded();
  await shot("players-light");
  await page.evaluate(() => {
    document.querySelector<HTMLElement>(".workbench")!.dataset.theme = "midnight";
  });
  await page.setViewportSize({ width: 420, height: 900 });
  // The thread list lies over the chat in a narrow window.
  await page.keyboard.press("Control+b");
  await film.scrollIntoViewIfNeeded();
  await shot("narrow");
  await how.scrollIntoViewIfNeeded();
  await shot("narrow-sections");
  await page.setViewportSize({ width: 1450, height: 1000 });

  // Find opens the section a match is in.
  await title.click();
  await how.getByText("Start it, then wait").waitFor({ state: "hidden" });
  await input.focus();
  await page.keyboard.press("Control+f");
  await page.getByRole("search", { name: "Find in thread" }).getByRole("textbox").fill("needle");
  await how.getByText("Start it, then wait").waitFor();

  assert.deepEqual(errors, []);
  console.log("Media and sections hold up. Screenshots in " + shots);
} finally {
  await browser.close();
  await host.close();
  await site.stop(true);
  await rm(project.profile, { recursive: true, force: true });
}
