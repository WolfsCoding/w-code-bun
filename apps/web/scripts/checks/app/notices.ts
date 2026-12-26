// Run after build:web. Threads finish, ask and fail while another one is open: each says so in the
// corner, errors stay, and "Open thread" goes there. The agent is scripted. Screenshots go to the
// folder given, or artifacts/notices.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { inLight, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/notices");
await mkdir(shots, { recursive: true });
const project = await fixture();
const steps = new Map<string, () => void>();
/** Each turn waits for the check to end it. */
const end = (name: string) => steps.get(name)!();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    const asked = input.prompt.split("\n").at(-1)!;
    emit({ type: "status", value: "running" });
    emit({ type: "text", value: "Working on it. " });
    await new Promise<void>((go) => {
      steps.set(asked, go);
      input.signal?.addEventListener("abort", () => go());
    });
    if (asked === "Ask") await input.ask?.({ id: "r", name: "Bash", detail: "bun test" });
    if (asked === "Fail") throw Error("The model is overloaded");
    emit({ type: "text", value: "Done." });
  },
});
const { origin, hash } = new URL(host.url);
await fetch(origin + "/api/preferences", {
  method: "POST",
  headers: { origin, authorization: "Bearer " + hash.slice(1) },
  body: JSON.stringify(["device", { notifications: true }]),
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const bar = page.getByRole("complementary", { name: "Threads" });
  const row = (title: string) => bar.locator(".tb-row", { hasText: title });
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const notices = page.locator(".notice");
  const notice = (text: string) => notices.filter({ hasText: text });
  const gone = (text: string) => notice(text).waitFor({ state: "detached" });
  const [search, shortcuts, feed, dark, tags] = [
    "Improve project search",
    "Add keyboard shortcuts",
    "Build the activity feed",
    "Refine dark mode",
    "Organize project tags",
  ];
  const at = (title: string) => row(title).locator('[aria-current="page"]').waitFor();
  async function start(title: string, text: string) {
    await row(title).click();
    await at(title);
    await input.fill(text);
    await input.press("Enter");
    await chat.getByText("Working on it.").last().waitFor();
  }
  async function shot(name: string) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }

  await start(shortcuts, "Finish");
  await start(feed, "Ask");
  await start(dark, "Fail");
  await start(tags, "Finish here");
  // The user sees this one end.
  end("Finish here");
  await chat.getByText("Done.").waitFor();
  assert.equal(await notices.count(), 0);

  end("Finish");
  await notice(shortcuts + " finished").waitFor();
  end("Ask");
  await notice(feed + " needs approval").waitFor();
  end("Fail");
  await notice(dark + " failed").waitFor();
  await shot("threads");
  await inLight(page, host.url, () => shot("threads-narrow"));

  // They keep off the message box, and are in the corner when there is room beside it.
  const size = page.viewportSize()!;
  const floor = async (width: number, chatWidth: string) => {
    await page.setViewportSize({ ...size, width });
    return page.evaluate((chatWidth) => {
      const app = document.querySelector<HTMLElement>(".workbench")!;
      const before = app.style.getPropertyValue("--chat-width");
      app.style.setProperty("--chat-width", chatWidth);
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const card = box(".notice:last-child").bottom;
      const gaps = {
        box: Math.round(box(".agent-chat .composer").top - card),
        pane: Math.round(box(".agent-chat").bottom - card),
      };
      app.style.setProperty("--chat-width", before);
      return gaps;
    }, chatWidth);
  };
  assert.equal((await floor(1450, "672px")).box, 16);
  assert.equal((await floor(1900, "672px")).pane, 14);
  await shot("threads-wide");
  assert.equal((await floor(1900, "1024px")).box, 16);
  assert.equal((await floor(1900, "100cqw")).box, 16);
  await page.setViewportSize(size);

  // The buttons show while the pointer is on the notice.
  const opacity = () =>
    notice(shortcuts)
      .getByRole("button")
      .evaluateAll((buttons) => buttons.map((button) => getComputedStyle(button).opacity));
  assert.deepEqual(await opacity(), ["0", "0"]);
  // Good news leaves by itself, unless the pointer is on it. What needs the user stays.
  await notice(shortcuts).hover();
  assert.deepEqual(await opacity(), ["1", "1"]);
  await shot("hover");
  await page.clock.runFor(10_000);
  assert.equal(await notices.count(), 3);
  await input.hover();
  await page.clock.runFor(5000);
  await gone(shortcuts);
  await page.clock.runFor(60_000);
  assert.equal(await notices.count(), 2);

  // Opening the thread is reading its notice, with the button or without.
  await notice(feed).getByRole("button", { name: "Open thread" }).click();
  await gone(feed);
  await at(feed);
  await row(dark).click();
  await gone(dark);
  await row(feed).click();
  await chat.getByRole("button", { name: "Approve", exact: true }).click();
  await chat.getByText("Done.").waitFor();

  // Errors stay until the user closes them. The same one is not listed twice.
  let failure = "The gateway is down";
  await page.route("**/api/generateTitle", (route) => route.fulfill({ status: 500, body: failure }));
  async function retitle() {
    const answered = page.waitForResponse("**/api/generateTitle");
    await tip(page, "Thread actions").click();
    await page.getByRole("menuitem", { name: "More", exact: true }).click();
    await page.getByText("Regenerate title", { exact: true }).click();
    await answered;
  }
  await retitle();
  await notice("The gateway is down").waitFor();
  await retitle();
  failure = "The plan has no title model, so pick another one under Settings → Text generation";
  await retitle();
  await notice("The plan has no title model").waitFor();
  assert.equal(await notices.count(), 2);
  await page.clock.runFor(60_000);
  await shot("errors");
  await notice("The gateway is down").getByRole("button", { name: "Dismiss" }).click();
  await gone("The gateway is down");
  assert.equal(await notices.count(), 1);
  await notices.getByRole("button", { name: "Dismiss" }).click();
  assert.equal(await notices.count(), 0);

  // Whoever stops a thread knows it.
  await start(search, "Stop me");
  await chat.getByRole("button", { name: "Stop agent" }).click();
  await row(tags).click();
  await row(search).getByText("Working").waitFor({ state: "detached" });
  assert.equal(await notices.count(), 0);

  assert.deepEqual(errors, []);
  console.log("Several notices showed at once. Errors stayed, and thread notices opened their thread.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
