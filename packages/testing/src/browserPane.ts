import { chromium, type Page } from "playwright";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { removeFolder } from "@w-code/browser/removeFolder";
import { startHost } from "@w-code/server";
import type { PreferencePatch } from "@w-code/preferences";
import { fixture } from "./fixture";
import { repoPath } from "./repo";

type Site = (request: Request, url: URL) => Response | Promise<Response> | undefined;
export const html = (body: string) =>
  new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });

/** Saves settings of this device, as the settings page does. */
export async function prefer(host: ReturnType<typeof startHost>, patch: PreferencePatch) {
  const response = await fetch(host.origin + "/api/preferences", {
    method: "POST",
    headers: {
      authorization: "Bearer " + new URL(host.url).hash.slice(1),
      origin: host.origin,
      "content-type": "application/json",
    },
    body: JSON.stringify(["device", patch]),
  });
  if (!response.ok) throw Error(await response.text());
}
/**
 * Opens the built-in browser in the running workbench on a site of the check's own, runs the check
 * and fails on any error of the page. Pictures go to artifacts/browser/<name>.
 */
export async function inBrowserPane(
  name: string,
  serve: Site,
  check: (at: Awaited<ReturnType<typeof open>>) => Promise<void>,
  options: { desktop?: boolean } = {},
) {
  const shots = resolve(process.env.WCB_SHOTS || "artifacts/browser", name);
  await mkdir(shots, { recursive: true });
  const project = await fixture();
  const site = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) =>
      (await serve(request, new URL(request.url))) ?? new Response("Not found", { status: 404 }),
  });
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    browser: join(project.profile, "browser"),
    chooseFolder: options.desktop ? async () => undefined : undefined,
    // Pages stand in for the desktop's windows.
    popouts: {
      async open(name, path) {
        if (windows.has(name)) return void windows.get(name)!.bringToFront();
        const page = await browser.contexts()[0].newPage();
        windows.set(name, page);
        page.on("close", () => windows.delete(name));
        await page.setViewportSize({ width: 760, height: 860 });
        await page.goto(host.origin + path);
      },
      close: (name) => void windows.get(name)?.close(),
      setTitle: () => {},
      showMain: () => {},
    },
  });
  const windows = new Map<string, Page>();
  const browser = await chromium.launch();
  const watchdog = setTimeout(() => {
    console.error(`The ${name} check took too long`);
    process.exit(1);
  }, 55_000);
  try {
    const at = await open(browser, host, site, shots, project);
    await check(at).catch(async (error) => {
      await at.page.screenshot({ path: join(shots, "failed-here.png") });
      throw error;
    });
    assert.deepEqual(at.errors, []);
    console.log(`Browser ${name} check passed. Screenshots: ${shots}`);
  } finally {
    clearTimeout(watchdog);
    await browser.close();
    await host.close();
    await site.stop(true);
    await removeFolder(project.profile);
  }
}

async function open(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  host: ReturnType<typeof startHost>,
  site: ReturnType<typeof Bun.serve>,
  shots: string,
  project: Awaited<ReturnType<typeof fixture>>,
) {
  const context = await browser.newContext({
    viewport: { width: 1550, height: 900 },
    colorScheme: "dark",
    reducedMotion: "reduce",
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  await prefer(host, { mode: "system" });
  await page.goto(host.url);
  await page.getByRole("complementary", { name: "Threads" }).waitFor();
  await page.keyboard.press("Control+Shift+j");
  const pane = page.getByRole("region", { name: "Browser", exact: true });
  const canvas = pane.locator("canvas");
  const at = {
    page,
    pane,
    canvas,
    host,
    site,
    project,
    errors,
    button: (name: string) => pane.getByRole("button", { name, exact: true }),
    async go(path: string, title: string) {
      await pane.getByRole("textbox", { name: "Address" }).click();
      await page.keyboard.type(site.url.host + path);
      await page.keyboard.press("Enter");
      await pane.getByRole("tab", { name: title, exact: true }).waitFor();
      await at.painted();
    },
    /** Waits until the picture has the size of the room it is shown in. */
    painted: () =>
      page.waitForFunction(() => {
        const canvas = document.querySelector<HTMLCanvasElement>(".wb-page canvas");
        const room = document.querySelector(".wb-space");
        return (
          canvas && room && canvas.width > 0 && Math.abs(canvas.clientHeight - room.clientHeight) < 2
        );
      }),
    /** The color the picture shows at a place, given from its top left in window pixels. */
    shows: (x: number, y: number, wanted: [number, number, number]) =>
      page.waitForFunction(
        ([x, y, ...wanted]) => {
          const canvas = document.querySelector<HTMLCanvasElement>(".wb-page canvas")!;
          const scale = canvas.width / canvas.clientWidth;
          const { data } = canvas.getContext("2d")!.getImageData(x * scale, y * scale, 1, 1);
          return wanted.every((value, at) => Math.abs(value - data[at]) < 14);
        },
        [x, y, ...wanted],
      ),
    /** Pictures of this moment in dark, in light and in a narrow window. */
    async shot(name: string, { looks = false } = {}) {
      await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
      if (!looks) return;
      await page.emulateMedia({ colorScheme: "light" });
      await page.locator('.workbench[data-theme="light"]').waitFor();
      await page.screenshot({ path: join(shots, name + "-light.png"), animations: "disabled" });
      await page.emulateMedia({ colorScheme: "dark" });
      await page.setViewportSize({ width: 900, height: 700 });
      await page.screenshot({ path: join(shots, name + "-narrow.png"), animations: "disabled" });
      await page.setViewportSize({ width: 1550, height: 900 });
      // The start page has no picture.
      if (await canvas.count()) await at.painted();
    },
  };
  return at;
}
