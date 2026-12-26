// Run after build:web. Drops files on a thread, drags a thread onto a project and settles several
// threads in one drag. Screenshots go to the folder given, or artifacts/sidebar-drag.
import assert from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium, type Locator } from "playwright";
import { startHost } from "@w-code/server";
import type { Info } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/sidebar-drag");
await mkdir(shots, { recursive: true });
const project = await fixture();
const profile = await realpath(project.profile);
const comet = join(profile, "comet");
await mkdir(comet);
await Bun.write(join(profile, "notes.txt"), "Tags are case sensitive.\n");
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (_, emit) => emit({ type: "text", value: "Done." }),
});
const api = async (name: string, ...args: unknown[]) => {
  const response = await fetch(host.origin + "/api/" + name, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  assert(response.ok, await response.clone().text());
  return response.json();
};
await api("addProject", comet);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  const cdp = await page.context().newCDPSession(page);
  const bar = page.getByRole("complementary", { name: "Threads" });
  const chat = page.locator(".agent-chat");
  const row = (title: string) => bar.locator("[data-thread]").filter({ hasText: title });
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const center = async (target: Locator) => {
    const box = (await target.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  /** Drags files from outside the browser, as Windows Explorer does. */
  const files = async (target: Locator, paths: string[], type: "dragOver" | "drop") => {
    const at = await center(target);
    const data = { items: [], files: paths, dragOperationsMask: 1 };
    if (type === "dragOver")
      await cdp.send("Input.dispatchDragEvent", { type: "dragEnter", ...at, data });
    await cdp.send("Input.dispatchDragEvent", { type, ...at, data });
  };
  const [search, shortcuts, feed, dark, tags] = [
    "Improve project search",
    "Add keyboard shortcuts",
    "Build the activity feed",
    "Refine dark mode",
    "Organize project tags",
  ];

  // Files go to the thread they are dropped on, which opens. A folder is refused.
  const notes = join(profile, "notes.txt");
  await files(row(dark), [notes], "dragOver");
  await bar.locator('[data-drop="files"]').filter({ hasText: dark }).waitFor();
  await shot("files");
  await files(row(dark), [notes], "drop");
  await chat.getByText("notes.txt").first().waitFor();
  await chat.getByText(dark, { exact: true }).first().waitFor();
  assert.equal(await bar.locator("[data-drop]").count(), 0);
  await shot("attached");
  await files(row(feed), [comet], "dragOver");
  await files(row(feed), [comet], "drop");
  await page.getByText("A dropped folder does not say where it is.").waitFor();
  await row(search).locator(".tb-open").click();
  await chat.getByText(search, { exact: true }).first().waitFor();
  assert.equal(await chat.getByText("notes.txt").count(), 0);

  // Pressing Settle and dragging on settles every row on the way. Escape and a click do not.
  const settled = async () =>
    ((await api("init")) as Info).state.threads.filter((t) => t.settled).map((t) => t.title);
  const press = async (title: string) => {
    await row(title).hover();
    await page.mouse.move(...at(await center(row(title).getByRole("button", { name: "Settle" }))));
    await page.mouse.down();
  };
  const at = ({ x, y }: { x: number; y: number }) => [x, y] as const;
  const swept = (count: number) =>
    page.waitForFunction(
      (count) => document.querySelectorAll(".threadbar .tb-selected").length === count,
      count,
    );
  const saved = () => page.waitForResponse((response) => response.url().endsWith("/api/persist"));
  await press(shortcuts);
  await page.mouse.move(...at(await center(row(dark))), { steps: 6 });
  await swept(3);
  await shot("sweep");
  await page.keyboard.press("Escape");
  await swept(0);
  await page.mouse.up();
  assert.deepEqual(await settled(), []);

  await press(shortcuts);
  await page.mouse.move(...at(await center(row(dark))), { steps: 6 });
  await swept(3);
  await page.mouse.move(...at(await center(row(feed))), { steps: 3 });
  await swept(2);
  let done = saved();
  await page.mouse.up();
  await done;
  assert.deepEqual((await settled()).toSorted(), [shortcuts, feed]);
  done = saved();
  await page.getByRole("button", { name: "Undo" }).click();
  await done;
  assert.deepEqual(await settled(), []);

  await press(tags);
  done = saved();
  await page.mouse.up();
  await done;
  assert.deepEqual(await settled(), [tags]);

  // A thread dropped on another project asks before it moves there.
  await bar.locator(".tb-list").click({ button: "right", position: { x: 100, y: 560 } });
  await page.getByText("Project Folders", { exact: true }).click();
  const folder = bar.locator(".tb-group", {
    has: page.locator(".tb-toggle > .clip", { hasText: /^comet$/ }),
  });
  await folder.waitFor();
  const from = await center(row(feed).locator(".tb-open"));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 6, from.y + 6, { steps: 5 });
  const target = await center(folder.locator(".tb-toggle"));
  await page.mouse.move(target.x, target.y, { steps: 8 });
  // The first move onto an element only enters it.
  await page.mouse.move(target.x + 1, target.y);
  await bar.locator('.tb-group[data-drop="into"]').waitFor();
  await shot("into-project");
  await page.mouse.up();
  const dialog = page.getByRole("dialog", { name: "Move thread to project" });
  assert(await dialog.getByRole("radio", { name: /comet/ }).isChecked());
  await shot("dialog");
  done = saved();
  await dialog.getByRole("button", { name: "Move thread" }).click();
  await page.getByText("Moved to comet.").waitFor();
  await done;
  await folder.getByText(feed).waitFor();

  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await settings.getByRole("button", { name: "Light", exact: true }).click();
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await page.setViewportSize({ width: 700, height: 824 });
  await row(shortcuts).scrollIntoViewIfNeeded();
  await files(row(shortcuts), [notes], "dragOver");
  await bar.locator('[data-drop="files"]').waitFor();
  await shot("light-narrow");
  assert.deepEqual(errors, []);
  console.log("Sidebar drags verified:", shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
