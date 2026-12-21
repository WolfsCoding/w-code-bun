import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { output, port, readBoard, serialize } from "./model";

// Exercise the generated page without ever writing into the shared report directory.
const fixture = join(output, "verify");
mkdirSync(join(fixture, "reports"), { recursive: true });
const write = (name: string, content: string) => writeFileSync(join(fixture, name), content);
const link = "t3-thread://v2/local/example";
write(
  "threads.json",
  "\uFEFF" +
    JSON.stringify([
      { key: "chat", link: `[Chat](${link})` },
      { key: "editor", link: "javascript:alert(0)" },
    ]),
);
write(
  "reports/chat.json",
  JSON.stringify({
    key: "chat",
    status: "working",
    updatedAt: "2026-01-01T10:00:00Z",
    gaps: ["Check focus"],
    summary: "</script><em>Test</em>",
  }),
);
mkdirSync(join(fixture, "dashboard"), { recursive: true });
const judges = ["opus", "fable"];
for (const commit of ["a38c254", "a5675d9"]) {
  mkdirSync(join(fixture, "reviews", commit), { recursive: true });
  for (const key of judges)
    write(
      `reviews/${commit}/${key}.json`,
      JSON.stringify({ key, commit, status: "needs work", gaps: ["Test gap"] }),
    );
}
write(
  "dashboard/baseline.json",
  JSON.stringify(
    Object.fromEntries(
      judges.map((key) => [
        key,
        {
          title: key,
          commit: "0daeb6b",
          status: "needs work",
          gaps: 1,
        },
      ]),
    ),
  ),
);
for (const key of judges)
  write(
    `reports/${key}.json`,
    JSON.stringify({
      key,
      status: "needs work",
      commit: "0daeb6b",
      verdict: "Needs changes",
      gaps: ["Review"],
    }),
  );
