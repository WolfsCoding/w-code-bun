// Run after build:web. What an agent's reply shows: tables and how they copy, task lists,
// strikethrough, breaks and footnotes, and that raw HTML in it stays out.
// No provider is contacted. Screenshots go to the folder given, or artifacts/replies.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "./fixture";
import { startHost } from "../packages/host";

const shots = resolve(process.argv[2] ?? "artifacts/replies");
await mkdir(shots, { recursive: true });
const project = await fixture();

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
};
const host = startHost({
  database: project.database,
  assets: resolve("dist"),
  run: async (input, emit) => {
    const reply = Object.entries(replies).find(([prompt]) => input.prompt.endsWith(prompt))![1];
    for (const part of reply.match(/[^]{1,40}/g)!) emit({ type: "text", value: part });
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
  async function ask(prompt: string) {
    await input.fill(prompt);
    await input.press("Enter");
    await chat.locator(".chat-bubble", { hasText: prompt }).waitFor();
    await chat.getByRole("button", { name: "Stop agent" }).waitFor({ state: "detached" });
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

  // The file in a cell still opens in the editor.
  await answer.getByRole("button", { name: "project.ts" }).click();
  await page.locator(".tab.active", { hasText: "project.ts" }).waitFor();

  assert.deepEqual(errors, []);
  console.log("Replies hold up. Screenshots in " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
