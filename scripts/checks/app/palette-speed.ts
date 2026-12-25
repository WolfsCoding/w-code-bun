// Run after build:web. How long a keystroke takes in the command palette and the sidebar search with
// 400 threads of 100 long messages, 360 of them settled, and when the matches in messages show.
// No provider is contacted.
import assert from "node:assert/strict";
import { realpath, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { Database } from "bun:sqlite";
import { chromium, type Locator } from "playwright";
import { startHost } from "../../../packages/host";
import type { Message, Thread } from "../../../packages/protocol";
import { fixture } from "../../fixtures/fixture";

const project = await fixture();
const root = await realpath(project.root);
const db = new Database(project.database);
const saved: { threads: Thread[] } = JSON.parse(
  db.query<{ data: string }, [string]>("SELECT data FROM projects WHERE root=?").get(root)!.data,
);
const words =
  "search project query name tag limit order result index filter cache window editor review branch commit".split(
    " ",
  );
// The same texts in every run. They differ from each other, so none of them is found twice for free.
let seed = 1;
const word = () => words[(seed = (seed * 48271) % 2147483647) % words.length];
const paragraph = () =>
  Array.from({ length: 24 }, (_, i) => (i % 9 ? word() : `**${word()}** \`${word()}\``)).join(" ") + ".";
const text = () => Array.from({ length: 6 }, paragraph).join("\n\n");
const [first] = saved.threads;
const messagesOf = (thread: number) =>
  Array.from({ length: 100 }, (_, index): Message => ({
    role: index % 2 ? "assistant" : "user",
    text: text() + (thread === 390 && index === 3 ? " The rare telescope is here." : ""),
    createdAt: Date.now(),
  }));
saved.threads = [
  first,
  ...Array.from({ length: 400 }, (_, i) => ({
    ...first,
    id: "long-" + i,
    title: `Thread ${i} about the ${word()}`,
    pinned: false,
    settled: i >= 40,
    updated: Date.now() - i * 3600000,
    messages: messagesOf(i),
  })),
];
const size = saved.threads
  .flatMap(({ messages }) => messages)
  .reduce((n, { text }) => n + text.length, 0);
db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(saved), root]);
db.close();
console.log(`${saved.threads.length} threads with ${(size / 1e6).toFixed(0)} million characters`);

const host = startHost({ database: project.database, assets: resolve("dist") });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1450, height: 850 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(30_000);
  await page.goto(host.url);
  await page.getByLabel("Message agent").waitFor();
  await page.evaluate(() => new Promise((idle) => requestIdleCallback(idle)));
  await page.evaluate(() => {
    const times: number[] = [];
    Object.assign(window, { times });
    // From the key to the first frame after it.
    addEventListener(
      "keydown",
      () => {
        const from = performance.now();
        requestAnimationFrame(() => {
          const channel = new MessageChannel();
          channel.port1.onmessage = () => times.push(performance.now() - from);
          channel.port2.postMessage(0);
        });
      },
      true,
    );
  });
  /** Pastes the query and waits for `found`. Then types it like a fast typist. */
  async function measure(where: string, input: Locator, query: string, found: string) {
    const from = performance.now();
    await input.fill(query);
    await page.locator(found).first().waitFor();
    const shown = performance.now() - from;
    await input.fill("");
    await page.evaluate(() => ((window as unknown as { times: number[] }).times.length = 0));
    await page.keyboard.type(query, { delay: 60 });
    const times = await page.evaluate(() =>
      (window as unknown as { times: number[] }).times.toSorted((a, b) => a - b),
    );
    const at = (part: number) => times[Math.floor((times.length - 1) * part)];
    console.log(
      `${where}, "${query}": result after ${shown.toFixed(0)} ms. Keys: median ${at(0.5).toFixed(1)} ms, ` +
        `95% ${at(0.95).toFixed(1)} ms, worst ${at(1).toFixed(1)} ms`,
    );
    assert(at(0.95) <= 50, "Typing is slow.");
    assert(shown <= 1000, "The matches in messages come late.");
  }
  for (const query of ["rare telescope", "query limit order", "nowhere to be found"]) {
    await page.keyboard.press("Control+Shift+p");
    const input = page.getByRole("combobox", { name: "Type a command" });
    await input.waitFor();
    const found = query.startsWith("nowhere")
      ? '.wc-palette [role="status"]:text("No results found")'
      : '.wc-heading:text("In messages")';
    await measure("Palette", input, query, found);
    await page.keyboard.press("Escape");
    await input.waitFor({ state: "detached" });
  }
  const filter = page.getByRole("searchbox", { name: "Filter projects and threads" });
  for (const query of ["rare telescope", "limit order", "nowhere to be found"])
    await measure(
      "Sidebar",
      filter,
      query,
      query.startsWith("nowhere") ? 'text="No matching threads"' : ".tb-excerpt",
    );
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
