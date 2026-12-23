import { chromium } from "playwright";
import { fixture } from "./fixture";
import { startHost } from "../packages/host";
import { join, resolve } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import assert from "node:assert/strict";

/** Run after `bun run build:web`. The full Chromium has the PDF viewer the headless shell lacks. */
const shots = process.env.WCB_PREVIEW_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
const project = await fixture();
const file = (path: string) => join(project.root, path);

function png(width: number, height: number) {
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length);
    body.copy(out, 4);
    out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  head.set([8, 6], 8);
  const pixels = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      pixels.set(
        [(x * 255) / width, (y * 255) / height, 160, x > y ? 255 : 90],
        y * (width * 4 + 1) + 1 + x * 4,
      );
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
function pdf(text: string) {
  const stream = `BT /F1 28 Tf 40 120 Td (${text}) Tj ET`;
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 220]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${stream.length}>>stream\n${stream}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj${body}endobj\n`;
    return String(at).padStart(10, "0") + " 00000 n \n";
  });
  return `${out}xref\n0 6\n0000000000 65535 f \n${offsets.join("")}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${out.length}\n%%EOF`;
}

await Bun.write(file("docs/logo.png"), png(640, 360));
await Bun.write(file("docs/paper.pdf"), pdf("Orbit paper"));
await Bun.write(
  file("docs/guide.md"),
  `---
title: Guide
---
# Orbit guide

