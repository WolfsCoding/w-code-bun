// Run bun run build:web, then bun scripts/performance-browser.ts [asset directory].
// Each viewport gets its own project, local agent and isolated browser context.
// Measurements include the host and browser. Network and provider time are excluded.
import { Database } from "bun:sqlite";
import { join, resolve } from "node:path";
import { rm } from "node:fs/promises";
import { chromium, type Locator } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
import type { State } from "@w-code/contracts";

const assets = resolve(process.argv[2] ?? repoPath("dist"));
const measurements = new Map<string, number[]>();
function record(name: string, ...times: number[]) {
  const samples = measurements.get(name) ?? [];
  samples.push(...times);
  measurements.set(name, samples);
}
const browser = await chromium.launch();
try {
  for (const width of [1440, 1920]) {
    const project = await fixture();
    let run = 0;
    try {
      const source = await Bun.file(repoPath("apps/server/src/index.ts")).text();
      const files = Array.from({ length: 5 }, (_, i) => "src/source-" + i + ".ts");
      for (const path of files) await Bun.write(join(project.root, path), "// " + path + "\n" + source);
      {
        using db = new Database(project.database);
        const state = JSON.parse(
          (db.query("select data from projects").get() as { data: string }).data,
        ) as State;
        state.threads[0].tabs.push(...files);
        const thread = state.threads[1];
        for (let i = 0; i < 200; i++) {
          const turnId = "turn-" + i;
          thread.messages.push(
            { role: "user", turnId, text: "Check the project " + i },
            {
              role: "assistant",
              turnId,
              text: "Reviewed files " + i,
              createdAt: 1000,
              finishedAt: 61000,
              steps: Array.from({ length: 25 }, (_, j) => ({
                id: turnId + "-" + j,
                name: "Read",
                detail: "src/module" + j + ".ts",
                output: "const x = 1;\n".repeat(80),
                status: "completed",
              })),
            },
          );
        }
        db.run("UPDATE projects SET data=?", [JSON.stringify(state)]);
      }
      const host = startHost({
        ...project,
        assets,
        run: async (_, emit) => {
          for (let i = 0; i < 500; i++) {
            const step = { id: "read-" + i, name: "Read", detail: "src/module" + i + ".ts" };
            emit({ type: "tool", value: { ...step, status: "running" } });
            emit({ type: "tool", value: { ...step, status: "completed", output: "complete" } });
          }
          emit({ type: "text", value: "Benchmark completed " + ++run + "." });
        },
      });
      try {
        const page = await browser.newPage({ viewport: { width, height: 900 }, locale: "en-US" });
        page.setDefaultTimeout(15000);
        page.on("pageerror", (error) => console.error(error));
        await page.goto(host.url);
        await page.locator(".we-input").waitFor();
        await page.waitForTimeout(1000);
        const info = await page
          .locator(".we-editor")
          .evaluate((e) => [e.getBoundingClientRect().width, e.getAttribute("data-wrap")]);
        console.log(width, info);
        // Wait through the next paint opportunity after the target is present. Timing
        // the DOM click inside the browser avoids Playwright's actionability delays.
        const click = async (target: Locator, ready: { file?: string; message?: string }) =>
          target.evaluate(
            (button, ready) =>
              new Promise<number>((resolve, reject) => {
                const start = performance.now();
                const observer = new MutationObserver(check);
                const timer = setTimeout(() => {
                  observer.disconnect();
                  reject(Error("Timed out waiting for " + JSON.stringify(ready)));
                }, 15000);
                function check() {
                  if (ready.file) {
                    const editor = document.querySelector<HTMLTextAreaElement>(
                      '.we-input[aria-label="Code editor, ' + ready.file + '"]',
                    );
                    if (!editor || !document.querySelector(".we-code span")) return;
                    editor.getBoundingClientRect();
                  }
                  if (
                    ready.message &&
                    !document.querySelector(".chat-log")?.textContent?.includes(ready.message)
                  )
                    return;
                  observer.disconnect();
                  clearTimeout(timer);
                  requestAnimationFrame(() =>
                    setTimeout(() => resolve(Math.round(performance.now() - start)), 0),
                  );
                }
                observer.observe(document.body, {
                  childList: true,
                  subtree: true,
                  attributes: true,
                  characterData: true,
                });
                (button as HTMLElement).click();
                check();
              }),
            ready,
          );
        const small = Array.from({ length: 6 }, (_, i) => (i % 2 ? "src/search.ts" : "src/project.ts"));
        for (const [name, paths] of [
          ["open", files],
          ["switch", files],
          ["small", small],
        ] as const) {
          const times = [];
          for (const file of paths) {
            times.push(await click(page.locator('.tab button[data-tip="' + file + '"]'), { file }));
            await page.waitForTimeout(90);
          }
          console.log(name, times, "ms", await page.locator(".we-row").count(), "painted rows");
          record(name, ...times);
        }
        const threads = [
          ["Add keyboard shortcuts", "Reviewed files 199"],
          ["Improve project search", "What happens when the query is empty?"],
        ];
        for (const [title, message] of [...threads, ...threads]) {
          const button = page.locator(".threadbar").getByText(title, { exact: true });
          const elapsed = await click(button, { message });
          console.log(title, elapsed, "ms");
          record("thread", elapsed);
          await page.waitForTimeout(300);
        }
        const input = page.getByLabel("Message agent");
        for (let i = 0; i < 3; i++) {
          const expected = "Benchmark completed " + (run + 1) + ".";
          await input.fill("Review the files " + i);
          const start = performance.now();
          await input.press("Enter");
          await page.getByText(expected, { exact: true }).first().waitFor();
          const elapsed = Math.round(performance.now() - start);
          console.log("Submit through 1,000 tool events and reply", elapsed, "ms");
          record("tool burst", elapsed);
          await page.waitForTimeout(500);
        }
        await page.close();
      } finally {
        await host.close();
      }
    } finally {
      await rm(project.profile, { recursive: true, force: true });
    }
  }
} finally {
  await browser.close();
}

// Sum measured waits only, excluding setup and deliberate pauses between actions.
const waits = Array.from(measurements.values()).flat();
console.log(
  "Total wait across",
  waits.length,
  "actions",
  waits.reduce((sum, ms) => sum + ms, 0),
  "ms",
);
for (const [name, times] of measurements) {
  times.sort((a, b) => a - b);
  const mid = Math.floor(times.length / 2);
  const median = times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2;
  console.log(name, times.length, "samples, median", median, "ms");
}
