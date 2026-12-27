// Run after build:web. Threads finish, ask and fail while W Code is in the background: each makes
// its sound and one system alert, and the taskbar counts them until the user is back. The agent is
// scripted, and the page's focus, sounds and system alerts are recorded in place of the real ones.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { inLight } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";

type Told = { body: string; tag: string; closed: boolean; click: () => void };
type Recorder = { focused: boolean; told: Told[]; sounds: string[] };
declare const seen: Recorder;

const shots = resolve(process.argv[2] ?? "artifacts/alerts");
await mkdir(shots, { recursive: true });
const project = await fixture();
const steps = new Map<string, PromiseWithResolvers<() => void>>();
function step(name: string) {
  const known = steps.get(name) ?? Promise.withResolvers<() => void>();
  steps.set(name, known);
  return known;
}
/** Lets a turn go on, once it waits for that. */
const end = async (name: string) => (await step(name).promise)();
const badges: { count: number; png?: Uint8Array }[] = [];
const counted = () => badges.map(({ count }) => count);
const raised: true[] = [];
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  setBadge: (count, png) => void badges.push({ count, png }),
  popouts: { open() {}, close() {}, setTitle() {}, showMain: () => void raised.push(true) },
  run: async (input, emit) => {
    const asked = input.prompt.split("\n").at(-1)!;
    emit({ type: "status", value: "running" });
    emit({ type: "text", value: "Working on it. " });
    await new Promise<void>((go) => {
      step(asked).resolve(go);
      input.signal?.addEventListener("abort", () => go());
    });
    if (asked.startsWith("Ask")) await input.ask?.({ id: "r", name: "Bash", detail: "bun test" });
    if (asked === "Go on") {
      await input.ask?.({ id: "r", name: "Bash", detail: "bun test" });
      emit({ type: "text", value: "Going on. " });
      await new Promise<void>((go) => step("Went on").resolve(go));
    }
    if (asked === "Fail") throw Error("The model is overloaded");
    emit({ type: "text", value: "Done." });
  },
});
const { origin, hash } = new URL(host.url);
const prefer = (change: object) =>
  fetch(origin + "/api/preferences", {
    method: "POST",
    headers: { origin, authorization: "Bearer " + hash.slice(1) },
    body: JSON.stringify(["device", change]),
  });
