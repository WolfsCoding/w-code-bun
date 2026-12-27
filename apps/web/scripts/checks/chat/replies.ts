// Run after build:web. What an agent's reply shows: tables and how they copy, task lists,
// strikethrough, breaks and footnotes, images with their larger view,
// diagrams and math, and that raw HTML, script links and remote parts of diagrams stay out.
// Then a selected part of a reply is quoted in the draft.
// No provider is contacted. Screenshots go to the folder given, or artifacts/replies.
import { chromium } from "playwright";
import { cp, mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { draftOf, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { expandQuotes } from "@w-code/contracts/mentions";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/replies");
await mkdir(shots, { recursive: true });
const project = await fixture();
const profile = await realpath(project.profile);
const svg = (color: string, width = 320, height = 120) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${color}"/><script>window.top.hacked = 1</script></svg>`;
await cp(repoPath("docs/images/w-code.png"), join(project.root, "shots/before it.png"));
await Bun.write(join(project.root, "shots/secret.png"), "TOKEN=1");
await Bun.write(join(profile, "after.svg"), svg("seagreen", 320, 2400));
const requests: { path: string; referrer: string | null; origin: string | null }[] = [];
// Stands in for another site. It has its own port, so it is another origin.
const remote = Bun.serve({
  port: 0,
  // On Windows, keep localhost dev server discovery out of the image request assertions.
  hostname: process.platform === "win32" ? "127.0.0.2" : "127.0.0.1",
  fetch(request) {
    const { pathname } = new URL(request.url);
    requests.push({
      path: pathname,
      referrer: request.headers.get("referer"),
      origin: request.headers.get("origin"),
    });
    return new Response(svg(pathname === "/badge.svg" ? "steelblue" : "peru", 160, 40), {
      headers: { "Content-Type": "image/svg+xml" },
    });
  },
});

// A reply stops at this mark until the page was looked at.
const hold = "<<hold>>";
let release = () => {};
const table = `| File | Change | Lines |
| :--- | --- | ---: |
| \`search.ts\` | Trim, then match<br>names, tags | 12 |
| [project.ts](src/project.ts:1) | ~~Rename~~ Keep \\| as is | 1,204 |
| notes.md | Say "hello" | 3 |`;
const replies: Record<string, string> = {
  "Compare the files": `Here is what **changed**:

${table}

1. Checks
   - [x] Trim the query
   - [ ] Match tags
     - [ ] Ignore case
2. Prices went from $5 to $10[^1].

~~Rename the module~~ Keep the name.

<img src="x" onerror="window.hacked = 1"><script>window.hacked = 1</script>

[^1]: From the price list.
`,
  "Show the screenshots": `The window before, by its path in the project:

![Before](shots/before%20it.png)

After, from the temporary folder and from a server:

![After](<${join(profile, "after.svg")}>)
![Badge](${remote.url}badge.svg)

[![Linked](${remote.url}linked.svg)](https://example.com/build)

![Gone](shots/gone.png) ![Not one](shots/secret.png) ![Share](//127.0.0.1/share/a.png)

![Notes](src/project.ts)
`,
  "Draw the search": `The query goes through two steps:

\`\`\`mermaid
%%{init: {"themeCSS": "@import url(${remote.url}css); * { fill: url(${remote.url}fill) }"}}%%
flowchart LR
  A[Query] --> B{Empty?}
  B -- yes --> C[First ten]
${hold}  B -- no --> D["<img src=x onerror='window.hacked=1'>Match"]
  click C "javascript:window.hacked=1"
  click A "${remote.url}clicked"
\`\`\`

1. Each request then runs in order:

   \`\`\`mermaid
   sequenceDiagram
     User->>Search: maps
     Search-->>User: Atlas
   \`\`\`

\`\`\`mermaid
flowchart LR
  A[Broken --> B
\`\`\`
`,
  "Explain the score": `The score is $s = \\frac{m}{n}$, and it costs $5 and not $10.

$$
\\operatorname{score}(q) = \\sum_{i=1}^{n} \\begin{cases} 1 & q \\in t_i \\\\ 0 & \\text{otherwise} \\end{cases}
$$

With \\(\\alpha\\) as its weight:

\\[ s' = \\sqrt[3]{\\alpha s} \\]

Unreadable: $\\frac{1$ and $\\href{javascript:window.hacked=1}{x}$ and $\\includegraphics{${remote.url}math.png}$.
`,
};
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    const reply = Object.entries(replies).find(([prompt]) => input.prompt.endsWith(prompt))![1];
    for (const [index, half] of reply.split(hold).entries()) {
      if (index) await new Promise<void>((resolve) => (release = resolve));
      for (const part of half.match(/[^]{1,40}/g)!) emit({ type: "text", value: part });
    }
  },
});

