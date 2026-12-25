// Run after build:web. How long a keystroke in the message box takes, with an empty prompt and
// with one at the 120,000 character limit. No provider is contacted.
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
const host = startHost({ database: project.database, assets: repoPath("dist") });
const browser = await chromium.launch();
const line = "- Make **search** ignore `case` and _extra_ spaces, then check src/search.ts again.\n";
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 850 } });
  await page.goto(host.url);
  const composer = page.getByLabel("Message agent");
  await composer.waitFor();
  for (const length of [0, 10_000, 119_000]) {
    await composer.fill(line.repeat(Math.ceil(length / line.length)).slice(0, length));
    await composer.press("Control+End");
    await page.waitForTimeout(500);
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
    for (const key of "the quick brown fox jumps over it again and ") {
      await page.keyboard.press(key === " " ? "Space" : key);
      await page.waitForTimeout(40);
    }
    const times = await page.evaluate(() =>
      (window as unknown as { times: number[] }).times.toSorted((a, b) => a - b),
    );
    const at = (part: number) => times[Math.floor((times.length - 1) * part)].toFixed(1);
    console.log(`${length} characters: median ${at(0.5)} ms, 95% ${at(0.95)} ms, worst ${at(1)} ms`);
    await page.reload();
    await composer.waitFor();
  }
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
