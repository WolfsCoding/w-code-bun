// Run after build:web. A thread of 400 long messages: find in thread, with matches in messages that
// are not rendered yet, in folded text and in formatted words, and how smooth a long reply streams
// in below it. No provider is contacted. Screenshots go to the folder given, or artifacts/long-thread.
import { chromium } from "playwright";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import type { Message, Thread } from "@w-code/contracts";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/long-thread");
await mkdir(shots, { recursive: true });
const project = await fixture();
const root = await realpath(project.root);

const section = (index: number) => `## Part ${index}

The search trims the query, then checks **names** and \`tags\` in order ${index}. See [search.ts](src/search.ts:${(index % 27) + 1}).

| Field | Weight | Notes |
| --- | ---: | --- |
| name | ${index} | exact |
| tag | ${index * 2} | any case |

- [x] Trim
- [ ] Rank by $w_{${index}} = \\frac{1}{${index + 1}}$

\`\`\`ts
export const part${index} = (query: string) => query.trim().toLowerCase();
\`\`\`
`;
const messages: Message[] = Array.from({ length: 400 }, (_, index) =>
  index % 2
    ? { role: "assistant", text: [section(index), section(index + 1)].join("\n"), createdAt: index + 1 }
    : { role: "user", text: `Question ${index}: what about part ${index}?` },
);
const add = (index: number, text: string) => (messages[index].text += "\n\n" + text);
add(11, "The comet is mentioned here first.");
add(151, "A **co**met in bold and a [Comet](https://example.com/comet) as a link.");
messages[350].text = "Line\n".repeat(30) + "The comet is at the end of a long question.";
add(391, "| Wide | Table |\n| - | - |\n| the comet\\|cell | x |\n\nNot a com\n\net.");
messages[397] = {
  role: "assistant",
  text: "Done.",
  createdAt: 1,
  finishedAt: 5000,
  answerStepIndex: 1,
  workMessages: [{ stepIndex: 0, text: "Looking for the comet." }],
  steps: [{ id: "read", name: "Read", detail: "comet.ts", status: "completed" }],
} as Message;

const db = new Database(project.database);
const saved: { threads: Thread[] } = JSON.parse(
  db.query<{ data: string }, [string]>("SELECT data FROM projects WHERE root=?").get(root)!.data,
);
saved.threads[0].messages = messages;
db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(saved), root]);
db.close();

// About as fast as a provider writes at its best: 40 characters every 8 ms.
const reply = Array.from({ length: 60 }, (_, index) => section(1000 + index)).join("\n");
let replied = 0;
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async (_, emit) => {
    for (const part of reply.match(/[^]{1,40}/g)!) {
      emit({ type: "text", value: part });
      await Bun.sleep(8);
    }
    if (replied++) emit({ type: "text", value: "\nThe last comet." });
  },
});

