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
import {
  comparisons,
  gotoSource,
  gotoContext,
  referencePath,
  sceneLabel,
  hintSource,
  sourcePreview,
  gitPreview,
  ownerComparisons,
  ownerFolders,
  ownerLabel,
} from "./scenes";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright";
import { output, port, readBoard, serialize } from "./model";
import { pngSize } from "./png";

// Exercise the generated page without ever writing into the shared report directory.
const fixture = join(output, "verify");
const draft = Bun.argv.includes("--draft");
// `--revision <commit>` checks an earlier milestone, rebuilt from its frozen manager report.
const revision = Bun.argv.includes("--revision")
  ? Bun.argv[Bun.argv.indexOf("--revision") + 1]
  : undefined;
const shotPath = (file: string) => file.replaceAll("\\", "/").split("/.port/shots/")[1] ?? "";
// Owner batches come without a capture manifest. Their milestone lists each PNG's SHA-256 and time.
function ownerBatch(row: { commit: string; screenshots: string[] }) {
  return (
    !existsSync(join(port, "shots", "manager", row.commit, "captures.json")) &&
    row.screenshots.length > 0 &&
    row.screenshots.every((url) => ownerLabel(shotPath(fileURLToPath(url))))
  );
}
function git(...args: string[]) {
  const result = Bun.spawnSync(["git", ...args]);
  assert.equal(result.exitCode, 0, "git " + args.join(" "));
  return result.stdout.toString().trim();
}
async function verifyOwnerMilestone(
  page: Page,
  row: { commit: string; screenshots: string[]; captions: string[] },
  widths: number[],
) {
  const active = page.locator("#slides img:visible");
  const inventory = await page
    .locator(".inventory p")
    .evaluateAll((nodes) =>
      nodes.map((p) => [
        p.getAttribute("data-file"),
        p.getAttribute("data-sha256"),
        p.getAttribute("data-utc"),
      ]),
    );
  assert.equal(inventory.length, row.screenshots.length);
  for (const [i, [file, sha, utc]] of inventory.entries()) {
    const path = fileURLToPath(row.screenshots[i]);
    assert.equal(file, shotPath(path));
    assert.equal(createHash("sha256").update(readFileSync(path)).digest("hex"), sha, file!);
    assert.equal(new Date(statSync(path).mtimeMs).toISOString(), utc, file!);
  }
  const text = (await page.locator("body").textContent())!;
  const tests = log(join(port, "shots", "manager", row.commit, "verify.log"));
  const [count, calls] = [tests.match(/(\d+) pass\b/)![1], tests.match(/(\d+) expect\(\) calls/)![1]];
  assert(/\b0 fail\b/.test(tests));
  assert(text.includes(`${count} tests passed · ${Number(calls).toLocaleString("en-US")} assertions`));
  for (const owner of ownerFolders.filter((o) => o.commit)) {
    const base = git("merge-base", owner.commit, row.commit);
    const files = git("diff", "--name-only", base, owner.commit).split("\n");
    const drift = git("diff", "--numstat", owner.commit, row.commit, "--", ...files);
    assert.equal(drift, owner.owner === "Chat" ? "2\t0\tREADME.md" : "", owner.commit);
    const committed = Date.parse(git("log", "-1", "--format=%cI", owner.commit));
    const leads = row.screenshots
      .filter(
        (url, i) =>
          shotPath(fileURLToPath(url)).startsWith(owner.folder) &&
          !row.captions[i].startsWith("Live W Code"),
      )
      .map((url) => Math.round((committed - statSync(fileURLToPath(url)).mtimeMs) / 1000));
    assert(leads.length && leads.every((s) => s > 0 && s < 3600), owner.commit);
    const flagged = readFileSync(join(port, "shots", owner.folder, "replica.ts"), "utf8").includes(
      "--force-color-profile=srgb",
    );
    assert.equal(flagged, owner.owner !== "Chat", owner.folder);
  }
  assert(text.includes("chat/rewind-13b7c44 captured without --force-color-profile=srgb"));
  const readme = readFileSync(join(port, "shots", "editor/selection-paint/README.md"), "utf8");
  for (const sample of ["#273950", "#373d47", "#373d48", "#383d48"]) assert(readme.includes(sample));
  const behaviour: { layout: string; engine: string; name: string; matched: boolean }[] = JSON.parse(
    log(join(port, "shots", "changes/whitespace-a70c7e7/comparison.json")),
  );
  let scored = 0,
    toggles = 0;
  for (const scene of ownerComparisons)
    for (const file of scene.replicas) {
      const i = row.screenshots.indexOf(pathToFileURL(join(port, "shots", file)).href);
      const j = row.screenshots.indexOf(pathToFileURL(join(port, "shots", scene.reference)).href);
      assert(i >= 0 && j >= 0, file);
      assert(row.captions[j].startsWith("Live W Code · "));
      const button = page.locator(`[data-slide="${i}"][data-ref="${j}"]`);
      await page.selectOption("#index", String(j));
      await button.click();
      assert.equal(await active.getAttribute("src"), row.screenshots[i]);
      assert.equal(await page.innerText("#compare"), "Show live W Code");
      await page.click("#compare");
      assert.equal(await active.getAttribute("src"), row.screenshots[j]);
      toggles++;
      await page.click("#compare");
      assert.equal(await active.getAttribute("src"), row.screenshots[i]);
      const paths = [file, scene.reference].map((f) => join(port, "shots", f));
      const sizes = paths.map((p) => pngSize(p).join("×"));
      if (!scene.region || scene.replicas.length !== 2 || sizes[0] !== sizes[1]) {
        assert.equal(await page.locator(`[data-score="${i}"]`).count(), 0);
        const layout = file.match(/-(stacked|split)\/([\w-]+)\.png$/);
        if (layout) {
          const result = behaviour.find(
            (r) => r.layout === layout[1] && r.name === layout[2] && file.includes("/" + r.engine + "-"),
          )!;
          assert(
            (await button.innerText()).includes(
              "compare.ts " + (result.matched ? "matched" : "differs"),
            ),
          );
        }
        continue;
      }
      // Recount in Chromium from the original PNGs, independent of the Bun decoder in snapshot.ts.
      const region = scene.region;
      const boxes = [[0, 0, 1550, 824], region.box];
      const pixels = await page.evaluate(
        async ({ urls, boxes }) => {
          const [left, right] = await Promise.all(
            urls.map(async (src) => {
              // Stored values, ignoring the display profile some WebView2 PNGs embed.
              const blob = await (await fetch(src)).blob();
              const img = await createImageBitmap(blob, { colorSpaceConversion: "none" });
              const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d")!;
              ctx.drawImage(img, 0, 0);
              return ctx.getImageData(0, 0, img.width, img.height).data;
            }),
          );
          return boxes.map(([x, y, w, h]) => {
            let changed = 0;
            for (let r = y; r < y + h; r++)
              for (let c = x; c < x + w; c++) {
                const p = (r * 1550 + c) * 4;
                if (
                  Math.max(
                    Math.abs(left[p] - right[p]),
                    Math.abs(left[p + 1] - right[p + 1]),
                    Math.abs(left[p + 2] - right[p + 2]),
                  ) > 12
                )
                  changed++;
              }
            return [
              ((100 * changed) / (w * h)).toFixed(2) + "%",
              changed.toLocaleString("en-US") + " px",
            ];
          });
        },
        { urls: paths.map((p) => "data:image/png;base64," + readFileSync(p).toString("base64")), boxes },
      );
      const panel = page.locator(`[data-score="${i}"]:visible`);
      const shown = await panel
        .locator("[data-region]")
        .evaluateAll((nodes) =>
          nodes.map((el) => [
            el.querySelector("b")?.textContent,
            el.querySelector("small")?.textContent,
          ]),
        );
      assert.deepEqual(
        shown,
        pixels.map(([percent, px], k) => [percent, (k ? region.name : "Frame") + " · " + px]),
        file,
      );
      assert.equal(await button.locator("b").innerText(), pixels[1][0]);
      scored++;
    }
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      `Owner milestone overflow at ${width}px`,
    );
  }
  await page.setViewportSize({ width: 728, height: 900 });
  console.log(
    `Owner batch · ${inventory.length} PNG hashes and times, ${toggles} W Code toggles, ${scored} recomputed triplet scores, owner commits identical on ${row.commit} apart from Chat's README.`,
  );
  return scored;
}
function log(file: string) {
  const bytes = readFileSync(file);
  return bytes.toString(bytes[0] === 255 ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
}
function verifyInputAndNavigation(root: string) {
  const json = (path: string) => JSON.parse(log(join(root, path + ".json")));
  const reference = (path: string) => JSON.parse(log(join(port, "shots", path + ".json")));
  const engines = ["chromium", "native"];
  let baseline = 0,
    transitions = 0;
  for (const suite of ["input", "input/lines"]) {
    const records = json(suite + "/comparison");
    const source = "editor/split-" + suite + "/";
    const ref = reference(source + "reference/measurements");
    assert.equal(records.length, suite === "input" ? 48 : 30);
    assert.equal(ref.length * 2, records.length);
    for (const engine of engines) {
      const current = json(suite + "/" + engine + "/measurements");
      const old = reference(
        source + (engine === "native" ? "before-native" : "before") + "/measurements",
      );
      assert.equal(current.length, ref.length);
      for (const expected of ref) {
        const named = (row: { name: string }) => row.name === expected.name;
        const actual = current.find(named),
          before = old.find(named);
        const record = records.find(
          (r: { platform: string; name: string }) => r.platform === engine && named(r),
        );
        const mismatches = ["initial", "changed", "undo", "redo"].filter(
          (phase) => JSON.stringify(before[phase]) !== JSON.stringify(expected[phase]),
        );
        assert.deepEqual(actual, expected);
        assert.deepEqual(record.failed, []);
        assert.deepEqual(record.baselineMismatch, mismatches);
        assert.deepEqual(
          [record.actual, record.expected, record.old],
          [actual.changed, expected.changed, before.changed],
        );
        if (mismatches.length) baseline++;
      }
    }
  }
  assert.equal(baseline, 74);
  const summary = json("summary").engines;
  const hints = reference(hintSource + "answers");
  const { results, colors } = json("comparison");
  const ink = json("ink");
  assert.equal(results.length, 56);
  assert.equal(colors.length, 140);
  for (const engine of engines) {
    const entries = json("replica-" + engine + "/results");
    assert.equal(entries.length, 8);
    assert.equal(summary[engine].matchedHints, entries.length);
    for (const entry of entries) {
      const ref = hints.find((h: { name: string }) => h.name === entry.name);
      assert.deepEqual(
        [entry.value, entry.text, entry.retained],
        [ref.value, ref.label.split("\n")[1], ref.retained],
      );
      const { line, column } = ref.caret;
      assert(entry.status.split("\n").includes(line + ":" + (column === 2 ? 5 : column)));
    }
    const states = json("source-final-" + engine + "/source");
    assert.equal(states.length, 4);
    for (const [i, state] of states.entries()) {
      assert.deepEqual(state.selection.slice(0, 2), [158, 165]);
      if (state.name === "empty") {
        assert.equal(state.rect, null);
        assert.deepEqual(summary[engine].source[i], ["empty", null, null, null]);
        continue;
      }
      const ref = reference(sourcePreview + (state.name === "accepted" ? "line" : state.name)).find(
        (r: { cls: string }) => r.cls.includes("rangeHighlight"),
      );
      assert.deepEqual(
        [state.rect.x, state.rect.y, state.rect.height, state.bg],
        [ref.x, ref.y, ref.h, ref.background],
      );
      assert.deepEqual(summary[engine].source[i], [state.name, state.rect.y, state.rect.width, ref.w]);
    }
    for (const [layout, path] of Object.entries(gitPreview)) {
      const key = engine + "-" + layout,
        folder = "verified-" + key;
      const observed = json(folder + "/measurements");
      const answers = reference(path + "answers");
      assert.equal(answers.length, 14);
      for (const ref of answers) {
        const named = (r: { name: string }) => r.name === ref.name;
        const a = observed.find(named);
        const pair = results.find((r: { key: string; name: string }) => r.key === key && named(r));
        const prompt = ref.name.endsWith("-prompt");
        const y =
          ref.highlights.find((r: { cls: string }) => r.cls.includes("rangeHighlight"))?.rect.y ??
          ref.caret.y;
        assert.deepEqual(
          [a.scroll, prompt ? a.y : a.caret, a.selected, a.focused],
          [ref.scroll, y, prompt, !prompt],
        );
        assert.deepEqual(
          [pair.scroll, pair.expected, pair.y, pair.expectedY],
          [ref.scroll, ref.scroll, y, y],
        );
        if (!prompt && ref.name !== "cancel") {
          const frames = json(folder + "/" + ref.name + "-frames");
          assert.equal(observed.find((r: { name: string }) => r.name === ref.name + "-prompt").y, a.y);
          assert(frames.length > 1);
          for (const frame of frames) assert.deepEqual(frame, [a.y, a.scroll]);
          transitions++;
        }
      }
      const samples = ink.filter((s: { run: string }) => s.run === path.split("/").at(-2));
      assert.equal(samples.length, 7);
      for (const sample of samples) {
        const actual = ink.find(
          (s: { run: string; name: string }) => s.run === folder && s.name === sample.name,
        );
        for (const field of ["bg", "top", "gutter", "word", "original"]) {
          const c = colors.find(
            (v: { key: string; name: string; field: string }) =>
              v.key === key && v.name === sample.name && v.field === field,
          );
          assert.deepEqual(
            [c.expected, c.actual, actual[field]],
            [sample[field], sample[field], sample[field]],
          );
        }
      }
    }
    const pan = json("final-pan-" + engine + "-split/measurements");
    const state = (name: string) => pan.find((r: { name: string }) => r.name === name);
    assert(state("cancel-prompt").pan > 0);
    assert.deepEqual(
      [state("cancel").pan, state("cancel").scroll],
      [state("fresh").pan, state("fresh").scroll],
    );
  }
  assert.equal(transitions, 24);
  const earlier: { after: number; expectedY: number; visible: boolean }[] = reference(
    "manager/031c9c8-follow-up/location/vertical",
  );
  assert.deepEqual(
    [
      earlier.length,
      earlier.filter((r) => r.after === r.expectedY).length,
      earlier.filter((r) => r.visible).length,
    ],
    [260, 236, 260],
  );
  console.log(
    "Matched 78 edits, 16 hints, 8 source states, 56 Git positions, 140 colors and 24 stable Enter transitions.",
  );
}
function verifySelections(root: string, suite: string, expectedCount: number) {
  const json = (path: string) => JSON.parse(log(join(root, path)));
  const moves = json(suite + "/comparison.json");
  const reference = json(suite + "/reference/measurements.json");
  assert.deepEqual(
    reference,
    JSON.parse(
      log(
        join(
          port,
          "shots/editor",
          suite === "editor-moves" ? "reload-moves" : suite,
          "reference/measurements.json",
        ),
      ),
    ),
  );
  assert.equal(reference.length * 2, expectedCount);
  assert.equal(moves.length, expectedCount);
  type Entry = { name: string; engine: string; kind: string; key: string };
  for (const engine of ["chromium", "native"]) {
    const observed = json(suite + "/" + engine + "/measurements.json");
    assert.equal(observed.length, reference.length);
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
    const events = log(join(root, suite, engine + ".log"));
    assert(events.includes("Save conflict preserved newer disk text and draft"));
    if (suite === "reload-moves")
      for (const col of [3, 10])
        assert(events.includes("Matched selection footer Ln 10, Col " + col + " (7 selected)"));
  }
  return moves.length;
}
function verifyNavigation(root: string) {
  const json = (path: string) => JSON.parse(log(join(root, path)));
  const moves = verifySelections(root, "editor-moves", 36);
  const keys = json("comparison.json");
  const refs = {
    working: "reference-working-stacked-1797861727231",
    split: "reference-split-split-1797861727230",
    staged: "reference-staged-stacked-1797861727241",
    truncated: "reference-truncated-stacked-1797861727240",
  };
  type Entry = { name: string; engine: string; kind: string; key: string };
  let tested = 0;
  for (const engine of ["chromium", "native"]) {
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
    `Matched ${moves} selection cases and checked ${tested} keyboard positions. Verified historical and refreshed markers separately.`,
  );
}
type Destination = {
  engine: string;
  file: string;
  reference: string;
  query: string;
  position: string;
  focused: boolean;
};
function verifyDestinations(root: string, folder: string, engine: string, destinations: Destination[]) {
  const answers = JSON.parse(log(join(port, "shots", gotoSource, "answers.json")));
  assert.equal(answers.length, 5);
  assert.equal(destinations.length, 10);
  const selected = destinations.filter((d) => d.engine === engine);
  const results = JSON.parse(log(join(root, folder, "results.json")));
  assert.equal(selected.length, answers.length);
  assert.equal(results.length, answers.length);
  for (const [i, w] of answers.entries()) {
    const position = w.after.line + ":" + w.after.column;
    assert(w.focused && results[i].focused && results[i].label.split("\n").includes(position));
    assert.deepEqual(
      [results[i].value, selected[i].query, selected[i].position, selected[i].focused],
      [w.value, w.value, position, true],
    );
  }
}
function verifySplitEdits(root: string, destinations: Destination[]) {
  const json = (path: string) => JSON.parse(log(join(root, path)));
  const engines = ["chromium", "native"];
  for (const suite of ["edits", "edits/edges"]) {
    const ref = json(suite + "/reference/measurements.json");
    const records = json(suite + "/comparison.json");
    assert.deepEqual(
      ref,
      JSON.parse(log(join(port, "shots/editor", "split-" + suite, "reference/measurements.json"))),
    );
    assert.equal(ref.length, suite === "edits" ? 6 : 4);
    assert.equal(records.length, ref.length * 2);
    for (const engine of engines) {
      const observed = json(suite + "/" + engine + "/measurements.json");
      assert.equal(observed.length, ref.length);
      for (const w of ref) {
        const { reads, ...actual } = observed.find((r: { name: string }) => r.name === w.name);
        assert.deepEqual(actual, w);
        const match = records.find(
          (r: { platform: string; name: string }) => r.platform === engine && r.name === w.name,
        );
        assert.deepEqual([match.actual, match.expected], [actual.typed, w.typed]);
        if (w.name.startsWith("thread"))
          assert.deepEqual([reads, match.reads, w.initial.start[0], w.changed.start[0]], [2, 2, 7, 10]);
        else if (suite === "edits") assert.equal(w.replaced.selected, "port co");
      }
    }
  }
  const prompts = log(join(root, "prompt.jsonl"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(prompts.length, 2);
  for (const engine of engines) {
    for (const ending of ["lf", "crlf"]) {
      const folder = engine + "-" + ending;
      verifyDestinations(root, folder, engine, destinations);
      const events = log(join(root, folder + ".log"));
      assert(events.includes("Hidden file changed false"));
      const footer = (state: string): string[] =>
        JSON.parse(events.match(new RegExp("metadata " + state + " (.*)"))![1]);
      assert(footer("dirty").includes(ending.toUpperCase()));
      const metadata = (cells: string[]) => cells.slice(cells.indexOf("1:1"), -1);
      assert.deepEqual(metadata(footer("staged")), ["1:1", "2 spaces"]);
      assert.deepEqual(metadata(footer("working")), ["1:1", "CRLF", "UTF-8", "Tab Size: 4"]);
    }
    const { paths, results } = prompts.find((p) => p.engine === engine);
    assert.deepEqual(
      paths.map((s: string) => resolve(s)),
      [
        resolve(port, "shots", gotoSource, "hash-prompt.png"),
        resolve(root, engine + "-lf/hash-prompt.png"),
      ],
    );
    assert.deepEqual(results.sizes, [
      [1549, 824],
      [1550, 824],
    ]);
    for (const key of ["fixed", "aligned"]) {
      const c = results[key];
      assert.deepEqual([c.x1, c.x2, c.y, c.w, c.h], [475, key === "fixed" ? 475 : 474, 44, 602, 130]);
      assert.equal(c.percent, Number(((100 * c.different) / (c.w * c.h)).toFixed(2)));
    }
    for (const digits of [3, 4]) {
      const boxes = json(engine + "-split-" + digits + "/boxes.json");
      assert.deepEqual(
        boxes.map((b: { origin: number }) => b.origin),
        digits === 3 ? [384, 700] : [392, 708],
      );
      assert.deepEqual(
        boxes.map((b: { side: string }) => b.side),
        ["removed", "added"],
      );
      for (const box of boxes) assert.deepEqual(box.hits, [true, true, true]);
    }
  }
  console.log(
    "Matched 20 split selections, 10 LF and 10 CRLF destinations, four prompt crops, Git metadata and 24 checkbox hits.",
  );
}
function verifyReload(root: string, destinations: Destination[]) {
  const json = (path: string) => JSON.parse(log(join(root, path)));
  const selections =
    verifySelections(root, "reload-reopen", 16) + verifySelections(root, "reload-moves", 36);
  const { origins, perf } = json("comparison.json");
  assert.equal(origins.length, 24);
  assert.equal(perf.length, 6);
  const oldKeys = json("../b3a7c04/comparison.json");
  const vertical = json("../b3a7c04-follow-up/keyboard-y.json");
  const oldScroll = json("../b3a7c04-follow-up/scroll/results.json");
  assert(
    log(join(root, "../b3a7c04-follow-up/go-to/baseline-chromium.log")).includes(
      "Hidden file changed true",
    ),
  );
  let count = 0;
  for (const engine of ["chromium", "native"]) {
    const events = log(join(root, engine + "-goto.log"));
    assert(events.includes("Hidden file changed false") && events.includes("Ln 7, Col 10 (7 selected)"));
    verifyDestinations(root, engine + "-goto", engine, destinations);
    for (const kind of ["staged", "large"]) {
      const folder = "scroll-" + kind + "-" + engine;
      const m = json(folder + "/metrics.json");
      const old = oldScroll.find(
        (r: { engine: string; kind: string }) => r.engine === engine && r.kind === kind,
      );
      assert.deepEqual([old.old, old.actual, old.max], [860, 0, 1370]);
      assert.deepEqual([m.same, m.base.scroll, m.updated.scroll, m.updated.max], [true, 860, 860, 1370]);
      assert.notEqual(m.base.marker, m.updated.marker);
      assert(
        log(join(root, folder + ".log")).includes(
          "Disk and index verified " + kind + " " + (engine === "native") + " scroll 860 860",
        ),
      );
    }
    for (const mode of ["stacked", "split"]) {
      const fixture =
        mode === "split"
          ? "gutter-reference-split-split-1797862601009"
          : "gutter-reference-stacked-stacked-1797862601008";
      const reference = JSON.parse(
        log(join(port, "shots/changes/settle-9360561", fixture, "measurements.json")),
      );
      const actual = json("gutter-" + engine + "-" + mode + "/measurements.json");
      assert.equal(reference.length, 6);
      assert.equal(actual.length, 6);
      for (const w of reference) {
        const c = actual.find((r: { name: string }) => r.name === w.name);
        const saved = origins.find(
          (r: { mode: string; engine: string; name: string }) =>
            r.mode === mode && r.engine === engine && r.name === w.name,
        );
        const expected = (w.split ? w.columns : w.columns.slice(1)).map((col: { x: number }) => col.x);
        assert.deepEqual(
          [c.x, c.width, c.split, saved.expected, saved.actual],
          [w.x, w.width, w.split, expected, expected],
        );
        assert.equal(c.columns.length, expected.length);
        for (const [i, col] of c.columns.entries()) {
          for (const point of [col.first, col.before, col.last]) assert.equal(point.x, expected[i]);
          if (["external", "end-after", "home-after"].includes(w.name))
            assert.equal(col.after.x, expected[i]);
          count++;
        }
      }
    }
    for (const kind of ["working", "split"]) {
      type Key = {
        engine: string;
        kind: string;
        actual: string;
        expected: string;
        y: number;
        expectedY: number;
        focus: boolean;
        wFocus: boolean;
      };
      const rows = oldKeys.filter((k: Key) => k.engine === engine && k.kind === kind);
      const recorded = vertical.find((k: Key) => k.engine === engine && k.kind === kind);
      assert(rows.every((k: Key) => k.actual === k.expected && k.focus && k.wFocus));
      assert.deepEqual(
        [recorded.footer, recorded.y, recorded.total],
        [rows.length, rows.filter((k: Key) => k.y === k.expectedY).length, rows.length],
      );
    }
  }
  assert.equal(count, 36);
  for (const sample of perf) {
    const data = json(sample.key + "/performance.json");
    assert.deepEqual(
      [data.durations.length, data.cpu, data.elapsed, data.median],
      [42, sample.profiled, sample.ms, sample.median],
    );
    assert.equal(data.cpu, sample.key.startsWith("before-"));
  }
  const hunk = log(join(root, "changes-hunks.log"))
    .split(/\r?\n/)
    .filter((l) => l.startsWith('{"mode"'))
    .map((l) => JSON.parse(l));
  for (const mode of ["Stacked", "Split"]) {
    const coords = (step: string) => {
      const entry = hunk.find((r) => r.mode === mode && r.step === step);
      return [entry.top, entry.y];
    };
    assert.deepEqual(coords("cancel-go-to"), coords("insert"));
  }
  console.log(
    `Matched ${selections} selections, 10 focused destinations, 4 retained scroll offsets, ${count} gutter origins and six 42-event timing records.`,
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
  let manager = liveBoard.rows.find((row) => row.key === "manager")!;
  const owned = ownerBatch(manager);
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
    captures: if (key === "manager") {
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
      if (owned) {
        assert.deepEqual(
          links.map((l) => l.label),
          report.screenshots.map((file: string) => ownerLabel(shotPath(file))),
        );
        console.log(`Matched ${links.length} owner captures and labels on the live dashboard.`);
        break captures;
      }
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
          [...gotoContext.keys()].some((s) => file === resolve(port, "shots", s)) ||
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
          /^(?:source-final|replica|verified)-native(?:-|\/)|^input\/(?:lines\/)?native\//.test(
            relative,
          ) ||
          /^(?:desktop|composer|explorer|extensions)\.png$|^native(?:-[^/]+)?\/|^(?:editor-moves|reload-reopen|reload-moves|edits(?:\/edges)?)\/native\/|^(?:gutter|fixed)-native-|^scroll-(?:staged|large)-native\//.test(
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
      if (report.commit === "e9868db")
        assert.deepEqual([indexed.size, native, chromium, references], [200, 21, 21, 21]);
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
  if (revision) manager = readBoard(port, revision).rows.find((row) => row.key === "manager")!;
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
  if (ownerBatch(manager)) measured += await verifyOwnerMilestone(page, manager, widths);
  // Frozen judge cards show the archived verdict for this revision, or Pending before it lands.
  const cards = await page.locator(".judges > div").allInnerTexts();
  for (const key of cards.length ? judges : []) {
    const head = cards
      .find((t) => t.toLowerCase().includes(key))!
      .split("\n")[0]
      .toLowerCase();
    const file = join(port, "reviews", manager.commit.slice(0, 7), key + ".json");
    const saved = existsSync(file) ? JSON.parse(log(file)) : undefined;
    if (saved) assert(head.endsWith(` · ${saved.status} · ${saved.gaps.length} gaps`), key + " verdict");
    else assert(head.endsWith(blocked ? "no verdict" : " · pending"), key + " pending");
  }
  const frozenText = (await page.locator("body").textContent())!;
  assert.equal(
    frozenText.includes("WebView2 colour"),
    ownerBatch(manager) || manager.commit.startsWith("e9868db"),
  );
  const root = join(port, "shots", "manager", manager.commit);
  if (existsSync(join(root, "input/lines/comparison.json"))) {
    verifyInputAndNavigation(root);
    const text = await page.locator("body").textContent();
    for (const phrase of [
      "289 tests passed",
      "2,727 assertions",
      "0.74–3.61%",
      "7.90–9.38%",
      "24 Git pairs · 1.52–3.01%",
      "24 open prompts across Git and source · 5.99–7.60%",
      "Earlier build 5c174c2 only · 236/260",
      "031c9c8 · pass with gaps · 7 gaps",
      "031c9c8 · pass with gaps · 13 gaps",
    ])
      assert(text?.toLowerCase().includes(phrase.toLowerCase()), phrase);
    assert.equal(await page.locator("[data-score]").count(), 42);
    await page.selectOption("#index", "1");
    for (const view of ["Source", "Git split", "Git stacked", "Git hints", "Split edits"]) {
      await page.getByRole("button", { name: view, exact: true }).click();
      const current = page.locator("[data-score]:visible");
      assert.equal(await current.getAttribute("data-engine"), "native");
      assert((await current.innerText()).includes("WebView2 · " + view));
    }
  }
  const destinations: Destination[] = existsSync(join(root, "goto.json"))
    ? JSON.parse(log(join(root, "goto.json")))
    : [];
  if (existsSync(join(root, "prompt.jsonl"))) {
    verifySplitEdits(root, destinations);
    assert.equal(await page.locator(".destinations button").count(), destinations.length);
    const notes = await page.locator("[data-panel]").allTextContents();
    const content = notes.join(" ");
    for (const label of [
      "8.21% to 30.18%",
      "6.19%",
      "5.08%",
      "6.21%",
      "5.10%",
      "x 475 → 474",
      "two spaces",
      "tab size 4",
      "384 / 700",
      "392 / 708",
    ])
      assert(content.includes(label), label);
    const replayText = await page.locator("p").filter({ hasText: "Replica replays" }).textContent();
    for (const label of ["same transcript", "0 px (0.00%) chat", "572 px (0.19%) chat"])
      assert(replayText?.includes(label), label);
    assert(!(await page.locator("#index").textContent())?.includes("different turn count"));
    const frozen = await page.locator("body").textContent();
    assert(frozen && frozen.includes("273 tests passed") && frozen.includes("more than 12"));
    assert(!/67a1b1a|268\/268|277 tests/.test(frozen));
  } else if (destinations.length) {
    verifyReload(root, destinations);
    assert.equal(await page.locator(".destinations button").count(), destinations.length);
    for (const other of gotoContext.keys()) {
      const i = captures.indexOf(pathToFileURL(join(port, "shots", other)).href);
      assert(i >= 0);
      await page.selectOption("#index", String(i));
      assert(await page.locator("#compare").isHidden());
    }
    const notes = await page.locator("body").textContent();
    assert(notes && notes.includes("4ce61ed") && notes.includes("42/48") && notes.includes("48/48"));
    assert(notes.includes("11.20% to 18.08%"));
    assert.equal(await page.locator(".ranges tbody tr").count(), 19);
    for (const label of [
      "860 → 860 px of 1370 px",
      "42,742 ms",
      "498 ms",
      "454 ms",
      "36 column origins",
      "24 samples",
    ])
      assert(notes.includes(label), label);
    assert(!notes.includes("172 keyboard"));
  }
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
    if (scene.region === "scored") {
      assert.deepEqual(dimensions[i], [1550, 824]);
      assert.deepEqual(dimensions[j], [
        scene.group === "Source" || scene.group === "Split edits" ? 1550 : 1549,
        824,
      ]);
    } else if (mapping) assert.deepEqual(dimensions[i], dimensions[j], scene.file);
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
    if (scene.region === "scored")
      assert.equal(await page.locator("[data-score]:visible").getAttribute("data-score"), String(i));
    await page.click("#compare");
    assert.equal(await active.getAttribute("src"), captures[i]);
    paired++;
    if (scene.region === "prompt" || scene.region === "goto") {
      assert(!mapping);
      assert.deepEqual(dimensions[i], [1550, 824]);
      assert.deepEqual(dimensions[j], [1549, 824]);
      assert.equal(await page.locator(selector).count(), 0);
      if (scene.region === "prompt") {
        assert.equal(await page.locator('.examples [data-slide="' + i + '"]').count(), 1);
        continue;
      }
      const dest = destinations.find((d) => d.file === scene.file);
      assert(dest && dest.focused);
      assert.equal(captures[j], pathToFileURL(dest.reference).href);
      const jump = page.locator(`.destinations [data-slide="${i}"]`);
      assert.equal(await jump.locator("span").innerText(), dest.query);
      assert.equal(await jump.locator("b").innerText(), dest.position + " · focused");
      await jump.click();
      assert.equal(await active.getAttribute("src"), captures[i]);
      continue;
    }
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
    if (scene.region === "scored") {
      assert(mapping);
      const scores = JSON.parse(log(logFile).trim().split("\n").at(-1)!);
      // Recount from the unscaled PNGs, independent of the console table and JSON.
      const pixels = await page.evaluate(
        async (urls) => {
          const [left, right] = await Promise.all(
            urls.map(async (src) => {
              const img = new Image();
              img.src = src;
              await img.decode();
              const ctx = new OffscreenCanvas(1549, 824).getContext("2d")!;
              ctx.drawImage(img, 0, 0);
              return ctx.getImageData(0, 0, 1549, 824).data;
            }),
          );
          const bounds: Record<string, number[]> = {
            viewport: [0, 0, 1549, 824],
            editor: [331, 86, 660, 709],
            footer: [0, 795, 1549, 29],
            promptArea: [474, 44, 602, 130],
            code: [396, 180, 585, 510],
          };
          return Object.entries(bounds).map(([name, [x, y, w, h]]) => {
            let changed = 0;
            for (let row = y; row < y + h; row++)
              for (let col = x; col < x + w; col++) {
                const p = (row * 1549 + col) * 4;
                if (
                  Math.max(
                    Math.abs(left[p] - right[p]),
                    Math.abs(left[p + 1] - right[p + 1]),
                    Math.abs(left[p + 2] - right[p + 2]),
                  ) > 12
                )
                  changed++;
              }
            return { name, changed, percent: ((100 * changed) / (w * h)).toFixed(2) };
          });
        },
        [join(root, scene.file), mapping.other].map(
          (path) => "data:image/png;base64," + readFileSync(path).toString("base64"),
        ),
      );
      assert.deepEqual(scores, pixels, scene.file);
      const panel = page.locator(`[data-score="${i}"]:visible`);
      assert.equal(await panel.getAttribute("data-engine"), scene.engine!);
      const open = /^(source-final-|replica-)|-prompt\.png$/.test(scene.file);
      assert.equal(scene.promptOpen, open);
      const values = await panel
        .locator("[data-region]")
        .evaluateAll((nodes) =>
          Object.fromEntries(
            nodes.map((el) => [
              el.getAttribute("data-region"),
              [el.querySelector("b")?.textContent, el.querySelector("small")?.textContent],
            ]),
          ),
        );
      for (const s of pixels)
        assert.deepEqual(
          values[s.name],
          s.name === "promptArea" && !open
            ? ["—", "Closed"]
            : [s.percent + "%", s.changed.toLocaleString("en-US") + " px"],
        );
      assert.equal(await bar.locator("strong").innerText(), values.editor[0]);
      assert.equal(
        await bar.locator("span").last().innerText(),
        values[scene.group === "Split edits" ? "code" : "promptArea"][0],
      );
      assert.equal(await bar.locator("b").innerText(), values.viewport[0]);
      measured++;
      continue;
    }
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
    } else if (scene.region === "status") {
      assert.deepEqual(dimensions[i], [1550, 824]);
      assert.equal(await bar.locator("strong").innerText(), region("editor")[3] + "%");
      assert.equal(await bar.locator("span").last().innerText(), region("rightStatus")[3] + "%");
      assert.equal(await bar.getAttribute("title"), "Entire footer · " + region("footer")[3] + "%");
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
    if (await page.locator("[data-score]").count())
      console.log(
        `Recomputed ${measured * 5} regional scores from the PNGs at the 1549 × 824 common viewport.`,
      );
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
      const forward = pair.other.endsWith("-replay.png");
      assert.equal(await page.innerText("#compare"), forward ? "Show replay" : "Show original replica");
      await page.click("#compare");
      assert.equal(await active.getAttribute("src"), pathToFileURL(join(root, pair.other)).href);
      assert.equal(await page.innerText("#compare"), forward ? "Back to original" : "Back to replay");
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
    `Verified ${captures.length} gallery entries, ${paired} paired scenes, ${measured} pixel measurements, ${replays.length} replica replay(s), ${coordinates + destinations.length} coordinate-only views and ${visuals} responsive pairs.`,
  );
  assert.deepEqual(errors, []);
  console.log(
    `Passed live watcher, 14 feature rows, local image loading and ${widths.length} viewport checks on both pages.`,
  );
} finally {
  await browser.close();
}
