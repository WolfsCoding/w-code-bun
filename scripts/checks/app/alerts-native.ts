// Windows, after `WCB_VERIFY_BUILD=1 bun run build`. The real window may show system alerts after
// each start without asking again, takes a badge on its taskbar button, and comes back when it was
// minimized. One alert shows for a moment.
import { strict as assert } from "node:assert";
import { fixture } from "../../fixtures/fixture";
import { discard, eventually, openApp } from "../../fixtures/nativeWindow";

const { profile, root } = await fixture();
const app = await openApp(profile, { WCB_FOLDER: root });
try {
  const page = await app.page();
  await page.locator(".composer").first().waitFor();
  const call = (method: string, ...args: unknown[]) =>
    page.evaluate(
      async ([method, args]) => {
        const token = sessionStorage.getItem("session") || location.hash.slice(1);
        const headers = { authorization: "Bearer " + token };
        const body = JSON.stringify(args);
        const response = await fetch("/api/" + method, { method: "POST", headers, body });
        return `${response.status} ${await response.text()}`;
      },
      [method, args] as const,
    );
  assert.equal(
    await page.evaluate(async () => {
      await Notification.requestPermission();
      return new Promise((done) => {
        const alert = new Notification("W Code", { body: "This is a test.", silent: true });
        alert.onerror = () => done("refused");
        alert.onshow = () => {
          alert.close();
          done("shown");
        };
      });
    }),
    "shown",
  );
  const picture = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    canvas.getContext("2d")!.fillRect(0, 0, 64, 64);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  assert.equal(await call("windowBadge", 3, picture), "200 true");
  assert.equal(await call("windowBadge", 0), "200 true");
  assert.match(await call("windowBadge", 1, "bm8gcGljdHVyZQ=="), /Could not read the badge/);

  app.minimize();
  await eventually("the window is minimized", () => app.minimized);
  await call("showMainWindow");
  await eventually("the window is back", () => !app.minimized);
  console.log("The window shows alerts, takes a badge and comes back from the taskbar.");
} finally {
  app.stop();
  await discard(profile);
}
