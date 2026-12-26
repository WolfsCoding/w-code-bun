// Windows, after `WCB_VERIFY_BUILD=1 bun run build`. The app opens where it was closed: its place
// and size, maximized or not, and on a screen that exists. A maximized window shows for a moment.
import { strict as assert } from "node:assert";
import { join } from "node:path";
import { fixture } from "@w-code/testing/fixture";
import { discard, eventually, openApp } from "../nativeWindow";
import { tip } from "@w-code/testing/ui";

const { profile, root } = await fixture();
const file = Bun.file(join(profile, "window.json"));
const place = { x: 140, y: 60, width: 1010, height: 640 };
let app: Awaited<ReturnType<typeof openApp>> | undefined;
async function run(use: (window: NonNullable<typeof app>) => Promise<void>) {
  app = await openApp(profile, { WCB_FOLDER: root });
  await use(app);
  await app.ended();
}
const saved = () => file.json();
try {
  await run(async (window) => {
    const { width, height } = window.frame();
    assert.deepEqual({ width, height }, { width: 1500, height: 900 }, "The first start has a default");
    window.move(place.x, place.y, place.width, place.height);
    // Written while the app runs, so a crash loses nothing.
    const early = await eventually("the place is saved", () => saved().catch(() => undefined));
    assert.deepEqual(early, { frame: place, maximized: false });
    window.close();
  });
  await run(async (window) => {
    assert.deepEqual(window.frame(), place, "The window opens where it was closed");
    const page = await window.page();
    await page.locator(".composer").first().waitFor();
    window.maximize();
    await eventually("the window is maximized", () => window.maximized);
    await tip(page, "Close").and(page.locator("[data-window-action]")).click();
  });
  assert.deepEqual(await saved(), { frame: place, maximized: true });
  await run(async (window) => {
    await eventually("the window opens maximized", () => window.maximized);
    window.restore();
    await eventually("the window is restored", () => !window.maximized);
    assert.deepEqual(window.frame(), place, "A maximized window goes back to its place");
    window.minimize();
    await eventually("the window is minimized", () => window.minimized);
    window.close();
  });
  assert.deepEqual(await saved(), { frame: place, maximized: false }, "Minimizing is not a place");
  await Bun.write(file, JSON.stringify({ frame: { ...place, x: 90_000 }, maximized: false }));
  await run(async (window) => {
    const { x, width, height } = window.frame();
    assert.deepEqual({ width, height }, { width: 1500, height: 900 });
    assert.ok(x < 20_000, "A place on a screen that is gone is not used");
    window.close();
  });
  // Opened again while the closed app is still ending.
  const closing = (app = await openApp(profile, { WCB_FOLDER: root }));
  closing.close();
  await run(async (window) => void window.close());
  await closing.ended();
  console.log("The window opens where it was closed.");
} finally {
  app?.stop();
  await discard(profile);
}