const browser = await chromium.launch();
const errors: string[] = [];
try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 900 },
    locale: "en-US",
    reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), providers: { codex: true, claude: true } },
    });
  });
  await page.goto(host.url);

  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const answer = chat.locator(".answer").last();
  async function shot(name: string) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  const idle = () => chat.getByRole("button", { name: "Stop agent" }).waitFor({ state: "detached" });
  async function send(prompt: string) {
    await input.fill(prompt);
    await input.press("Enter");
    await chat.locator(".chat-bubble", { hasText: prompt }).waitFor();
  }
  async function ask(prompt: string) {
    await send(prompt);
    await idle();
  }
  const copied = (type: string) =>
    page.evaluate(async (type) => {
      const [item] = await navigator.clipboard.read();
      // Windows hands text back with its own line endings.
      return (await (await item.getType(type)).text()).replaceAll("\r\n", "\n");
    }, type);

  await ask("Compare the files");
  assert.deepEqual(await answer.locator("th").allInnerTexts(), ["File", "Change", "Lines"]);
  assert.equal(await answer.locator("tbody tr").count(), 3);
  assert.equal(await answer.locator("td br").count(), 1);
  assert.deepEqual(
    await answer
      .getByRole("checkbox")
      .evaluateAll((boxes) => (boxes as HTMLInputElement[]).map((box) => [box.checked, box.disabled])),
    [
      [true, true],
      [false, true],
      [false, true],
    ],
  );
  assert.deepEqual(await answer.locator("del").allInnerTexts(), ["Rename", "Rename the module"]);
  assert.match(await answer.innerText(), /from \$5 to \$10/);
  assert.equal(await answer.locator("img, script").count(), 0);
  assert.equal(await page.evaluate(() => "hacked" in window), false);
  await shot("table");

  async function copy(as: string) {
    await answer.locator("table").hover();
    await answer.locator(".chat-table > button").click();
    if (as === "Markdown") await shot("table-menu");
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await page.getByRole("menuitem", { name: "Copy as " + as }).click();
    await page.waitForFunction(() => navigator.clipboard.readText());
    await answer.getByRole("button", { name: "Copied" }).waitFor();
  }
  await copy("Markdown");
  assert.equal(await copied("text/plain"), table);
  await copy("CSV");
  assert.deepEqual(
    (await copied("text/plain")).trimEnd(),
    `File,Change,Lines
search.ts,"Trim, then match
names, tags",12
project.ts,Rename Keep | as is,"1,204"
notes.md,"Say ""hello""",3`,
  );
  await copy("HTML");
  const html = await copied("text/html");
  assert.match(html, /<table/);
  assert.doesNotMatch(html, /button|chat-|class=/);

  // The file in a cell still opens, and goes on to the editor.
  await answer.getByRole("button", { name: "project.ts" }).click();
  await page.locator(".chat-viewer").getByRole("button", { name: "Open in editor" }).click();
  await page.locator(".tab.active", { hasText: "project.ts" }).waitFor();

  await ask("Show the screenshots");
  await answer.getByRole("button", { name: "View Badge" }).waitFor();
  await answer.getByRole("button", { name: /Image unavailable · Share/ }).waitFor();
  assert.deepEqual(await answer.locator(".chat-image-missing").allInnerTexts(), [
    "Image unavailable · Gone",
    "Image unavailable · Not one",
    "Image unavailable · Share",
  ]);
  await page.waitForFunction(() => {
    const images = [...document.querySelectorAll<HTMLImageElement>(".answer img")];
    return images.length === 4 && images.every((image) => image.naturalWidth);
  });
  // The images came after the text, and the conversation still ends at its bottom.
  assert.ok(
    await chat
      .locator(".chat-log")
      .evaluate((log) => log.scrollHeight - log.clientHeight - log.scrollTop < 2),
  );
  assert.deepEqual(requests.map((request) => request.path).sort(), ["/badge.svg", "/linked.svg"]);
  assert.ok(requests.every((request) => !request.referrer && !request.origin));
  assert.equal(await answer.locator("a img").count(), 1);
  assert.equal(await answer.getByRole("button", { name: "View Linked" }).count(), 0);
  await answer.getByRole("button", { name: "Notes" }).waitFor();
  await shot("images");

  // The file turns up later.
  await cp(repoPath("docs/images/w-code.png"), join(project.root, "shots/gone.png"));
  await answer.getByRole("button", { name: /Gone/ }).click();
  await answer.getByRole("button", { name: "View Gone" }).click();
  const viewer = page.locator(".chat-viewer");
  await viewer.getByText("4 / 4").waitFor();
  await page.keyboard.press("ArrowRight");
  await viewer.getByText("1 / 4").waitFor();
  await page.waitForFunction(
    () => document.querySelector<HTMLImageElement>(".chat-viewer img")?.naturalWidth,
  );
  // How far the image goes past the start and the end of what can be seen without scrolling.
  const overflow = () =>
    viewer.locator("img").evaluate((image) => {
      const box = image.getBoundingClientRect();
      const area = image.parentElement!;
      const view = area.getBoundingClientRect();
      const at = [box.left - view.left + area.scrollLeft, box.top - view.top + area.scrollTop];
      return {
        start: Math.min(...at),
        end: Math.max(box.right - view.right, box.bottom - view.bottom),
      };
    });
  assert.ok((await overflow()).end <= 0);
  await shot("viewer");
  await page.keyboard.press("Enter");
  await viewer.getByRole("button", { name: "Fit to window" }).waitFor();
  const full = await overflow();
  assert.ok(full.end > 0 && full.start >= 0, JSON.stringify(full));
  await shot("viewer-full");
  await page.keyboard.press("Enter");
  await tip(viewer, "Next image").click();
  await viewer.getByText("2 / 4").waitFor();
  await page.waitForFunction(
    () => document.querySelector<HTMLImageElement>(".chat-viewer img")?.naturalHeight === 2400,
  );
  assert.ok((await overflow()).end <= 0);
  await tip(viewer, "Next image").click();
  await viewer.getByText("3 / 4").waitFor();
  assert.equal(await tip(viewer, "Open in browser").getAttribute("href"), remote.url + "badge.svg");
  await page.keyboard.press("Escape");
  await viewer.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => "hacked" in window), false);

  requests.length = 0;
  const chunks = () =>
    page.evaluate(
      () => performance.getEntriesByType("resource").filter(({ name }) => /chunk-/.test(name)).length,
    );
  const loaded = await chunks();
  await send("Draw the search");
  // A diagram that is still being written stays code, and nothing loads for it.
  await answer.locator("code", { hasText: "First ten" }).waitFor();
  assert.equal(await answer.locator("svg:not(.lunicon)").count(), 0);
  assert.equal(await chunks(), loaded);
  release();
  await idle();
  const diagrams = answer.locator(".chat-diagram svg");
  await answer.getByRole("alert").waitFor();
  await diagrams.nth(1).waitFor();
  assert.equal(await diagrams.count(), 2);
  assert.match(await diagrams.first().innerHTML(), /First ten/);
  assert.equal(await answer.locator("li .chat-diagram svg").count(), 1);
  assert.equal(await answer.locator(".chat-diagram").locator("a, img, image, script, style").count(), 0);
  assert.doesNotMatch(await diagrams.first().innerHTML(), /javascript:|https?:|href/i);
  await answer.locator("code", { hasText: "A[Broken" }).waitFor();
  await shot("diagrams");
  await answer.getByRole("button", { name: "View Diagram" }).first().click();
  await page.waitForFunction(
    () => document.querySelector<HTMLImageElement>(".chat-viewer img")?.naturalWidth,
  );
  await shot("diagram-viewer");
  await page.keyboard.press("Escape");
  await answer.getByRole("button", { name: "Show code" }).first().click();
  await answer.locator("code", { hasText: "First ten" }).waitFor();
  assert.equal(await diagrams.count(), 1);
  await answer.getByRole("button", { name: "Show diagram" }).first().click();
  await diagrams.nth(1).waitFor();

  await ask("Explain the score");
  assert.equal(await answer.locator("math").count(), 0);
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await settings.getByRole("switch", { name: "Render math" }).click();
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await answer.locator("math").nth(3).waitFor();
  assert.equal(await answer.locator(".chat-math math").count(), 2);
  assert.match(await answer.innerText(), /costs \$5 and not \$10/);
  assert.equal(await answer.locator("a, img, annotation").count(), 0);
  await answer.locator("code", { hasText: "\\frac{1" }).waitFor();
  await shot("math");
  assert.deepEqual(requests, []);
  assert.equal(await page.evaluate(() => "hacked" in window), false);

  await ask("Again: Compare the files");
  const quote = page.getByRole("button", { name: "Quote selection in message" });
  const draft = page.getByLabel("Message agent");
  /** Selects with the mouse from the start of one element to the end of another. */
  async function select(from: string, to: string) {
    // A list item's own box also holds its checkbox, so measure the text.
    const text = (label: string) =>
      answer.getByText(label, { exact: true }).evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el.lastChild!);
        const { x, y, width, height } = range.getBoundingClientRect();
        return { x, y, width, height };
      });
    const start = await text(from);
    const end = await text(to);
    await page.mouse.move(start.x + 1, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(end.x + end.width + 2, end.y + end.height / 2, { steps: 5 });
    assert.equal(await quote.count(), 0);
    await page.mouse.up();
  }
  await select("Trim the query", "Ignore case");
  await quote.waitFor();
  await page.screenshot({ path: join(shots, "quote.png") });
  await quote.click();
  // The space between a checkbox and its text is part of the selection.
  const items = "> Trim the query\n>  Match tags\n>  Ignore case";
  assert.equal(
    await draft.locator(".chat-mention").innerText(),
    "“Trim the query Match tags Ignore case”",
  );
  assert.equal(expandQuotes(await draftOf(draft)), items);
  await page.keyboard.type("Why both?");
  await answer.getByText("Rename the module").dblclick();
  await quote.click();
  await page.keyboard.type("Fine.");
  const both = expandQuotes(await draftOf(draft));
  const word = /> (\w+)\n\nFine\.$/.exec(both)?.[1];
  assert.ok(word && "Rename the module".includes(word));
  assert.ok(both.startsWith(items + "\n\nWhy both?\n\n> "));
  // What the user wrote and a selection across messages are not a part of one reply.
  await chat.locator(".chat-bubble > div").last().dblclick();
  assert.equal(await page.evaluate(() => getSelection()!.isCollapsed), false);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  assert.equal(await quote.count(), 0);
  await page.evaluate(() => {
    const replies = document.querySelectorAll(".answer");
    getSelection()!.setBaseAndExtent(replies[replies.length - 2], 0, replies[replies.length - 1], 1);
  });
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  assert.equal(await quote.count(), 0);
  await draft.fill("");

  assert.deepEqual(errors, []);
  console.log("Replies hold up. Screenshots in " + shots);
} finally {
  await browser.close();
  await host.close();
  await remote.stop(true);
  await rm(project.profile, { recursive: true, force: true });
}
