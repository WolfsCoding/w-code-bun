// Run after build:web. The minimap of a long thread: its preview, going to turns with the pointer,
// its buttons, the keyboard and the two shortcuts, also to turns that are not rendered yet. And a
// thread opens again where it was left. No provider is contacted. Screenshots go to the folder
// given, or artifacts/minimap.
import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { Message, Thread } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/minimap");
await mkdir(shots, { recursive: true });
const project = await fixture();
const root = await realpath(project.root);
const talk = (turns: number, lines: number): Message[] =>
  Array.from({ length: turns * 2 }, (_, index) =>
    index % 2
      ? {
          role: "assistant",
          text: `**Answer ${(index + 1) / 2}** checks \`tags\` first.\n\n${"It trims the query, compares the names and then ranks what is left.\n\n".repeat(lines)}`,
          createdAt: index + 1,
        }
      : { role: "user", text: `Question ${index / 2 + 1} about the search?` },
  );
const db = new Database(project.database);
const saved: { threads: Thread[] } = JSON.parse(
  db.query<{ data: string }, [string]>("SELECT data FROM projects WHERE root=?").get(root)!.data,
);
const [long, short] = saved.threads;
long.messages = talk(120, 6);
Object.assign(short, { messages: talk(12, 8), tabs: [], active: "" });
db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(saved), root]);
db.close();

const host = startHost({ database: project.database, assets: repoPath("dist"), run: async () => {} });
const bindings = { previousTurn: "Alt+ArrowUp", nextTurn: "Alt+ArrowDown" };
const bound = await fetch(host.origin + "/api/preferences", {
  method: "POST",
  headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
  body: JSON.stringify(["device", { bindings }]),
});
assert(bound.ok);
const browser = await chromium.launch();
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
    const info = await response.json();
    info.providers = { codex: true, claude: true };
    await route.fulfill({ response, json: info });
  });
  await page.goto(host.url);
  const log = page.locator(".chat-log");
  const map = page.locator(".chat-minimap");
  const marks = map.locator(".chat-minimap-marks");
  const preview = map.locator(".chat-minimap-preview");
  const open = (thread: Thread) =>
    page.locator(".threadbar").getByRole("button", { name: thread.title, exact: true }).click();
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  /** How far below the top of the conversation a question is. */
  const place = (turn: number) =>
    log.evaluate(
      (el, index) => {
        const row = el.querySelector(`[data-message="${index}"]`);
        return row && Math.round(row.getBoundingClientRect().top - el.getBoundingClientRect().top);
      },
      (turn - 1) * 2,
    );
  /** Waits until a question is where the minimap puts it. */
  const at = (turn: number) =>
    page.waitForFunction(
      (index) => {
        const el = document.querySelector(".chat-log")!;
        const row = el.querySelector(`[data-message="${index}"]`);
        if (!row) return false;
        const top = row.getBoundingClientRect().top - el.getBoundingClientRect().top;
        return Math.abs(top - 24) <= 1 || (el.scrollTop === 0 && top < 60);
      },
      (turn - 1) * 2,
    );

  // A thread without open files has room beside the text, so its marks always show.
  await open(short);
  await log.locator("article").first().waitFor();
  await page.waitForFunction(() => document.querySelector('.chat-minimap[data-wide="true"]'));
  assert.equal(await marks.locator("span").count(), 12);
  assert.equal(
    await marks
      .locator('span[data-seen="true"]')
      .last()
      .evaluate((mark) => (mark as HTMLElement).style.top),
    "100%",
  );
  const box = (await marks.boundingBox())!;
  const point = (turn: number, turns: number) => box.y + (box.height * (turn - 1)) / (turns - 1);
  await page.mouse.move(box.x + 6, point(5, 12));
  await preview.getByText("Question 5 about the search?").waitFor();
  await preview.getByText("Answer 5 checks tags first.").waitFor();
  await shot("wide");
  await page.mouse.click(box.x + 6, point(5, 12));
  await at(5);
  await tip(map, "Previous turn").click();
  await at(4);
  await tip(map, "Next turn").click();
  await at(5);
  await page.keyboard.press("Alt+ArrowDown");
  await at(6);
  await page.keyboard.press("Alt+ArrowUp");
  await at(5);

  // The keyboard goes through the previews first.
  await page.mouse.move(700, 5);
  await marks.focus();
  await page.keyboard.press("ArrowDown");
  await preview.getByText("Question 6 about the search?").waitFor();
  await page.keyboard.press("Home");
  await preview.getByText("Question 1 about the search?").waitFor();
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "detached" });
  await page.keyboard.press("End");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await at(2);

  // Leaving in the middle of a reply and coming back changes nothing on screen.
  await log.evaluate((el) => el.scrollBy(0, 333));
  const left = await place(2);
  await open(long);
  await log.getByText("Question 120 about the search?").waitFor();
  assert.ok(await log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 2));
  await open(short);
  await log.getByText("Question 2 about the search?").waitFor();
  assert.ok(Math.abs((await place(2))! - left!) <= 1, `${await place(2)} is not ${left}`);
  await tip(page, "Scroll to bottom").waitFor();

  // Beside the editor there is little room. The marks show when the pointer is at the edge.
  await open(long);
  await log.getByText("Question 120 about the search?").waitFor();
  assert.equal(await map.getAttribute("data-wide"), "false");
  assert.equal(await map.evaluate((el) => getComputedStyle(el).opacity), "0");
  const strip = (await marks.boundingBox())!;
  await page.mouse.move(strip.x + 3, strip.y + (strip.height * 9) / 119);
  await preview.getByText("Question 10 about the search?").waitFor();
  assert.equal(await map.evaluate((el) => getComputedStyle(el).opacity), "1");
  await shot("narrow");
  // That question is not rendered yet.
  assert.equal(await place(10), null);
  await page.mouse.click(strip.x + 3, strip.y + (strip.height * 9) / 119);
  await at(10);
  await open(short);
  await log.getByText("Question 2 about the search?").waitFor();
  await open(long);
  await at(10);

  // A thread left at its end opens there.
  await tip(page, "Scroll to bottom").click();
  await open(short);
  await log.getByText("Question 2 about the search?").waitFor();
  await open(long);
  await log.getByText("Question 120 about the search?").waitFor();
  assert.ok(await log.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop < 2));

  await open(short);
  await page.evaluate(() => document.querySelector(".workbench")!.setAttribute("data-theme", "light"));
  await page.mouse.move(box.x + 6, point(3, 12));
  await preview.waitFor();
  await shot("light");
  await page.setViewportSize({ width: 620, height: 700 });
  await shot("small-window");
  assert.deepEqual(errors, []);
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
console.log("The minimap and the kept place passed. Screenshots: " + shots);
