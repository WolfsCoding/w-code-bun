// Run after build:web, and after `bun run web` in apps/mobile. The computer's built-in browser on the
// phone, with pages of this script in the Chromium the host starts. The phone's network reaches it as
// the host's own window, since the host does not open it to paired devices yet. Screenshots go to the
// folder given, or artifacts/mobile.
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { browserTools } from "../../../packages/browser/tools";
import { computer, phoneApp, phoneNetwork } from "../../fixtures/phoneApp";

const style = `<meta name="viewport" content="width=device-width"><style>
  body{margin:0;font:18px system-ui;background:#f4f6fb;color:#1b2340} body>*{position:absolute;left:20px}
  input,button,select{font:inherit;width:240px;height:48px;box-sizing:border-box}</style>`;
const pages: Record<string, string> = {
  // Fixed places, since a finger needs coordinates.
  "/": `<title>Orbit dev</title>${style}<h1 style="top:0">Projects</h1>
    <input id="q" style="top:80px" oninput="document.title='Typed '+value" onkeydown="if(event.key=='Enter')document.title='Sent '+value">
    <button style="top:140px" onclick="document.title=confirm('Remove Atlas?')?'Removed':'Kept'">Remove Atlas</button>
    <select style="top:200px" onchange="document.title='Sorted by '+value"><option>Name<option>Date</select>
    <a style="top:270px" href="/atlas">Open Atlas</a><p style="top:2000px">The end</p>
    <script>onscroll=()=>{if(scrollY>150)document.title='Scrolled'}</script>`,
  "/atlas": `<title>Atlas</title>${style}<h1>Atlas</h1>`,
};
const site = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request) =>
    new Response(pages[new URL(request.url).pathname] ?? "", {
      headers: { "content-type": "text/html" },
    }),
});
const app = await phoneApp(resolve(process.argv[2] ?? "artifacts/mobile"));
const { phone, button, row, shot, pairWith } = app;
const folder = await mkdtemp(join(tmpdir(), "wcb-browser-"));
const desk = await computer("Desk", { run: async () => {}, browser: folder });
await desk.access({ type: "network", mode: "lan" });
const { code } = await desk.access({ type: "code" });
const link = new URL(code!.links.find(({ url }) => url.startsWith("http://127.0.0.1:"))!.url);
const near = phoneNetwork(link.origin, undefined, desk.host.url);
const title = (name: string) => phone.getByRole("heading", { name, exact: true }).waitFor();
const text = (value: string | RegExp) =>
  phone.getByText(value, { exact: typeof value === "string" }).first();
const page = phone.getByLabel(/^Page: /);
const tap = (x: number, y: number) => page.click({ position: { x, y } });
const pictured = () =>
  phone.waitForFunction(() => !!document.querySelector('[aria-label^="Page: "] img'));

try {
  await phone.goto(app.url);
  await pairWith(near.url + "/pair" + link.hash, "Connect without encryption");
  await button(phone, "Connect without encryption").click();
  await row("Improve project search").click();
  await button(phone, "Menu").click();
  await row("Browser").click();
  await button(phone, "0 tabs").waitFor();
  await shot(phone, "50-start");

  await phone.getByLabel("Address").fill(String(site.port));
  await phone.getByLabel("Address").press("Enter");
  await title("Orbit dev");
  await pictured();
  await tap(100, 104);
  const keyboard = phone.getByLabel("Type into the page");
  await button(phone, "Keyboard").click();
  await keyboard.pressSequentially("atlsa");
  await title("Typed atlsa");
  await keyboard.press("Backspace");
  await keyboard.press("Backspace");
  await keyboard.pressSequentially("as");
  await title("Typed atlas");
  await keyboard.press("Enter");
  await title("Sent atlas");
  await shot(phone, "51-page");

  // The page's own messages and lists come as sheets.
  await tap(100, 164);
  await text("Remove Atlas?").waitFor();
  await shot(phone, "52-question");
  await button(phone, "OK").click();
  await title("Removed");
  await tap(100, 224);
  await row("Date").click();
  await title("Sorted by Date");

  // A finger that moves scrolls the page.
  const box = (await page.boundingBox())!;
  await phone.mouse.move(box.x + 100, box.y + 400);
  await phone.mouse.down();
  await phone.mouse.move(box.x + 100, box.y + 100, { steps: 6 });
  await phone.mouse.up();
  await title("Scrolled");

  await phone.getByLabel("Address").fill(site.url.href + "atlas");
  await phone.getByLabel("Address").press("Enter");
  await title("Atlas");
  await button(phone, "Page back").click();
  await button(phone, "Page forward").click();
  await title("Atlas");
  await button(phone, "1 tab").click();
  await row("New tab").click();
  await button(phone, "2 tabs").click();
  await shot(phone, "53-tabs");
  await row("Atlas").click();
  await title("Atlas");
  assert.equal(near.seen.filter((path) => path === "/api/browser").length, 1);

  // An agent has to ask, and the phone can stop it.
  const db = new Database(desk.database, { readonly: true });
  const { data } = db.query("SELECT data FROM projects").get() as { data: string };
  db.close();
  const { threads } = JSON.parse(data) as { threads: { id: string; title: string }[] };
  const thread = threads.find((item) => item.title === "Improve project search")!.id;
  const tools = browserTools(desk.host.browser!);
  const use = (name: string, args: object) =>
    tools.find((tool) => tool.name === name)!.call({ thread, access: "approval-required" }, args);
  const opening = use("browser_open", { url: site.url.href });
  await text("Let the agent use this page?").waitFor();
  await shot(phone, "54-agent-asks");
  await button(phone, "Allow").click();
  assert.ok(!(await opening).isError);
  await title("Orbit dev");
  const waiting = use("browser_wait", { text: "Never there", seconds: 20 });
  await button(phone, "Stop").click();
  assert.ok((await waiting).isError);
  await text(/^You stopped the agent/).waitFor();
  await button(phone, "Let it continue").click();
  await text(/^You stopped the agent/).waitFor({ state: "detached" });

  assert.deepEqual(app.errors, []);
  console.log("The browser of the phone app works.");
} catch (error) {
  await shot(phone, "failed-browser");
  console.error(app.errors);
  throw error;
} finally {
  await app.close();
  await near.close();
  await desk.close().catch(console.warn);
  await site.stop(true);
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(
    console.warn,
  );
}