Some **bold** text, \`code\` and a [web link](https://example.com). Jump to [the table](#the-table--more).

![Logo](logo.png)

- [x] Done
- [ ] Open the [other page](./other%20page.md)
- See [line 3 of the source](../src/search.ts#L3)

\`\`\`ts
export const answer: number = 42; // the answer
\`\`\`

<img src=x onerror="document.title='owned'"><script>document.title = "owned"</script>
[bad](javascript:document.title='owned') ![remote](https://example.com/pixel.png)

${"Filler.\n\n".repeat(60)}
## The table & more

| Name | Count |
| --- | ---: |
| Atlas | 3 |
`,
);
await Bun.write(file("docs/other page.md"), "# Other page\n");
await Bun.write(file("docs/long.md"), ("Some *words* and `code`. ".repeat(24) + "\n\n").repeat(1_700));
await Bun.write(
  file("docs/people.csv"),
  'Name,Note\n"Lovelace, Ada","said ""hi"""\n' +
    Array.from({ length: 5000 }, (_, i) => `Person ${i + 2},Row ${i + 2}\n`).join(""),
);
await Bun.write(
  file("docs/big.csv"),
  "id,value\n" + Array.from({ length: 900_000 }, (_, i) => `${i},value ${i}\n`).join(""),
);
await Bun.write(file("docs/page.css"), "h1 { color: rgb(1, 2, 3) }");
await Bun.write(file("docs/page.js"), "document.querySelector('p').textContent = 'script ran'");
await Bun.write(file("secret.json"), '{"secret":1}');
await Bun.write(
  file("docs/drawing.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><script>parent.document.title = "owned"</script><rect width="200" height="100" fill="teal"/></svg>`,
);

const host = startHost({ ...project, assets: resolve("dist"), terminal: true });
await Bun.write(
  file("docs/page.html"),
  `<!doctype html><link rel="stylesheet" href="page.css"><h1>Page</h1><p>no script</p>
<pre id="log"></pre><script src="page.js"></script><script>
const log = {};
const tried = [];
const attempt = (name, run) => tried.push(Promise.resolve().then(run).then(
  (value) => { log[name] = "reached " + value }, () => { log[name] = "blocked" }));
attempt("origin", () => { if (self.origin === "null") throw 0; return self.origin });
attempt("parent", () => parent.document.title);
attempt("token", () => parent.sessionStorage.getItem("session"));
attempt("storage", () => localStorage.length);
attempt("cookie", () => document.cookie);
attempt("host", () => fetch("${host.origin}/api/init", { method: "POST", body: "[]" }).then((r) => r.status));
attempt("hostNoCors", () => fetch("${host.origin}/", { mode: "no-cors" }).then((r) => r.type));
attempt("file", () => fetch("../secret.json").then((r) => r.text()));
attempt("top", () => { top.location.href = "about:blank"; return top.location.href });
attempt("popup", () => { if (!window.open("about:blank")) throw 0; return "window" });
Promise.all(tried).then(() => { document.querySelector("#log").textContent = JSON.stringify(log) });
</script>`,
);
await Bun.write(
  file("docs/loop.html"),
  "<h1>Loop</h1><script>setTimeout(() => { while (true); }, 100)</script>",
);

const browser = await chromium.launch({ channel: "chromium" });
const context = await browser.newContext({
  viewport: { width: 1550, height: 824 },
  locale: "en-US",
});
const errors: string[] = [];
context.on("weberror", (error) => errors.push(error.error().message));
context.setDefaultTimeout(7500);
const page = await context.newPage();
const outside: string[] = [];
page.on("request", (request) => {
  if (/^https?:\/\/(?!127\.0\.0\.1:)/.test(request.url())) outside.push(request.url());
});
const capture = async (name: string) => {
  if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
};
/** The groups have the same buttons, and the last group is the one in use here. */
const button = (name: string) =>
  page.locator(".we-group").last().getByRole("button", { name, exact: true });
async function open(path: string) {
  await page.keyboard.press("Control+p");
  await page.keyboard.insertText(path);
  await page
    .locator(".wc-pick-row", { hasText: path.split("/").at(-1) })
    .first()
    .waitFor();
  await page.keyboard.press("Enter");
  await page.locator(".tab.active", { hasText: path.split("/").at(-1) }).waitFor();
}
/** The longest time the page could not run anything while `work` went on. */
async function stall(work: () => Promise<unknown>) {
  await page.evaluate(() => {
    const state = { last: performance.now(), longest: 0 };
    Object.assign(window, { stall: state });
    setInterval(() => {
      const now = performance.now();
      state.longest = Math.max(state.longest, now - state.last);
      state.last = now;
    }, 10);
  });
  await work();
  await page.waitForTimeout(300);
  return page.evaluate(() => (window as unknown as { stall: { longest: number } }).stall.longest);
}

try {
  await page.goto(host.url);
  await page.locator(".tab.active", { hasText: "search.ts" }).waitFor();
  const title = await page.title();

  // Images open as images and have no source.
  await open("docs/logo.png");
  await page.getByText("640 × 360").waitFor();
  assert.equal(await button("Show Source").count(), 0);
  await capture("image");
  await button("Actual size").click();
  await open("docs/drawing.svg");
  await page.locator(".we-input").waitFor();
  await button("Show Preview").click();
  await page.getByText("200 × 100").waitFor();

  await open("docs/paper.pdf");
  const viewer = page.locator(".preview iframe");
  await viewer.waitFor();
  assert.equal(await viewer.getAttribute("sandbox"), null);
  await page.waitForTimeout(1500);
  await capture("pdf");

  // Markdown opens as source, and the preview follows what is typed.
  await open("docs/guide.md");
  await page.locator(".we-input").waitFor();
  await button("More Editor Actions").click();
  await button("Open Preview to the Side").click();
  const markdown = page.locator(".preview-markdown");
  await markdown.getByRole("heading", { name: "Orbit guide" }).waitFor();
  await page.waitForFunction(
    () => document.querySelector<HTMLImageElement>(".preview-markdown img")?.naturalWidth === 640,
  );
  assert.equal(await markdown.locator("script, [onerror]").count(), 0);
  assert.equal(await markdown.locator("img").count(), 1, "Only the picture of the workspace loads");
  assert.equal(await markdown.locator("a", { hasText: "bad" }).count(), 0);
  await page.locator(".we-input").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Control+End");
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      !!response.request().postData()?.includes("Typed *now*"),
  );
  await page.keyboard.insertText("\nTyped *now*");
  await markdown.getByText("Typed now").waitFor();
  await saved;
  await capture("markdown-side");
  await markdown.getByRole("link", { name: "the table" }).click();
  await page.waitForFunction(() => document.querySelector(".preview-scroll")!.scrollTop > 500);
  await page.reload();
  await markdown.getByRole("heading", { name: "Orbit guide" }).waitFor();
  await markdown.getByRole("link", { name: "other page" }).click();
  await markdown.getByRole("heading", { name: "Other page" }).waitFor();
  await page
    .locator(".we-group")
    .last()
    .locator(".tab", { hasText: "guide.md" })
    .locator("button")
    .first()
    .click();
  await markdown.getByRole("link", { name: "line 3" }).click();
  await page.locator(".status-bar").getByRole("button", { name: "3:1", exact: true }).waitFor();

  await open("docs/people.csv");
  await button("Show Preview").click();
  const table = page.locator(".preview-table");
  await table.getByText('said "hi"').waitFor();
  await table.getByText("5,001 rows · 2 columns").waitFor();
  await capture("table");
  await table.locator("> div").evaluate((el) => (el.scrollTop = el.scrollHeight));
  await table.getByText("Row 5001", { exact: true }).waitFor();
  assert((await table.locator("tbody tr").count()) < 100, "Only the rows near the view are drawn");
  await button("Show Source").click();
  await page.locator(".we-input").last().waitFor();

  // Large files. The editor refuses one of them, and its preview still works.
  await open("docs/long.md");
  await page.waitForFunction(() => {
    const inputs = document.querySelectorAll<HTMLTextAreaElement>(".we-input");
    return inputs[inputs.length - 1]?.value.length > 900_000;
  });
  // The editor lays the text out first, which is not what this measures.
  await page.evaluate(() => new Promise((resolve) => requestIdleCallback(resolve)));
  const long = await stall(async () => {
    await button("Show Preview").click();
    await button("Show the rest of this long file").waitFor();
  });
  const big = await stall(async () => {
    await open("docs/big.csv");
    await page.getByText("File too large").waitFor();
    await button("Show Preview").click();
    await table.getByText("This is its first part").waitFor();
  });
  console.log(`Longest stall: ${Math.round(long)} ms in Markdown, ${Math.round(big)} ms in a table`);
  assert(long < 1500 && big < 1000);

  // A page runs its scripts and styles and reaches nothing of the workbench.
  await open("docs/page.html");
  await button("Show Preview").click();
  const frame = page.frameLocator(".preview iframe[sandbox]");
  await frame.getByText("script ran").waitFor();
  assert.equal(await frame.locator("h1").evaluate((el) => getComputedStyle(el).color), "rgb(1, 2, 3)");
  await frame.locator("#log", { hasText: "{" }).waitFor();
  const log = JSON.parse(await frame.locator("#log").innerText());
  console.log("What the page tried:", log);
  for (const [name, result] of Object.entries(log)) assert.equal(result, "blocked", name);
  await capture("html");
  await button("Show Source").click();
  await page.locator(".we-input").last().click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("<h1>Changed</h1>");
  await button("Show Preview").click();
  await page.getByText("This preview shows the saved file.").waitFor();
  await frame.getByText("script ran").waitFor();
  await button("Save").click();
  await frame.getByText("Changed").waitFor();
  assert.equal(await page.getByText("This preview shows the saved file.").count(), 0);

  // A page in a loop leaves the workbench alone, and the browser ends it once it is hidden.
  const system = await browser.newBrowserCDPSession();
  const pages = async () => {
    const { processInfo } = await system.send("SystemInfo.getProcessInfo");
    return new Map(processInfo.filter((x) => x.type === "renderer").map((x) => [x.id, x.cpuTime]));
  };
  await open("docs/loop.html");
  let stuck = 0;
  const loop = await stall(async () => {
    const before = await pages();
    await button("Show Preview").click();
    await page.waitForTimeout(1500);
    const used = [...(await pages())].map(([id, time]) => [id, time - (before.get(id) ?? 0)]);
    let time;
    [stuck, time] = used.sort((a, b) => b[1] - a[1])[0];
    assert(time > 0.7, "The page did loop");
    await button("Show Source").click();
  });
  assert(loop < 700, `A page in a loop stalled the workbench for ${loop} ms`);
  for (let tries = 0; (await pages()).has(stuck); tries++) {
    assert(tries < 40, "The hidden page still runs");
    await page.waitForTimeout(500);
  }
  assert.equal(await page.title(), title);
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, [], "Nothing was loaded from the web");
  console.log("Verified previews of images, PDF, Markdown, tables and HTML");
} catch (error) {
  await page.screenshot({ path: join(shots ?? project.profile, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}
