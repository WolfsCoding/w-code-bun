import { expect, test } from "bun:test";
import type { Chromium } from "./chromium";
import { createPage, type PageState } from "./page";

function fake(send: Chromium["send"]) {
  const changes: Partial<PageState>[] = [];
  const page = createPage(
    {
      pid: 1,
      send,
      close: async () => {},
      exited: new Promise(() => {}),
      scale: 1,
    },
    "session",
    "target",
    {
      change: (patch) => changes.push(patch),
      frame() {},
      log() {},
      pointer() {},
      options() {},
      cursor() {},
    },
  );
  return { page, changes, [Symbol.dispose]: () => page.dispose() };
}

test("a failed clipped capture resumes the stream before the queued resize", async () => {
  const events: string[] = [];
  const capture = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  using fixture = fake(async (method) => {
    if (method === "Page.getLayoutMetrics") return { cssVisualViewport: { pageX: 0, pageY: 0 } };
    if (method === "Page.captureScreenshot") {
      entered.resolve();
      await capture.promise;
    }
    if (
      method === "Page.startScreencast" ||
      method === "Page.stopScreencast" ||
      method.startsWith("Emulation.")
    )
      events.push(method);
    return {};
  });
  const { page } = fixture;
  await page.cast(true);
  const image = page.picture();
  await entered.promise;
  const resized = page.resize({ width: 900, height: 600 });
  expect(events).toEqual(["Page.startScreencast", "Page.stopScreencast"]);
  capture.reject(Error("capture failed"));
  await expect(image).rejects.toThrow("capture failed");
  await resized;
  expect(events).toEqual([
    "Page.startScreencast",
    "Page.stopScreencast",
    "Page.startScreencast",
    "Emulation.setDeviceMetricsOverride",
    "Emulation.setVisibleSize",
  ]);
  expect(page.size).toEqual({ width: 900, height: 600 });
});

test("disposal interrupts a hung capture and a queued resize before it reaches Chromium", async () => {
  const entered = Promise.withResolvers<void>();
  const resize: string[] = [];
  using fixture = fake(async (method) => {
    if (method === "Page.captureScreenshot") {
      entered.resolve();
      return new Promise(() => {});
    }
    if (method.startsWith("Emulation.")) resize.push(method);
    return {};
  });
  const { page } = fixture;
  const capture = page.screenshot();
  await entered.promise;
  const queued = page.resize({ width: 400, height: 400 });
  const result = Promise.allSettled([capture, queued]);
  page.dispose();
  expect((await result).map((outcome) => outcome.status)).toEqual(["rejected", "rejected"]);
  expect(resize).toBeEmpty();
});

test("a before-unload prompt releases navigation while the page still owns the eventual history update", async () => {
  const answer = Promise.withResolvers<{ errorText: string }>();
  const history = Promise.withResolvers<void>();
  using fixture = fake(async (method) => {
    if (method === "Page.navigate") return answer.promise;
    if (method === "Page.getNavigationHistory") {
      history.resolve();
      return { currentIndex: 0, entries: [{ url: "https://previous.invalid/" }] };
    }
    return {};
  });
  const { page, changes } = fixture;
  const moved = page.navigate("https://next.invalid/");
  page.handle("Page.javascriptDialogOpening", { type: "beforeunload", message: "Leave?" });
  expect(await moved).toBeUndefined();
  answer.resolve({ errorText: "net::ERR_ABORTED" });
  await history.promise;
  await Bun.sleep(0);
  expect(changes.at(-1)).toEqual({ url: "https://previous.invalid/", loading: false });
});