await prefer({ notificationMode: "notifications-and-sound" });
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    const recorder: Recorder = { focused: !sessionStorage.getItem("away"), told: [], sounds: [] };
    Object.assign(window, { seen: recorder });
    document.hasFocus = () => recorder.focused;
    window.Notification = class {
      static permission = "granted";
      static requestPermission = async () => "granted";
      onclick?: () => void;
      told: Told;
      constructor(_: string, { body, tag }: { body: string; tag: string }) {
        this.told = { body, tag, closed: false, click: () => this.onclick?.() };
        recorder.told.push(this.told);
      }
      close() {
        this.told.closed = true;
      }
    } as never;
    const files = new WeakMap<ArrayBuffer, string>();
    const fetched = window.fetch;
    window.fetch = (async (...args: Parameters<typeof fetch>) => {
      const response = await fetched(...args);
      if (!String(args[0]).endsWith(".mp3")) return response;
      const data = await response.arrayBuffer();
      files.set(data, String(args[0]));
      return { arrayBuffer: async () => data } as Response;
    }) as typeof fetch;
    const names = new WeakMap<AudioBuffer, string>();
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = async function (data: ArrayBuffer) {
      const name = files.get(data)!;
      const buffer = await decode.call(this, data);
      names.set(buffer, name);
      return buffer;
    };
    AudioBufferSourceNode.prototype.start = function () {
      recorder.sounds.push(names.get(this.buffer!)!);
    };
  });
  await page.goto(host.url);
  const bar = page.getByRole("complementary", { name: "Threads" });
  const row = (title: string) => bar.locator(".tb-row", { hasText: title });
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const [search, shortcuts, feed, dark, tags] = [
    "Improve project search",
    "Add keyboard shortcuts",
    "Build the activity feed",
    "Refine dark mode",
    "Organize project tags",
  ];
  const here = (title: string) => row(title).locator('[aria-current="page"]').waitFor();
  async function start(title: string, text: string) {
    await row(title).click();
    await here(title);
    await input.fill(text);
    await input.press("Enter");
    await chat.getByText("Working on it.").last().waitFor();
  }
  const focus = (focused: boolean) =>
    page.evaluate((focused) => {
      seen.focused = focused;
      dispatchEvent(new Event(focused ? "focus" : "blur"));
    }, focused);
  const recorded = () => page.evaluate(() => ({ told: seen.told, sounds: seen.sounds }));
  const reach = (kind: "told" | "sounds", count: number) =>
    page
      .waitForFunction(({ kind, count }) => seen[kind].length === count, { kind, count })
      .catch(async () => {
        throw Error(`Expected ${count} ${kind}: ${JSON.stringify(await recorded())}`);
      });
  const alerts = (count: number) => reach("told", count);
  const sounds = (count: number) => reach("sounds", count);
  const [done, needsYou] = ["/alert-done.mp3", "/alert-needs-you.mp3"];

  // In front, and without the switch for it, W Code is quiet.
  await start(search, "Quiet");
  await end("Quiet");
  await chat.getByText("Done.").waitFor();

  await start(shortcuts, "Finish");
  await start(feed, "Ask");
  await start(dark, "Fail");
  await start(tags, "Stop");
  await focus(false);
  await end("Finish");
  await alerts(1);
  await sounds(1);
  await end("Ask");
  await alerts(2);
  await sounds(2);
  assert.deepEqual((await recorded()).sounds, [done, needsYou]);
  await end("Fail");
  await alerts(3);
  assert.deepEqual(
    (await recorded()).told.map(({ body, closed }) => [body, closed]),
    [
      [shortcuts + " finished", false],
      [feed + " needs approval", false],
      [dark + " failed", false],
    ],
  );
  assert.deepEqual(counted(), [1, 2, 3]);
  await Bun.write(join(shots, "badge.png"), badges[2].png!);

  // The thread's next news take the place of the last, and it still counts once.
  const asked = await row(feed).evaluate(
    (item) => item.closest<HTMLElement>("[data-thread]")!.dataset.thread,
  );
  await fetch(origin + "/api/respond", {
    method: "POST",
    headers: { origin, authorization: "Bearer " + hash.slice(1) },
    body: JSON.stringify([asked, "r", { allow: true }]),
  });
  await alerts(4);
  const { told } = await recorded();
  assert.deepEqual([told[1].closed, told[3].body, told[3].closed], [true, feed + " finished", false]);
  assert.equal(new Set(told.map(({ tag }) => tag)).size, 4);
  assert.deepEqual(counted(), [1, 2, 3]);

  // A click opens the thread and brings the window back. That counts as seen.
  await page.evaluate(() => seen.told[3].click());
  await here(feed);
  await page.waitForFunction(() => seen.told[3].closed);
  await focus(true);
  await page.waitForFunction(() => seen.told.every(({ closed }) => closed));
  assert.equal(raised.length, 1);
  assert.deepEqual(counted(), [1, 2, 3, 2, 0]);

  // Whoever stops a thread needs no alert.
  await row(tags).click();
  await focus(false);
  await chat.getByRole("button", { name: "Stop agent" }).click();
  await row(tags).getByText("Working").waitFor({ state: "detached" });
  await focus(true);

  // With the switch the sounds also play in front.
  await start(feed, "Ask again");
  await page.keyboard.press("Control+Comma");
  await page.getByRole("button", { name: "Maintenance", exact: true }).click();
  await page.getByRole("button", { name: "View diagnostics", exact: true }).click();
  const setting = page.getByRole("switch", { name: "Sounds while you use W Code" });
  await setting.scrollIntoViewIfNeeded();
  const look = (name: string) => page.screenshot({ path: join(shots, name + ".png") });
  await look("settings");
  await inLight(page, host.url, () => look("settings-narrow"));
  await setting.click();
  await page.keyboard.press("Escape");
  await here(feed);
  const before = (await recorded()).sounds.length;
  await end("Ask again");
  await sounds(before + 1);
  assert.equal((await recorded()).told.length, 4);
  await chat.getByRole("button", { name: "Approve", exact: true }).click();
  await sounds(before + 2);
  assert.deepEqual((await recorded()).sounds.slice(-2), [needsYou, done]);

  // With the other switch a thread that finishes stays quiet, and one that asks does not.
  const { told: soFar, sounds: played } = await recorded();
  await start(feed, "Ask quietly");
  await page.keyboard.press("Control+Comma");
  await page.getByRole("switch", { name: "Only when a thread needs you" }).click();
  await page.keyboard.press("Escape");
  await here(feed);
  await focus(false);
  await end("Ask quietly");
  await alerts(soFar.length + 1);
  await chat.getByRole("button", { name: "Approve", exact: true }).click();
  await chat.getByText("Done.").last().waitFor();
  await row(feed).getByText("Working").waitFor({ state: "detached" });
  const quiet = await recorded();
  assert.equal(quiet.told.at(-1)!.body, feed + " needs approval");
  assert.equal(quiet.told.length, soFar.length + 1);
  assert.ok(!quiet.sounds.slice(played.length).includes(done));
  await focus(true);
  await prefer({ alertsWhenNeeded: false });

  // The page reads the running turn again after a reload. What was answered is no news.
  const opened = await row(search).evaluate(
    (item) => item.closest<HTMLElement>("[data-thread]")!.dataset.thread,
  );
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      response.request().postData()!.includes(`"current":"${opened}"`),
  );
  await start(search, "Go on");
  await end("Go on");
  await chat.getByRole("button", { name: "Approve", exact: true }).click();
  await chat.getByText("Going on.").waitFor();
  await saved;
  await page.evaluate(() => sessionStorage.setItem("away", "1"));
  await page.reload();
  await chat.getByText("Going on.").waitFor();
  await end("Went on");
  await alerts(1);
  assert.equal((await recorded()).told[0].body, search + " finished");

  assert.deepEqual(errors, []);
  console.log("Threads made their sounds and alerts in the background, and the taskbar counted them.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
