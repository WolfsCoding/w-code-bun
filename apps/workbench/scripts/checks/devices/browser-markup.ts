// Marks up a page for the agent in the running workbench: elements, a region, a drawing, a comment
// and styles that are tried out and taken back.
import assert from "node:assert/strict";
import { html, inBrowserPane } from "@w-code/testing/browserPane";

const site = html(`<!doctype html><title>Orbit planner</title><style>
  *{margin:0;box-sizing:border-box}html{color-scheme:light dark}
  body{font:15px/1.5 system-ui;background:#f4f6f9;color:#1d2530;height:1600px}
  h1{position:absolute;top:70px;left:40px;font-size:26px}
  button{position:absolute;top:130px;left:40px;width:130px;height:36px;border:0;border-radius:8px;
    background:rgb(43,122,196);color:#fff;font:inherit}
  button+button{left:190px;background:rgb(120,130,145)}
  p{position:absolute;top:190px;left:40px;width:300px}
</style><h1>Orbit planner</h1><button onclick="document.title='Clicked'">Add orbit</button>
<button>Cancel</button><p>Three orbits share the window at 14:20.</p>`);

await inBrowserPane(
  "markup",
  () => site.clone(),
  async ({ page, pane, canvas, button, go, shows, shot }) => {
    await go("/", "Orbit planner");
    const layer = pane.getByRole("application", { name: "Page to mark up" });
    const note = pane.getByRole("form", { name: "What to change" });
    const comment = note.getByRole("textbox", { name: "Comment" });
    const marks = (count: number) =>
      page.waitForFunction(
        (count) => document.querySelectorAll(".wb-marks g, .wb-marks polyline").length === count,
        count,
      );
    const press = async (x: number, y: number, modifiers: "Shift"[] = []) =>
      layer.click({ position: { x, y }, modifiers });
    async function drag(from: [number, number], ...to: [number, number][]) {
      const box = (await layer.boundingBox())!;
      await page.mouse.move(box.x + from[0], box.y + from[1]);
      await page.mouse.down();
      for (const [x, y] of to) await page.mouse.move(box.x + x, box.y + y, { steps: 5 });
      await page.mouse.up();
    }
    const chip = (name: string) =>
      page.locator(".chat-files").getByRole("button", { name, exact: true });
    const blue: [number, number, number] = [43, 122, 196];

    // One element and Enter, without a word.
    await button("Mark up the page").click();
    await layer.hover({ position: { x: 60, y: 146 } });
    await layer.locator("[data-hover]").waitFor();
    await shot("hover");
    await press(60, 146);
    await marks(1);
    await page.keyboard.press("Enter");
    await chip("button · Add orbit").waitFor();
    await layer.waitFor({ state: "detached" });
    await pane.getByRole("tab", { name: "Orbit planner", exact: true }).waitFor();

    // A page that scrolls takes the outlines along.
    await button("Mark up the page").click();
    await press(60, 146);
    await marks(1);
    const top = () =>
      layer.locator("g rect").evaluate((rect) => Math.round(Number(rect.getAttribute("y"))));
    assert.equal(await top(), 130);
    await layer.hover({ position: { x: 300, y: 400 } });
    await page.mouse.wheel(0, 60);
    await page.waitForFunction(
      () => Number(document.querySelector(".wb-marks g rect")!.getAttribute("y")) < 75,
    );
    await page.mouse.wheel(0, -600);
    await page.waitForFunction(
      () => Number(document.querySelector(".wb-marks g rect")!.getAttribute("y")) === 130,
    );

    // Styles show on the page at once.
    await button("Styles").click();
    await note.getByRole("spinbutton", { name: "Width", exact: true }).fill("150");
    await note.getByRole("spinbutton", { name: "Radius" }).fill("18");
    await note.getByRole("button", { name: "Background color" }).click();
    await page.getByRole("button", { name: "#22c55e" }).click();
    await page.keyboard.press("Escape");
    await shows(60, 160, blue);
    await note.getByRole("button", { name: "Background color" }).click();
    await page.getByRole("button", { name: "#22c55e" }).click();
    await page.keyboard.press("Enter");
    await shows(60, 160, [34, 197, 94]);
    await shot("styles", { looks: true });
    await button("Styles").click();

    // More elements, an empty region and a drawing go into the same message.
    await press(250, 146, ["Shift"]);
    await marks(2);
    await comment.fill("Give both the same height");
    await pane.getByRole("button", { name: /^Mark a region/ }).click();
    await drag([30, 185], [350, 225]);
    await marks(3);
    await drag([380, 60], [430, 110]);
    await page.waitForFunction(() => document.querySelectorAll(".wb-marks > rect").length === 1);
    await pane.getByRole("button", { name: "Draw", exact: true }).click();
    await drag([200, 100], [260, 80], [330, 110], [300, 160]);
    await marks(4);
    await drag([20, 300], [60, 330]);
    await marks(5);
    await pane.getByRole("button", { name: "Remove a mark" }).click();
    await press(20, 300);
    await marks(4);
    assert.equal(await comment.inputValue(), "Give both the same height");
    await shot("marked", { looks: true });
    await note.getByRole("button", { name: "Attach" }).click();
    await chip("3 elements, 1 region, 1 drawing").waitFor();
    await shows(60, 160, blue);
    const picture = chip("3 elements, 1 region, 1 drawing").locator("img");
    const source = (await picture.getAttribute("src"))!;
    assert.ok(source.startsWith("data:image/webp;base64,"), source.slice(0, 40));
    await Bun.write("artifacts/browser/markup/sent.webp", await (await fetch(source)).arrayBuffer());

    // Escape gives everything up, and the page has the keyboard and pointer again.
    await button("Mark up the page").click();
    await press(60, 146);
    await marks(1);
    await page.keyboard.press("Escape");
    await layer.waitFor({ state: "detached" });
    await canvas.click({ position: { x: 60, y: 146 } });
    await pane.getByRole("tab", { name: "Clicked", exact: true }).waitFor();

    // A page that loads again has forgotten its marks.
    await button("Mark up the page").click();
    await press(60, 146);
    await marks(1);
    await button("Reload").click();
    await layer.waitFor({ state: "detached" });
  },
);
