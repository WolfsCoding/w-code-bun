// Run after build:web. Types into a page with an input method, as for Japanese. Chromium is told what
// one does, so its own list of words is not part of this.
import assert from "node:assert/strict";
import { html, inBrowserPane } from "@w-code/testing/browserPane";

await inBrowserPane(
  "typing",
  (_, { pathname }) =>
    pathname === "/"
      ? html(`<!doctype html><title>Empty</title><body style="margin:0;background:#f4f6fb">
          <input id="name" style="position:absolute;top:60px;left:40px;width:300px;font:22px system-ui">
          <script>const name1=document.getElementById('name');
          name1.oninput=()=>document.title='['+name1.value+']'</script>`)
      : undefined,
  async ({ page, pane, canvas, go, shot }) => {
    await go("/", "Empty");
    await canvas.click({ position: { x: 80, y: 75 } });
    const cdp = await page.context().newCDPSession(page);
    const shows = (value: string) =>
      pane.getByRole("tab", { name: `[${value}]`, exact: true }).waitFor();
    const compose = async (text: string) => {
      const key = { key: "Process", code: "KeyN", windowsVirtualKeyCode: 229 };
      await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
      const { length } = text;
      await cdp.send("Input.imeSetComposition", { text, selectionStart: length, selectionEnd: length });
    };

    // The page shows what is being written before it is chosen.
    for (const text of ["n", "に", "にほ", "にほん"]) {
      await compose(text);
      await shows(text);
    }
    await shot("composing");
    const list = (await page.locator(".wb-keys").boundingBox())!;
    const picture = (await canvas.boundingBox())!;
    assert.ok(Math.hypot(list.x - picture.x - 80, list.y - picture.y - 87) < 3);
    await compose("日本");
    await shows("日本");
    await cdp.send("Input.insertText", { text: "日本" });
    await page.keyboard.type("a");
    await shows("日本a");

    // Taking it back leaves nothing.
    await compose("かな");
    await shows("日本aかな");
    await compose("");
    await shows("日本a");
    await page.keyboard.type("b");
    await shows("日本ab");
  },
);
