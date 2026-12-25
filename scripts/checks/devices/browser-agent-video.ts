// Run after build:web. An agent records the page the user sees, in the panel and over the chat.
import assert from "node:assert/strict";
import { browserTools } from "../../../packages/browser/tools";
import { html, inBrowserPane } from "../../fixtures/browserPane";

await inBrowserPane(
  "agent-video",
  (_, { pathname }) =>
    pathname === "/"
      ? html(`<!doctype html><title>Orbit</title><style>
          body{margin:0;font:15px/1.5 system-ui;background:#f4f6fb;color:#1c2330;padding:30px}</style>
          <h1>Orbit planner</h1><p>Plan an orbit and share it.</p>`)
      : undefined,
  async ({ page, pane, host, button, go, shot }) => {
    await go("/", "Orbit");
    const thread = await page
      .locator('[data-thread]:has([aria-current="page"])')
      .getAttribute("data-thread");
    const tool = browserTools(host.browser!).find(({ name }) => name === "browser_record")!;
    const record = async (on: boolean) => {
      const { content, isError } = await tool.call({ thread: thread!, access: "read-only" }, { on });
      return { said: content[0].type === "text" ? content[0].text : "", failed: !!isError };
    };

    assert.deepEqual(await record(false), { said: "This tab is not being recorded.", failed: true });
    assert.ok(!(await record(true)).failed);
    await pane.getByRole("button", { name: "Record", exact: true, pressed: true }).waitFor();
    assert.match((await record(true)).said, /already being recorded/);
    await shot("panel");
    const file = /^Saved a video of \d+ s: (.+)$/.exec((await record(false)).said)![1];
    const start = Buffer.from(await Bun.file(file).slice(0, 12).arrayBuffer());
    const mp4 = start.toString("latin1", 4, 8) === "ftyp";
    assert.ok(mp4 || start.readUInt32BE(0) === 0x1a45dfa3, "The file is no MP4 or WebM");
    await pane.getByRole("status").filter({ hasText: "Recording saved" }).waitFor();
    await pane.getByRole("button", { name: "Record", exact: true, pressed: false }).waitFor();

    await button("Float over the chat").click();
    const float = page.getByRole("region", { name: "Floating page" });
    await float.locator("canvas").waitFor();
    assert.ok(!(await record(true)).failed);
    const stop = float.getByRole("button", { name: "Stop recording" });
    await stop.waitFor();
    await shot("floating", { looks: true });
    // The user ends it, and the agent still gets the file.
    await stop.click();
    await stop.waitFor({ state: "detached" });
    assert.match((await record(false)).said, /^Saved a video/);

    await float.getByRole("button", { name: "Close floating page" }).click();
    await float.waitFor({ state: "detached" });
    assert.match((await record(true)).said, /Only a tab the user sees/);
  },
);