const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
const errors: string[] = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1450, height: 900 },
    locale: "en-US",
    reducedMotion: "reduce",
  });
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
  const log = chat.locator(".chat-log");
  await log.locator("article").first().waitFor();
  assert.ok((await log.locator("article").count()) <= 80);
  const shot = (name: string) => page.screenshot({ path: join(shots, name + ".png") });

  // The track must reach the bottom even as the composer grows, with the last reply above it.
  const checkTrack = () =>
    page.waitForFunction(() => {
      const log = document.querySelector(".chat-log")!;
      const pane = log.closest(".agent-chat")!;
      const track = log.getBoundingClientRect();
      const last = log.lastElementChild!.getBoundingClientRect();
      const composer = pane.querySelector(".chat-compose")!.getBoundingClientRect();
      return (
        log.scrollHeight > log.clientHeight &&
        Math.abs(track.bottom - pane.getBoundingClientRect().bottom) < 1 &&
        document.elementFromPoint(track.right - 3, track.bottom - 8) === log &&
        last.bottom <= composer.top &&
        last.bottom > composer.top - 24
      );
    });
  await log.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await checkTrack();
  const input = page.getByLabel("Message agent");
  const before = await chat.locator(".chat-compose").evaluate((el) => el.clientHeight);
  await input.fill("More context\n".repeat(6));
  await page.waitForFunction(
    (height) => document.querySelector(".chat-compose")!.clientHeight > height,
    before,
  );
  await checkTrack();
  await shot("full-track");
  const track = (await log.boundingBox())!;
  const right = track.x + track.width - 3;
  const bottom = track.y + track.height;
  await page.mouse.move(right, bottom - 8);
  await page.mouse.down();
  await page.mouse.move(right, bottom - 100, { steps: 5 });
  await page.mouse.up();
  await tip(chat, "Scroll to bottom").click();
  await checkTrack();
  await input.fill("");
  await checkTrack();

  /** Streams the long reply and measures the time between frames. */
  async function stream(when: string) {
    await page.getByLabel("Message agent").fill("Write the long answer");
    await page.getByLabel("Message agent").press("Enter");
    await chat.getByRole("button", { name: "Stop agent" }).waitFor();
    // Playwright looks through the whole page while it waits for an element, which costs frames.
    const frames = await page.evaluate(
      () =>
        new Promise<number[]>((done) => {
          const frames: number[] = [];
          let last = performance.now();
          let after = 0;
          const frame = (now: number) => {
            frames.push(now - last);
            last = now;
            if (!document.querySelector('[aria-label="Stop agent"]')) after++;
            if (after < 20) requestAnimationFrame(frame);
            else done(frames);
          };
          requestAnimationFrame(frame);
        }),
    );
    frames.sort((a, b) => a - b);
    const share = (part: number) => Math.round(frames[Math.floor((frames.length - 1) * part)]);
    console.log(
      `Streaming ${when}: ${frames.length} frames, median ${share(0.5)} ms, ` +
        `95% within ${share(0.95)} ms, slowest ${share(1)} ms.`,
    );
    assert.ok(share(0.95) <= 50, "The page stutters while a reply streams in.");
  }
  await stream("on its own");

  // The editor keeps its own find.
  const bar = page.getByRole("search", { name: "Find in thread" });
  await page.locator(".editor-pane textarea").first().focus();
  await page.keyboard.press("Control+f");
  await page.getByRole("textbox", { name: "Find", exact: true }).waitFor();
  assert.equal(await bar.count(), 0);
  await page.keyboard.press("Escape");

  await page.getByLabel("Message agent").focus();
  await page.keyboard.press("Control+f");
  const field = bar.getByRole("textbox");
  const count = bar.locator("small");
  const at = (label: string) => count.getByText(label, { exact: true }).waitFor();
  /** The current match, and whether it can be seen. */
  const current = () =>
    page.evaluate(() => {
      const [match] = CSS.highlights.get("chat-find-active")!;
      const range = document.createRange();
      range.setStart(match.startContainer, match.startOffset);
      range.setEnd(match.endContainer, match.endOffset);
      const box = range.getBoundingClientRect();
      const view = document.querySelector(".chat-stream")!.getBoundingClientRect();
      return {
        text: range.toString(),
        near: match.startContainer
          .parentElement!.closest("p, td, .chat-bubble > div")!
          .textContent!.slice(-60),
        seen: box.height > 0 && box.top >= view.top && box.bottom <= view.bottom,
      };
    });
  const expect = async (label: string, text: string, near: RegExp) => {
    await at(label);
    const now = await current();
    assert.equal(now.text, text);
    assert.match(now.near, near);
    assert.ok(now.seen, label + " is out of view");
  };

  assert.ok(await field.evaluate((input) => document.activeElement === input));
  await field.fill("nowhere to be found");
  await at("No matches");
  assert.ok(await tip(bar, "Next match").isDisabled());
  // Six matches, three of them in messages that are not rendered.
  await field.fill("  COMET ");
  await expect("6/6", "comet", /Looking for the comet/);
  await shot("find-progress");
  await field.press("Shift+Enter");
  await expect("5/6", "comet", /the comet\|cell/);
  await shot("find-table");
  await field.press("Shift+Enter");
  await expect("4/6", "comet", /end of a long question/);
  await field.press("Shift+Enter");
  await expect("3/6", "Comet", /as a link/);
  await tip(bar, "Previous match").click();
  await expect("2/6", "comet", /in bold/);
  await tip(bar, "Previous match").click();
  await expect("1/6", "comet", /mentioned here first/);
  await shot("find-first");
  await tip(bar, "Previous match").click();
  await expect("6/6", "comet", /Looking for/);
  await tip(bar, "Next match").click();
  await expect("1/6", "comet", /mentioned here first/);

  // Matches count up while a reply streams in, and the page stays smooth.
  await stream("with find open and most of the thread rendered");
  await count.getByText(/\/7$/).waitFor();
  await page.keyboard.press("Control+f");
  assert.ok(await field.evaluate((input) => input === document.activeElement));
  await page.keyboard.press("Escape");
  await bar.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => CSS.highlights.has("chat-find")), false);

  // A selected word starts the search at its own message, even with earlier matches.
  await log.getByText("Looking for the comet.", { exact: true }).evaluate((el) => {
    const node = el.firstChild!;
    const start = node.textContent!.indexOf("comet");
    window.getSelection()!.setBaseAndExtent(node, start, node, start + 5);
  });
  await page.keyboard.press("Control+f");
  await expect("6/7", "comet", /Looking for the comet/);
  assert.equal(await field.inputValue(), "comet");
  await field.press("Enter");
  await expect("7/7", "comet", /The last comet/);
  await field.press("Escape");

  assert.deepEqual(errors, []);
  console.log("Find in thread and streaming hold up. Screenshots in " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
