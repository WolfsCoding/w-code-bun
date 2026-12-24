// Run after build:web. Zooms a page of the built-in browser, finds text on it and loads it anew.
import assert from "node:assert/strict";
import { html, inBrowserPane } from "../../fixtures/browserPane";

const page = `<!doctype html><title>Orbit</title><style>*{margin:0}
  body{font:16px/1.5 system-ui;background:#f4f6fb;color:#1c2330;padding:24px}
  button{position:fixed;right:0;bottom:0;width:80px;height:40px;border:0;background:#0a7d4f;color:#fff}h1{font-size:28px}p{max-width:60ch}</style>
  <h1>Orbit planner</h1><p>Plan an orbit, share the <b>orb</b>it and compare it with others.</p>
  <p style="margin-top:1800px">The last orbit is far below.</p>
  <button onclick="document.title='Pressed'">Corner</button><script>
  const load=sessionStorage.load=+(sessionStorage.load??0)+1;
  const tell=()=>document.title='Load '+load+' at '+Math.round(devicePixelRatio*100)+'%'+(scrollY>500?', below':'');
  onresize=onscroll=tell;tell()</script>`;
const cached: (string | null)[] = [];

await inBrowserPane(
  "view",
  (request, { pathname }) => {
    if (pathname !== "/") return;
    cached.push(request.headers.get("cache-control"));
    return html(page);
  },
  async ({ page, pane, canvas, button, go, painted, shows, shot }) => {
    const title = (name: string) => pane.getByRole("tab", { name, exact: true }).waitFor();
    const corner = async () => {
      const box = (await canvas.boundingBox())!;
      await shows(box.width - 30, box.height - 6, [10, 125, 79]);
      await canvas.click({ position: { x: box.width - 30, y: box.height - 6 } });
    };
    const chip = (percent: number) => button(`Zoom ${percent}%`);
    await go("/", "Load 1 at 100%");

    // The page is laid out anew, and what is pressed is what is seen.
    await canvas.click({ position: { x: 200, y: 200 } });
    await page.keyboard.press("Control+=");
    await page.keyboard.press("Control+=");
    await title("Load 1 at 125%");
    await chip(125).waitFor();
    await painted();
    await corner();
    await title("Pressed");
    await shot("zoomed", { looks: true });
    await title("Load 1 at 125%");
    await button("Pick an element").click();
    await pane.getByRole("button", { name: "Pick an element", pressed: true }).waitFor();
    await canvas.click({ position: { x: 80, y: 60 } });
    await page.getByText("h1 · Orbit planner").waitFor();
    await shot("picked");
    await canvas.focus();
    await page.keyboard.press("Control+-");
    await title("Load 1 at 110%");
    await canvas.hover({ position: { x: 200, y: 200 } });
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -100);
    await page.keyboard.up("Control");
    await title("Load 1 at 125%");
    await chip(125).click();
    await title("Load 1 at 100%");
    await chip(125).waitFor({ state: "detached" });

    // The same shortcut as in the chat finds on the page while the page has the focus.
    await canvas.click({ position: { x: 200, y: 200 } });
    await page.keyboard.press("Control+f");
    const find = pane.getByRole("search", { name: "Find on page" });
    const count = (text: string) => find.getByRole("status").getByText(text, { exact: true }).waitFor();
    await page.keyboard.type("orbit");
    await count("1/4");
    await shot("find", { looks: true });
    await page.keyboard.press("Shift+Enter");
    await count("4/4");
    await title("Load 1 at 100%, below");
    await page.keyboard.press("Enter");
    await count("1/4");
    await title("Load 1 at 100%");
    await find.getByRole("textbox").fill("comet");
    await count("0/0");
    await page.keyboard.press("Escape");
    await find.waitFor({ state: "detached" });

    await button("More").click();
    await shot("more");
    const more = page.getByRole("menu", { name: "More" });
    await more.getByRole("menuitem", { name: "Hard reload" }).click();
    await title("Load 2 at 100%");
    assert.equal(cached.at(-1), "no-cache");

    // A narrow panel keeps the address readable and puts its other buttons into the menu.
    await page.setViewportSize({ width: 1000, height: 700 });
    await button("Pick an element").waitFor({ state: "detached" });
    await button("More").click();
    await shot("more-narrow");
    await more.getByRole("menuitem", { name: "Zoom in" }).click();
    await title("Load 2 at 110%");
  },
);
