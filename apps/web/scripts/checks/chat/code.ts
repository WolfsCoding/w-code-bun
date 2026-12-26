// Run after build:web. Code blocks in a reply: their colors, the file they name, running a command
// in the terminal, and how smooth a long block streams in. No provider is contacted.
// Screenshots go to the folder given, or artifacts/code.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/code");
await mkdir(shots, { recursive: true });
const project = await fixture();

const search = `// Trims the query first.
export function search(query: string, limit = 10) {
  const term = query.trim().toLowerCase();

  return term ? projects.filter((project) => matches(project, term)) : projects.slice(0, limit);
}
`;
const long = Array.from(
  { length: 1500 },
  (_, index) =>
    `export const part${index} = (query: string) => query.trim() + "${index}"; // ${index}\n`,
).join("");
const hold = "<<hold>>";
let release = () => {};
const replies: Record<string, string> = {
  "Show the code": `The new search:

\`\`\`ts title="src/search.ts"
${search}\`\`\`

Its change and a script:

\`\`\`diff
@@ -1,2 +1,2 @@
-const term = query;
+const term = query.trim();
 return term;
\`\`\`

\`\`\`python
# Counts the tags
def count(tags: list[str]) -> int:
    return len(set(tags))
\`\`\`

\`\`\`
plain "text" for you
\`\`\`
`,
  "How do I run it": `Print the marker:

\`\`\`powershell
echo "marker $(40 + 2)"
${hold}\`\`\`

Or both:

\`\`\`bash
cd src
ls
\`\`\`
`,
  "Write all of it": "```ts\n" + long + "```\n",
};
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  terminal: true,
  run: async (input, emit) => {
    const reply = Object.entries(replies).find(([prompt]) => input.prompt.endsWith(prompt))![1];
    const [size, pause] = reply.includes(long) ? [200, 4] : [40, 0];
    for (const [index, half] of reply.split(hold).entries()) {
      if (index) await new Promise<void>((resolve) => (release = resolve));
      for (const part of half.match(new RegExp(`[^]{1,${size}}`, "g"))!) {
        emit({ type: "text", value: part });
        if (pause) await Bun.sleep(pause);
      }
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
  page.setDefaultTimeout(8000);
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
  const block = (index: number) => answer.locator(".chat-code").nth(index);
  const stop = chat.getByRole("button", { name: "Stop agent" });
  async function shot(name: string) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  async function send(prompt: string) {
    await input.fill(prompt);
    await input.press("Enter");
    await chat.locator(".chat-bubble", { hasText: prompt }).waitFor();
  }
  const theme = (name: string) =>
    page.evaluate((name) => {
      document.querySelector<HTMLElement>(".workbench")!.dataset.theme = name;
    }, name);

  await send("Show the code");
  await stop.waitFor({ state: "detached" });
  const colors = (index: number) =>
    block(index)
      .locator("code [class^=we-]")
      .evaluateAll((spans) =>
        Object.fromEntries(spans.map((span) => [span.textContent, getComputedStyle(span).color])),
      );
  const code = await colors(0);
  assert.equal(code["export"], code["return"]);
  assert.equal(new Set([code["export"], code["search"], code["string"], code["10"]]).size, 4);
  assert.equal(
    await block(0)
      .locator("code")
      .evaluate((element) => element.textContent),
    search,
  );
  assert.equal(await block(0).locator(".row small").innerText(), "src/search.ts");
  assert.equal(await block(0).locator(".row small img").count(), 1);
  const change = await colors(1);
  assert.notEqual(change["-const term = query;\n"], change["+const term = query.trim();\n"]);
  assert.equal(await block(2).locator(".row small").innerText(), "python");
  assert.equal(await block(3).locator("code [class^=we-]").count(), 0);
  assert.equal(await answer.getByRole("button", { name: "Run in terminal" }).count(), 0);
  await block(0).getByRole("button", { name: "Copy code" }).click();
  await block(0).getByRole("button", { name: "Copied" }).waitFor();
  assert.equal(
    (await page.evaluate(() => navigator.clipboard.readText())).replaceAll("\r\n", "\n"),
    search.trimEnd(),
  );
  await shot("colors");
  await theme("light");
  assert.notEqual((await colors(0))["export"], code["export"]);
  await shot("colors-light");
  await theme("midnight");
  await page.keyboard.press("Control+b");
  await page.setViewportSize({ width: 420, height: 800 });
  await shot("colors-narrow");
  await page.setViewportSize({ width: 1450, height: 900 });

  await send("How do I run it");
  const run = answer.getByRole("button", { name: "Run in terminal" });
  await answer.locator("code", { hasText: "marker" }).waitFor();
  // The rest of a command could still be on its way.
  assert.equal(await run.count(), 0);
  release();
  await stop.waitFor({ state: "detached" });
  assert.equal(await run.count(), 1);
  await shot("run");
  await run.click();
  await page.locator(".term-tab", { hasText: "Chat code block" }).waitFor();
  if (process.platform === "win32")
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".term-session .xterm-rows > div")].some(
          (row) => row.textContent!.replaceAll("\u00a0", " ").trim() === "marker 42",
        ),
      undefined,
      { timeout: 20_000 },
    );
  await shot("terminal");
  await page.keyboard.press("Control+j");

  await send("Write all of it");
  await stop.waitFor();
  const frames = await page.evaluate(
    () =>
      new Promise<number[]>((done) => {
        const frames: number[] = [];
        let last = performance.now();
        const frame = (now: number) => {
          frames.push(now - last);
          last = now;
          if (document.querySelector('[aria-label="Stop agent"]')) requestAnimationFrame(frame);
          else done(frames);
        };
        requestAnimationFrame(frame);
      }),
  );
  frames.sort((a, b) => a - b);
  const share = (part: number) => Math.round(frames[Math.floor((frames.length - 1) * part)]);
  console.log(
    `Streaming ${long.length} characters of code: ${frames.length} frames, median ${share(0.5)} ms, ` +
      `95% within ${share(0.95)} ms, slowest ${share(1)} ms.`,
  );
  assert.ok(share(0.95) <= 50, "The page stutters while code streams in.");
  assert.equal(
    await block(0)
      .locator("code")
      .evaluate((element) => element.textContent),
    long,
  );
  // The code is painted in pieces, which must not show in what a selection copies.
  const selected = await block(0)
    .locator("code")
    .evaluate((element) => {
      getSelection()!.selectAllChildren(element);
      return getSelection()!.toString();
    });
  assert.equal(selected.trimEnd(), long.trimEnd());
  await shot("long");
  // However far one reads, the button to copy it all stays in view.
  await block(0)
    .getByRole("button", { name: "Copy code" })
    .evaluate((button) => {
      const log = button.closest(".chat-log")!;
      const code = button.closest(".chat-code")!;
      log.scrollTop += code.getBoundingClientRect().top - log.getBoundingClientRect().top + 2000;
      const { x, y, width, height } = button.getBoundingClientRect();
      if (!button.contains(document.elementFromPoint(x + width / 2, y + height / 2)))
        throw Error("The copy button scrolled away.");
    });
  await shot("long-scrolled");

  // Slowly scrolling up while text arrives is not pulled back to the end.
  await send("Once more: Write all of it");
  await block(0).locator("code", { hasText: "part40 " }).waitFor();
  const log = chat.locator(".chat-log");
  const top = () => log.evaluate((el) => el.scrollTop);
  const slowly = async () => {
    for (let i = 0; i < 20; i++) await page.mouse.wheel(0, -6);
    return await top();
  };
  await log.hover();
  // The end moves on until the first step arrives.
  const from = await slowly();
  const wentUp = from - (await slowly());
  assert.ok(await stop.isVisible());
  assert.ok(wentUp > 60, `The conversation went ${wentUp} px up instead of about 120.`);
  await chat.getByRole("button", { name: "Scroll to bottom" }).waitFor();

  assert.deepEqual(errors, []);
  console.log("Code blocks hold up. Screenshots in " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
