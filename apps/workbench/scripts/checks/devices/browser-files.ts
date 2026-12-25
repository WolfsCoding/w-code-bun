// Run after build:web. Gives pages of the built-in browser files, and saves what they send.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { html, inBrowserPane } from "@w-code/testing/browserPane";

const page = `<title>Orbit files</title><style>*{margin:0;font:16px system-ui}body{background:#f4f6fb}
  body>*{position:absolute;left:20px;width:180px;height:36px}</style>
  <button style="top:20px" onclick="field.click()">Add photos</button>
  <input id="field" type="file" multiple hidden onchange="show(this.files)">
  <a style="top:70px" href="/report">Get the report</a>
  <a style="top:120px" href="/slow">Get the video</a>
  <p style="top:170px;width:600px" id="out">Nothing yet</p>
  <script>async function show(files){const texts=await Promise.all([...files].map((file)=>file.text()));
    document.title=[...files].map((file,at)=>file.name+'='+texts[at].length).join(' ')}</script>`;
const report = "Orbit\n".repeat(200_000);
const { promise: rest, resolve: sendRest } = Promise.withResolvers<void>();
// Bun leaves out the length of a stream, and the progress needs it.
const half = Buffer.alloc(1024 * 1024);
const slow = createServer((_, response) => {
  response.writeHead(200, {
    "content-disposition": 'attachment; filename="tour.mp4"',
    "content-length": half.length * 2,
  });
  response.write(half);
  void rest.then(() => response.end(half));
}).listen(0, "127.0.0.1");
await once(slow, "listening");

await inBrowserPane(
  "files",
  (_, { pathname }) => {
    if (pathname === "/") return html(page);
    const file = (name: string, body: BodyInit, size: number) =>
      new Response(body, {
        headers: {
          "content-disposition": `attachment; filename="${name}"`,
          "content-length": String(size),
        },
      });
    if (pathname === "/report") return file("report.exe", report, report.length);
    if (pathname === "/slow")
      return Response.redirect(`http://127.0.0.1:${(slow.address() as AddressInfo).port}/`);
  },
  async ({ page, pane, canvas, button, go, shot, project }) => {
    // The system's own dialog cannot be driven here. The place it gives is a real file handle.
    await page.evaluate(() => {
      const asked: string[] = [];
      Object.assign(window, {
        asked,
        async showSaveFilePicker({ suggestedName }: { suggestedName: string }) {
          asked.push(suggestedName);
          if (asked.length === 1) throw new DOMException("Closed", "AbortError");
          const folder = await navigator.storage.getDirectory();
          return folder.getFileHandle(suggestedName, { create: true });
        },
      });
    });
    await go("/", "Orbit files");

    await canvas.click({ position: { x: 60, y: 36 } });
    await pane.getByText("The page asks for files").waitFor();
    await shot("asks", { looks: true });
    const choosing = page.waitForEvent("filechooser");
    await button("Choose files…").click();
    await (
      await choosing
    ).setFiles([
      { name: "Straße 1.png", mimeType: "image/png", buffer: Buffer.alloc(9 * 1024 * 1024, "a") },
      { name: "empty.txt", mimeType: "text/plain", buffer: Buffer.alloc(0) },
    ]);
    await pane
      .getByRole("tab", { name: `Straße 1.png=${9 * 1024 * 1024} empty.txt=0`, exact: true })
      .waitFor();
    await pane.getByText("The page asks for files").waitFor({ state: "detached" });
    await canvas.click({ position: { x: 60, y: 36 } });
    await button("Give the page no file").click();
    await pane.getByText("The page asks for files").waitFor({ state: "detached" });

    const downloads = pane.getByRole("group", { name: "Downloads" });
    const row = (name: string) => downloads.getByRole("status").filter({ hasText: name });
    await canvas.click({ position: { x: 60, y: 88 } });
    await row("report.exe").getByText("1.1 MB").waitFor();
    await canvas.click({ position: { x: 60, y: 138 } });
    await row("tour.mp4").getByText("50% of 2.0 MB").waitFor();
    await shot("downloads", { looks: true });
    sendRest();
    await row("tour.mp4").getByRole("button", { name: "Save as…" }).waitFor();

    // Closing the dialog keeps the file here. Choosing a place moves it there.
    const save = row("report.exe").getByRole("button", { name: "Save as…" });
    await save.click();
    await page.waitForFunction(() => (window as unknown as { asked: string[] }).asked.length === 1);
    await save.click();
    await row("report.exe").waitFor({ state: "detached" });
    const saved = await page.evaluate(async () => {
      const folder = await navigator.storage.getDirectory();
      return (await (await folder.getFileHandle("report.exe")).getFile()).text();
    });
    assert.equal(saved, report);
    await button("Discard tour.mp4").click();
    await downloads.waitFor({ state: "detached" });
    assert.deepEqual(await readdir(join(project.profile, "browser-downloads")), []);
  },
);
slow.close();
