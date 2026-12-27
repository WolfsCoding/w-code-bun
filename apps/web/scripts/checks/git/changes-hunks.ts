import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { fixture } from "@w-code/testing/fixture";
import { dismiss, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. The optional argument receives screenshots of the disposable checkout.
const project = await fixture();
const { root, profile } = project;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
function git(...args: string[]) {
  const process = Bun.spawnSync(["git", ...args], { cwd: root, env });
  if (process.exitCode) throw Error(process.stderr.toString());
  return process.stdout.toString();
}
const file = "src/search.ts";
const disk = Bun.file(join(root, file));
const index = () => git("show", ":" + file);
const original = await disk.text();
const first = original.replace("limit = 10", "limit = 20");
const last = original.replace("tag.toLowerCase()", "tag.trim().toLowerCase()");
const both = first.replace("tag.toLowerCase()", "tag.trim().toLowerCase()");
const withComment = (text: string) =>
  text.replace("  const term", "  // " + "abcdefghijklmnopqrstuvwxyz".repeat(5) + "\n  const term");
const otherFile = "src/terms.ts";
const otherDisk = Bun.file(join(root, otherFile));
const terms = (text: string) => withComment(text).replaceAll("searchProjects", "searchTerms");
await Bun.write(otherDisk, terms(original));
git("init", "-b", "main");
for (const [key, value] of Object.entries({
  "user.name": "Example",
  "user.email": "example@example.invalid",
  "commit.gpgSign": "false",
  "core.hooksPath": "/dev/null",
  "core.autocrlf": "false",
}))
  git("config", key, value);
git("add", ".");
git("commit", "-m", "Initial search");
await Bun.write(disk, both);
await Bun.write(join(root, "README.md"), "# Orbit\n");
await withCleanup(async (defer) => {
  defer(() => rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 }));
  const host = startHost({ ...project, assets: repoPath("dist") });
  defer(() => host.close());
  // The width checks below exercise automatic layout with split-line wrapping enabled.
  const { origin, hash } = new URL(host.url);
  const preferences = await fetch(origin + "/api/preferences", {
    method: "POST",
    headers: { origin, authorization: "Bearer " + hash.slice(1) },
    body: JSON.stringify(["device", { diffLayout: "auto", wrapDiff: true }]),
  });
  assert.ok(preferences.ok);
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1550, height: 830 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const requests: Record<string, unknown>[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/api/gitAction")) requests.push(request.postDataJSON()[1]);
  });
  const capture = async (name: string, held = false) => {
    if (!process.argv[2]) return;
    await mkdir(process.argv[2], { recursive: true });
    if (!held) await page.mouse.move(925, 50);
    await page.evaluate(() => document.fonts.ready);
    const geometry = await preview.evaluate((el) => {
      const code = el.querySelector(".patch-code")!;
      return {
        viewport: [innerWidth, innerHeight],
        editor: [
          el.getBoundingClientRect().x,
          el.getBoundingClientRect().y,
          el.clientWidth,
          el.clientHeight,
        ],
        split: code.classList.contains("split"),
        panes: Array.from(
          code.querySelectorAll(".patch-row:first-of-type .patch-line"),
          (line) => line.clientWidth,
        ),
      };
    });
    console.log(JSON.stringify({ capture: name, ...geometry }));
    await page.screenshot({ path: join(process.argv[2], name + ".png") });
  };
  const preview = page.getByRole("region", { name: "Changes preview" });
  // A partly staged file opens with what is left. Its staged part has a button of its own.
  const choose = async (side: "Changes" | "Staged Changes", path = file) => {
    const row = page.getByRole("button", { name: "Show Changes " + path, exact: true });
    const part = page.getByRole("button", { name: "Show Staged Part " + path, exact: true });
    await row.hover();
    await (side === "Staged Changes" && (await part.count()) ? part : row).click();
  };
  const box = (state: string) => page.locator(`.changes-file [aria-label="Stage ${file}"]${state}`);
  const stage = preview.getByRole("button", { name: "Stage Hunk", exact: true });
  const unstage = preview.getByRole("button", { name: "Unstage Hunk", exact: true });
  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  // The side panes took their widths from 1550. The other 12 are the gaps.
  await page.setViewportSize({ width: 1562, height: 830 });
  await tip(page, "Source Control").click();
  await choose("Changes", "README.md");
  await preview.getByText("# Orbit", { exact: true }).waitFor();
  assert.equal(await stage.count(), 0);
  assert.equal(await preview.getByRole("checkbox").count(), 0);
  await choose("Changes");
  await stage.nth(1).waitFor();
  // The W Midnight open-diff reference uses two number columns, 18px rows
  // and a hanging indent for the last call. Measure relative to the editor.
  const stacked = preview.locator(".patch-code:not(.split)");
  const fills = () =>
    preview
      .locator('.patch-line:not([data-sign=" "]) .patch-text')
      .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).backgroundColor));
  const removed = "rgb(51, 31, 31)";
  const wholeAdded = "rgb(44, 78, 47)";
  // Measure actual rendered line transitions, including breaks inside a token.
  const addedLines = stacked.locator('.patch-line[data-sign="+"] .patch-text');
  const wraps = (cells = addedLines) =>
    cells.evaluateAll((lines) =>
      lines.map((line) => {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        const offsets: number[] = [];
        let offset = 0,
          top = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (let i = 0; i < node.textContent!.length; i++, offset++) {
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            const y = range.getBoundingClientRect().top;
            if (offset && y > top + 9) offsets.push(offset);
            top = y;
          }
        }
        return offsets;
      }),
    );
  await page.evaluate(() => document.fonts.ready);
  const layout = await stacked.evaluate((pane) => {
    const origin = pane.getBoundingClientRect();
    const lines = [...pane.querySelectorAll<HTMLElement>(".patch-text")];
    const changed = [
      ...pane.querySelectorAll<HTMLElement>('.patch-line:not([data-sign=" "]) .patch-text'),
    ];
    const geometry = changed.map((line) => {
      const rect = line.getBoundingClientRect();
      return [rect.x - origin.x, rect.y - origin.y, rect.height];
    });
    const colors = [".we-keyword", ".we-function", ".we-numeric", ".we-named"].map(
      (kind) => getComputedStyle(pane.querySelector(kind)!).color,
    );
    const words = changed.map((line) =>
      [...line.querySelectorAll("[data-inline]")].map((span) => span.textContent).join(""),
    );
    return { colors, geometry, words, first: lines[0].textContent, last: lines.at(-1)?.textContent };
  });
  assert.equal(layout.first, original.split("\n")[0]);
  assert.equal(layout.last, " ");
  assert.deepEqual(layout.words, ["10", "20", "", "trim()."]);
  assert.deepEqual(layout.colors, [
    "rgb(255, 123, 114)",
    "rgb(210, 168, 255)",
    "rgb(181, 206, 168)",
    "rgb(78, 201, 176)",
  ]);
  assert.deepEqual(layout.geometry, [
    [109, 198, 18],
    [109, 216, 18],
    [109, 468, 18],
    [109, 486, 36],
  ]);
  assert.deepEqual(await wraps(), [[], [65]]);
  assert.deepEqual(await fills(), [removed, "rgb(52, 64, 57)", removed, "rgb(29, 41, 31)"]);
  await capture("open-diff");
  await capture("stage-hunks");
  // Measure the preview, not the browser viewport. A long unchanged line
  // makes it possible to measure the original and modified sides separately.
  const refresh = () => page.locator(".changes").getByLabel("Refresh", { exact: true }).click();
  const long = preview
    .locator(".patch-row")
    .filter({ hasText: "abcdefghijklmnopqrstuvwxyz" })
    .locator(".patch-text");
  const chooseMode = (mode: string) => tip(preview, mode + " diff view").click();
  const closeDiff = () => preview.getByLabel("Close diff").click();
  const assertLayout = async (target: number, split: boolean, offsets: number[][], shot: string) => {
    const current = await preview.evaluate((el) => el.clientWidth);
    if (target !== current) {
      // Separate programmatic changes from a burst of window resize events.
      await page.waitForTimeout(250);
      await page.setViewportSize({ width: page.viewportSize()!.width + target - current, height: 830 });
    }
    await page.waitForFunction(
      ({ target, split }) => {
        const el = document.querySelector(".changes-preview");
        return el?.clientWidth === target && !!el.querySelector(".patch-code.split") === split;
      },
      { target, split },
    );
    await long.first().waitFor();
    await page.evaluate(
      () => new Promise((request) => requestAnimationFrame(() => requestAnimationFrame(request))),
    );
    const observed = await wraps(long);
    assert.deepEqual(observed, offsets, shot);
    const widths = await long.evaluateAll((lines) =>
      lines.map((line) => line.parentElement!.clientWidth),
    );
    if (split) {
      assert.deepEqual(widths, [Math.floor(target / 2) - 50, Math.ceil(target / 2) - 15], shot);
      assert.deepEqual(
        await long.evaluateAll((lines) =>
          lines.map((line) => {
            const pane = line.closest(".patch-code")!;
            return (
              line.previousElementSibling!.getBoundingClientRect().x - pane.getBoundingClientRect().x
            );
          }),
        ),
        [39, Math.floor(target / 2) + 25],
        shot,
      );
      assert.deepEqual(
        await long.evaluateAll((lines) => lines.map((line) => line.clientHeight)),
        offsets.map((breaks) => (1 + breaks.length) * 18),
        shot,
      );
    }
    console.log(JSON.stringify({ shot, width: target, split, widths, wraps: observed }));
    await capture(shot);
  };
  await closeDiff();
  // This index is the disposable fixture's only. Restore its original
  // contents before running the existing stage/unstage checks.
  await Bun.write(disk, withComment(original));
  git("add", file);
  await Bun.write(disk, withComment(both));
  await refresh();
  await choose("Changes");
  await assertLayout(660, false, [[5, 73]], "auto-660");
  const pick = preview.getByRole("checkbox", { name: "Select added line 12", exact: true });
  await pick.check();
  await assertLayout(900, false, [[5, 107]], "auto-900");
  await assertLayout(901, true, [[], [5, 54, 103]], "auto-901");
  assert(await pick.isChecked());
  await pick.uncheck();
  await assertLayout(1200, true, [[], [5, 75]], "auto-1200");
  await assertLayout(660, false, [[5, 73]], "auto-back-660");
  await chooseMode("Split");
  await assertLayout(660, true, [[], [5, 37, 69, 101, 133]], "split-660");
  const positions = () =>
    long.evaluateAll((lines) => lines.map((line) => line.firstElementChild!.getBoundingClientRect().x));
  const [left, right] = await positions();
  await preview.locator(".patch-code").evaluate((pane) => {
    pane.scrollLeft = 30;
  });
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLElement>(".patch-code")?.style.getPropertyValue("--patch-offset") ===
      "-30px",
  );
  assert.deepEqual(await positions(), [left - 30, right]);
  await preview.locator(".patch-code").evaluate((pane) => {
    pane.scrollLeft = 0;
  });
  await assertLayout(1200, true, [[], [5, 75]], "split-1200");
  await assertLayout(660, true, [[], [5, 37, 69, 101, 133]], "split-back-660");
  await chooseMode("Stacked");
  await assertLayout(660, false, [[5, 73]], "stacked-660");
  await assertLayout(1200, false, [[]], "stacked-1200");
  await closeDiff();
  await choose("Changes");
  await assertLayout(1200, false, [[]], "stacked-reopen");
  await chooseMode("Automatic");
  await assertLayout(1200, true, [[], [5, 75]], "reset-1200");
  // The right sash has enough travel to cross 900px within the pane width limits.
  // Pausing must preserve its starting width. Releasing must preserve temporary inline mode.
  const drag = async (name: string, samples: [number, boolean][]) => {
    const divider = page.locator(".divider").last();
    const sash = await divider.boundingBox();
    assert(sash);
    const y = sash.y + sash.height / 2;
    await page.mouse.move(sash.x + sash.width / 2, y);
    await page.mouse.down();
    try {
      for (const [width, split] of samples) {
        const current = await preview.evaluate((el) => el.clientWidth);
        const box = await divider.boundingBox();
        await page.mouse.move(box!.x + box!.width / 2 + width - current, y, { steps: 4 });
        await page.waitForTimeout(260);
        assert.deepEqual(
          await preview.evaluate((el) => [el.clientWidth, !!el.querySelector(".patch-code.split")]),
          [width, split],
          name,
        );
        console.log(JSON.stringify({ drag: name, width, split }));
        if (width === 901) await capture(name + "-hold-901", true);
      }
    } finally {
      await page.mouse.up();
    }
    await page.waitForTimeout(260);
    assert.equal(await preview.locator(".patch-code.split").count(), Number(samples.at(-1)![1]));
  };
  await pick.check();
  await drag("shrink", [
    [901, true],
    [900, false],
    [890, false],
  ]);
  await drag("grow", [
    [900, false],
    [901, false],
    [1200, false],
  ]);
  assert(await pick.isChecked());
  await pick.uncheck();
  await assertLayout(1200, false, [[]], "grow-released");
  await assertLayout(1210, false, [[]], "program-after-drag");
  await closeDiff();
  await choose("Changes");
  await assertLayout(
    1210,
    true,
    [
      [5, 71],
      [5, 75],
    ],
    "reopen-wide",
  );
  await assertLayout(
    1200,
    true,
    [
      [5, 70],
      [5, 75],
    ],
    "restore-wide",
  );
  await drag("to-900", [[900, false]]);
  await drag("retest", [
    [901, false],
    [1200, false],
  ]);
  await chooseMode("Automatic");
  await assertLayout(1200, true, [[], [5, 75]], "auto-reselected");
  await chooseMode("Split");
  await drag("split-roundtrip", [
    [890, true],
    [901, true],
    [1200, true],
  ]);
  await chooseMode("Stacked");
  await drag("stacked-roundtrip", [
    [900, false],
    [901, false],
    [1200, false],
  ]);
  await chooseMode("Automatic");
  await drag("wide-roundtrip", [
    [900, false],
    [890, false],
    [901, true],
    [1200, true],
  ]);
  // W Code measures the editor before counting each window event. Two
  // quick changes alone don't engage smooth resizing, while a series does.
  const burst = async (start: number, widths: number[]) => {
    const base = page.viewportSize()!.width - 1200;
    await page.setViewportSize({ width: base + start, height: 830 });
    await page.waitForTimeout(300);
    for (const width of widths) {
      await page.setViewportSize({ width: base + width, height: 830 });
      await page.waitForTimeout(35);
    }
    await page.waitForTimeout(260);
  };
  await burst(900, [901, 1200]);
  await assertLayout(1200, true, [[], [5, 75]], "window-burst");
  await burst(860, [870, 880, 890, 900, 901, 950, 1000, 1100, 1200]);
  await assertLayout(1200, false, [[]], "continuous-window");
  await closeDiff();
  await choose("Changes");
  await assertLayout(
    1200,
    true,
    [
      [5, 70],
      [5, 75],
    ],
    "opened-wide",
  );
  await chooseMode("Split");
  await assertLayout(
    660,
    true,
    [
      [5, 32, 59, 86, 113],
      [5, 37, 69, 101, 133],
    ],
    "split-narrow",
  );
  await closeDiff();
  await choose("Changes");
  await assertLayout(
    660,
    true,
    [
      [5, 32, 59, 86, 113],
      [5, 37, 69, 101, 133],
    ],
    "split-reopen",
  );
  await chooseMode("Automatic");
  await assertLayout(660, false, [[5, 73]], "reset-660");
  await closeDiff();
  // Switch directly between working tree models in a single preview.
  // Only search.ts is also open as a regular editor in this fixture.
  await Bun.write(otherDisk, terms(both));
  await refresh();
  await choose("Changes");
  await assertLayout(660, false, [[5, 73]], "switch-a-660");
  await assertLayout(1200, true, [[], [5, 75]], "switch-a-wide");
  const wrapButton = preview.getByLabel("Wrap split lines");
  const switchFile = async (path: string, wrap: boolean, shot: string) => {
    await choose("Changes", path);
    await preview
      .locator(".patch-code")
      .filter({ hasText: path === file ? "searchProjects" : "searchTerms" })
      .waitFor();
    await assertLayout(
      1200,
      true,
      wrap
        ? [
            [5, 70],
            [5, 75],
          ]
        : [[], []],
      shot,
    );
    assert.equal(await wrapButton.getAttribute("aria-pressed"), String(wrap), shot);
  };
  await switchFile(otherFile, true, "switch-b-direct");
  await switchFile(file, true, "switch-a-return");
  await wrapButton.click();
  await assertLayout(1200, true, [[], []], "switch-a-off");
  await switchFile(otherFile, true, "switch-b-after-toggle");
  await wrapButton.click();
  await assertLayout(1100, true, [[], []], "switch-b-resize");
  await assertLayout(1200, true, [[], []], "switch-b-wide");
  await switchFile(file, false, "switch-a-retained");
  await switchFile(otherFile, true, "switch-b-return");
  const sampleWidth =
    page.viewportSize()!.width + 660 - (await preview.evaluate((el) => el.clientWidth));
  await closeDiff();
  await Bun.write(otherDisk, terms(original));
  await Bun.write(disk, original);
  git("add", file);
  await Bun.write(disk, both);
  await page.setViewportSize({ width: sampleWidth, height: 830 });
  await refresh();
  await choose("Changes");
  await stage.nth(1).waitFor();
  await chooseMode("Stacked");
  // Same additional lines captured in W Code at 1550x824. Respect the dot,
  // comma, opening bracket and a forced break inside one long comment.
  const samples = [
    "  const projectsByStatus = workspace.currentProject.searchResults.filterProjectsByStatus();",
    "  const summary = combineResults(firstProject,mostRecentProject,remainingProjects);",
    "  const selectedProject = workspace.currentProject.searchResults[selectedProjectIndex];",
    "  // " + "abcdefghijklmnopqrstuvwxyz".repeat(5),
  ];
  const withSamples = original.replace("  const term", samples.join("\n") + "\n  const term");
  const assertSigns = async (sign: string, count: number) => {
    const lines = preview.locator(".patch-line").filter({ has: page.locator("input") });
    const rows = await lines.evaluateAll((nodes) =>
      nodes.map((line) => {
        const marker = line.querySelector<HTMLElement>(".patch-sign")!;
        const text = line.querySelector<HTMLElement>(".patch-text")!;
        return {
          signs: marker.dataset.number!.split("\n"),
          whitespace: getComputedStyle(marker).whiteSpace,
          height: text.clientHeight,
        };
      }),
    );
    assert.equal(rows.length, samples.length);
    assert.equal(await lines.locator("input").count(), samples.length);
    for (const row of rows) {
      assert.equal(row.whitespace, "pre");
      assert.deepEqual(row.signs, Array(row.height / 18).fill(sign));
    }
    assert.equal(rows.flatMap((row) => row.signs).length, count);
    console.log(JSON.stringify({ sign, count, lines: rows.length }));
  };
  await Bun.write(disk, withSamples);
  await refresh();
  await addedLines.nth(3).waitFor();
  // Reloading retains the modified caret on the options line. The W Code
  // color reference opened this insertion as a fresh comparison.
  await preview.locator("[data-current-edit]").filter({ hasText: "limit = 10" }).waitFor();
  await closeDiff();
  await choose("Changes");
  await addedLines.nth(3).waitFor();
  assert.deepEqual(await addedLines.allTextContents(), samples);
  assert.deepEqual(await wraps(), [[66], [64], [64], [5, 73]]);
  assert.deepEqual(await fills(), ["rgb(60, 94, 65)", wholeAdded, wholeAdded, wholeAdded]);
  await assertSigns("+", 9);
  await capture("wrap-punctuation");
  // Headless Chromium overlays scrollbars. Reserve the width that WebView2
  // takes from the scroll container when the same diff overflows vertically.
  const scroller = preview.locator(".diff-list > .scroll");
  const assertReveal = async (line: number, scroll: number, y: number) => {
    const active = scroller.locator("[data-first-edit] .patch-line:last-child");
    await active.waitFor();
    const geometry = await active.evaluate((node) => {
      const viewport = node.closest(".scroll")!;
      return {
        line: Number(
          node.querySelector(".patch-sign")!.previousElementSibling!.getAttribute("data-number"),
        ),
        scroll: viewport.scrollTop,
        y: node.getBoundingClientRect().top - viewport.getBoundingClientRect().top,
      };
    });
    console.log(JSON.stringify({ reveal: geometry }));
    assert.deepEqual(geometry, { line, scroll, y });
  };
  const cellWidth = () => addedLines.first().evaluate((node) => node.getBoundingClientRect().width);
  const beforeGutter = await cellWidth();
  await scroller.evaluate((node) => (node.style.paddingRight = "10px"));
  assert.equal(await cellWidth(), beforeGutter);
  assert.deepEqual(await wraps(), [[66], [64], [64], [5, 73]]);
  await scroller.evaluate((node) => node.style.removeProperty("padding-right"));
  await page.setViewportSize({ width: sampleWidth + 282, height: 830 });
  await addedLines.first().locator(".patch-break").waitFor({ state: "detached" });
  assert.deepEqual((await wraps()).slice(0, 3), [[], [], []]);
  await page.setViewportSize({ width: sampleWidth, height: 830 });
  await addedLines.first().locator(".patch-break").waitFor({ state: "attached" });
  assert.deepEqual(await wraps(), [[66], [64], [64], [5, 73]]);
  await chooseMode("Split");
  await assertSigns("+", 17);
  await capture("wrap-insert-split");
  await closeDiff();
  await choose("Changes");
  await assertReveal(13, 77, 193);
  await capture("wrap-insert-split-reopen");
  // Reverse the samples in the disposable index to exercise wrapped deletions.
  await chooseMode("Stacked");
  await closeDiff();
  git("add", file);
  await Bun.write(disk, original);
  await refresh();
  await choose("Changes");
  await stacked
    .locator('.patch-line[data-sign="-"] .patch-break')
    .first()
    .waitFor({ state: "attached" });
  await assertSigns("−", 9);
  await assertReveal(13, 32, 346);
  await capture("wrap-delete");
  await chooseMode("Split");
  await assertSigns("−", 4);
  await assertReveal(13, 50, 274);
  await capture("wrap-delete-switch");
  await closeDiff();
  await choose("Changes");
  await preview
    .locator('.patch-line[data-sign="-"] .patch-break')
    .first()
    .waitFor({ state: "attached" });
  await assertSigns("−", 19);
  await assertReveal(13, 266, 346);
  await capture("wrap-delete-split-reopen");
  // A real wheel scroll must survive selection, clearing and a refresh of
  // the same diff. Only a new opening should center the first range again.
  await page.mouse.move(825, 400);
  await page.mouse.wheel(0, 50);
  await page.waitForFunction(() => document.querySelector(".diff-list > .scroll")?.scrollTop === 316);
  await assertReveal(13, 316, 296);
  await capture("wrap-delete-manual");
  const manual = preview.getByRole("checkbox", { name: "Select removed line 16", exact: true });
  await manual.check();
  assert(await manual.isChecked());
  await assertReveal(13, 316, 296);
  await preview.getByLabel("Clear selection").click();
  await assertReveal(13, 316, 296);
  await refresh();
  await assertReveal(13, 316, 296);
  await closeDiff();
  await choose("Changes");
  await assertReveal(13, 266, 346);
  await chooseMode("Stacked");
  await closeDiff();
  git("add", file);
  // The stacked view uses inline ranges on removed text. Split diff colors
  // the entire deleted row. Empty lines have no token spans to carry a fill.
  const oneSided = original
    .replace("  if (!term) {\n    return projects.slice(0, limit);\n  }\n\n", "")
    .replace("  return project.name", "  // Match names and tags.\n\n  return project.name");
  await Bun.write(disk, oneSided);
  await refresh();
  await choose("Changes");
  await preview.getByText("// Match names and tags.").waitFor();
  assert.deepEqual(await fills(), [...Array(4).fill(removed), wholeAdded, wholeAdded]);
  const active = stacked.locator("[data-first-edit] .patch-text");
  assert.equal(await active.textContent(), "  return projects");
  assert.equal(
    await active.evaluate((node) => getComputedStyle(node).backgroundColor),
    "rgb(52, 54, 58)",
  );
  const deletions = stacked.locator('.patch-line[data-sign="-"] .patch-text');
  assert.deepEqual(
    await deletions.evaluateAll((nodes) =>
      nodes.map((node) =>
        [...node.querySelectorAll("[data-inline]")].map((span) => span.textContent).join(""),
      ),
    ),
    ["if (!term) {", "    return projects.slice(0, limit);", "  }", ""],
  );
  assert.deepEqual(await addedLines.allTextContents(), ["  // Match names and tags.", " "]);
  await assertReveal(14, 0, 306);
  await capture("whole-lines");
  await closeDiff();
  await choose("Changes");
  await stacked.getByText("// Match names and tags.").waitFor();
  await capture("whole-lines-stacked-reopen");
  await preview.getByLabel("Split diff view").click();
  assert.deepEqual(await fills(), [...Array(4).fill("rgb(107, 53, 50)"), wholeAdded, wholeAdded]);
  await assertReveal(14, 0, 360);
  await capture("whole-lines-split");
  await closeDiff();
  await choose("Changes");
  await preview.locator(".patch-code.split").getByText("// Match names and tags.").waitFor();
  await assertReveal(14, 50, 346);
  await capture("whole-lines-split-reopen");
  await page.setViewportSize({ width: sampleWidth, height: 730 });
  await assertReveal(14, 50, 346);
  await closeDiff();
  await choose("Changes");
  await assertReveal(14, 100, 296);
  await capture("whole-lines-short-reopen");
  await page.setViewportSize({ width: sampleWidth, height: 830 });
  await preview.getByLabel("Stacked diff view").click();
  assert.equal(await disk.text(), oneSided);
  assert.equal(index(), original);
  assert.equal(requests.length, 0);
  await Bun.write(disk, both);
  await refresh();
  await preview.getByText("limit = 20", { exact: false }).waitFor();
  await stage.nth(1).waitFor();
  await stage.nth(1).click();
  await box(":indeterminate").waitFor();
  await preview.getByText("limit = 20", { exact: false }).waitFor();
  assert.equal(await stage.count(), 1);
  assert.equal(index(), last);
  assert.equal(await disk.text(), both);
  await capture("partial-index");
  await stage.click();
  await preview.getByText("No remaining changes", { exact: false }).waitFor();
  assert.equal(index(), both);
  await choose("Staged Changes");
  await preview.getByLabel("Split diff view").click();
  await unstage.nth(1).waitFor();
  const columns = preview.locator(".patch-code.split");
  assert((await columns.locator(".patch-line:last-child .patch-break").count()) > 0);
  for (const [sign, expected] of [
    ["-", "10"],
    ["+", "20"],
  ]) {
    const side = columns.locator('.patch-line[data-sign="' + sign + '"]');
    const numeric = side.locator(".we-numeric[data-inline]").first();
    assert.equal(await numeric.textContent(), expected);
    assert.equal(await numeric.evaluate((el) => getComputedStyle(el).color), layout.colors[2]);
    assert.equal(
      await side
        .locator(".we-function")
        .first()
        .evaluate((el) => getComputedStyle(el).color),
      layout.colors[1],
    );
  }
  await capture("unstage-hunks");
  await unstage.first().click();
  await box(":indeterminate").waitFor();
  await preview.getByText("tag.trim()", { exact: false }).waitFor();
  assert.equal(await unstage.count(), 1);
  assert.equal(index(), last);
  assert.equal(await disk.text(), both);
  await unstage.click();
  await preview.getByText("No remaining changes", { exact: false }).waitFor();
  assert.equal(index(), original);
  assert.equal(await disk.text(), both);
  await choose("Changes");
  await stage.nth(1).waitFor();
  await Bun.write(disk, both + "// external edit\n");
  await stage.first().click();
  await dismiss(page, "Git status changed.");
  await preview.getByText("// external edit", { exact: false }).waitFor();
  assert.equal(index(), original);
  assert.equal(await disk.text(), both + "// external edit\n");
  assert.equal(requests.length, 5);
  for (const request of requests) {
    assert.deepEqual(Object.keys(request).sort(), ["hunk", "hunkId", "kind", "path", "revision"]);
    assert.equal(request.path, file);
  }
  // Two adjacent replacements share one hunk. Select their old and new sides
  // independently; unified ordinals stay the same when switching layouts.
  const adjacent = first.replace("query.trim().toLowerCase()", "query.trim().toLocaleLowerCase()");
  const line = (side: "added" | "removed", n: number) =>
    preview.getByRole("checkbox", { name: "Select " + side + " line " + n, exact: true });
  const stageLines = preview.getByRole("button", { name: "Stage Selected Lines", exact: true });
  const unstageLines = preview.getByRole("button", { name: "Unstage Selected Lines", exact: true });
  await Bun.write(disk, adjacent);
  await page.locator(".changes").getByLabel("Refresh", { exact: true }).click();
  await preview.getByText("toLocaleLowerCase()", { exact: false }).waitFor();
  await stage.waitFor();
  assert.equal(await stage.count(), 1);
  await preview.getByLabel("Stacked diff view").click();
  await line("removed", 12).click();
  await line("added", 13).click({ modifiers: ["Shift"] });
  assert.equal(await preview.getByRole("checkbox", { checked: true }).count(), 4);
  await preview.getByLabel("Clear selection").click();
  assert.equal(await preview.getByRole("checkbox", { checked: true }).count(), 0);
  await line("removed", 12).check();
  await line("added", 12).check();
  assert(await stage.isDisabled());
  await capture("stage-lines");
  await stageLines.click();
  await box(":indeterminate").waitFor();
  await line("added", 13).waitFor();
  assert.equal(await preview.getByRole("checkbox").count(), 2);
  assert.equal(index(), first);
  assert.equal(await disk.text(), adjacent);
  await capture("partial-lines");
  await line("removed", 13).check();
  await line("added", 13).click({ modifiers: ["Shift"] });
  await stageLines.click();
  await preview.getByText("No remaining changes", { exact: false }).waitFor();
  assert.equal(index(), adjacent);
  await choose("Staged Changes");
  await line("removed", 13).check();
  await preview.getByLabel("Split diff view").click();
  assert(await line("removed", 13).isChecked());
  await line("added", 13).click({ modifiers: ["Shift"] });
  assert.equal(await preview.getByRole("checkbox", { checked: true }).count(), 2);
  await capture("unstage-lines");
  await unstageLines.click();
  await box(":indeterminate").waitFor();
  await line("added", 12).waitFor();
  assert.equal(index(), first);
  assert.equal(await disk.text(), adjacent);
  await choose("Changes");
  await line("added", 13).check();
  await Bun.write(disk, adjacent + "// another external edit\n");
  await stageLines.click();
  await dismiss(page, "Git status changed.");
  await preview.getByText("// another external edit", { exact: false }).waitFor();
  assert.equal(index(), first);
  assert.equal(await disk.text(), adjacent + "// another external edit\n");
  assert.deepEqual(
    requests.slice(5).map((r) => [r.kind, r.lines]),
    [
      ["stageLines", [0, 2]],
      ["stageLines", [0, 1]],
      ["unstageLines", [1, 3]],
      ["stageLines", [1]],
    ],
  );
  for (const request of requests.slice(5))
    assert.deepEqual(Object.keys(request).sort(), [
      "hunk",
      "hunkId",
      "kind",
      "lines",
      "path",
      "revision",
    ]);

  // Keep the staged limit edit and pick one of two replacements in each hunk.
  const picked = adjacent.replace("tag.toLowerCase()", "tag.trim().toLowerCase()");
  const multi = picked
    .replace("if (!term)", "if (!term.length)")
    .replace("project.name.toLowerCase()", "project.name.trim().toLowerCase()");
  await Bun.write(disk, multi);
  await page.locator(".changes").getByLabel("Refresh", { exact: true }).click();
  await preview.getByText("!term.length", { exact: false }).waitFor();
  await preview.getByLabel("Stacked diff view").click();
  await line("removed", 13).check();
  await line("added", 26).click({ modifiers: ["Shift"] });
  assert.equal(await preview.getByRole("checkbox", { checked: true }).count(), 8);
  await preview.getByLabel("Clear selection").click();
  const selectPair = async (n: number) => {
    await line("removed", n).check();
    await line("added", n).check();
  };
  await selectPair(26);
  await selectPair(13);
  await preview.getByText("4 selected · 2 hunks").waitFor();
  await capture("stage-across-hunks");
  await stageLines.click();
  await line("removed", 13).waitFor({ state: "detached" });
  await line("added", 25).waitFor();
  assert.equal(index(), picked);
  assert.equal(await disk.text(), multi);
  assert.equal(requests.length, 10);
  await capture("partial-across-hunks");
  await choose("Staged Changes");
  await selectPair(13);
  await preview.getByLabel("Split diff view").click();
  await selectPair(26);
  await preview.getByText("4 selected · 2 hunks").waitFor();
  await capture("unstage-across-hunks");
  await preview.getByLabel("Wrap split lines").click();
  const pane = preview.locator(".patch-code.split");
  const measure = () =>
    pane.evaluate((node) => {
      const cells = Array.from(node.querySelectorAll<HTMLElement>(".patch-text"));
      const pair = Array.from(node.querySelectorAll<HTMLElement>(".patch-row")).find((row) =>
        row.textContent?.includes("tag.trim()"),
      )!;
      return {
        range: node.scrollWidth - node.clientWidth,
        heights: [...new Set(cells.map((cell) => cell.clientHeight))],
        fixed: pair.querySelector("input")!.getBoundingClientRect().left,
        columns: Array.from(
          pair.querySelectorAll(".patch-text > span"),
          (text) => text.getBoundingClientRect().left,
        ),
      };
    });
  const before = await measure();
  assert(before.range > 30);
  assert.equal(before.heights.length, 1);
  assert(before.heights[0] < 25);
  await pane.evaluate((node) => {
    node.scrollLeft = 30;
  });
  await page.waitForFunction(
    () =>
      document
        .querySelector<HTMLElement>(".patch-code.split")
        ?.style.getPropertyValue("--patch-offset") === "-30px",
  );
  const after = await measure();
  assert.equal(after.fixed, before.fixed);
  assert.deepEqual(
    after.columns,
    before.columns.map((x) => x - 30),
  );
  assert.equal(after.columns.length, 2);
  await capture("split-horizontal");
  await unstageLines.click();
  await line("removed", 13).waitFor({ state: "detached" });
  await line("added", 12).waitFor();
  assert.equal(index(), first);
  assert.equal(await disk.text(), multi);
  assert.equal(requests.length, 11);
  for (const request of requests.slice(9)) {
    assert.deepEqual(Object.keys(request).sort(), ["hunks", "kind", "path", "revision"]);
    assert.equal(request.path, file);
    const hunks = request.hunks as { hunk: number; lines: number[] }[];
    assert.deepEqual(
      hunks.map((h) => h.hunk),
      [0, 1],
    );
    for (const hunk of hunks) assert.deepEqual(Object.keys(hunk).sort(), ["hunk", "hunkId", "lines"]);
  }
  await choose("Changes");
  await selectPair(13);
  await selectPair(26);
  const external = multi + "// changed after selecting two hunks\n";
  await Bun.write(disk, external);
  await stageLines.click();
  await dismiss(page, "Git status changed.");
  await preview.getByText("// changed after selecting", { exact: false }).waitFor();
  assert.equal(index(), first);
  assert.equal(await disk.text(), external);
  await preview.getByLabel("Close diff").click();
  await page.locator(".we-input").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("// unsaved");
  await page.locator(".dot").waitFor();
  await choose("Changes");
  await stage.first().waitFor();
  assert(await stage.first().isDisabled());
  assert(await line("added", 13).isDisabled());
  await page.keyboard.press("Control+s");
  await dismiss(page, "Git previews are read-only.");
  assert.equal(await disk.text(), external);
  await choose("Staged Changes");
  await line("removed", 12).waitFor();
  assert(await line("removed", 12).isDisabled());
  assert.equal(index(), first);
  assert.equal(await disk.text(), external);

  // Keep the dirty source file untouched. Stage the last of three changes
  // in the other fixture file, then reload edits above and below the viewport.
  const base = Array.from(
    { length: 180 },
    (_, i) => `export const item${String(i + 1).padStart(3, "0")} = ${i + 1};\n`,
  ).join("");
  const lastOnly = base.replace("120 = 120;", "120 = 1200;");
  const changed = lastOnly.replace("045 = 45;", "045 = 450;").replace("082 = 82;", "082 = 820;");
  const footerPosition = () =>
    page
      .locator("footer")
      .last()
      .getByText(/^\d+:\d+$/)
      .innerText();
  async function checkMetadata(staged: boolean, indentation: string, eol = "LF") {
    const footer = page.locator("footer").last();
    await footer.getByText(indentation, { exact: true }).waitFor();
    const labels = (await footer.innerText()).split("\n");
    assert.equal(labels.includes("UTF-8"), !staged);
    assert.deepEqual(
      labels.filter((label) => /^(?:LF|CRLF)$/.test(label)),
      staged ? [] : [eol],
    );
  }
  for (const mode of ["Stacked", "Split"]) {
    await chooseMode(mode);
    await closeDiff();
    const sourcePosition = await footerPosition();
    await Bun.write(otherDisk, base);
    git("add", otherFile);
    await Bun.write(otherDisk, changed);
    await refresh();
    await choose("Changes", otherFile);
    await stage.nth(2).waitFor();
    await checkMetadata(false, "4 spaces");
    const split = mode === "Split";
    const initial = split ? 455 : 473;
    await assertReveal(45, initial, 337);
    const modified = preview.locator(".patch-code");
    assert(await modified.evaluate((el) => el === document.activeElement));
    for (const [key, expected] of [
      ["ArrowRight", "45:2"],
      ["ArrowDown", "46:2"],
      ["ArrowUp", "45:2"],
      ["End", "45:28"],
      ["Home", "45:1"],
    ]) {
      await page.keyboard.press(key);
      assert.equal(await footerPosition(), expected);
    }
    await scroller.evaluate((el) => (el.scrollTop += 1350));
    const checkPosition = async (step: string, shift = 0) => {
      const marker = scroller.locator(".patch-row").filter({ hasText: "item110" });
      await marker.waitFor();
      const actual = await marker.evaluate((row) => {
        const view = row.closest(".scroll")!;
        return {
          top: view.scrollTop,
          y: row.getBoundingClientRect().top - view.getBoundingClientRect().top,
        };
      });
      console.log(JSON.stringify({ mode, step, ...actual }));
      assert.deepEqual(actual, { top: initial + 1350, y: (split ? 157 : 175) + shift });
    };
    await checkPosition("manual");
    assert.equal(await footerPosition(), "45:1");
    // The preview owns navigation only when its text has focus. Hunk
    // controls must still receive their own keyboard activation.
    await stage.nth(2).focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await footerPosition(), "45:1");
    await page.keyboard.press("Enter");
    await stage.nth(2).waitFor({ state: "detached" });
    await stage.nth(1).waitFor();
    await checkPosition("stage-last");
    assert(await modified.evaluate((el) => el === document.activeElement));
    assert.equal(await footerPosition(), "121:1");
    assert.equal(git("show", ":" + otherFile), lastOnly);
    assert.equal(await otherDisk.text(), changed);
    const edited = changed.replace("158 = 158;", "158 = 1580;");
    await Bun.write(otherDisk, edited);
    await refresh();
    await stage.nth(2).waitFor();
    await checkPosition("external-edit");
    assert.equal(await footerPosition(), "121:1");
    // W Code retains the numbered viewport when an external insertion
    // shifts the text down by three rows.
    await Bun.write(
      otherDisk,
      edited.replace("export const item068", "// alpha\n// beta\n// gamma\nexport const item068"),
    );
    await refresh();
    await stage.nth(3).waitFor();
    await checkPosition("insert", 54);
    assert.equal(await footerPosition(), "124:1");
    const oldCode = await preview.locator(".patch-code").elementHandle();
    await refresh();
    await oldCode!.waitForElementState("hidden");
    await checkPosition("refresh", 54);
    const goTo = page.getByRole("textbox", { name: "Go to Line/Column…" });
    const jump = async (target: string, expected: string) => {
      await goTo.fill(target);
      await goTo.press("Enter");
      assert.equal(await footerPosition(), expected);
      assert(await modified.evaluate((el) => el === document.activeElement));
    };
    await page.keyboard.press("Control+g");
    await goTo.fill("::invalid");
    await goTo.press("Enter");
    assert(await goTo.evaluate((el) => el === document.activeElement));
    await goTo.fill("1");
    const prompt = page.locator("dialog.wc-location");
    await prompt.waitFor();
    assert.equal(
      await prompt.evaluate((el) => getComputedStyle(el, "::backdrop").backdropFilter),
      "none",
    );
    assert.equal(await prompt.evaluate((el: HTMLElement) => el.offsetTop), 44);
    await preview.locator('[data-preview-line][data-modified-line="1"]').waitFor();
    assert.equal(await scroller.evaluate((el) => el.scrollTop), 0);
    await goTo.press("Escape");
    await checkPosition("cancel-go-to", 54);
    await page.keyboard.press("Control+g");
    await jump("120:11", "120:11");
    await page.keyboard.press("Shift+ArrowRight");
    await page.getByText("Ln 120, Col 12 (1 selected)", { exact: true }).waitFor();
    await page.keyboard.press("Shift+ArrowLeft");
    assert.equal(await footerPosition(), "120:11");
    await page.locator('[data-tip="Go to Line/Column"]').click();
    await jump("45", "45:1");
    await page.keyboard.press("Control+Shift+p");
    const palette = page.getByRole("combobox", { name: "Type a command" });
    await palette.fill("Go to Line");
    await palette.press("Enter");
    await jump("82,3", "82:3");
    await page.keyboard.press("Control+g");
    await jump("9999", "184:1");
    for (const [target, expected] of [
      ["0", "1:1"],
      ["-1", "184:1"],
      ["45#5", "45:5"],
      ["::10", "1:10"],
    ]) {
      await page.keyboard.press("Control+g");
      await jump(target, expected);
    }
    await closeDiff();
    assert.equal(await footerPosition(), sourcePosition);
    await choose("Changes", otherFile);
    await stage.nth(3).waitFor();
    await assertReveal(45, initial, 337);
    assert.equal(await footerPosition(), "45:1");
  }
  // Both comparisons show only patch rows. Removing the middle hunk
  // should retain a valid manual offset, but reopening should start fresh.
  await chooseMode("Stacked");
  await closeDiff();
  for (const staged of [true, false]) {
    const source = staged ? base : base.repeat(21);
    const outside = source
      .split("\n")
      .map((text, i) =>
        (i >= 14 && i < 37) || (i >= 119 && i < 145) ? text.replace(";", " + 1;") : text,
      )
      .join("\n");
    const middle = (text: string) => text.replace("083 = 83;", "083 = 83 + 1;");
    await Bun.write(otherDisk, source);
    git("add", otherFile);
    if (staged) git("commit", "--only", "-m", "Compact preview fixture", "--", otherFile);
    await Bun.write(otherDisk, middle(outside));
    if (staged) git("add", otherFile);
    await refresh();
    const group = staged ? "Staged Changes" : "Changes";
    const action = staged ? unstage : stage;
    await choose(group, otherFile);
    await action.nth(2).waitFor();
    await checkMetadata(staged, "4 spaces");
    const code = preview.locator(".patch-code");
    assert.equal(await code.getAttribute("data-expanded"), null);
    const top = () => scroller.evaluate((el) => el.scrollTop);
    await scroller.evaluate((el) => (el.scrollTop = 860));
    assert.equal(await top(), 860);
    await action.nth(1).click();
    await action.nth(2).waitFor({ state: "detached" });
    await action.nth(1).waitFor();
    assert.equal(await top(), 860);
    assert(await code.evaluate((el) => document.activeElement === el));
    assert.equal(git("show", ":" + otherFile), staged ? outside : middle(source));
    assert.equal(await otherDisk.text(), middle(outside));
    await closeDiff();
    await choose(group, otherFile);
    await action.nth(1).waitFor();
    assert.equal(await top(), 0);
    await closeDiff();
  }
  // Compare the same file with different index and disk indentation, with
  // neither version open in the underlying source editor.
  await Bun.write(otherDisk, "if (ok) {\n  run();\n}\n");
  git("add", otherFile);
  await Bun.write(otherDisk, "if (ok) {\r\n\trun();\r\n}\r\n");
  await refresh();
  await choose("Staged Changes", otherFile);
  await checkMetadata(true, "2 spaces");
  await capture("metadata-staged");
  await choose("Changes", otherFile);
  await checkMetadata(false, "Tab Size: 4", "CRLF");
  await capture("metadata-working");
  // W Code hides trim whitespace and line endings. A hidden edit has no
  // checkbox, and a hunk that hides one has no hunk button outside the raw
  // Git patch, so no action can include an edit that is not shown.
  const texts = () =>
    preview
      .locator(".patch-line")
      .evaluateAll((lines) =>
        lines.map(
          (line) => (line as HTMLElement).dataset.sign! + line.querySelector(".patch-text")!.textContent,
        ),
      );
  const boxes = preview.getByRole("checkbox");
  const whitespace = preview.getByRole("button", {
    name: "Include whitespace changes",
    exact: true,
  });
  const showAll = preview.getByRole("button", { name: "Show Whitespace Differences", exact: true });
  const showRaw = preview.getByRole("button", { name: "Show Raw Changes", exact: true });
  const hideRaw = preview.getByRole("button", { name: "Hide Raw Changes", exact: true });
  const hiddenHunk = preview.getByRole("button", { name: "Hidden changes in this hunk", exact: true });
  const plain = [" if (ok) {", " \trun();", " }", "  "];
  assert.deepEqual(await texts(), plain);
  assert.equal(await preview.locator(".patch-added").innerText(), "+0");
  assert.match(
    (await hiddenHunk.getAttribute("data-tip"))!,
    /^Whitespace changes in this hunk are hidden/,
  );
  assert.equal(await footerPosition(), "1:1");
  assert.equal(await whitespace.getAttribute("aria-pressed"), "false");
  assert.deepEqual([await stage.count(), await boxes.count()], [0, 0]);
  const sent = requests.length;
  await showAll.click();
  await showAll.waitFor({ state: "detached" });
  assert.deepEqual(await texts(), [" if (ok) {", "-  run();", "+\trun();", " }", "  "]);
  assert.equal(await whitespace.getAttribute("aria-pressed"), "true");
  assert(await preview.locator(".patch-code").evaluate((el) => document.activeElement === el));
  // The two shown lines are Git lines. The line-ending pairs around them stay hidden.
  assert.deepEqual([await stage.count(), await boxes.count(), await hiddenHunk.count()], [0, 2, 1]);
  assert.match(
    (await hiddenHunk.getAttribute("data-tip"))!,
    /^Line ending changes in this hunk are hidden/,
  );
  await whitespace.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await capture("whitespace-shown");
  // Stage the two shown lines without leaving this view.
  await preview.getByLabel("Select removed line 2", { exact: true }).check();
  await preview.getByLabel("Select added line 2", { exact: true }).check();
  await preview.getByRole("button", { name: "Stage Selected Lines" }).click();
  await preview.getByLabel("Select removed line 2", { exact: true }).waitFor({ state: "detached" });
  assert.equal(git("show", ":" + otherFile), "if (ok) {\n\trun();\r\n}\n");
  const action = requests.at(-1)!;
  assert.equal(requests.length, sent + 1);
  assert.deepEqual([action.kind, action.lines], ["stageLines", [1, 4]]);
  // Only line endings differ now. They stay hidden with the toggle on.
  await hiddenHunk.waitFor();
  assert.deepEqual(await texts(), plain);
  assert.deepEqual([await stage.count(), await boxes.count(), await showAll.count()], [0, 0, 0]);
  await showRaw.click();
  await stage.waitFor();
  assert.deepEqual(await texts(), ["-if (ok) {", "+if (ok) {", " \trun();", "-}", "+}", "  "]);
  assert.equal(await boxes.count(), 4);
  assert(await whitespace.isDisabled());
  await capture("whitespace-raw");
  await hideRaw.click();
  await showRaw.waitFor();
  assert.deepEqual(await texts(), plain);
  await whitespace.click();
  assert.equal(await whitespace.getAttribute("aria-pressed"), "false");
  assert.equal(await otherDisk.text(), "if (ok) {\r\n\trun();\r\n}\r\n");
  assert.equal(requests.length, sent + 1);
  // One hunk only reindents a line, another is a real edit. The real hunk
  // keeps its controls. The other says why it has none.
  const lines = Array.from({ length: 14 }, (_, i) => "line" + (i + 1) + "();");
  const version = (indent: string, last: string) =>
    lines.map((line, i) => (i === 1 ? indent + line : i === 12 ? last : line)).join("\n") + "\n";
  await Bun.write(otherDisk, version("  ", "line13();"));
  git("add", otherFile);
  await Bun.write(otherDisk, version("\t", "changed();"));
  await refresh();
  await preview.getByLabel("Select added line 13", { exact: true }).waitFor();
  assert.deepEqual([await stage.count(), await boxes.count(), await hiddenHunk.count()], [1, 2, 1]);
  assert.deepEqual(
    (await texts()).filter((line) => !line.startsWith(" ")),
    ["-line13();", "+changed();"],
  );
  await capture("whitespace-mixed");
  // A line ticked in the raw patch is not selected in a view that hides it,
  // and it does not ride along when a shown line is staged.
  const bar = preview.locator(".patch-selection");
  const stageSelected = preview.getByRole("button", { name: "Stage Selected Lines" });
  await hiddenHunk.click();
  await hideRaw.waitFor();
  await preview.getByLabel("Select removed line 2", { exact: true }).check();
  await preview.getByLabel("Select added line 2", { exact: true }).check();
  assert.match(await bar.innerText(), /^2 selected/);
  await hideRaw.click();
  await showRaw.waitFor();
  assert.deepEqual([await bar.count(), await boxes.count(), await stage.count()], [0, 2, 1]);
  assert(await stage.isEnabled());
  await preview.getByLabel("Select removed line 13", { exact: true }).check();
  await preview.getByLabel("Select added line 13", { exact: true }).check();
  assert.match(await bar.innerText(), /^2 selected/);
  await stageSelected.click();
  await preview.getByLabel("Select added line 13", { exact: true }).waitFor({ state: "detached" });
  assert.equal(git("show", ":" + otherFile), version("  ", "changed();"));
  assert.equal(requests.at(-1)!.kind, "stageLines");
  // The same from the whitespace view: ticked there, gone with the toggle off.
  await whitespace.click();
  await preview.getByLabel("Select removed line 2", { exact: true }).check();
  await preview.getByLabel("Select added line 2", { exact: true }).check();
  assert.match(await bar.innerText(), /^2 selected/);
  await whitespace.click();
  await preview.getByLabel("Select removed line 2", { exact: true }).waitFor({ state: "detached" });
  assert.deepEqual([await bar.count(), await boxes.count(), await stageSelected.count()], [0, 0, 0]);
  assert.equal(git("show", ":" + otherFile), version("  ", "changed();"));
  await whitespace.click();
  assert.match(await bar.innerText(), /^2 selected/);
  await preview.getByRole("button", { name: "Clear selection" }).click();
  await whitespace.click();
  assert.equal(requests.length, sent + 2);
  await Bun.write(otherDisk, version("  ", "line13();"));
  git("add", otherFile);
  await Bun.write(otherDisk, version("\t", "changed();"));
  await refresh();
  await preview.getByLabel("Select added line 13", { exact: true }).waitFor();
  await hiddenHunk.click();
  await hideRaw.waitFor();
  assert.deepEqual([await stage.count(), await boxes.count()], [2, 4]);
  assert(await whitespace.isDisabled());
  // Staging the reindent from the raw patch leaves nothing hidden. The
  // whitespace toggle must work again without opening another file.
  await stage.first().click();
  await preview.getByLabel("Select added line 2", { exact: true }).waitFor({ state: "detached" });
  await preview.getByLabel("Select added line 13", { exact: true }).waitFor();
  assert.equal(git("show", ":" + otherFile), version("\t", "line13();"));
  assert.deepEqual([await stage.count(), await boxes.count()], [1, 2]);
  assert.deepEqual([await showRaw.count(), await hideRaw.count(), await hiddenHunk.count()], [0, 0, 0]);
  assert(await whitespace.isEnabled());
  await whitespace.click();
  assert.equal(await whitespace.getAttribute("aria-pressed"), "true");
  await whitespace.click();
  assert.equal(await whitespace.getAttribute("aria-pressed"), "false");
  assert.equal(await otherDisk.text(), version("\t", "changed();"));
  assert.equal(requests.length, sent + 3);
  // W Code and Git disagree about a wrapped block: Git moves the loop's
  // closing brace, W Code adds the one nested it. The view is W Code's, and
  // only lines Git changed too can be staged from it.
  const filler = Array.from({ length: 100 }, (_, i) => "fill" + i + "();");
  const wrapped = (body: string[], last: string, tail: string) =>
    ["function run(items) {", ...body, last, "}", ...filler, tail, "end();", ""].join("\n");
  const loop = ["for (const item of items) {", "  visit(item);", "", "  count(item);", "}"];
  const flat = loop.map((line) => (line ? "  " + line : line));
  const nested = ["  if (items) {", ...loop.map((line) => (line ? "    " + line : line)), "  }"];
  await Bun.write(otherDisk, wrapped(flat, "  return items.length;", "tail();"));
  git("add", otherFile);
  await Bun.write(otherDisk, wrapped(nested, "  return items.size;", "changed();"));
  await refresh();
  await preview.getByLabel("Select added line 111", { exact: true }).waitFor();
  // The raw patch chosen above is still this file's choice.
  await hideRaw.click();
  await showRaw.waitFor();
  const edits = async () => (await texts()).filter((line) => !line.startsWith(" "));
  assert.deepEqual(await edits(), [
    "+  if (items) {",
    "-  return items.length;",
    "+  }",
    "+  return items.size;",
    "-tail();",
    "+changed();",
  ]);
  assert.deepEqual([await stage.count(), await boxes.count(), await hiddenHunk.count()], [1, 5, 1]);
  assert.equal(await preview.getByLabel("Select added line 8", { exact: true }).count(), 0);
  // The line without a checkbox says why, and the hint is not the whitespace toggle's glyph.
  const unstageable = preview.locator(".patch-line[data-tip]");
  assert.equal(await unstageable.count(), 1);
  assert.equal(await unstageable.locator(".patch-text").textContent(), "  }");
  assert.match(
    (await unstageable.getAttribute("data-tip"))!,
    /^Git records this change on another line/,
  );
  assert.deepEqual(
    [
      await hiddenHunk.locator("svg.lunicon-eye-off").count(),
      await whitespace.locator("svg.lunicon-paragraph").count(),
    ],
    [1, 1],
  );
  await capture("whitespace-disagree");
  // The far hunk is shown exactly as Git has it. Staging it keeps the scroll offset.
  await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 100));
  const offset = await scroller.evaluate((el) => el.scrollTop);
  assert(offset > 500);
  await stage.click();
  await preview.getByLabel("Select added line 111", { exact: true }).waitFor({ state: "detached" });
  // The preview is empty while the new patch loads. The offset comes back in
  // the same commit that measures the new rows.
  await preview.locator(".patch-text.measured").first().waitFor();
  assert.equal(await scroller.evaluate((el) => el.scrollTop), offset);
  assert.equal(git("show", ":" + otherFile), wrapped(flat, "  return items.length;", "changed();"));
  assert.equal(requests.at(-1)!.kind, "stageHunk");
  await scroller.evaluate((el) => (el.scrollTop = 0));
  await preview.getByLabel("Select removed line 7", { exact: true }).check();
  await preview.getByLabel("Select added line 9", { exact: true }).check();
  await preview.getByRole("button", { name: "Stage Selected Lines" }).click();
  await preview.getByLabel("Select removed line 7", { exact: true }).waitFor({ state: "detached" });
  assert.equal(git("show", ":" + otherFile), wrapped(flat, "  return items.size;", "changed();"));
  assert.deepEqual([requests.at(-1)!.kind, requests.at(-1)!.lines], ["stageLines", [8, 9]]);
  // With that line staged W Code picks the same brace as Git. The reindent stays hidden.
  await preview.locator(".patch-text.measured").first().waitFor();
  assert.deepEqual(await edits(), ["+  if (items) {", "+    }"]);
  assert.deepEqual([await stage.count(), await boxes.count(), await hiddenHunk.count()], [0, 2, 1]);
  assert.equal(await otherDisk.text(), wrapped(nested, "  return items.size;", "changed();"));
  assert.equal(requests.length, sent + 5);
  await closeDiff();
  assert.equal(index(), first);
  assert.equal(await disk.text(), external);
  assert.deepEqual(errors, []);
  console.log(
    "Hunk and line UI passed: paired and whole-line fills, empty rows, stacked punctuation and resize, split syntax and synchronized scrolling, multi-hunk stage/unstage, partial index, stale and dirty guards, no patch payload.",
  );
});
