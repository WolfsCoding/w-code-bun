import assert from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { comparisons, referencePath, sceneLabel } from "./scenes";
import { dirname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { output, port, readBoard, serialize } from "./model";

// Exercise the generated page without ever writing into the shared report directory.
const fixture = join(output, "verify");
const draft = Bun.argv.includes("--draft");
function log(file: string) {
  const bytes = readFileSync(file);
  return bytes.toString(bytes[0] === 255 ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
}
function verifyNavigation(root: string) {
  const json = (path: string) => JSON.parse(log(join(root, path)));
  const moves = json("editor-moves/comparison.json");
  const keys = json("comparison.json");
  const reference = json("editor-moves/reference/measurements.json");
  assert.deepEqual(
    reference,
    JSON.parse(log(join(port, "shots/editor/reload-moves/reference/measurements.json"))),
  );
  assert.equal(reference.length, 18);
  assert.equal(moves.length, 36);
  const refs = {
    working: "reference-working-stacked-1797861727231",
    split: "reference-split-split-1797861727230",
    staged: "reference-staged-stacked-1797861727241",
    truncated: "reference-truncated-stacked-1797861727240",
  };
  type Entry = { name: string; engine: string; kind: string; key: string };
  let tested = 0;
  for (const engine of ["chromium", "native"]) {
    const observed = json("editor-moves/" + engine + "/measurements.json");
    for (const w of reference) {
      const current = observed.find((r: Entry) => r.name === w.name);
      const record = moves.find((r: Entry) => r.name === w.name && r.key === engine);
      assert(w.observed && w.undoRestored);
      for (const phase of ["initial", "result", "undo", "reloadUndo", "reloadRedo"])
        for (const field of ["anchor", "active", "start", "end", "selected", "line", "length"])
          assert.deepEqual(
            current[phase][field],
            w[phase][field],
            engine + " " + w.name + " " + phase + " " + field,
          );
      assert.deepEqual([current.typed, current.redo], [w.typed, w.redo]);
      assert.deepEqual(
        [record.range, record.selected, record.typed],
        [[w.result.start, w.result.end], w.result.selected, w.typed],
      );
    }
    assert(
      log(join(root, "editor-moves", engine + ".log")).includes(
        "Save conflict preserved newer disk text and draft",
      ),
    );
    for (const [kind, folder] of Object.entries(refs)) {
      const upstream = json(folder + "/measurements.json");
      const local = json(engine + "-check-" + kind + "/measurements.json");
      const misses = [];
      assert.equal(upstream.length, kind === "working" ? 29 : 19);
      assert(
        log(join(root, engine + "-check-" + kind + ".log")).includes(
          "Integrated shortcut, footer, palette and omitted row passed " + kind,
        ),
      );
      for (const w of upstream) {
        const got = local.find((r: Entry) => r.name === w.name);
        const saved = keys.find(
          (r: Entry) => r.engine === engine && r.kind === kind && r.name === w.name,
        );
        const expected = w.footer.find((s: string) => /^\d+:\d+$/.test(s));
        const actual = got.footer.match(/\b\d+:\d+\b/)?.[0];
        assert(expected && actual && got.focused && w.focused && saved.wFocus && saved.focus);
        assert.deepEqual([saved.expected, saved.actual], [expected, actual]);
        if (expected !== actual) misses.push(w.name);
        tested++;
      }
      assert.deepEqual(misses, ["working", "split"].includes(kind) ? [] : ["scroll", "bottom", "top"]);
    }
  }
  assert.equal(keys.length, tested);
  assert.match(
    log(join(root, "initial-chromium-check-truncated.log")),
    /Timeout 5000ms exceeded[\s\S]*Source Control/,
  );
  assert(log(join(root, "native-crash.log")).includes("four-byte partial staging file was reclaimed"));
  const probe = JSON.parse(log(join(port, "shots/changes/settle-9360561/comparison.json")));
  type Marker = { run: string; name: string; expected: number; actual: number };
  const check = (name: string, rows: Marker[], matched: number, total: number) => {
    assert.equal(rows.length, total);
    assert.equal(rows.filter((r) => r.expected === r.actual).length, matched);
    assert.deepEqual(probe.summary[name], { matched, total });
  };
  const stages: Marker[] = probe.stages;
  check("archived", probe.prior, 52, 60);
  check(
    "freshReproduction",
    stages.filter(
      (s) => s.run === "full" && !["idle", "git-refresh", "wc-refresh", "settled"].includes(s.name),
    ),
    64,
    80,
  );
  check(
    "syncedAtStage",
    stages.filter((s) => s.run === "direct" && ["wc-stage", "settled-stage"].includes(s.name)),
    24,
    24,
  );
  check(
    "syncedAfterInsert",
    stages.filter((s) => s.run === "full" && ["wc-refresh", "settled"].includes(s.name)),
    24,
    24,
  );
  console.log(
    `Matched ${moves.length} selection cases and checked ${tested} keyboard positions. Verified historical and refreshed markers separately.`,
  );
}
function verifyPositions(root: string) {
  const recorded = log(join(root, "verify-positions.log"));
  let positions = 0,
    markers = 0,
    matched = 0;
  for (const mode of ["stacked", "split"]) {
    const ref = comparisons.find(
      (s) => s.region === "position" && s.file.startsWith("native-" + mode + "/"),
    )!;
    const fixture = dirname(join(port, "shots", referencePath(ref)));
    const upstream = JSON.parse(log(join(fixture, "measurements.json")));
    assert.equal(upstream.length, 9);
    for (const engine of ["native", "chromium"]) {
      const folder = join(root, engine + "-" + mode);
      const replay = log(folder + ".log");
      const results = JSON.parse(log(join(folder, "measurements.json")));
      const views = replay
        .split(/\r?\n/)
        .filter((line) => line.startsWith('{"capture"'))
        .map((line) => JSON.parse(line));
      assert.match(
        replay,
        /source-before-external \[ 158, 165 \][\s\S]*position close 7:10 footer[\s\S]*TypeScript \[ 158, 165 \]/,
      );
      for (const w of upstream) {
        const name = w.name === "click-last" ? "click" : w.name;
        const actual = results.find((r: { name: string }) => r.name === name);
        const view = views.find((r) => r.capture === name);
        const position = w.caret.line + ":" + w.caret.column;
        assert.deepEqual([actual.position, actual.split, view.split], [position, w.split, w.split]);
        assert(actual.footer.split("\n").includes(position));
        assert(recorded.includes([engine, mode, name, position, actual.scroll].join(" ")));
        assert.deepEqual([w.viewport, view.viewport[0]], [1549, 1550]);
        if (mode === "split") {
          assert.deepEqual([w.width, ...w.panes], [660, 280, 315]);
          assert.deepEqual(
            [view.editor[2], ...view.panes],
            engine === "native" ? [695, 297, 333] : [660, 280, 315],
          );
        }
        positions++;
        const expected: { id: string; y: number }[] = w.markers;
        for (const id of new Set(expected.map((m) => m.id))) {
          const found = actual.markers.find((m: { id: string }) => m.id === id);
          assert(found);
          const modified = expected
            .filter((m) => m.id === id)
            .sort((a, b) => a.y - b.y)
            .at(-1)!;
          if (modified.y === found.y) matched++;
          else {
            assert.equal(mode, "stacked");
            assert.equal(id, "item120");
            assert(["staged", "external", "insert", "refresh"].includes(name));
            assert.equal(modified.y - found.y, 18);
          }
          markers++;
        }
      }
    }
  }
  assert(recorded.includes(`Passed ${positions} position and layout checks, ${markers} marker checks`));
  const prior = log(
    join(port, "shots", "manager", "2a0536b-follow-up", "scroll", "footer", "native-split.log"),
  );
  assert.match(prior, /source-before-external \[ 158, 165 \][\s\S]*TypeScript \[ 165, 165 \]/);
  for (const engine of ["native", "chromium"]) {
    const folder = join(root, engine + "-backward");
    const steps = JSON.parse(log(join(folder, "selection.json")));
    assert.equal(steps.length, 21);
    for (const step of steps) {
      const clamped = ["short", "redo-short"].includes(step.name);
      assert.deepEqual(
        step.sel,
        clamped ? [step.len, step.len, "forward"] : [158, 165, "backward"],
        step.name,
      );
      if (["close", "undo", "remount", "undo-short", "unsaved-undo"].includes(step.name))
        assert(step.footer.split("\n").includes("7:3"));
    }
    assert(log(folder + ".log").includes("Save conflict preserved newer disk text and local undo."));
  }
  console.log(
    `Matched ${positions} footer positions and layout modes, ${matched} of ${markers} modified-side vertical markers and both selection directions.`,
  );
  return { matched, markers };
}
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

// A revision can be reviewed before its report is promoted.
const archiveFixture = join(fixture, "archive-first");
mkdirSync(join(archiveFixture, "reports"), { recursive: true });
mkdirSync(join(archiveFixture, "reviews", "1234567"), { recursive: true });
write("archive-first/threads.json", "[]");
write(
  "archive-first/reports/manager.json",
  JSON.stringify({ key: "manager", commit: "1234567", status: "review" }),
);
write(
  "archive-first/reports/fable.json",
  JSON.stringify({ key: "fable", commit: "456abcd", status: "needs work" }),
);
write(
  "archive-first/reviews/1234567/fable.json",
  JSON.stringify({ key: "fable", commit: "1234567", status: "approved" }),
);
const delivered = readBoard(archiveFixture).rows.find((row) => row.key === "fable")!;
assert.equal(delivered.commit, "1234567");
assert.equal(delivered.status, "Approved");
assert.match(delivered.reviewHistory[0], /456abcd · needs work/);
assert.match(
  sceneLabel("native-demo/fixture-test.png"),
  /^Native WebView2 · Native demo · Fixture test$/,
);
assert.match(sceneLabel("new-panel/first-run.png"), /^Chromium · New panel · First run$/);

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
  const reviews = join(port, "reviews");
  const liveBoard = readBoard();
  const manager = liveBoard.rows.find((row) => row.key === "manager")!;
  const blocked =
    /monthly spend(ing)? limit/i.test(manager.summary) &&
    /no verdict|before producing a verdict/i.test([manager.summary, ...manager.gaps].join(" "));
  assert.deepEqual(liveBoard.warnings, []);
  let checked = 0;
  for (const key of judges) {
    const judge = page.locator(`#reviews [data-key="${key}"]`);
    const lines = (await judge.innerText()).split("\n");
    const current = liveBoard.rows.find((row) => row.key === key)!;
    if (blocked && !current.commit.startsWith(manager.commit.slice(0, 7))) {
      assert.equal(await judge.locator(".state").innerText(), manager.commit.slice(0, 7) + " · Blocked");
      assert(lines.some((line) => line.includes("No verdict")));
    }
    for (const rev of readdirSync(reviews).filter((name) => /^[a-f0-9]{7,40}$/.test(name))) {
      const file = join(reviews, rev, key + ".json");
      if (!existsSync(file)) continue;
      const saved = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      assert(saved.commit.startsWith(rev));
      assert.equal(saved.key, key);
      const line = lines.find((s) => s.includes(rev) && /\d+ gaps?/.test(s));
      assert(line && line.includes(saved.gaps.length + " gap"), key + " " + rev);
      const status =
        current.commit.startsWith(rev) && manager.commit.startsWith(rev)
          ? await judge.locator(".state").innerText()
          : line;
      assert(status.toLowerCase().includes(saved.status.toLowerCase()), key + " " + rev + " status");
      checked++;
    }
  }
  console.log(`Checked ${checked} archived verdicts against the live dashboard.`);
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
      if (!draft)
        assert.equal(
          await page.locator("#detail a.milestone").getAttribute("href"),
          readBoard().rows.find((row) => row.key === "manager")!.milestone!,
        );
      const expected = report.screenshots.map((file: string) => pathToFileURL(file).href);
      assert.deepEqual(
        links.map((l) => l.url),
        expected,
      );
      assert.equal(new Set(links.map((l) => l.label)).size, links.length);
      assert.match(report.commit, /^[a-f0-9]{7,40}$/);
      const root = resolve(port, "shots", "manager", report.commit);
      if (existsSync(join(root, "selections.json"))) {
        assert.deepEqual(report.screenshots, JSON.parse(log(join(root, "selections.json"))));
        assert.deepEqual(
          links.map((l) => l.label),
          manager.captions,
        );
      }
      const manifest = join(root, "captures.json");
      if (!existsSync(manifest)) throw Error("Missing capture manifest: " + manifest);
      const files = JSON.parse(readFileSync(manifest, "utf8").replace(/^\uFEFF/, ""));
      const indexed = new Set<string>();
      for (const entry of files) {
        const file = resolve(entry.path);
        assert(file.startsWith(root + sep) && file.endsWith(".png"));
        assert(!indexed.has(file), file);
        assert.equal(
          createHash("sha256").update(readFileSync(file)).digest("hex"),
          entry.sha256.toLowerCase(),
          file,
        );
        assert(Math.abs(statSync(file).mtimeMs - Date.parse(entry.utc)) < 1.01, file);
        indexed.add(file);
      }
      const originals = readdirSync(root, { recursive: true, encoding: "utf8" })
        .filter((file) => file.endsWith(".png"))
        .map((file) => join(root, file));
      assert.deepEqual(indexed, new Set(originals), "Manifest should cover the batch directory exactly");
      let native = 0,
        chromium = 0,
        references = 0;
      for (const [i, l] of links.entries()) {
        const file = resolve(report.screenshots[i]);
        if (
          file.startsWith(resolve(port, "shots", "reference") + sep) ||
          comparisons.some((s) => file === resolve(port, "shots", referencePath(s)))
        ) {
          assert.equal(l.group, "Live W Code");
          references++;
          continue;
        }
        assert(indexed.has(file), file);
        assert.equal(l.group, "Integrated replica " + report.commit.slice(0, 7));
        const relative = file.slice(root.length + 1).replaceAll("\\", "/");
        if (
          /^(?:desktop|composer|explorer|extensions)\.png$|^native(?:-[^/]+)?\/|^editor-moves\/native\//.test(
            relative,
          )
        ) {
          assert.match(l.state!, /^Native WebView2 · /);
          native++;
        } else {
          assert.match(l.state!, /^Chromium · /);
          chromium++;
        }
        assert(!l.state?.endsWith(".png"));
      }
      assert.equal(native + chromium + references, expected.length);
      const split = [...report.evidence, ...report.completed]
        .join(" ")
        .match(/(\d+) (?:native|WebView2), (\d+) Chromium and (\d+) (?:W Code )?reference(?:s| images)/);
      if (split) assert.deepEqual([native, chromium, references], split.slice(1).map(Number));
      console.log(
        `Matched ${indexed.size} PNGs, checksums and timestamps. ${expected.length} selections include ${native} native, ${chromium} Chromium and ${references} references.`,
      );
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
  }
  const widths = [1360, 1101, 901, 900, 768, 728, 390, 320];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `Overflow at ${width}px`,
    );
    if (!Bun.argv.includes("--no-screenshots") && (width === 1360 || width === 390))
      await page.screenshot({
        path: join(output, width === 390 ? "mobile.png" : "desktop.png"),
        fullPage: true,
      });
  }
  const milestone = join(
    output,
    draft ? "draft-" + manager.commit.slice(0, 7) + ".html" : manager.milestone!,
  );
  await page.setViewportSize({ width: 728, height: 900 });
  await page.goto(pathToFileURL(milestone).href);
  if (blocked) {
    const cards = page.locator(".judges > div");
    assert.equal(await cards.count(), judges.length);
    for (const key of judges) {
      const previous = liveBoard.rows.find((row) => row.key === key)!;
      if (previous.commit.startsWith(manager.commit.slice(0, 7))) continue;
      const card = cards.filter({ hasText: new RegExp(key, "i") });
      assert.equal(await card.locator(".blocked").innerText(), "Blocked · No verdict");
      assert(
        (await card.innerText()).includes(
          previous.commit + " · " + previous.status + " · " + previous.gaps.length + " gaps",
        ),
      );
    }
  }
  await page.evaluate(async () => Promise.all([...document.images].map((img) => img.decode())));
  const slides = page.locator("#slides img"),
    active = page.locator("#slides img:visible");
  const captures = await slides.evaluateAll((images) =>
    images.map((img) => (img as HTMLImageElement).src),
  );
  assert.deepEqual(captures, manager.screenshots);
  assert.deepEqual(
    await slides.evaluateAll((images) => images.map((img) => img.getAttribute("alt"))),
    manager.captions,
  );
  let paired = 0,
    measured = 0;
  const root = join(port, "shots", "manager", manager.commit);
  const markerCounts = existsSync(join(root, "verify-positions.log"))
    ? verifyPositions(root)
    : undefined;
  const manifest = join(root, "pairs.json");
  const pairs: { file: string; other: string; kind: string; log: string }[] = existsSync(manifest)
    ? JSON.parse(readFileSync(manifest, "utf8").replace(/^\uFEFF/, ""))
    : [];
  assert(!pairs.some((p) => /^late-replay(-open)?\.log$/.test(p.log)));
  if (existsSync(join(root, "editor-moves/comparison.json"))) {
    verifyNavigation(root);
    const excluded = JSON.parse(log(join(root, "excluded.json")));
    assert.equal(excluded.length, 2);
    for (const e of excluded) {
      assert(!pairs.some((pair) => pair.log === e.log || pair.file === e.file));
      const index = captures.indexOf(pathToFileURL(join(root, e.file)).href);
      if (index < 0) continue;
      await page.selectOption("#index", String(index));
      assert(await page.locator("#compare").isHidden());
      assert.equal(
        await page.locator(`.comparison [data-slide="${index}"],.jump[data-slide="${index}"]`).count(),
        0,
      );
    }
    const tables = await page
      .locator(".scores tbody tr")
      .evaluateAll((rows) => rows.map((r) => Array.from(r.children, (c) => c.textContent)));
    assert.deepEqual(tables.slice(0, 5), [
      ["Working", "29/29", "29/29"],
      ["Split", "19/19", "19/19"],
      ["Full file", "48/48", "48/48"],
      ["Staged", "16/19", "16/19"],
      ["Truncated", "16/19", "16/19"],
    ]);
    assert.equal(tables.length, 5 + 6 + 9);
    assert.deepEqual(
      tables.slice(5, 11).map((row) => row.slice(1)),
      [
        ["85:5", "123:28", "123:28"],
        ["181:1", "123:28", "123:28"],
        ["1:1", "42:1", "42:1"],
        ["85:5", "178:5", "178:5"],
        ["2231:1", "2127:14", "2127:14"],
        ["1:1", "42:1", "42:1"],
      ],
    );
    const notes = await page.locator("body").textContent();
    assert(
      notes?.includes("52/60") &&
        notes.includes("24/24 matched before insertion and 24/24 after insertion"),
    );
    assert.equal(await page.locator("[data-view]").filter({ hasText: "Git scores" }).count(), 0);
  }
  const gitFile = join(root, "scores-final.json");
  const scores: { name: string; surface: string; candidate: string; editor: { percent: number } }[] =
    existsSync(gitFile) ? JSON.parse(readFileSync(gitFile, "utf8")) : [];
  if (scores.length) {
    const table = await page
      .locator(".scores:not(.positions) tbody tr")
      .evaluateAll((rows) => rows.map((row) => Array.from(row.children, (c) => c.textContent)));
    assert.equal(table.length * 2, scores.length);
    for (const score of scores) {
      const row = table.find((entry) => entry[0] === score.name);
      assert(row && existsSync(join(root, score.candidate)), score.name);
      assert.equal(row[score.surface === "native" ? 2 : 1], score.editor.percent.toFixed(2) + "%");
    }
    console.log("Verified " + scores.length + " separate Git editor scores.");
  }
  const findLog = join(root, "native-find.log");
  const findData = existsSync(findLog) ? readFileSync(findLog) : null;
  const findRows = findData?.toString(findData[0] === 255 ? "utf16le" : "utf8").split("\n") ?? [];
  const responsive = join(root, "responsive.jsonl");
  const layouts: {
    shot: string;
    width: number;
    split: boolean;
    wraps: number[][];
    widths?: number[];
  }[] = existsSync(responsive)
    ? readFileSync(responsive, "utf8")
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line))
    : [];
  if (!layouts.length && scores.length) {
    const verified = JSON.parse(readFileSync(join(root, "verified.json"), "utf8"));
    for (const v of verified) {
      if (v.surface === "native" && v.name)
        layouts.push({ shot: v.name, width: v.editorWidth, split: v.split, wraps: v.breaks });
    }
    assert(layouts.length, "No responsive records in verified.json");
  }
  if (layouts.length) {
    for (const engine of ["native-hunks", "changes-hunks"]) {
      const data = readFileSync(join(root, engine + ".log"));
      const lines = data
        .toString(data[0] === 255 ? "utf16le" : "utf8")
        .trim()
        .split(/\r?\n/);
      const samples = lines
        .filter((line) => line.startsWith('{"shot"'))
        .map((line) => JSON.parse(line))
        .filter((sample) => layouts.some((row) => row.shot === sample.shot));
      assert.deepEqual(
        samples.map(({ shot, width, split, wraps, widths }) => ({
          shot,
          width,
          split,
          wraps,
          ...(layouts[0].widths ? { widths } : {}),
        })),
        layouts,
        engine + " responsive results",
      );
      if (scores.length) {
        const surface = engine === "native-hunks" ? "native" : "chromium";
        const verified = JSON.parse(readFileSync(join(root, "verified.json"), "utf8")).filter(
          (r: { surface: string }) => r.surface === surface,
        );
        const signs = lines.filter((line) => line.startsWith('{"sign"')).map((line) => JSON.parse(line));
        assert.equal(signs.length, 5);
        assert.deepEqual(
          signs,
          verified
            .filter((v: { sign?: string }) => v.sign)
            .map((v: { sign: string; indicators: number; logicalLines: number }) => ({
              sign: v.sign,
              count: v.indicators,
              lines: v.logicalLines,
            })),
        );
        for (const sample of samples) {
          const v = verified.find((r: { name: string }) => r.name === sample.shot);
          assert.deepEqual(
            [sample.width, sample.split, sample.wraps],
            [v.editorWidth, v.split, v.breaks],
          );
        }
        const drag = lines.filter((line) => line.startsWith('{"drag"')).map((line) => JSON.parse(line));
        assert.deepEqual(
          drag.filter((row) => row.drag === "grow").map((row) => [row.width, row.split]),
          [
            [900, false],
            [901, false],
            [1200, false],
          ],
        );
        assert(lines.some((line) => line.startsWith('{"shot":"reopen-wide","width":1210,"split":true')));
      }
    }
    assert.equal(new Set(layouts.map((row) => row.shot)).size, layouts.length);
    assert.equal(layouts.find((row) => row.shot === "auto-900")?.split, false);
    assert.equal(layouts.find((row) => row.shot === "auto-901")?.split, true);
    console.log("Matched " + layouts.length + " responsive records across both engines.");
  }
  const dimensions = await slides.evaluateAll((images) =>
    images.map((img) => [
      (img as HTMLImageElement).naturalWidth,
      (img as HTMLImageElement).naturalHeight,
    ]),
  );
  let visuals = 0,
    coordinates = 0;
  for (const scene of comparisons) {
    const mapping = pairs.find(
      (p) => p.file === scene.file && p.kind === "reference" && p.log === scene.log + ".log",
    );
    if (pairs.length && scene.log && !mapping) continue;
    const i = captures.findIndex((url) => url.endsWith("/" + manager.commit + "/" + scene.file));
    const j = captures.findIndex((url) => url.endsWith("/shots/" + referencePath(scene)));
    if (mapping) {
      assert.equal(captures[j], pathToFileURL(mapping.other).href, scene.file);
      assert.equal(mapping.log, scene.log + ".log");
    }
    if (i < 0 || j < 0) continue;
    if (mapping) assert.deepEqual(dimensions[i], dimensions[j], scene.file);
    await page.selectOption("#index", String(i));
    const selector =
      `.comparison [data-slide="${i}"]` +
      (["badge", "command", "question"].includes(scene.region ?? "") ? `[data-ref="${j}"]` : "");
    if (pairs.filter((p) => p.file === scene.file).length > 1) {
      const owner = await page
        .locator(selector)
        .evaluate((b) => b.closest("[data-panel]")?.getAttribute("data-panel"));
      await page.click(`[data-view="${owner}"]`);
      await page.click(selector);
    }
    assert.equal(await active.getAttribute("src"), captures[i]);
    await page.click("#compare");
    assert.equal(await active.getAttribute("src"), captures[j]);
    assert.equal(await active.getAttribute("alt"), "Live W Code · " + scene.referenceLabel);
    await page.click("#compare");
    assert.equal(await active.getAttribute("src"), captures[i]);
    paired++;
    if (scene.region === "selection") {
      assert(!mapping);
      assert.equal(await page.locator(selector).count(), 0);
      assert.equal(await page.locator(`.examples [data-slide="${i}"]`).count(), 1);
      continue;
    }
    if (scene.region === "position") {
      assert(!mapping);
      assert.deepEqual(dimensions[i], [1550, 824]);
      assert.deepEqual(dimensions[j], [1549, 824]);
      assert.equal(await page.locator(`.comparison [data-slide="${i}"]`).count(), 0);
      const button = page.locator(`.positions [data-slide="${i}"]`);
      const [folder, step] = scene.file.split("/");
      const text = readFileSync(join(root, folder + ".log"));
      const expected = text
        .toString(text[0] === 255 ? "utf16le" : "utf8")
        .match(new RegExp("position " + step.slice(0, -4) + " (\\d+:\\d+) footer"));
      assert(expected, scene.file);
      assert.equal(await button.locator("../..").locator("td").nth(1).innerText(), expected[1]);
      await button.click();
      assert.equal(await active.getAttribute("src"), captures[i]);
      coordinates++;
      continue;
    }
    if (scene.reference.startsWith("responsive/")) {
      const sample = layouts.find((row) => scene.file.endsWith("/" + row.shot + ".png"));
      assert(sample && !mapping, scene.file);
      assert.equal(dimensions[i][0], dimensions[j][0] + 1);
      assert.equal(dimensions[i][1], dimensions[j][1]);
      const control = page.locator(`.visual [data-slide="${i}"]`);
      assert.equal(await control.locator("b").innerText(), sample.split ? "Split" : "Stacked");
      assert((await control.innerText()).includes(String(sample.width)));
      assert.equal(await page.locator(`.comparison [data-slide="${i}"]`).count(), 0);
      visuals++;
    }
    if (pairs.length && !mapping) continue;
    const logFile = join(root, scene.log + ".log");
    if (!existsSync(logFile)) continue;
    const lines = log(logFile)
      .split("\n")
      .map((line) =>
        line
          .split("│")
          .map((s) => s.trim())
          .filter(Boolean),
      );
    const region = (name: string) => {
      const values = lines.find((cells) => cells[1] === name);
      assert(values && values.length >= 4, name);
      return values;
    };
    const bar = page.locator(selector);
    const panel = await bar.evaluate((button) =>
      button.closest("[data-panel]")?.getAttribute("data-panel"),
    );
    await page.selectOption("#index", String((i + 1) % captures.length));
    if (panel) await page.click(`[data-view="${panel}"]`);
    await bar.click();
    assert.equal(await active.getAttribute("src"), captures[i]);
    assert.equal(await bar.locator("span").first().innerText(), scene.title);
    if (scene.region === "hover") {
      assert.equal(await bar.locator("strong").innerText(), region("approve")[2] + " px");
      assert.equal(await bar.locator("b").innerText(), region("decline")[2] + " px");
      assert(!(await bar.innerText()).includes("%"));
      measured++;
      continue;
    }
    const values = region("viewport");
    assert.equal(
      await bar.locator("b").innerText(),
      (scene.region === "badge" ? region("row") : values)[3] + "%",
    );
    if (scene.file.startsWith("native-find/")) {
      const entry = findRows.find((s) => s.startsWith(scene.log + " "));
      assert(entry, scene.log);
      const { y, h } = JSON.parse(entry.slice(entry.indexOf("{")));
      assert(scene.title.endsWith("y" + y));
      assert(manager.captions[i].endsWith("y" + y) && manager.captions[j].endsWith("y" + y));
      assert.equal(scene.widget, h === 62 ? "replace" : "find");
    }
    if (scene.region === "badge" || scene.region === "command") {
      const badge = scene.region === "badge";
      assert.equal(await bar.locator("strong").innerText(), region(badge ? "badge" : "row")[2] + " px");
      assert.equal(
        await bar.locator("span").last().innerText(),
        badge ? region("badgeText")[2] + " px" : region("row")[3] + "%",
      );
    } else if (scene.region === "question") {
      assert.equal(await bar.locator("strong").innerText(), region("questionCard")[2] + " px");
      assert.equal(await bar.locator("span").last().innerText(), region("questionCard")[3] + "%");
    } else if (scene.log === "single-pending" && lines.some((cells) => cells[1] === "approvalCard")) {
      assert.equal(await bar.locator("strong").innerText(), region("approvalCard")[2] + " px");
      assert.equal(await bar.locator("span").last().innerText(), region("conversation")[3] + "%");
      assert(
        (await bar.locator("..").innerText()).includes(
          "Card and composer · " + region("approvalAndComposer")[2] + " differing pixels",
        ),
      );
    } else if (scene.region === "single") {
      assert.equal(await bar.locator("strong").innerText(), region("group")[2] + " px");
      assert.equal(await bar.locator("span").last().innerText(), region("group")[3] + "%");
    } else if (scene.region) {
      const expected =
        scene.region === "activity" || scene.region === "group"
          ? region(scene.region)[2] + " px"
          : region(scene.region)[3] + "%";
      assert.equal(await bar.locator("strong").innerText(), expected);
      const extra = scene.region !== "editor" ? "conversation" : (scene.widget ?? "panel");
      assert.equal(
        await bar.locator("span").last().innerText(),
        scene.region === "group" ? region("transcript")[2] + " px" : region(extra)[3] + "%",
      );
    }
    const pixels = await active.evaluate(
      (img) => (img as HTMLImageElement).naturalWidth * (img as HTMLImageElement).naturalHeight,
    );
    assert.equal(((100 * Number(values[2])) / pixels).toFixed(2), values[3]);
    measured++;
  }
  assert.equal(await page.locator(".comparison button").count(), measured);
  if (coordinates) {
    assert.equal(coordinates, 28);
    const notes = await page.locator(".positions").first().locator("../..").innerText();
    assert(notes?.includes("695px") && notes.includes("297px") && notes.includes("333px"));
    assert(
      markerCounts &&
        notes.includes(
          `${markerCounts.matched} of ${markerCounts.markers} modified-side vertical markers matched`,
        ),
    );
  }
  if (pairs.some((pair) => pair.log === "native-question.log")) {
    assert(
      log(join(root, "webview-input.log")).includes("WebView2 verified simulated Claude control input"),
    );
    for (const state of ["question", "question-pointer", "question-reload"])
      assert.match(log(join(root + "-recheck", "check-" + state + ".log")), /questionCard\s*│\s*0\s*│/);
  }
  if (pairs.some((pair) => pair.log === "late-reopened.log")) {
    const content = await page.locator("body").innerText();
    for (const [file, description] of [
      ["late-two-turn-replay", "Open vs closed differs by "],
      ["late-reopened", "With both disclosures open the difference is "],
    ]) {
      const percent = log(join(root, file + ".log")).match(/conversation\s*│\s*\d+\s*│\s*([\d.]+)/)?.[1];
      assert(percent && content.includes(description + percent + "%"));
    }
  }
  for (const link of await page.locator(".examples button").all()) {
    const index = Number(await link.getAttribute("data-slide"));
    await page.selectOption("#index", String(index));
    await link.click();
    assert.equal(await active.getAttribute("src"), captures[index]);
  }
  assert.equal(visuals, captures.filter((url) => url.includes("/reference/responsive/")).length);
  const replays = pairs.filter((p) => p.kind === "replay");
  if (pairs.length) {
    assert.equal(measured + replays.length, pairs.length);
    assert.equal(await page.locator("p button.jump").count(), replays.length);
  }
  for (const suffix of [
    ...(pairs.length
      ? replays.map((p) => "/" + p.file)
      : ["/chat-demo/command-replay.png", "/chat-demo/partial-replay.png"]),
    "/reference/git/changes.png",
  ]) {
    const i = captures.findIndex((url) => url.endsWith(suffix));
    const pair = replays.find((p) => "/" + p.file === suffix);
    if (pair) assert(i >= 0, suffix);
    if (i < 0) continue;
    if (suffix.endsWith("/changes.png")) await page.selectOption("#index", String(i));
    else {
      const jump = page.locator(`.jump[data-slide="${i}"]`);
      await jump.click();
      const name = pair?.log ?? suffix.split("/").pop()!.replace(".png", ".log");
      const bytes = readFileSync(join(port, "shots", "manager", manager.commit, name));
      const expected = bytes
        .toString(bytes[0] === 255 ? "utf16le" : "utf8")
        .match(/viewport\s*│\s*(\d+)/);
      assert(expected);
      assert(
        (await jump.evaluate((button) => button.nextSibling?.textContent))?.includes(
          "· " + expected[1] + " px",
        ),
      );
    }
    assert.equal(await active.getAttribute("src"), captures[i]);
    if (pair) {
      assert.equal(await page.innerText("#compare"), "Show original replica");
      await page.click("#compare");
      assert.equal(await active.getAttribute("src"), pathToFileURL(join(root, pair.other)).href);
      await page.click("#compare");
      assert.equal(await active.getAttribute("src"), captures[i]);
    } else assert(await page.locator("#compare").isHidden(), suffix);
  }
  await page.selectOption("#index", "0");
  await page.click("#prev");
  assert.equal(await page.inputValue("#index"), String(captures.length - 1));
  await page.click("#next");
  assert.equal(await page.inputValue("#index"), "0");
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    for (const view of await page.locator("[data-view]").all()) {
      await view.click();
      assert.equal(await view.getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator("[data-panel]:visible").count(), 1);
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `Snapshot overflow at ${width}px`,
      );
    }
  }
  console.log(
    `Verified ${captures.length} gallery entries, ${paired} paired scenes, ${measured} pixel measurements, ${replays.length} replica replay(s), ${coordinates} coordinate-only views and ${visuals} responsive pairs.`,
  );
  assert.deepEqual(errors, []);
  console.log(
    `Passed live watcher, 14 feature rows, local image loading and ${widths.length} viewport checks on both pages.`,
  );
} finally {
  await browser.close();
}