write("reports/editor.json", "{");
write("reports/search.json", "{}");
const first = readBoard(fixture);
assert.equal(first.warnings.length, 2);
assert.equal(first.rows.find((r) => r.key === "editor")?.link, "");
assert.equal(first.rows.find((r) => r.key === "chat")?.link, link);
assert.equal(first.rows.filter((r) => r.feature).length, 14);
assert(!serialize(first).includes("</script>"));
copyFileSync(join(output, "index.html"), join(fixture, "index.html"));
write("data.js", `window.portDashboard(${serialize(first)}, ${Date.now() - 65_000})`);

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 940 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  const open = async (folder: string) => {
    await page.goto(pathToFileURL(join(folder, "index.html")).href);
  };
  await open(fixture);
  await page.waitForSelector("#health.stale");
  assert.equal(await page.locator("#features button").count(), 14);
  assert.equal(await page.locator("#detail em").count(), 0);
  assert.match(await page.innerText("#detail"), /<em>Test<\/em>/);
  assert.match(await page.innerText("#reviews"), /Needs changes/);
  assert.equal(await page.locator("#reviews .judge").filter({ hasText: "Baseline 0daeb6b" }).count(), 2);
  await page.selectOption("#filter", "gaps");
  assert.equal(await page.locator("#features button").count(), 1);
  await page.click('[data-key="chat"]');
  assert.equal(await page.getAttribute("#detail a", "href"), link);
  write(
    "reports/search.json",
    JSON.stringify({
      status: "verified",
      updatedAt: "2026-01-02T10:00:00Z",
      evidence: ["12 tests passed"],
    }),
  );
  for (const key of judges)
    write(`reports/${key}.json`, JSON.stringify({ key, status: "approved", commit: "abc1234" }));
  const updated = readBoard(fixture);
  write("data.js", `window.portDashboard(${serialize(updated)}, ${Date.now()})`);
  await page.waitForSelector("#health.live");
  assert.equal(
    await page
      .locator("#reviews .prior")
      .filter({ hasText: /Baseline 0daeb6b .*needs work/ })
      .count(),
    2,
  );
  assert.equal(await page.locator("#reviews .judge").filter({ hasText: "abc1234" }).count(), 2);
  assert.equal(
    await page.locator("#reviews .prior").filter({ hasText: "a38c254 · needs work" }).count(),
    2,
  );
  assert.equal(
    await page.locator("#reviews .prior").filter({ hasText: "a5675d9 · needs work" }).count(),
    2,
  );
  write("reports/opus.json", JSON.stringify({ status: "approved", updatedAt: "2100-01-01T10:00:00Z" }));
  const future = readBoard(fixture).rows.find((row) => row.key === "opus")!;
  assert(future.sortTime < future.time && future.sortTime <= Date.now() + 1000);
  assert.equal(await page.innerText("#detail h3"), "Chat");
  assert.equal(await page.locator("#features button").count(), 1);
  await page.click("#follow");
  assert.equal(await page.innerText("#detail h3"), "Search");
  assert.match(await page.innerText("#detail"), /12 tests passed/);
  await page.selectOption("#filter", "all");
  await page.fill("#search", "12 tests");
  assert.equal(await page.locator("#features button").count(), 1);
  console.log(
    "Passed isolated report parsing, safe links, stale state, live reload, selection, filtering, verdicts and evidence.",
  );
  await open(output);
  await page.waitForSelector("#health.live");
  assert.equal(await page.locator("#features button").count(), 14);
  for (const key of ["opus", "fable"]) {
    const judge = page.locator(`#reviews [data-key="${key}"]`);
    assert.match(await judge.innerText(), /Baseline 0daeb6b/);
    for (const rev of ["0daeb6b", "a38c254", "a5675d9", "78e279b"]) {
      const saved = JSON.parse(
        readFileSync(join(port, "reviews", rev, key + ".json"), "utf8").replace(/^\uFEFF/, ""),
      );
      assert.equal(saved.commit, rev);
      assert.equal(saved.key, key);
      const line = (await judge.innerText()).split("\n").find((s) => s.includes(rev));
      assert(line && line.toLowerCase().includes(saved.status.toLowerCase()), rev + " " + key);
      assert(line.includes(saved.gaps.length + " gaps"));
    }
  }
  for (const key of ["manager", "theme"]) {
    await page.click(`[data-key="${key}"]`);
    await page.evaluate(async () => Promise.all([...document.images].map((img) => img.decode())));
    const links = await page.locator(".shots a").evaluateAll((anchors) =>
      anchors.map((a) => ({
        url: a.getAttribute("href"),
        source: a.querySelector("img")?.src,
        label: a.getAttribute("aria-label"),
        group: a.parentElement?.previousElementSibling?.textContent,
        state: a.textContent,
      })),
    );
    if (key === "manager") {
      const report = JSON.parse(
        readFileSync(join(port, "reports", "manager.json"), "utf8").replace(/^\uFEFF/, ""),
      );
      assert.equal(await page.innerText("#detail h3"), report.title);
      assert.equal(await page.innerText("#detail p"), report.summary);
      assert((await page.innerText("#detail .branch")).includes(report.commit));
      const expected = report.screenshots.map((file: string) => pathToFileURL(file).href);
      assert.deepEqual(
        links.map((l) => l.url),
        expected,
      );
      assert.equal(new Set(links.map((l) => l.label)).size, links.length);
      if (report.commit === "78e279b" || report.commit === "ac7436b") {
        const [manifestCount, nativeCount, chromiumCount, referenceCount] =
          report.commit === "ac7436b" ? [117, 8, 23, 3] : [111, 7, 20, 2];
        const root = resolve(port, "shots", "manager", report.commit);
        const files = JSON.parse(
          readFileSync(join(root, "captures.json"), "utf8").replace(/^\uFEFF/, ""),
        );
        const indexed = new Set<string>();
        for (const entry of files) {
          const file = resolve(entry.path);
          assert(file.startsWith(root + sep) && file.endsWith(".png"));
          assert(!indexed.has(pathToFileURL(file).href));
          assert.equal(
            createHash("sha256").update(readFileSync(file)).digest("hex"),
            entry.sha256.toLowerCase(),
            file,
          );
          assert(Math.abs(statSync(file).mtimeMs - Date.parse(entry.utc)) < 1.01, file);
          indexed.add(pathToFileURL(file).href);
        }
        assert.equal(indexed.size, manifestCount);
        const selected = links.filter((l) => l.group === "Integrated replica " + report.commit);
        assert.equal(selected.length, nativeCount + chromiumCount);
        assert.equal(links.filter((l) => l.group === "Live W Code").length, referenceCount);
        assert.equal(
          selected.filter((l) => l.state?.startsWith("Native WebView2 · ")).length,
          nativeCount,
        );
        for (const l of selected) {
          assert(indexed.has(l.url!));
          const native = /\/(native-hunks\/.*|desktop\.png|composer\.png)$/.test(l.url!);
          assert.match(l.state!, native ? /^Native WebView2 · / : /^Chromium · /);
        }
        console.log(
          `Matched ${manifestCount} checksums and timestamps, ${nativeCount} native views, ${chromiumCount} Chromium views and ${referenceCount} live references.`,
        );
      }
      if (report.commit === "a5675d9") {
        const selected = links.filter((l) => l.group === "Integrated replica a5675d9");
        assert.equal(selected.length, 23);
        assert.equal(selected.filter((l) => l.state?.includes("(supplemental)")).length, 2);
        assert.equal(selected.filter((l) => l.state?.startsWith("Chromium · ")).length, 21);
        assert.equal(links.filter((l) => l.group === "Live W Code").length, 2);
        assert.equal(selected.filter((l) => l.state?.startsWith("Native WebView2 · ")).length, 2);
        for (const l of selected) {
          const native = /\/a5675d9\/(desktop|composer|explorer|extensions)\.png$/.test(l.url!);
          assert.match(l.state!, native ? /^Native WebView2 · / : /^Chromium · /);
        }
      }
    }
    for (const { url, source, label, group, state } of links) {
      assert.equal(url, source);
      if (label?.includes(" · ")) assert.equal(label, group + " · " + state);
      if (url?.includes("/manager/first/")) {
        assert.equal(group, "Integrated replica a38c254");
        assert.match(state!, url.endsWith("/desktop.png") ? /^Native WebView2 · / : /^Chromium · /);
      }
      if (url?.includes("/manager/second/")) {
        assert.equal(group, "Integrated replica dd27baa");
        assert.match(state!, /^Chromium · /);
        if (url.includes("/issues/")) assert.match(state!, /issue detail \(fixture\)/);
        if (url.includes("/pulls/")) assert.match(state!, /pull request detail \(fixture\)/);
        if (url.includes("/connect-demo/")) assert.match(state!, /Local W Connect/);
      }
      if (url?.endsWith("/docs/w-code-current.png")) assert.equal(group, "Live W Code");
      if (url?.includes("/shots/reference/")) assert.match(label!, /^Live W Code · /);
      if (url?.endsWith("/w-midnight/start.png")) assert.equal(label, "Live W Code · Start screen");
      if (url?.endsWith("/w-midnight/composer.png"))
        assert.equal(label, "Live W Code · New-thread draft");
      if (url?.endsWith("/docs/composer.png")) assert.match(label!, /^Replica .* · Conversation draft$/);
    }
    if (key === "manager" && (await page.innerText("#overview")).includes("dd27baa")) {
      assert.equal(links.filter((l) => l.group === "Integrated replica dd27baa").length, 6);
      assert.equal(links.filter((l) => l.group === "Live W Code").length, 3);
    }
    console.log(
      key,
      links.map((l) => l.label),
    );
  }
  for (const width of [1360, 1101, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `Overflow at ${width}px`,
    );
    if (width === 1360 || width === 390)
      await page.screenshot({
        path: join(output, width === 390 ? "mobile.png" : "desktop.png"),
        fullPage: true,
      });
  }
  for (const [revision, count] of [
    ["a5675d9", 25],
    ["78e279b", 29],
    ["ac7436b", 34],
  ] as const) {
    const milestone = join(output, "milestone-" + revision + ".html");
    if (revision !== "ac7436b" && !existsSync(milestone)) continue;
    await page.goto(pathToFileURL(milestone).href);
    await page.evaluate(async () => Promise.all([...document.images].map((img) => img.decode())));
    assert.equal(await page.locator("#slides img").count(), count);
    if (revision === "78e279b") {
      assert.match(await page.innerText("body"), /remoteObjectId 0, callId 2/);
      assert.doesNotMatch(await page.innerText("body"), /simulated Read event/);
    }
    const active = page.locator("#slides img:visible");
    if (revision === "ac7436b") {
      const captures = await page
        .locator("#slides img")
        .evaluateAll((images) => images.map((img) => (img as HTMLImageElement).src));
      const current = readBoard().rows.find((row) => row.key === "manager");
      if (current?.commit === revision) assert.deepEqual(captures, current.screenshots);
      assert.deepEqual(await page.locator(".comparison b").allTextContents(), [
        "7.41%",
        "1.45%",
        "0.77%",
        "2.59%",
      ]);
      assert.match((await active.getAttribute("alt"))!, /Preparing workspace/);
      await page.click("#compare");
      assert.equal(await active.getAttribute("alt"), "Live W Code · Preparing workspace");
      await page.click("#compare");
      assert.match((await active.getAttribute("src"))!, /aligned-expanded\.png$/);
      await page.getByRole("button", { name: /Standard/ }).click();
      assert.match((await active.getAttribute("src"))!, /ac7436b\/workbench\.png$/);
      await page.getByRole("button", { name: /Aligned split/ }).click();
    }
    for (const [view, reference] of [
      ["Aligned workbench", "Editor and conversation"],
      ["Aligned full-width chat", "Full-width conversation"],
    ]) {
      assert((await active.getAttribute("alt"))?.includes(view));
      await page.click("#compare");
      assert.equal(await active.getAttribute("alt"), "Live W Code · " + reference);
      await page.click("#compare");
      assert((await active.getAttribute("alt"))?.includes(view));
      await page.click("#next");
    }
    await page.selectOption("#index", "0");
    assert.match((await active.getAttribute("alt"))!, /Desktop/);
    await page.click("#prev");
    assert.equal(await page.inputValue("#index"), String(count - 1));
    await page.selectOption("#index", "1");
    assert.match((await active.getAttribute("alt"))!, /Chromium · Workbench/);
    console.log(
      "Passed " + count + "-image milestone loading, reference pairs, wrapping and selection.",
    );
  }
  assert.deepEqual(errors, []);
  console.log("Passed live watcher, 14 feature rows, local image loading and 5 viewport checks.");
} finally {
  await browser.close();
}
