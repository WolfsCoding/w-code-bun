// Run after build:web. Set WCB_SEARCH_SHOTS to capture this disposable workbench.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true }));
  const host = startHost({ ...project, assets: repoPath("dist") });
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const shots = process.env.WCB_SEARCH_SHOTS;
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") errors.push(error.message);
  });
  page.setDefaultTimeout(5000);
  const write = (path: string, text: string) => Bun.write(join(project.root, path), text);
  const read = (path: string) => Bun.file(join(project.root, path)).text();
  await write(".gitignore", "cache/\n");
  await write("cache/index.ts", "project");
  await write(
    "src/tags.ts",
    "import type { Project } from './project';\n\nexport function tags(project: Project) {\n  return [...new Set(project.tags)];\n}\n",
  );
  await write(
    "README.md",
    "# Orbit\n\nA project directory for your team.\n\nSearch by project name or tag.\n",
  );
  await page.goto(host.url);
  const byTitle = (title: string) => tip(page, title);
  const search = page.getByLabel("Search in orbit");
  const results = page.locator(".search-results");
  const status = page.locator(".search-status");
  const field = page.getByPlaceholder("Replace", { exact: true });
  const all = page.getByRole("button", { name: "Replace All", exact: true });
  const confirm = page.getByRole("alertdialog", { name: "Replace All" });
  const expectSelection = async (text: string) => {
    await page.waitForFunction((expected) => {
      const input = document.querySelector<HTMLTextAreaElement>(".we-input:focus");
      return input && input.value.slice(input.selectionStart, input.selectionEnd) === expected;
    }, text);
  };
  const shot = async (name: string) => {
    if (!shots) return;
    await mkdir(shots, { recursive: true });
    await page.mouse.move(600, 36);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  await byTitle("Search").click();
  await search.focus();
  await shot("search");
  await search.fill("project");
  await byTitle("Match whole word").click();
  await status.getByText("17 results in 4 files").waitFor();
  const searchFile = results.locator('.search-group:has([data-tip="src/search.ts"])');
  const inSearchFile = (await read("src/search.ts")).match(/\bproject\b/gi)!.length;
  assert.equal(await searchFile.locator("b").last().innerText(), String(inSearchFile));
  assert.equal(await results.locator("mark").count(), 17);
  await search.press("ArrowUp");
  assert(
    await results
      .locator(".search-line")
      .last()
      .evaluate((n) => n.classList.contains("selected")),
  );
  await search.press("ArrowDown");
  await shot("results");
  await byTitle("Collapse All").click();
  assert.equal(await results.locator(".search-line").count(), 0);
  await byTitle("Expand All").click();
  await byTitle("View as List").click();
  await results.getByText("src/project.ts:1", { exact: true }).waitFor();
  await byTitle("View as Tree").click();
  await byTitle("Maximize Search").click();
  await byTitle("Restore Search").click();
  await byTitle("Filters").click();
  const includes = page.getByLabel("Files to include");
  await includes.fill("src/**/*.{ts,tsx}");
  await status.getByText(/results in 3 files/).waitFor();
  await shot("filters");
  await byTitle("Search only in Open Editors").click();
  await status.getByText(/results in 2 files/).waitFor();
  await page.getByRole("button", { name: "Reset" }).click();
  await page.keyboard.press("Escape");
  await search.fill("tags\\(");
  await byTitle("Use regular expression").click();
  await status.getByText("1 result in 1 file").waitFor();
  await search.press("Enter");
  await expectSelection("tags(");
  await page.keyboard.press("Control+Shift+f");
  await search.fill("interface Project");
  await results.locator(".result").filter({ hasText: "interface Project" }).click();
  await expectSelection("interface Project");
  await shot("selection");
  await search.fill("project");
  const imports = results.locator('.result[data-tip^="src/search.ts:1 "]');
  await imports.locator("mark").last().click();
  await expectSelection("project");
  await imports.locator("mark").first().click();
  await expectSelection("Project");
  await search.fill("[");
  await status.getByText("Invalid regular expression").waitFor();
  await search.fill("project");
  await byTitle("Use regular expression").click();
  await page.keyboard.press("Control+Shift+h");
  await field.fill("workspace");
  await byTitle("Preserve Case").click();
  await status.getByText(/results in 4 files/).waitFor();
  const color = (selector: string) =>
    results
      .locator(selector)
      .first()
      .evaluate((n) => getComputedStyle(n).backgroundColor);
  assert.notEqual(await color("del"), await color("ins"));
  await shot("replace");
  await imports.locator("del").last().click();
  await expectSelection("project");
  await results.locator(".search-line").first().hover();
  await field.fill("team");
  await results.locator(".selected").getByText("2/2").waitFor();
  await field.fill("workspace");
  await results.locator(".selected").getByText("2/2").waitFor();
  await field.press("Control+Alt+Enter");
  await confirm.getByText(/Replace 17 occurrences across 4 files/).waitFor();
  assert(await confirm.evaluate((node) => node.classList.contains("wc-confirm")));
  await shot("confirm");
  await confirm.getByText("Cancel").click();
  await searchFile.hover();
  await searchFile.getByLabel("Replace All in File").click();
  await confirm
    .getByText("Replace " + inSearchFile + " occurrences across 1 file", { exact: false })
    .waitFor();
  await page.keyboard.press("Escape");
  await confirm.waitFor({ state: "detached" });
  const before = await read("src/tags.ts");
  await all.click();
  await write("src/tags.ts", before + "// external edit\n");
  await confirm.getByRole("button", { name: "Replace", exact: true }).click();
  await status.getByText(/changed on disk/).waitFor();
  assert((await read("README.md")).includes("project directory"));
  await byTitle("Refresh search").click();
  await status.getByText(/results in 4 files/).waitFor();
  await all.click();
  await confirm.getByRole("button", { name: "Replace", exact: true }).click();
  await status.getByText(/Replaced .* across 4 files/).waitFor();
  assert((await read("src/tags.ts")).includes("workspace: Workspace"));
  assert.equal(await read("cache/index.ts"), "project");
  await search.fill("workspace");
  await status.getByText(/results in 4 files/).waitFor();
  await field.fill("project");
  await status.getByText(/results in 4 files/).waitFor();
  await results.locator(".selected .search-action").first().click();
  await status.getByText(/Replaced 1 occurrence/).waitFor();
  assert((await read("src/project.ts")).includes("interface Project"));
  await search.fill("workspace");
  await status.getByText(/results in 3 files/).waitFor();
  await field.press("Enter");
  await status.getByText(/results in 3 files/).waitFor();
  assert((await read("src/search.ts")).includes("Workspace"));
  const pair = "src/pair.ts";
  await write(pair, "const pair = [orbitMatch, orbitMatch];\r\n");
  await search.fill("orbitMatch");
  await field.fill("target");
  await status.getByText("2 results in 1 file").waitFor();
  const pairLine = results.locator(".search-line");
  await pairLine.locator("del").last().click();
  await expectSelection("orbitMatch");
  await pairLine.getByText("2/2").waitFor();
  await shot("occurrence");
  await pairLine.getByLabel("Replace occurrence").click();
  await status.getByText(/Replaced 1 occurrence/).waitFor();
  assert.equal(await read(pair), "const pair = [orbitMatch, target];\r\n");
  await status.getByText(/1 result in 1 file/).waitFor();
  await write(pair, "const pair = [orbitMatch, orbitMatch];\r\n");
  await byTitle("Refresh search").click();
  await status.getByText("2 results in 1 file").waitFor();
  await field.press("ArrowDown");
  await pairLine.getByText("2/2").waitFor();
  await tip(pairLine, "Next occurrence on this line").click();
  await pairLine.getByText("1/2").waitFor();
  await field.press("Control+Shift+1");
  await status.getByText(/Replaced 1 occurrence/).waitFor();
  assert.equal(await read(pair), "const pair = [target, orbitMatch];\r\n");
  await page.keyboard.press("Control+Shift+e");
  await page.keyboard.press("Control+Shift+f");
  await page.waitForFunction(() => document.activeElement?.getAttribute("placeholder") === "Search");
  for (const width of [900, 320, 170, 720]) {
    await page.locator(".right").evaluate((n, width) => {
      n.style.cssText = "min-width:0;max-width:none;width:" + width + "px";
    }, width);
    const sizes = await page.locator(".search-controls").evaluate((n) => ({
      fits: n.scrollWidth <= n.clientWidth,
      heights: Array.from(n.children)
        .filter((el) => !el.classList.contains("search-filter-menu"))
        .map((el) => el.getBoundingClientRect().height),
    }));
    assert(sizes.fits, JSON.stringify({ width, sizes }));
    assert(
      sizes.heights.every((h) => h === 34),
      JSON.stringify({ width, sizes }),
    );
  }
  // Seed the inactive thread once. Subsequent recovery uses the disposable profile.
  const searchRequests: string[] = [];
  const saves: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/searchContents")) searchRequests.push(request.postData()!);
    if (request.url().endsWith("/api/save")) saves.push(request.postDataJSON()[1]);
  });
  const prefix = '// unsaved\nconst draftMarker = "Workspace";\n';
  await page.route(
    "**/api/init",
    async (route) => {
      const response = await route.fetch();
      const info = await response.json();
      const path = "src/search.ts";
      const saved = await read(path);
      info.state.recovery = {
        [info.projects[0].root]: {
          [path]: {
            saved,
            text: prefix + saved.replaceAll("SearchOptions", "PendingOptions"),
            version: "recovered",
          },
          "cache/index.ts": {
            saved: "project",
            text: "// ignored snapshot draftMarker",
            version: "ignored",
          },
        },
      };
      info.state.threads[1].tabs = [path, "cache/index.ts"];
      info.state.threads[1].active = path;
      info.state.threads[0].tabs = ["src/tags.ts"];
      info.state.threads[0].active = "src/tags.ts";
      for (const thread of info.state.threads.slice(0, 2)) {
        thread.activeGroup = "main";
        thread.editorGroups = [
          { id: "main", tabs: thread.tabs, active: thread.active, pinned: [], views: {} },
        ];
      }
      await route.fulfill({ response, json: info });
    },
    { times: 1 },
  );
  await page.reload();
  await byTitle("Search").click();
  await search.fill("SearchOptions");
  await status.getByText("No results found.").waitFor();
  await search.fill("draftMarker");
  await status.getByText("1 result in 1 file").waitFor();
  await results.locator('[data-tip^="src/search.ts:2 "]').waitFor();
  await byTitle("Filters").click();
  await byTitle("Search only in Open Editors").click();
  await status.getByText("1 result in 1 file").waitFor();
  await includes.fill("src/tags.ts");
  await status.getByText("No results found.").waitFor();
  await page.getByRole("button", { name: "Reset" }).click();
  await page.keyboard.press("Escape");
  await status.getByText("1 result in 1 file").waitFor();
  await shot("unsaved");
  const savedSearch = await read("src/search.ts");
  const editor = page.locator(".we-input");
  await search.fill("workspace");
  await byTitle("Toggle Replace").click();
  await field.fill("team");
  const otherHit = results.locator('.search-line:has([data-tip^="src/search.ts:"])').nth(1);
  await otherHit.hover();
  const dismissedTitle = await otherHit.locator(".result").getAttribute("data-tip");
  await otherHit.getByLabel("Dismiss result").click();
  await all.click();
  await confirm.waitFor();
  await write("src/tags.ts", (await read("src/tags.ts")) + "// conflict\n");
  await confirm.getByRole("button", { name: "Replace", exact: true }).click();
  await status.getByText(/changed on disk/).waitFor();
  await status.getByText(/results in 3 files/).waitFor();
  assert.equal(await byTitle(dismissedTitle!).count(), 0);
  await page.waitForFunction(() =>
    document.querySelector<HTMLTextAreaElement>(".we-input")?.value.endsWith("// conflict\n"),
  );
  assert.equal(await editor.inputValue(), await read("src/tags.ts"));
  await shot("conflict");

  // Replace without mounting the recovered tab. Opening it later must allow Undo.
  await search.fill("draftMarker");
  await field.fill("recoveredMarker");
  await status.getByText("1 result in 1 file").waitFor();
  await results.getByLabel("Replace occurrence").click();
  await status.getByText(/Replaced 1 occurrence/).waitFor();
  assert.equal(await editor.inputValue(), await read("src/tags.ts"));
  await search.fill("recoveredMarker");
  await field.fill("team");
  await status.getByText("1 result in 1 file").waitFor();
  await search.press("Enter");
  await expectSelection("recoveredMarker");
  assert.equal(
    await editor.evaluate((n: HTMLTextAreaElement) => n.selectionStart),
    prefix.indexOf("draftMarker"),
  );
  await shot("recovered");
  await editor.press("Control+z");
  await status.getByText("No results found.").waitFor();
  assert((await editor.inputValue()).startsWith(prefix));
  await search.fill("draftMarker");
  await status.getByText("1 result in 1 file").waitFor();
  await search.press("Enter");
  await expectSelection("draftMarker");
  const requestsBeforeTyping = searchRequests.length;
  await page.keyboard.type("revised");
  await status.getByText("No results found.").waitFor();
  await page.keyboard.insertText("DraftMarker");
  await status.getByText("1 result in 1 file").waitFor();
  await page.waitForTimeout(300); // Cover the search debounce window.
  assert.equal(searchRequests.length, requestsBeforeTyping);
  await results.locator(".result").click();
  await expectSelection("DraftMarker");

  // Give two dirty files identical hits. Dismissing one must survive edits in the other.
  const savedTags = await read("src/tags.ts");
  await search.fill("function tags");
  await status.getByText("1 result in 1 file").waitFor();
  await search.press("Enter");
  await expectSelection("function tags");
  await editor.press("Control+Home");
  await page.keyboard.insertText("// unsaved\n");
  await search.fill("unsaved");
  await field.fill("team");
  await status.getByText("2 results in 2 files").waitFor();
  const scans = searchRequests.length;
  const firstRow = results.locator('.search-line:has([data-tip^="src/search.ts:1 "])');
  await firstRow.hover();
  await firstRow.getByLabel("Dismiss result").click();
  await status.getByText("1 result in 1 file").waitFor();
  await editor.press("Control+End");
  await page.keyboard.type("// local edit");
  await page.waitForTimeout(300);
  assert.equal(searchRequests.length, scans);
  assert.equal(await firstRow.count(), 0, "dismissed dirty hit returned after an unrelated edit");
  await results.locator('[data-tip^="src/tags.ts:1 "]').waitFor();
  await shot("dismissed");
  // Simulate another editor updating this buffer while the modal owns keyboard focus.
  await all.click();
  await confirm.waitFor();
  await editor.evaluate((input: HTMLTextAreaElement) => {
    input.setRangeText(" while confirming", input.value.length, input.value.length, "end");
    input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText" }));
  });
  await confirm.getByRole("button", { name: "Replace", exact: true }).click();
  await status.getByText(/Unsaved content changed in src\/tags.ts/).waitFor();
  assert.equal(await firstRow.count(), 0);
  const beforeReplace = await editor.inputValue();
  assert(beforeReplace.startsWith("// unsaved\n") && beforeReplace.endsWith(" while confirming"));
  await shot("stale-preview");
  await all.click();
  await confirm.getByText(/Replace 1 occurrence across 1 file/).waitFor();
  await confirm.getByRole("button", { name: "Replace", exact: true }).click();
  await status.getByText(/Replaced 1 occurrence/).waitFor();
  await status.getByText("No results found.").waitFor();
  assert.equal(await editor.inputValue(), beforeReplace.replace("unsaved", "team"));
  assert.equal(await read("src/tags.ts"), savedTags);
  await shot("dirty-replace");
  await editor.press("Control+z");
  await status.getByText("1 result in 1 file").waitFor();
  assert.equal(await editor.inputValue(), beforeReplace);
  assert.equal(await firstRow.count(), 0);
  assert.equal(searchRequests.length, scans);
  await byTitle("Refresh search").click();
  await status.getByText("2 results in 2 files").waitFor();
  await firstRow.waitFor();
  const refreshed = searchRequests.length;
  const tagsFile = results.locator('.search-group:has([data-tip="src/tags.ts"])');
  await tip(tagsFile, "src/tags.ts").hover();
  await tagsFile.getByLabel("Dismiss file").click();
  await status.getByText("1 result in 1 file").waitFor();
  await editor.press("Control+End");
  await page.keyboard.type(" here");
  assert.equal(await tagsFile.count(), 0);
  await editor.press("Control+Home");
  await editor.press("End");
  await page.keyboard.type(" suffix");
  assert.equal(await tagsFile.count(), 0);
  await page.keyboard.type(" unsaved");
  await status.getByText("2 results in 2 files").waitFor();
  assert.equal(await tagsFile.locator("b").innerText(), "1");
  assert.equal(searchRequests.length, refreshed);
  const persisted = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      Object.values<Record<string, { text: string }>>(
        response.request().postDataJSON()[0].recovery ?? {},
      )[0]?.["src/tags.ts"]?.text.startsWith("// unsaved suffix team\n"),
  );
  await all.click();
  await confirm.getByRole("button", { name: "Replace", exact: true }).click();
  await status.getByText(/Replaced 2 occurrences across 2 files/).waitFor();
  assert((await editor.inputValue()).startsWith("// unsaved suffix team\n"));
  await status.getByText("No results found.").waitFor();
  assert.deepEqual(saves, []);
  await shot("dirty-batch");
  assert((await persisted).ok());
  await page.reload();
  await byTitle("Search").click();
  await search.fill("// team");
  await status.getByText("1 result in 1 file").waitFor();
  assert((await editor.inputValue()).startsWith("// unsaved suffix team\n"));
  await search.press("Enter");
  await expectSelection("// team");
  assert((await editor.inputValue()).includes("revisedDraftMarker"));
  await shot("recovered-batch");
  assert.equal(await read("src/tags.ts"), savedTags);
  assert(searchRequests.some((body) => body.includes('"bufferPaths"')));
  assert(
    searchRequests.every(
      (body) =>
        !body.includes("// unsaved") &&
        !body.includes("ignored snapshot") &&
        !body.includes("revisedDraftMarker"),
    ),
  );
  assert.equal(await read("src/search.ts"), savedSearch);
  assert.equal(await read("cache/index.ts"), "project");
  assert(savedSearch.includes("Workspace"));
  assert.deepEqual(errors, []);
  console.log(
    "Search integration passed: grouped results, wrap, filters, keyboard and clicked match selection, regex errors, replace preview, cancel, cross-thread unsaved search, local live edits, stable match dismissal, dirty replace, Undo, recovery, mixed disk conflict, all, single, refresh, focus and responsive layout.",
  );
});
