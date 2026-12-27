// Run after build:web. Floats a page of the built-in browser over the chat, and gives it a window.
import assert from "node:assert/strict";
import { html, inBrowserPane } from "@w-code/testing/browserPane";

const page = `<!doctype html><title>Orbit</title><style>*{margin:0}
  body{font:16px/1.5 system-ui;background:#f4f6fb;color:#1c2330;padding:24px}
  button{position:fixed;right:0;bottom:0;width:120px;height:80px;border:0;background:#0a7d4f;color:#fff}</style>
  <h1>Orbit planner</h1><p>Plan an orbit and share it.</p>
  <button onclick="document.title='Pressed '+innerWidth">Corner</button>
  <script>onkeydown=(e)=>e.key==='c'&&confirm('Leave the orbit?')</script>`;

await inBrowserPane(
  "places",
  (_, { pathname }) => (pathname === "/" ? html(page) : undefined),
  async ({ page, pane, canvas, button, go, shot }) => {
    await go("/", "Orbit");
    const room = (await pane.locator(".wb-space").boundingBox())!;
    await button("Float over the chat").click();
    await pane.waitFor({ state: "detached" });
    const float = page.getByRole("region", { name: "Floating page" });
    const picture = float.locator("canvas");
    const box = async () => (await float.boundingBox())!;
    const drawn = () =>
      page.waitForFunction(() => {
        const canvas = document.querySelector<HTMLCanvasElement>(".wb-float canvas");
        const wanted = document.querySelector(".wb-float-page")!.clientWidth;
        return canvas && canvas.width > 0 && Math.abs(canvas.clientWidth - wanted) < 2;
      });
    /** Presses the button in the page's corner, however small the page is drawn. */
    const press = async () => {
      await drawn();
      const { width, height } = (await picture.boundingBox())!;
      await picture.click({ position: { x: width * 0.94, y: height * 0.95 } });
    };
    // The page keeps the size it had in the panel.
    await press();
    await float.getByText("Pressed " + Math.round(room.width)).waitFor();
    await shot("floating");

    const drag = async (from: [number, number], by: [number, number]) => {
      await page.mouse.move(...from);
      await page.mouse.down();
      await page.mouse.move(from[0] + by[0], from[1] + by[1], { steps: 4 });
      await page.mouse.up();
    };
    const before = await box();
    await drag([before.x + 20, before.y + 16], [-60, 90]);
    const moved = await box();
    assert.deepEqual([moved.x, moved.y], [before.x - 60, before.y + 90]);
    await drag([moved.x + 4, moved.y + moved.height - 4], [-50, 0]);
    const larger = await box();
    assert.ok(Math.abs(larger.width - moved.width - 50) < 2, `It is ${larger.width} wide`);
    assert.ok(Math.abs(larger.x + larger.width - moved.x - moved.width) < 2, "The right edge moved");
    assert.ok(larger.height > moved.height + 40);
    await drag([larger.x + 20, larger.y + 16], [3000, 3000]);
    const pinned = await box();
    const chat = (await page.locator(".pane.right").boundingBox())!;
    assert.ok(pinned.x + pinned.width <= chat.x + chat.width);
    assert.ok(pinned.y + pinned.height <= chat.y + chat.height);
    await press();
    // The chat can stay narrower after the narrow picture, so nothing is measured from here on.
    await shot("moved", { looks: true });

    // What needs more room than the card has is answered in the panel.
    await page.keyboard.press("c");
    await float.getByRole("button", { name: "This page waits for you" }).click();
    await pane.getByRole("alertdialog", { name: "Message from the page" }).waitFor();
    await float.waitFor({ state: "detached" });
    await button("Cancel").click();

    const opening = page.context().waitForEvent("page");
    await button("Open in its own window").click();
    const other = await opening;
    await pane.waitFor({ state: "detached" });
    const own = other.getByRole("region", { name: "Browser", exact: true });
    await own.getByRole("tab", { name: /Pressed/ }).waitFor();
    await other.waitForFunction(() => {
      const canvas = document.querySelector<HTMLCanvasElement>(".wb-page canvas")!;
      const room = document.querySelector(".wb-space")!;
      return canvas.width > 0 && Math.abs(canvas.clientWidth - room.clientWidth) < 2;
    });
    await other.screenshot({ path: "artifacts/browser/places/window.png" });
    // It is the same page, and what is marked there still goes into the message here.
    await own.getByRole("button", { name: "Mark up the page" }).click();
    await own.locator(".wb-marks").click({ position: { x: 80, y: 40 } });
    await own.getByRole("button", { name: "Attach" }).click();
    await page.getByText("h1 · Orbit planner").waitFor();
    // Asking for the browser raises its window in place of a second view.
    await page.keyboard.press("Control+Shift+j");
    await shot("window-open");
    assert.equal(await canvas.count(), 0);
    const closed = other.waitForEvent("close");
    await own.getByRole("button", { name: "Return to main window" }).click();
    await closed;
    await pane.getByRole("tab", { name: /Pressed/ }).waitFor();
    await button("Hide browser").click();
    await float.locator("canvas").waitFor();
    await page.keyboard.press("Control+Shift+j");
    await pane.waitFor();
  },
);
