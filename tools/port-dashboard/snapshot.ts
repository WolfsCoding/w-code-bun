import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  comparisons,
  gotoContext,
  ownerComparisons,
  ownerFolders,
  ownerLabel,
  referencePath,
} from "./scenes";
import { differing, hasColorProfile, pngSize, readPng } from "./png";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { output, port, readBoard, type Board } from "./model";

type Row = Board["rows"][number];
const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
function title(row: Row) {
  return row.link ? `<a href="${escape(row.link)}">${escape(row.title)} ↗</a>` : escape(row.title);
}
function details(label: string, rows: Row[], field: "gaps" | "evidence" | "completed") {
  const withItems = rows.filter((r) => r[field].length);
  if (!withItems.length) return "";
  return `<section><h3>${label}</h3>${withItems
    .slice(0, 4)
    .map((row) => `<p><b>${title(row)}</b> · ${escape(row[field][0])}</p>`)
    .join("")}</section>`;
}
const archived = Bun.argv.includes("--revision")
  ? Bun.argv[Bun.argv.indexOf("--revision") + 1]
  : undefined;
const { rows, warnings } = readBoard(port, archived);
const areas = rows.filter((r) => r.feature);
const recent = [...areas].sort((a, b) => b.sortTime - a.sortTime);
const review = rows.filter((r) => ["theme", "opus", "fable"].includes(r.key));
function verdict(row: Row) {
  const info =
    row.key === "theme"
      ? [row.evidence[0]]
      : [row.isBaseline ? "Baseline " + row.commit : row.commit, row.gaps.length + " gaps"];
  const context = row.reported ? [...info, row.verdict || row.summary].filter(Boolean) : [];
  return `<p><b>${title(row)}</b> · <span class="${row.tone}">${escape(row.status)}</span>${context.length ? " · " + escape(context.join(" · ")) : ""}</p>${[
    ...row.reviewHistory,
    row.prior,
  ]
    .filter(Boolean)
    .map((t) => `<small class="review">${escape(t)}</small>`)
    .join("<br>")}`;
}
const manager = rows.find((r) => r.key === "manager" && r.reported);
function capture(row: Row | undefined, suffix: string, group = "") {
  if (!row) return "";
  const i = row.screenshots.findIndex((url) => url.endsWith(suffix));
  if (i < 0) return "";
  const path = fileURLToPath(row.screenshots[i]);
  if (!existsSync(path)) return "";
  const caption = escape(group ? row.captions[i].replace(group + " · ", "") : row.captions[i]);
  return `<figure><img alt="${caption}" src="${escape(path.replaceAll("\\", "/"))}"><figcaption>${caption}</figcaption></figure>`;
}
const theme = rows.find((r) => r.key === "theme");
const revision = manager?.commit.slice(0, 7);
const batch = "Integrated replica " + revision;
const integrated =
  manager &&
  /^[a-f0-9]{7,40}$/.test(manager.commit) &&
  manager.captions.some((c) => c.startsWith(batch + " · "));
type Pair = { file: string; other: string; kind: "reference" | "replay"; log: string };
function readPairs(row: Row) {
  const root = join(port, "shots", "manager", row.commit);
  const manifest = logText(root, "pairs.json").replace(/^\uFEFF/, "");
  if (!manifest) return [];
  const pairs: Pair[] = JSON.parse(manifest);
  const excluded: Pair[] = JSON.parse(logText(root, "excluded.json") || "[]");
  const seen = new Set<string>();
  return pairs.map((pair) => {
    if (
      /^late-replay(-open)?\.log$/.test(pair.log) ||
      excluded.some((e) => e.file === pair.file || e.log === pair.log)
    )
      throw Error("Different turn counts: " + pair.log);
    const index = row.screenshots.indexOf(pathToFileURL(join(root, pair.file)).href);
    const other = pair.kind === "replay" ? join(root, pair.other) : pair.other;
    const target = row.screenshots.indexOf(pathToFileURL(other).href);
    if (
      index < 0 ||
      target < 0 ||
      seen.has(pair.log) ||
      !["reference", "replay"].includes(pair.kind) ||
      !row.screenshots[index].includes("/manager/" + row.commit + "/") ||
      (pair.kind === "reference"
        ? !comparisons.some(
            (scene) =>
              scene.file === pair.file &&
              scene.log + ".log" === pair.log &&
              row.screenshots[target].endsWith("/shots/" + referencePath(scene)),
          )
        : !row.screenshots[target].includes("/manager/" + row.commit + "/")) ||
      !/^[\w.-]+\.log$/.test(pair.log) ||
      !existsSync(join(root, pair.log))
    )
      throw Error("Invalid or missing comparison for " + pair.file);
    seen.add(pair.log);
    return { ...pair, index, target, log: pair.log.slice(0, -4) };
  });
}
// T3 inlines PNGs in the thread. Keep the local milestone complete and include
// the comparison pairs and supporting examples in the smaller thread copy.
const threadCopy = Bun.argv.includes("--thread");
const selectionExamples = ["native", "chromium"].flatMap((engine) => [
  ...["close", "remount", "restore", "conflict"].map((step) => engine + "-backward/" + step + ".png"),
  ...["stacked", "split"].map((mode) => engine + "-" + mode + "/no-source.png"),
]);
const questionExamples = [
  "native-question/answered.png",
  "chat-demo/between-resumed.png",
  "chat-demo/between-reload.png",
  "chat-demo/single-failed-output-replay.png",
];
const recovery = [
  "interrupted-restore",
  "recovery-confirm",
  "recovery-complete",
  "undo-after-reload",
  "undo-complete",
].map((name) => "native-crash/" + name + ".png");
const dialogue = ["live", "live-reload", "completed", "reloaded", "expanded"].map(
  (name) => "native-dialogue/" + name + ".png",
);
const examples = [
  "native-options/find-options.png",
  "native-options/find-options-reloaded.png",
  "editor-groups/find-options.png",
  "editor-groups/find-options-reloaded.png",
  "native-group-find/cold-find.png",
  "native-group-find/closed-f3.png",
  "native-group-find/split-find.png",
  "editor-groups/split-find.png",
  "native-pending/interrupted-restore.png",
  "native-pending/pending-batch.png",
  "native-pending/forget-attempt.png",
  "native-pending/resume-history.png",
  "native-pending/undo-after-reload.png",
];
const dragExamples = [
  "wrap-delete-manual",
  "wrap-delete-switch",
  "grow-hold-901",
  "reopen-wide",
  "stacked-reopen",
  "split-reopen",
  "wide-roundtrip-hold-901",
].map((name) => "native-hunks/" + name + ".png");
function threadSelection(row: Row) {
  const all = readPairs(row);
  if (row.screenshots.length <= 64) return row;
  if (all.some((pair) => pair.log === "threadbar-question-badge")) {
    const keep = row.screenshots
      .map((url, i) => ({ url, i }))
      .filter(
        ({ url }) =>
          !/\/(?:native|chromium)-check-/.test(url) ||
          /\/(?:scroll|shell-ctrl-g|shell-unavailable|shell-palette|wrap)\.png$/.test(url),
      );
    return { ...row, screenshots: keep.map((s) => s.url), captions: keep.map((s) => row.captions[s.i]) };
  }
  const large = all.length > 50;
  const questions = all.some((pair) => pair.log === "native-question");
  const keep = new Set(
    all
      .filter(
        (pair) =>
          !large ||
          pair.kind === "replay" ||
          (questions
            ? /^(native-question|question|between-|single-(pending|failed|read-done)|hover-|native-hunks-|changes-hunks-)/
            : /^(single-|lone-|late-|hover-|native-hunks-|changes-hunks-|find$|replace$)/
          ).test(pair.log),
      )
      .flatMap((pair) => [pair.index, pair.target]),
  );
  const files = [
    ...examples,
    ...recovery,
    ...dialogue,
    ...selectionExamples,
    ...questionExamples,
    ...dragExamples,
    "native-hunks/whole-lines-split.png",
    "reference/git/changes.png",
    ...comparisons
      .filter((scene) => !large || !scene.log)
      .flatMap((scene) => [scene.file, referencePath(scene)]),
  ];
  row.screenshots.forEach((url, i) => {
    if (files.some((file) => url.endsWith("/" + file))) keep.add(i);
  });
  // An original replica used for a replay may itself have a W Code reference.
  for (const pair of all) if (keep.has(pair.index)) keep.add(pair.target);
  return {
    ...row,
    screenshots: row.screenshots.filter((_, i) => keep.has(i)),
    captions: row.captions.filter((_, i) => keep.has(i)),
  };
}
// Follow-up checks may share a gallery. Keep the notes for the build that produced the images.
function capturedReport(row: Row): Row {
  const archive = logText(join(port, "reviews", row.commit), "manager.json");
  if (!archive) return row;
  const saved = JSON.parse(archive.replace(/^\uFEFF/, ""));
  if (
    saved.commit !== row.commit ||
    saved.key !== "manager" ||
    !Array.isArray(saved.screenshots) ||
    saved.screenshots.length !== row.screenshots.length ||
    !row.screenshots.every((url, i) => url === pathToFileURL(saved.screenshots[i]).href)
  )
    return row;
  return {
    ...row,
    summary: saved.summary,
    completed: saved.completed,
    gaps: saved.gaps,
    evidence: saved.evidence,
  };
}
const captured = integrated ? capturedReport(manager) : manager;
const selection = captured && integrated && threadCopy ? threadSelection(captured) : captured;
const mapped =
  integrated && selection
    ? readPairs(manager).flatMap((pair) => {
        const index = selection.screenshots.indexOf(manager.screenshots[pair.index]);
        const target = selection.screenshots.indexOf(manager.screenshots[pair.target]);
        return index < 0 || target < 0 ? [] : [{ ...pair, index, target }];
      })
    : [];
const replays = mapped.filter((pair) => pair.kind === "replay");
function selectedScenes(row: Row) {
  return comparisons.flatMap((scene) => {
    const pair = mapped.find(
      (p) => p.kind === "reference" && p.file === scene.file && p.log === scene.log,
    );
    if (mapped.length && scene.log && !pair) return [];
    const index =
      pair?.index ??
      row.screenshots.findIndex((url) => url.endsWith("/" + row.commit + "/" + scene.file));
    if (index < 0) return [];
    const referenceIndex =
      pair?.target ?? row.screenshots.findIndex((url) => url.endsWith("/shots/" + referencePath(scene)));
    return [{ ...scene, index, referenceIndex, log: pair?.log ?? scene.log }];
  });
}
function gallery(row: Row, owner?: { pairs: number[][]; initial: number }) {
  const scenes = owner ? [] : selectedScenes(row);
  const pairs =
    owner?.pairs ??
    scenes
      .filter((scene) => scene.referenceIndex >= 0)
      .map((scene) => [scene.index, scene.referenceIndex]);
  const live = row.captions.filter((c) => c.startsWith("Live W Code")).length;
  const initial =
    owner?.initial ??
    scenes.find((s) => s.region === "scored")?.index ??
    scenes.find((s) => s.region === "status")?.index ??
    scenes.find((s) => s.region === "selection" && s.referenceIndex >= 0)?.index ??
    scenes.find((s) => s.log === "chat-demo-question-radio-focus")?.index ??
    scenes.find((s) => s.log === "native-question" && s.referenceIndex >= 0)?.index ??
    (scenes.some((s) => s.region === "hover")
      ? scenes.find((s) => s.log === "single-pending")?.index
      : undefined) ??
    scenes.find((s) => s.log === "single-failed-detail")?.index ??
    scenes.find((s) => s.log === "group-expanded" && s.referenceIndex >= 0)?.index ??
    scenes.find((s) => s.log === "partial-expanded" && s.referenceIndex >= 0)?.index ??
    pairs.at(-1)?.[0] ??
    0;
  const options = row.captions
    .map(
      (label, i) =>
        `<option value="${i}">${i + 1}. ${escape(label.replace(batch + " · ", ""))}</option>`,
    )
    .join("");
  const slides = row.screenshots
    .map((url, i) => {
      const path = fileURLToPath(url);
      if (!existsSync(path)) throw Error("Missing capture " + path);
      return `<img ${i ? "hidden" : ""} alt="${escape(row.captions[i])}" src="${escape(path.replaceAll("\\", "/"))}">`;
    })
    .join("");
  return `<section class="gallery">
    <header><h3>${owner ? "Owner captures in " + escape(revision!) : escape(batch)}${threadCopy ? " · highlights" : ""}</h3><small>${owner ? row.captions.length - live : row.captions.filter((c) => c.startsWith(batch)).length} replica · ${live} live W Code</small></header>
    <div class="controls"><button aria-label="Previous capture" id="prev">←</button><select id="index" aria-label="Select capture">${options}</select><button aria-label="Next capture" id="next">→</button></div>
    <div id="slides">${slides}</div>
    <small id="caption"></small>
    <div class="controls"><button id="compare">Show live W Code</button><small id="position" aria-live="polite"></small></div>
  </section>
  <script>
  const slides = [...document.querySelectorAll("#slides img")];
  if(location.protocol==="file:") for(const img of slides) img.src="file:///"+img.getAttribute("src");
  const picker=document.getElementById("index"), compare=document.getElementById("compare");
  const pairs=${JSON.stringify(pairs)};
  const replays=${JSON.stringify(replays.map((pair) => [pair.index, pair.target, pair.other.endsWith("-replay.png")]))};
  let current=0, replica=-1, target=-1, returning=-1;
  function panel(name){
    document.querySelectorAll("[data-panel]").forEach(p=>p.hidden=p.dataset.panel!==name);
    document.querySelectorAll("[data-view]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.view===name)));
  }
  function show(n, reference=-1){
    current=(n+slides.length)%slides.length;
    slides.forEach((img,i)=>img.hidden=i!==current);
    picker.selectedIndex=current;
    document.getElementById("caption").textContent=picker.selectedOptions[0].textContent;
    const live=slides[current].alt.startsWith("Live W Code");
    if(!live) replica=current;
    const match = pairs.find(([index,ref])=>index===replica && (live ? ref===current : reference<0 || reference===ref));
    target=live ? (match || pairs.findLast(([,ref])=>ref===current))?.[0] : match?.[1];
    compare.hidden=target===undefined;
    compare.textContent=live?"Back to replica":"Show live W Code";
    const replay=replays.find(([index])=>index===current);
    const back=replays.find(([index,other,forward])=>other===current && (index===returning || forward));
    if(replay || back){
      target=replay?replay[1]:back[0];
      compare.hidden=false;
      compare.textContent=replay?(replay[2]?"Show replay":"Show original replica"):(back[2]?"Back to original":"Back to replay");
    }
    returning=-1;
    document.querySelectorAll("[data-score]").forEach(s=>s.hidden=Number(s.dataset.score)!==(live?target:current));
    document.querySelectorAll("[data-slide]").forEach(b=>{
      const active=Number(b.dataset.slide)===(live?target:current) &&
        (!b.hasAttribute("data-ref") || Number(b.dataset.ref)===(live?current:target));
      b.setAttribute("aria-pressed",String(active));
      const owner=b.closest("[data-panel]");
      if(active && owner) panel(owner.dataset.panel);
    });
    document.getElementById("position").textContent=(live?"Live W Code":${owner ? 'slides[current].alt.split(" · ")[0]' : `"${escape(revision!)}"`})+" · "+(current+1)+" / "+slides.length;
  }
  picker.onchange=()=>show(picker.selectedIndex);
  document.getElementById("prev").onclick=()=>show(current-1);
  document.getElementById("next").onclick=()=>show(current+1);
  compare.onclick=()=>{
    if(replays.some(([index])=>index===current)) returning=current;
    show(target,slides[current].alt.startsWith("Live W Code")?current:-1);
  };
  document.addEventListener("click",event=>{
    const view=event.target.closest("[data-view]");
    if(view){
      panel(view.dataset.view);
      const activeScore=document.querySelector("[data-score]:not([hidden])");
      const next=activeScore && document.querySelector('[data-panel]:not([hidden]) [data-engine="'+activeScore.dataset.engine+'"]');
      if(next && !next.querySelector('[aria-pressed="true"]')) show(Number(next.querySelector("[data-slide]").dataset.slide));
    }
    const button=event.target.closest("[data-slide]");
    if(button) show(Number(button.dataset.slide),Number(button.dataset.ref ?? -1));
  });
  document.addEventListener("DOMContentLoaded",()=>show(${initial}));
  </script>`;
}
function logText(root: string, file: string) {
  const path = join(root, file);
  if (!existsSync(path)) return "";
  const data = readFileSync(path);
  return data.toString(data[0] === 0xff && data[1] === 0xfe ? "utf16le" : "utf8");
}
function measurement(log: string, region: string) {
  const cells = log
    .split("\n")
    .map((line) => line.split("│").map((cell) => cell.trim()))
    .find((cells) => cells[2] === region);
  if (!cells || !/^\d+$/.test(cells[3]) || !/^\d+(?:\.\d+)?$/.test(cells[4]) || Number(cells[4]) > 100)
    throw Error("Invalid comparison for " + region);
  return { count: Number(cells[3]), percent: cells[4] + "%" };
}
function gitScores(root: string) {
  const raw = logText(root, "scores-final.json");
  if (!raw) return "";
  type Score = { surface: string; name: string; editor: { percent: number } };
  const scores: Score[] = JSON.parse(raw);
  const rows = scores
    .filter((s) => s.surface === "native")
    .map((s) => {
      const chromium = scores.find((c) => c.name === s.name && c.surface === "chromium");
      if (!chromium) throw Error("No matching Chromium score for " + s.name);
      return `<tr><td>${escape(s.name)}</td><td>${chromium.editor.percent.toFixed(2)}%</td><td>${s.editor.percent.toFixed(2)}%</td></tr>`;
    });
  const half = Math.ceil(rows.length / 2);
  return [rows.slice(0, half), rows.slice(half)]
    .map(
      (entries) =>
        `<table class="scores"><thead><tr><th>Editor region</th><th>Chromium</th><th>WebView2</th></tr></thead><tbody>${entries.join("")}</tbody></table>`,
    )
    .join("");
}
function navigationViews(root: string, row: Row, links: (files: string[]) => string) {
  const rawMoves = logText(root, "editor-moves/comparison.json");
  if (!rawMoves) return [];
  type Move = { key: string; name: string; range: number[][] };
  type Key = { engine: string; kind: string; name: string; expected: string; actual: string };
  const moves: Move[] = JSON.parse(rawMoves);
  const keys: Key[] = JSON.parse(logText(root, "comparison.json"));
  const engines = ["chromium", "native"];
  const table = (headers: string[], rows: string[][]) =>
    `<table class="scores"><thead><tr>${headers.map((h) => `<th>${escape(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((cells) => `<tr>${cells.map((c) => `<td>${escape(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const score = (kind: string, engine: string) => {
    const sample = keys.filter(
      (k) =>
        k.engine === engine &&
        (kind === "full" ? ["working", "split"].includes(k.kind) : k.kind === kind),
    );
    return sample.filter((k) => k.actual === k.expected).length + "/" + sample.length;
  };
  const keyboard = table(
    ["Preview", "Chromium", "WebView2"],
    [
      ["working", "Working"],
      ["split", "Split"],
      ["full", "Full file"],
      ["staged", "Staged"],
      ["truncated", "Truncated"],
    ].map(([kind, label]) => [label, ...engines.map((engine) => score(kind, engine))]),
  );
  const actions: Record<string, string> = { scroll: "Scroll", bottom: "Ctrl+End", top: "Ctrl+Home" };
  const gaps = table(
    ["Miss", "W Code", "Chromium", "WebView2"],
    keys
      .filter((k) => k.engine === "chromium" && k.actual !== k.expected)
      .map((k) => [
        k.kind + " · " + (actions[k.name] ?? k.name),
        k.expected,
        k.actual,
        keys.find((v) => v.name === k.name && v.kind === k.kind && v.engine === "native")!.actual,
      ]),
  );
  const examples = (pattern: RegExp) =>
    engines
      .map((engine) => {
        const files = row.screenshots
          .map((url) => url.split("/manager/" + row.commit + "/")[1])
          .filter((file) => file && file.includes(engine) && pattern.test(file));
        return `<div class="examples"><h4>${engine === "native" ? "WebView2" : "Chromium"}</h4>${links(files)}</div>`;
      })
      .join("");
  const range = (name: string) =>
    moves
      .find((m) => m.key === "chromium" && m.name === name)!
      .range.map((x) => x.join(":"))
      .join(" → ");
  const summary = table(
    ["After reload", "Forward", "Backward"],
    moves
      .filter((m) => m.key === "chromium" && m.name.endsWith("-forward"))
      .map((m) => {
        const stem = m.name.slice(0, -8);
        return [
          stem
            .replace("mounted", "Visible")
            .replace("dormant", "Hidden")
            .replace("diff", "Diff")
            .replace("touch", "edit")
            .replace("-", " · "),
          range(m.name),
          range(stem + "-backward"),
        ];
      }),
  );
  const counts = engines.map((engine) => moves.filter((m) => m.key === engine).length);
  const probe = JSON.parse(
    logText(join(port, "shots", "changes", "settle-9360561"), "comparison.json"),
  ).summary;
  const count = (sample: { matched: number; total: number }) => sample.matched + "/" + sample.total;
  return [
    {
      name: "Git keyboard",
      content: keyboard + gaps,
      note: "The full-file total combines Working and Split. Staged and truncated previews stop at the available hunk context. The first Chromium truncated run timed out at Source Control after five seconds. An unchanged rerun passed.",
    },
    {
      name: "Go to Line",
      content: examples(/-check-/),
      note: "Ctrl+G, the palette and the status bar target the modified file. Both engines rejected unavailable lines and restored source focus and selection.",
    },
    {
      name: "Selections",
      content:
        `<div class="ranges">${summary}</div><div><h4>${moves.length} matching cases</h4><p>Chromium · ${counts[0]} &nbsp; WebView2 · ${counts[1]}</p><p>Ranges run from anchor to active end. Visible selections moved with a changed block. Hidden sources returned to saved line coordinates.</p><p>Both engines matched typing, Undo, Redo and reload. The save conflict retained the newer disk text and the unsaved draft.</p></div>` +
        examples(/^editor-moves\//),
      note: "The paired screenshots illustrate the recorded selection ranges. No pixel score is assigned.",
    },
    {
      name: "Git marker history",
      content: `<div><h4>8cff3f4 · corrected archive</h4><p>${count(probe.archived)} modified-side markers matched. The initial comparison counted deleted rows in stacked view. Eight post-stage positions differed.</p></div><div><h4>Separate W Code refresh check</h4><p>With the stale original included, ${count(probe.freshReproduction)} markers matched. After wc.refreshTools refreshed the index document, ${count(probe.syncedAtStage)} matched before insertion and ${count(probe.syncedAfterInsert)} after insertion.</p></div>`,
      note: "Each refresh set compares two W Code samples against one replica state. The sets are separate from this build’s keyboard results and the historical marker score.",
    },
  ];
}
function reloadViews(
  root: string,
  row: Row,
  links: (files: string[], grouped?: boolean) => string,
  status: { file: string; index: number; title: string; data: string; viewport: { percent: string } }[],
) {
  const engines = ["chromium", "native"];
  const columns = (content: (engine: string) => string) =>
    engines
      .map(
        (engine) =>
          `<div><h4>${engine === "native" ? "WebView2" : "Chromium"}</h4>${content(engine)}</div>`,
      )
      .join("");
  const examples = (files: string[]) => `<div class="examples">${links(files, true)}</div>`;
  const statusRates = status.map((s) => parseFloat(measurement(s.data, "rightStatus").percent));
  const selected = columns((engine) => {
    const buttons = status
      .filter((s) => s.file.includes("/" + engine + "/"))
      .map((s) => {
        const editor = measurement(s.data, "editor"),
          right = measurement(s.data, "rightStatus");
        return `<button data-slide="${s.index}" title="Entire footer · ${measurement(s.data, "footer").percent}"><span>${escape(s.title)}</span><strong>${editor.percent}</strong><span>${right.percent}</span><b>${s.viewport.percent}</b></button>`;
      })
      .join("");
    return `<div class="comparison readings"><div><span>Scene</span><span>Editor</span><span>Status</span><span>Viewport</span></div>${buttons}</div>`;
  });
  const destinations: {
    engine: string;
    file: string;
    query: string;
    position: string;
    focused: boolean;
  }[] = JSON.parse(logText(root, "goto.json"));
  const destinationButtons = columns((engine) => {
    const buttons = destinations
      .filter((d) => d.engine === engine)
      .map((d) => {
        const index = row.screenshots.indexOf(pathToFileURL(join(root, d.file)).href);
        if (index < 0 || !d.focused) throw Error("Missing focused destination " + d.file);
        return `<button data-slide="${index}"><span>${escape(d.query)}</span><b>${escape(d.position)} · focused</b></button>`;
      })
      .join("");
    return `<div class="examples destinations">${buttons}</div>`;
  });
  const prompts = logText(root, "prompt.jsonl").trim();
  if (prompts) {
    const fable = review.find((r) => r.key === "fable" && r.commit === row.commit)?.gaps ?? [];
    const rowShift = fable.some((gap) => gap.includes("preview row at y 440, after Enter 422"))
      ? " Fable measured the 45#5 row at y 440 before Enter and y 422 afterward. W Code held y 441."
      : "";
    const tabs = fable.some((gap) => gap.includes("preview draws tabs two cells wide"))
      ? " Fable found that this build still displayed tabs two cells wide."
      : "";
    type Crop = { x1: number; x2: number; different: number; percent: number };
    const crops: { engine: string; results: { fixed: Crop; aligned: Crop } }[] = prompts
      .split("\n")
      .map((line) => JSON.parse(line));
    const rates = status.map((s) => parseFloat(measurement(s.data, "editor").percent));
    const cases = ["edits", "edits/edges"].flatMap(
      (folder) =>
        JSON.parse(logText(root, folder + "/comparison.json")) as {
          platform: string;
          name: string;
          actual: { removed: string };
        }[],
    );
    const rows = columns((engine) => {
      const records = cases.filter((c) => c.platform === engine);
      const lines = ["thread", "start", "end"].map((kind, i) => {
        const matches = records.filter((c) => c.name.startsWith(kind + "-"));
        return `<tr><td>${["Thread switch", "Insert at start", "Insert at end"][i]}</td><td><code>${escape(matches[0].actual.removed)}</code></td><td>${matches.length}</td></tr>`;
      });
      return `<table class="scores"><thead><tr><th>Action</th><th>Replaced text</th><th>Matches</th></tr></thead><tbody>${lines.join("")}</tbody></table>`;
    });
    const prompt = columns((engine) => {
      const { fixed, aligned } = crops.find((c) => c.engine === engine)!.results;
      const score = (c: Crop) =>
        `x ${c.x1} → ${c.x2} · ${c.different.toLocaleString("en-US")} px · <b>${c.percent.toFixed(2)}%</b>`;
      return (
        `<p>Fixed · ${score(fixed)}</p><p>Aligned · ${score(aligned)}</p>` +
        examples([engine + "-lf/hash-prompt.png", engine + "-lf/source-prompt.png"])
      );
    });
    const gutters = columns((engine) =>
      [3, 4]
        .map((digits) => {
          const folder = engine + "-split-" + digits;
          const boxes: { origin: number; name: string }[] = JSON.parse(
            logText(root, folder + "/boxes.json"),
          );
          return (
            `<p>${digits} digits · text starts at x ${boxes.map((b) => b.origin).join(" / ")} px</p>` +
            examples([folder + "/" + boxes[0].name + ".png"])
          );
        })
        .join(""),
    );
    return [
      {
        name: "Split edits",
        content: selected,
        note: `All ${cases.length} selection cases matched W Code in behavior. Across ${rates.length} paired screenshots, the editor differed by ${Math.min(...rates).toFixed(2)}% to ${Math.max(...rates).toFixed(2)}%. Status measures the right side of the footer.`,
      },
      {
        name: "Selections",
        content: rows,
        note: "Both directions matched through typing, Undo and Redo. Switching threads moved the selection from line 7 to 10. Replace All preserved “port co” between edits. Inserting X on either boundary included it in the selection.",
      },
      {
        name: "Go to Line",
        content:
          destinationButtons + examples(engines.map((engine) => engine + "-lf/source-selection.png")),
        note: "The ten LF comparisons cover destination and modified-side focus only. A separate CRLF run repeated all ten results. Vertical position can still differ. Ctrl+S left the hidden source file unchanged.",
      },
      {
        name: "Prompt crops",
        content: prompt,
        note:
          "Git prompt · 602 × 130 px at y 44. The b3a7c04 W Code reference was 1549 px wide and the replica 1550 px. Alignment shifts the replica crop one pixel left. Source prompts are shown for context only." +
          rowShift,
      },
      {
        name: "Git metadata",
        content: columns((engine) =>
          examples(
            ["lf/dirty", "crlf/dirty", "lf/staged", "lf/working"].map(
              (path) => engine + "-" + path + ".png",
            ),
          ),
        ),
        note:
          "The staged footer showed two spaces and omitted line ending and encoding. The working footer showed CRLF, UTF-8 and tab size 4. The preview reads metadata from disk even when the source has unsaved edits." +
          tabs,
      },
      {
        name: "Split gutters",
        content: gutters,
        note: "All eight checkboxes responded at the left edge, center and right edge. Each pair of coordinates gives the removed and added text origins.",
      },
    ];
  }
  const goto =
    destinationButtons +
    columns((engine) =>
      examples(
        ["source-selection", "file-menu", "hash-prompt"].map(
          (name) => engine + "-goto/" + name + ".png",
        ),
      ),
    ) +
    examples([...gotoContext.keys()]);
  type Move = { name: string; key: string; range: number[][] };
  const suites = ["reload-reopen", "reload-moves"].map(
    (folder) => JSON.parse(logText(root, folder + "/comparison.json")) as Move[],
  );
  const ranges = suites
    .map((rows, i) => {
      const lines = rows
        .filter((m) => m.key === "chromium" && m.name.endsWith("-forward"))
        .map((m) => {
          const stem = m.name.slice(0, -8);
          const reverse = rows.find((r) => r.key === m.key && r.name === stem + "-backward")!;
          const range = (r: Move) => r.range.map((p) => p.join(":")).join(" → ");
          const label = stem
            .replace("reopen", "Reopen")
            .replace("wheel", "Wheel only")
            .replace("split", "Sibling edit")
            .replace("mounted", "Visible")
            .replace("dormant", "Hidden")
            .replace("touch", "edit")
            .replace("-", " · ");
          return `<tr><td>${escape(label)}</td><td>${escape(range(m))}</td><td>${escape(range(reverse))}</td></tr>`;
        })
        .join("");
      return `<div class="ranges"><h4>${i ? "Regression" : "Reopen and split"} · ${rows.length} matches</h4><table class="scores"><thead><tr><th>Case</th><th>Forward</th><th>Backward</th></tr></thead><tbody>${lines}</tbody></table></div>`;
    })
    .join("");
  const scroll = columns((engine) =>
    ["staged", "large"]
      .map((kind) => {
        const folder = "scroll-" + kind + "-" + engine;
        const m = JSON.parse(logText(root, folder + "/metrics.json"));
        return (
          `<p>${kind === "staged" ? "Staged" : "Large working file"} · ${Number(m.base.scroll)} → ${Number(m.updated.scroll)} px of ${Number(m.updated.max)} px</p>` +
          examples(["before", "after"].map((name) => folder + "/" + name + ".png"))
        );
      })
      .join(""),
  );
  const {
    origins,
    perf,
  }: {
    origins: { engine: string; mode: string; actual: number[] }[];
    perf: { key: string; profiled: boolean; ms: number }[];
  } = JSON.parse(logText(root, "comparison.json"));
  const gutters = columns((engine) =>
    ["stacked", "split"]
      .map((mode) => {
        const x = origins.find((o) => o.engine === engine && o.mode === mode)!.actual;
        return (
          `<p>${mode === "split" ? "Split" : "Stacked"} · x = ${escape(x.join(" / "))} px</p>` +
          examples(
            ["fresh", "external"].map((step) => "gutter-" + engine + "-" + mode + "/" + step + ".png"),
          )
        );
      })
      .join(""),
  );
  const timing = ["truncated", "working"]
    .map((kind) => {
      const samples = perf
        .filter((p) => p.key.endsWith("-" + kind))
        .map((p) => {
          const label = p.key.startsWith("before-")
            ? "Earlier Chromium"
            : p.key.includes("-native-")
              ? "WebView2"
              : "Chromium";
          return `<tr><td>${label}</td><td>${p.profiled ? "On" : "Off"}</td><td>${p.ms.toLocaleString("en-US", { maximumFractionDigits: 0 })} ms</td></tr>`;
        })
        .join("");
      return `<div class="ranges"><h4>${kind === "working" ? "Working file" : "Truncated patch"}</h4><table class="scores"><thead><tr><th>42 ArrowDown events</th><th>Profiler</th><th>Time</th></tr></thead><tbody>${samples}</tbody></table>${examples(engines.map((e) => "fixed-" + e + "-" + kind + "/scroll.png"))}</div>`;
    })
    .join("");
  const prior: { engine: string; kind: string; footer: number; y: number; total: number }[] = JSON.parse(
    logText(join(port, "shots/manager/b3a7c04-follow-up"), "keyboard-y.json"),
  );
  const history = columns((engine) => {
    const full = prior.filter((p) => p.engine === engine && ["working", "split"].includes(p.kind));
    const sum = (field: "footer" | "y" | "total") => full.reduce((n, r) => n + r[field], 0);
    return `<p>Footer and focus · ${sum("footer")}/${sum("total")}</p><p>Exact vertical position · ${sum("y")}/${sum("total")}</p>`;
  });
  return [
    {
      name: "Status crops",
      content: selected,
      note: `The rightmost 540 × 29 px of the footer differed by ${Math.min(...statusRates).toFixed(2)}% to ${Math.max(...statusRates).toFixed(2)}%. Both engines reported seven selected characters at line 10, column 3 backward and column 10 forward.`,
    },
    {
      name: "Selections",
      content: ranges,
      note: "Both engines matched the ranges from anchor to active end, typing, Undo, Redo and reload. The two directions account for separate cases.",
    },
    {
      name: "Go to Line",
      content: goto,
      note: "Only line, column and modified-side focus were compared. W Code was 1549 px wide and the replicas were 1550 px. The prompt and source return are supporting captures. Git preview blocked Ctrl+S and preserved the source draft, selection and disk file.",
    },
    {
      name: "Scroll",
      content: scroll,
      note: "After removing the middle hunk, all four previews held the same scroll offset. The visible content changed as rows disappeared. The earlier b3a7c04 runs reset to zero.",
    },
    {
      name: "Gutters",
      content: gutters,
      note: `All ${origins.reduce((n, o) => n + o.actual.length, 0)} column origins matched W Code across ${origins.length} samples. Split mode measures both the original and modified columns.`,
    },
    {
      name: "ArrowDown",
      content: timing,
      note: "Each timing comes from a single run. Only the earlier Chromium runs used CPU profiling, so these measurements do not establish a speed ratio.",
    },
    {
      name: "Prior keyboard checks",
      content: history,
      note: "b3a7c04 · Full working and split previews only. The earlier 48/48 score covered the footer destination and focus. Scrolling, Ctrl+Home and Ctrl+End each had a vertical offset in both layouts.",
    },
  ];
}
type View = { name: string; content: string; note: string };
function viewTabs(views: View[]) {
  return `<div class="views">${views.map((view, i) => `<button data-view="${i}" aria-pressed="${i === 0}">${escape(view.name)}</button>`).join("")}</div>
    ${views.map((view, i) => `<div data-panel="${i}" ${i ? "hidden" : ""}><div class="grid measures">${view.content}</div>${view.note ? `<p>${escape(view.note)}</p>` : ""}</div>`).join("")}`;
}

// These score logs end in machine-readable JSON. The shared viewport excludes
// the last column of wider captures and never scales the reference.
function scoredViews(root: string, scenes: ReturnType<typeof selectedScenes>) {
  type Score = { name: string; changed: number; percent: string };
  const json = (file: string) => JSON.parse(logText(root, file));
  const rows = scenes.map((scene) => {
    const raw = logText(root, scene.log + ".log")
      .trim()
      .split("\n")
      .at(-1)!;
    const scores: Score[] = JSON.parse(raw);
    const score = (name: string) => {
      const s = scores.find((s) => s.name === name);
      if (
        !s ||
        !Number.isInteger(s.changed) ||
        s.changed < 0 ||
        !/^\d+\.\d\d$/.test(s.percent) ||
        Number(s.percent) > 100
      )
        throw Error("Invalid " + name + " score in " + scene.log);
      return s;
    };
    return { ...scene, score };
  });
  if (rows.length !== mapped.length) throw Error("Missing regional scores");
  const regions = {
    editor: "Editor",
    code: "Code",
    footer: "Footer",
    promptArea: "Prompt",
    viewport: "Viewport",
  };
  const inspector = rows
    .map((r) => {
      const cells = Object.entries(regions)
        .map(([key, title]) => {
          const s = r.score(key);
          const value =
            key === "promptArea" && !r.promptOpen
              ? "<b>—</b><small>Closed</small>"
              : `<b>${s.percent}%</b><small>${s.changed.toLocaleString("en-US")} px</small>`;
          return `<div data-region="${key}">${title}${value}</div>`;
        })
        .join("");
      const engine = r.engine === "native" ? "WebView2" : "Chromium";
      return `<div class="regions" data-engine="${r.engine}" data-score="${r.index}" hidden><small>${engine} · ${escape(r.label)}</small>${cells}</div>`;
    })
    .join("");
  const span = (subset: typeof rows, region = "editor") => {
    const rates = subset.map((s) => Number(s.score(region).percent));
    return Math.min(...rates).toFixed(2) + "–" + Math.max(...rates).toFixed(2) + "%";
  };
  const inputs = ["input", "input/lines"].map(
    (path) => json(path + "/comparison.json") as { failed: string[]; baselineMismatch: string[] }[],
  );
  const edits = inputs.flat();
  const summary = json("summary.json").engines;
  const git = json("comparison.json");
  const notes: Record<string, string> = {
    "Split edits": `${edits.filter((r) => !r.failed.length).length}/${edits.length} edit cases matched through Undo and Redo. The baseline differed in ${edits.filter((r) => r.baselineMismatch.length).length} cases. Paste used simulated input in the replica.`,
    Source: `The selection kept seven characters across four states per engine. Line 120 stayed at y 432 after Enter. Its marker was ${summary.chromium.source[0][2]} px wide in Chromium, ${summary.native.source[0][2]} in WebView2 and ${summary.native.source[0][3]} in W Code.`,
    "Git hints": `${summary.chromium.matchedHints + summary.native.matchedHints} hint and focus cases matched. Invalid input kept the prompt open. Character offsets use model positions and hints show visible columns.`,
    "Git stacked":
      "The prompt is open in the first three frames. The last shows the accepted destination.",
    "Git split":
      "Escape restored both scroll axes in the separate unwrapped split check. The accepted 45#5 frame shows the destination after Enter.",
  };
  const views: View[] = Array.from(new Set(rows.map((r) => r.group!)), (name) => {
    const group = rows.filter((r) => r.group === name);
    const middle = group.some((r) => r.promptOpen) ? "promptArea" : "code";
    const content = ["chromium", "native"]
      .map((engine) => {
        const buttons = group
          .filter((r) => r.engine === engine)
          .map((r) => {
            const extra = middle === "promptArea" && !r.promptOpen ? "—" : r.score(middle).percent + "%";
            return `<button data-slide="${r.index}"><span>${escape(r.title)}</span><strong>${r.score("editor").percent}%</strong><span>${extra}</span><b>${r.score("viewport").percent}%</b></button>`;
          })
          .join("");
        return `<div data-engine="${engine}"><h4>${engine === "native" ? "WebView2" : "Chromium"}</h4><div class="comparison readings"><div><span>Scene</span><span>Editor</span><span>${regions[middle]}</span><span>Viewport</span></div>${buttons}</div></div>`;
      })
      .join("");
    return { name, content, note: `Editor differences · ${span(group)}. ${notes[name]}` };
  });
  const prompts = rows.filter((r) => r.promptOpen);
  const gitRows = rows.filter((r) => r.group?.startsWith("Git"));
  views.push({
    name: "Checks",
    content: `<div><h4>Split editor</h4><p>${inputs[0].length} input and indentation cases · ${inputs[1].length} line commands</p><p>Both directions, text, endpoints, Undo and Redo</p></div>
    <div><h4>Git navigation</h4><p>${git.results.length} matching positions · ${git.colors.length} matching color samples · 24 stable Enter transitions</p><p>${gitRows.length} Git pairs · ${span(gitRows)} editor differences</p><p>${prompts.length} open prompts across Git and source · ${span(prompts, "promptArea")} differing pixels</p></div>`,
    note: "Earlier build 5c174c2 only · 236/260 working-file caret Y coordinates matched. The gutter checks on fcce947 also predate this batch.",
  });
  return `<section><h3>Differences from live W Code</h3>${inspector}
    <p>${rows.length} pairs · 1549 × 824 common viewport · RGB channel difference over 12. Prompt scores cover open prompts only.</p>
    ${viewTabs(views)}<details><summary>Measured regions</summary><p>Top-left origin in pixels · Editor 660 × 709 at (331, 86) · Code 585 × 510 at (396, 180) · Footer 1549 × 29 at (0, 795) · Prompt 602 × 130 at (474, 44). The viewport starts at (0, 0). Wider images are cropped on the right.</p></details></section>`;
}
function orbitComparison(row: Row, root: string) {
  const scenes = selectedScenes(row).filter((scene) => scene.referenceIndex >= 0);
  if (scenes.some((s) => s.region === "scored"))
    return scoredViews(
      root,
      scenes.filter((s) => s.region === "scored"),
    );
  const hoverRows: string[] = [];
  const measures = scenes.flatMap((scene) => {
    if (!scene.log || (mapped.length && !mapped.some((pair) => pair.log === scene.log))) return [];
    const log = logText(root, scene.log + ".log");
    if (!log) return [];
    // Earlier turns differ in these captures. Only the two button crops are comparable.
    if (scene.region === "hover") {
      hoverRows.push(
        `<button data-slide="${scene.index}"><span>${escape(scene.title)}</span><strong>${measurement(log, "approve").count} px</strong><b>${measurement(log, "decline").count} px</b></button>`,
      );
      return [];
    }
    return [{ ...scene, data: log, viewport: measurement(log, "viewport") }];
  });
  if (mapped.length && measures.length + hoverRows.length + replays.length !== mapped.length)
    throw Error("Some measured scenes are missing from the catalog");
  if (!measures.length) return "";
  const workbench = measures.filter((scene) => !scene.region);
  const max = Math.max(1, ...workbench.map(({ viewport }) => Math.ceil(parseFloat(viewport.percent))));
  const buttons = workbench
    .map(
      ({ index, title, viewport }) =>
        `<button data-slide="${index}" title="${viewport.count.toLocaleString("en-US")} differing pixels"><span>${escape(title)}</span><span class="track"><i style="width:${(100 * parseFloat(viewport.percent)) / max}%"></i></span><b>${viewport.percent}</b></button>`,
    )
    .join("");
  function table(
    region: "activity" | "editor" | "transcript" | "group" | "single",
    heading: string,
    metric: string,
    secondary: string,
    widgets = false,
    include: (file: string) => boolean = () => true,
  ) {
    const rows = measures
      .filter(
        (scene) => scene.region === region && Boolean(scene.widget) === widgets && include(scene.file),
      )
      .map((scene) => {
        const area = measurement(scene.data, region === "single" ? "group" : region);
        const primary =
          region === "activity" || region === "group" || region === "single"
            ? area.count.toString() + " px"
            : area.percent;
        const extra =
          region === "single"
            ? area.percent
            : region === "group"
              ? measurement(scene.data, "transcript").count + " px"
              : measurement(scene.data, region !== "editor" ? "conversation" : (scene.widget ?? "panel"))
                  .percent;
        return `<button data-slide="${scene.index}"><span>${escape(scene.title)}</span><strong>${primary}</strong><span>${extra}</span><b>${scene.viewport.percent}</b></button>`;
      })
      .join("");
    return rows
      ? `<div class="comparison readings"><h4>${heading}</h4>
      <div><span>Scene</span><span>${metric}</span><span>${secondary}</span><span>Viewport</span></div>${rows}</div>`
      : "";
  }
  const replayTitles: Record<string, string> = {
    "command-replay": "Failed command",
    "partial-replay": "Older turns",
    "partial-expanded-replay": "Expanded",
    "late-two-turn-replay": "Open vs closed",
    "late-reopened": "Both open",
    "single-failed-output-replay": "Failed output",
    "chat-demo-success-detail": "Input only",
    "chat-demo-success-output": "Output open",
  };
  const replayLinks = (
    mapped.length
      ? replays
      : Object.keys(replayTitles).map((log) => ({
          log,
          index: row.screenshots.findIndex((url) => url.endsWith("/chat-demo/" + log + ".png")),
        }))
  )
    .map(({ log, index }) => {
      const data = logText(root, log + ".log");
      if (index < 0 || !data) return "";
      const chat = log.startsWith("chat-demo-success-") ? measurement(data, "chat") : undefined;
      return (
        `<button class="jump" data-slide="${index}">${escape(replayTitles[log] || log)}</button> · ${measurement(data, "viewport").count} px` +
        (chat ? ` viewport · <b>${chat.count} px (${chat.percent}) chat</b>` : "")
      );
    })
    .filter(Boolean);
  const threshold = [...row.evidence, ...row.completed, ...row.gaps]
    .join(" ")
    .match(/(?:(?:RGB |at )tolerance\s+|RGB difference over\s+|>\s*)(\d+)/i)?.[1];
  function links(files: string[], grouped = false) {
    return files
      .map((file) => {
        const index = row.screenshots.findIndex((url) => url.endsWith("/" + file));
        if (index < 0) return "";
        let label = row.captions[index].replace(batch + " · ", "");
        if (grouped) label = label.replace(/^(Native WebView2|Chromium) · (Selection · |Git · )?/, "");
        return `<button data-slide="${index}">${escape(label)}</button>`;
      })
      .join("");
  }
  const responsive = logText(root, "responsive.jsonl")
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { shot: string; width: number; split: boolean });
  const visual = scenes
    .filter((scene) => scene.reference.startsWith("responsive/"))
    .map((scene) => {
      const check = responsive.find((test) => scene.file.endsWith("/" + test.shot + ".png"));
      if (!check) throw Error("No layout record for " + scene.file);
      return `<button data-slide="${scene.index}"><span>${escape(scene.title)}</span><b>${check.split ? "Split" : "Stacked"}</b></button>`;
    })
    .join("");
  const group = table("group", "Grouped tools · 482 × 250 at (1010, 448)", "Group", "Text");
  const activity = table("activity", "Tool activity · 482 × 211 at (1010, 408)", "Activity", "Panel");
  const find = table("editor", "Find and Replace · line one position", "Editor", "Widget", true);
  const scores = gitScores(root);
  const git = scores
    ? [
        ["native-hunks/", "WebView2"],
        ["changes-hunks/", "Chromium"],
      ]
        .map(([folder, engine]) =>
          table("editor", engine + " · 663 × 710 editor", "Editor", "Panel", false, (file) =>
            file.startsWith(folder),
          ),
        )
        .join("")
    : table("editor", "Git diff · 663 × 710 editor", "Editor", "Panel");
  const chat = workbench
    .filter((scene) => ["split", "wide"].includes(scene.log))
    .map((scene) => scene.title + " " + measurement(scene.data, "chat").percent)
    .join(" · ");
  const restore = links(examples);
  const recovered = links(recovery);
  const replies = links(dialogue);
  const pending = measures.find((s) => s.log === "single-pending" && s.data.includes("approvalCard"));
  const approval = pending
    ? `<div class="comparison readings"><h4>One-shot approval · full comparison</h4>
    <div><span>Scene</span><span>Card</span><span>Chat</span><span>Viewport</span></div>
    <button data-slide="${pending.index}"><span>${escape(pending.title)}</span><strong>${measurement(pending.data, "approvalCard").count} px</strong><span>${measurement(pending.data, "conversation").percent}</span><b>${pending.viewport.percent}</b></button>
    <p>Card and composer · ${measurement(pending.data, "approvalAndComposer").count} differing pixels. Chat covers the full conversation.</p></div>`
    : "";
  const controls = hoverRows.length
    ? `<div class="comparison readings hovers"><h4>Hover · controls only</h4>
    <div><span>Scene</span><span>Approve</span><span>Decline</span></div>${hoverRows.join("")}</div><p>Earlier messages differ. Only the two buttons are scored on hover.</p>`
    : "";
  const ordered = table("single", "Ordered activity · 482 × 300", "Pixels", "Activity", false, (file) =>
    /\/(lone|late)-/.test(file),
  );
  const singles = table(
    "single",
    "Read and Edit · 482 × 300 activity",
    "Pixels",
    "Activity",
    false,
    (file) => /single-(read|edit)/.test(file),
  );
  const failure = table(
    "single",
    pending ? "Failed tools" : "Pending and failed tools",
    "Pixels",
    "Activity",
    false,
    (file) => /single-failed/.test(file) || (!pending && file.endsWith("/single-pending.png")),
  );
  const late = replays.find((pair) => pair.log === "late-two-turn-replay");
  const reopened = replays.find((pair) => pair.log === "late-reopened");
  const lateNote = late
    ? `<p>Replica conversation · Lint output closes on restart. Open vs closed differs by ${measurement(logText(root, late.log + ".log"), "conversation").percent}.${reopened ? " With both disclosures open the difference is " + measurement(logText(root, reopened.log + ".log"), "conversation").percent + "." : ""}</p>`
    : "";
  const questions = measures.filter((s) => s.region === "question");
  const questionTables = ["Chromium", "WebView2"]
    .map((engine) => {
      const buttons = questions
        .filter((s) => s.file.startsWith("native-") === (engine === "WebView2"))
        .map((s) => {
          const card = measurement(s.data, "questionCard");
          return `<button data-slide="${s.index}" data-ref="${s.referenceIndex}"><span>${escape(s.title)}</span><strong>${card.count} px</strong><span>${card.percent}</span><b>${s.viewport.percent}</b></button>`;
        })
        .join("");
      return buttons
        ? `<div class="comparison readings"><h4>${engine} · 482 × 206 question card</h4><div><span>Scene</span><span>Pixels</span><span>Card</span><span>Viewport</span></div>${buttons}</div>`
        : "";
    })
    .join("");
  const between = table("single", "Intervening message · 482 × 300", "Pixels", "Group", false, (file) =>
    file.includes("/between-"),
  );
  const positions = logText(root, "verify-positions.log").trim();
  const totals = positions.match(/Passed (\d+) position and layout checks, (\d+) marker checks/);
  let matched = 0,
    checked = 0;
  if (totals) {
    for (const mode of ["stacked", "split"]) {
      const sample = comparisons.find(
        (s) => s.region === "position" && s.file.startsWith("native-" + mode + "/"),
      )!;
      const fixture = join(port, "shots", referencePath(sample), "..");
      type Marker = { id: string; y: number };
      type Scene = { name: string; markers: Marker[] };
      const expected: Scene[] = JSON.parse(logText(fixture, "measurements.json"));
      for (const engine of ["native", "chromium"]) {
        const actual: Scene[] = JSON.parse(logText(root, engine + "-" + mode + "/measurements.json"));
        for (const row of expected) {
          const scene = actual.find((s) => s.name === (row.name === "click-last" ? "click" : row.name));
          // In a stacked replacement the deleted copy appears above the modified one.
          for (const id of new Set(row.markers.map((m) => m.id))) {
            const modifiedY = Math.max(...row.markers.filter((m) => m.id === id).map((m) => m.y));
            if (scene?.markers.find((m) => m.id === id)?.y === modifiedY) matched++;
            checked++;
          }
        }
      }
    }
    if (checked !== Number(totals[2])) throw Error("Incomplete Git marker measurements");
  }
  const positionTables = ["stacked", "split"]
    .map((mode) => {
      const rows = scenes
        .filter((s) => s.region === "position" && s.file.startsWith("native-" + mode + "/"))
        .map((scene) => {
          const step = scene.file.split("/")[1].slice(0, -4);
          const record = positions
            .split(/\r?\n/)
            .find((line) => line.startsWith("native " + mode + " " + step + " "));
          const second = scenes.find((s) => s.file === scene.file.replace("native-", "chromium-"));
          if (!second || (!record && step !== "close"))
            throw Error("Incomplete position pair " + scene.file);
          const pos =
            record?.split(" ")[3] ??
            logText(root, "native-" + mode + ".log").match(/position close (\d+:\d+)/)?.[1];
          return `<tr><td>${escape(scene.title)}</td><td>${escape(pos ?? "")}</td>${[second, scene].map((s) => `<td><button class="jump" data-slide="${s.index}">${s === scene ? "WebView2" : "Chromium"}</button></td>`).join("")}</tr>`;
        })
        .join("");
      return rows
        ? `<table class="scores positions"><thead><tr><th>${mode === "split" ? "Split" : "Stacked"}</th><th>Footer</th><th colspan="2">Inspect captures</th></tr></thead><tbody>${rows}</tbody></table>`
        : "";
    })
    .join("");
  const sizing = row.completed
    .join(" ")
    .match(/W Code at \d+px[^.]*\. The recorded WebView2 split replay[^.]*\./)?.[0];
  const rerun = logText(root, "webview-input.log").includes(
    "WebView2 verified simulated Claude control input",
  );
  const selections = links(selectionExamples);
  function detailRows(region: "badge" | "command") {
    const badge = region === "badge";
    const rows = measures
      .filter((s) => s.region === region)
      .map((s) => {
        const area = measurement(s.data, badge ? "badge" : "row");
        const extra = badge ? measurement(s.data, "badgeText").count + " px" : area.percent;
        const last = badge ? measurement(s.data, "row").percent : s.viewport.percent;
        return `<button data-slide="${s.index}" data-ref="${s.referenceIndex}"><span>${escape(s.title)}</span><strong>${area.count} px</strong><span>${extra}</span><b>${last}</b></button>`;
      })
      .join("");
    return rows
      ? `<div class="comparison readings"><h4>${badge ? "Input badge · 47 × 18" : "Command detail · 482 × 73"}</h4><div><span>Scene</span><span>${badge ? "Badge" : "Pixels"}</span><span>${badge ? "Text" : "Row"}</span><span>${badge ? "Row" : "Viewport"}</span></div>${rows}</div>`
      : "";
  }
  const badges = detailRows("badge");
  const outputReplay = replays.find((p) => p.log === "single-failed-output-replay");
  const excluded: Pair[] = JSON.parse(logText(root, "excluded.json") || "[]");
  const status = measures.filter((s) => s.region === "status");
  const footerViews = status.length ? reloadViews(root, row, links, status) : [];
  const views = [
    ...footerViews,
    {
      name: "Questions",
      content: questionTables
        ? questionTables +
          between +
          (badges
            ? ""
            : `<div class="examples"><h4>Reload and submission · simulated</h4>${links(questionExamples)}</div>`)
        : "",
      note: badges
        ? "Each card is compared with the same interaction in W Code. The Input badge uses a separate reference for the same WebView2 capture."
        : "The replica uses keyboard focus after reload. The W Code reference uses pointer selection, so this comparison includes a focus-state difference." +
          (rerun
            ? " The initial WebView2 comparison is in native-question.log. The rerun in webview-input.log matched all three original card crops and confirmed a single submission in a read-only simulated Claude session."
            : ""),
    },
    ...navigationViews(root, row, (files) => links(files, true)),
    {
      name: "Badge & commands",
      content: badges + detailRows("command"),
      note: outputReplay
        ? `The badge text matched. The WebView2 icon differed by ${measurement(logText(root, "native-question-question-badge.log"), "icon").count} pixels. Whole rows include different metadata. Failed output replay differed by ${measurement(logText(root, outputReplay.log + ".log"), "row").count} pixels in the row. Excluded ${excluded.length} successful-command replay comparisons because another turn shifted the row.`
        : "",
    },
    {
      name: "Git positions",
      content: positionTables,
      note: totals
        ? `Coordinates only · ${totals[1]} footer positions and layout modes matched. ${matched} of ${checked} modified-side vertical markers matched. ${matched === checked ? "" : "In stacked view after staging, W Code still shows two rows for item120. The replica shows one, 18px above the modified row. "}The source return at 7:10 was checked separately. ${sizing ?? ""}`
        : "",
    },
    {
      name: "Selections",
      content: selections
        ? ["native", "chromium"]
            .map(
              (engine) =>
                `<div class="examples"><h4>${engine === "native" ? "WebView2" : "Chromium"}</h4>${links(selectionExamples.filter((s) => s.startsWith(engine + "-")))}</div>`,
            )
            .join("")
        : "",
      note: "Before this fix, external reload collapsed [158, 165] to [165, 165]. All four forward runs preserved both ends. Two 21-step backward runs restored 7:3 after remount and Undo, clamped the range after truncation and preserved local Undo through a save conflict.",
    },
    {
      name: "Approval & order",
      content: approval || controls || ordered ? `<div>${approval}${controls}</div>${ordered}` : "",
      note: "",
    },
    {
      name: "Single tools",
      content: singles ? singles + `<div>${failure}${reopened ? "" : lateNote}</div>` : "",
      note: "The replica retains failed command output. The Activity column measures the local tool region, while Viewport covers the full capture.",
    },
    {
      name: "Tools",
      content: group + activity,
      note: group
        ? "The Text column counts differing pixels across the 482 × 680 transcript. The Group column covers only the tool rows."
        : "",
    },
    {
      name: recovered ? (replies ? "Recovery & replies" : "Recovery") : "Find & restore",
      content:
        find +
        (recovered
          ? `<div class="examples"><h4>Interrupted after two writes · WebView2</h4>${recovered}</div>`
          : "") +
        (replies
          ? `<div class="examples"><h4>Simulated Codex reply · WebView2</h4>${replies}</div>`
          : "") +
        (restore
          ? `<div class="examples"><h4>${recovered ? "Resume from history · WebView2" : "Find and interrupted restore · replica"}</h4>${restore}</div>`
          : ""),
      note:
        recovered &&
        logText(root, "native-crash.log").includes("four-byte partial staging file was reclaimed")
          ? "Recovery reclaimed the four-byte temporary file after interruption during the third write, retained the first two replacements and completed the last two. Undo restored all four files after reload."
          : recovered && logText(root, "native-crash.log").includes("All four files undone after reload")
            ? "Recovery wrote the two remaining files and added the first two to Undo without rewriting them. Undo reverted all four after reload."
            : logText(root, "native-pending.log").includes("Confirmed 1 disk write, 2 additions")
              ? "A stale sibling updates only the changed Find flag. Reload keeps workspace flags and clears the query. Restore lists one disk write and two additions to Undo. Forget excludes the independent revert."
              : logText(root, "native-pending.log").includes("Explicit Forget")
                ? "Forget excluded the independent revert. Resume and Undo after reload affected only README.md."
                : "",
    },
    {
      name: "Git diffs",
      content: git,
      note: scores
        ? "Delete reopened is the wrapped deletion in split view. Split lines and Split reopened show whole-line changes. Those editor widths are 661 px in W Code and 660 px in the replica."
        : "",
    },
    {
      name: "Git scores",
      content: scores,
      note: "48 editor comparisons across 24 fixtures. Some overlap with Git diffs. The responsive scores use matched viewports and editor widths.",
    },
    {
      name: "Git resize",
      content:
        (visual
          ? `<div class="examples visual"><h4>Matched editor widths · visual only</h4>${visual}</div>`
          : "") +
        (scores
          ? `<div class="examples"><h4>Drag and reopen · WebView2</h4>${links(dragExamples)}</div>`
          : ""),
      note: visual
        ? `All ${responsive.length} layouts matched in both engines. The six visual pairs use W Code viewports one pixel narrower.${scores ? " Dragging from 900 through 901 to 1200 keeps stacked mode. Reopening at 1210 restores split mode. Five sign counts matched in each engine." : ""}`
        : "",
    },
    {
      name: "Workbench & chat",
      content:
        table("transcript", "Older turns · 482 × 680 transcript", "Region", "Panel") +
        (buttons
          ? `<div class="comparison"><h4>Workbench · 1550 × 824 viewport</h4>${buttons}${chat ? `<p>Chat region · ${escape(chat)}</p>` : ""}</div>`
          : ""),
      note: mapped.some((pair) => pair.other.endsWith("/expanded-no-scroll.png"))
        ? "Natural expansion compares both transcripts at scrollTop 2. At top compares both at 0."
        : "",
    },
  ].filter((view) => view.content);
  return `<section><h3>Comparisons with live W Code</h3>
    <p>Choose a scene to inspect the captures.${threshold ? " A pixel counts when any RGB channel differs by more than " + threshold + "." : ""}</p>
    ${viewTabs(views)}
    ${replayLinks.length ? `<p>Replica replays · ${replays.some((p) => p.log.startsWith("chat-demo-success-")) ? "same transcript" : "viewport differences"} &nbsp; ${replayLinks.join(" &nbsp; · &nbsp; ")}</p>` : ""}
    ${replays.some((p) => p.log === "chat-demo-success-output") ? `<div class="examples">${links(["chat-demo/success-output-focus.png"], true)}<p>After the journal restarted, the keyboard reopened the recorded output before the next turn.</p></div>` : ""}
    ${reopened ? lateNote : ""}
    ${[...row.evidence, ...row.gaps].some((line) => /no (live )?model (or cloud )?(requests|calls)/i.test(line)) ? "<p>Provider activity was simulated. No live model calls.</p>" : ""}</section>`;
}
function checks(root: string) {
  const log = logText(root, "verify.log");
  const count = log.match(/(\d+) pass\b/)?.[1];
  const assertions = log.match(/(\d+) expect\(\) calls/)?.[1];
  const tests =
    count && /\b0 fail\b/.test(log)
      ? count +
        " tests passed" +
        (assertions ? " · " + Number(assertions).toLocaleString("en-US") + " assertions" : "")
      : "";
  const native = logText(root, "native-hunks.log");
  const clean = [
    "Startup errors before interaction []",
    "Page errors on reload []",
    "Page errors []",
  ].every((text) => native.includes(text));
  const nativeNote = clean
    ? "WebView2 recorded no page errors during the native hunk checks."
    : native && /Native exception|Startup errors before interaction \[[^\]]+/.test(native)
      ? "The WebView2 log reports an exception."
      : "";
  const scenarioCount = existsSync(root)
    ? readdirSync(root, { withFileTypes: true }).filter(
        (entry) =>
          entry.isDirectory() &&
          (existsSync(join(root, entry.name, "run.log")) ||
            existsSync(
              join(
                root,
                entry.name === "native-question" && existsSync(join(root, "webview-input.log"))
                  ? "webview-input.log"
                  : entry.name + ".log",
              ),
            )),
      ).length
    : 0;
  return { tests, nativeNote, scenarioCount };
}
function judgeCards(blocked: boolean) {
  return review
    .filter((r) => r.key !== "theme")
    .map((r) => {
      const current = r.commit.startsWith(revision!);
      const history = [...r.reviewHistory, r.prior];
      if (!current && r.reported) history.unshift(`${r.commit} · ${r.status} · ${r.gaps.length} gaps`);
      return `<div><b>${title(r)}</b> · <span class="${current ? r.tone : blocked ? "blocked" : "review"}">${current ? escape(r.status) + " · " + r.gaps.length + " gaps" : blocked ? "Blocked · No verdict" : "Pending"}</span>${history
        .filter(Boolean)
        .map((label) => `<br><small>${escape(label)}</small>`)
        .join("")}</div>`;
    })
    .join("");
}
// WebView2 followed the display colour profile until the capture scripts forced sRGB at 18:40 UTC.
const srgbSince = Date.UTC(2026, 11, 21, 18, 40);
const profileNote =
  "<p>WebView2 colour · Captured without --force-color-profile=srgb, so fills may follow this machine’s display profile (#253653 read as #2d3156). Scores are unchanged.</p>";
function combinedReview(row: Row) {
  const blocked =
    /monthly spend(ing)? limit/i.test(row.summary) &&
    /no verdict|before producing a verdict/i.test([row.summary, ...row.gaps].join(" "));
  const judges = judgeCards(blocked);
  const profile = selectedScenes(row).some(
    (scene) =>
      scene.engine === "native" &&
      scene.region === "scored" &&
      statSync(fileURLToPath(row.screenshots[scene.index])).mtimeMs < srgbSince,
  );
  const root = join(port, "shots", "manager", row.commit);
  const { tests, nativeNote, scenarioCount } = checks(root);
  const counts = ["Native WebView2", "Chromium", "Live W Code"]
    .map((name) => {
      const count = (manager ?? row).captions.filter((c) =>
        c.startsWith(name === "Live W Code" ? name : batch + " · " + name),
      ).length;
      return count ? count + " " + name : "";
    })
    .filter(Boolean)
    .join(" · ");
  // The judge rows above come from the newest verdicts, including archive-first delivery.
  const summary = row.summary
    .split(/(?<=[.!?])\s+/)
    .filter(
      (sentence) =>
        !/\b(Opus|Fable|judges|verdicts?|reviews|both rated|separate .*follow-up)\b/i.test(sentence),
    )
    .join(" ");
  const shortcut = logText(root, "screenshots.log").match(
    /WebView2 Ctrl\+P opened the palette after (\w+) reloads without a click/,
  );
  const missed = row.gaps.find((gap) => gap.includes("Ctrl+P") && gap.includes("before paint"));
  const timing = shortcut
    ? `${missed ? `<p>Earlier trace · ${escape(missed.split(". ")[0])}.</p>` : ""}<p>This build · Once the page rendered, Ctrl+P opened the palette without a click on each of ${escape(shortcut[1])} reloads.</p>`
    : "";
  const search = logText(root, "native-search.log");
  const replay = logText(root, "native-search-replay.log");
  const searchNote =
    search.includes("JSON Parse error") &&
    replay.includes("Fixture init replay 200") &&
    replay.includes("Search integration passed") &&
    row.evidence.some((line) => line.includes("local origin"))
      ? "<p>Native Search · The first fixture replay failed without the local origin. The rerun supplied it and passed the full flow, including Undo and recovery after reload.</p>"
      : search.includes("Fixture init replay 200") && search.includes("Search integration passed")
        ? "<p>Native Search passed init replay, Undo, conflict handling and recovery after reload.</p>"
        : "";
  const wrap =
    logText(root, "native-hunks.log").includes("Punctuation offsets 66/64/64/5+73") &&
    row.evidence.some((line) => line.includes("516ba40") && line.includes("column 72"));
  const partial = logText(root, "native-partial.log").includes(
    "stale Undo blocked and owned-only Undo after reload",
  );
  const gitPaired = selectedScenes(row).some(
    (scene) => scene.reference === "git/open-diff.png" && scene.referenceIndex >= 0,
  );
  const nativeGit = (file: string) =>
    measurement(logText(root, "native-hunks-" + file + ".log"), "editor").percent;
  const reopenNote = existsSync(join(root, "scores-final.json"))
    ? `<p>WebView2 editor differences · Whole-line split ${nativeGit("whole-lines-split")}, reopened ${nativeGit("whole-lines-split-reopen")}, wrapped deletion reopened ${nativeGit("wrap-delete-split-reopen")}.</p>`
    : "";
  const groupFind = logText(root, "native-group-find.log");
  const findTiming =
    groupFind.includes("Keys delivered after paint") &&
    groupFind.includes("Split searches independent") &&
    row.evidence.some((line) => line.includes("61265f4") && line.includes("Ctrl+F"));
  const gaps = row.gaps.filter((gap) => !/\b(judges|verdicts|reviews of)\b/i.test(gap));
  const followup = manager?.gaps.find(
    (gap) => gap.includes("scroll reset in compact Git previews") && !row.gaps.includes(gap),
  );
  return `<section><header><h3>${title(row)} · ${escape(row.commit.slice(0, 7))}</h3><span class="done">${tests}</span></header>
    <p>${escape(summary)}</p>
    ${row.completed.some((line) => line.includes("4ce61ed")) ? "<p>Application and isolated Windows build · 3b7bb35. Test-only follow-up 4ce61ed corrected the expected position after three inserted lines.</p>" : ""}
    ${reopenNote}
    ${profile ? profileNote : ""}
    ${findTiming ? `<p>Ctrl+F missed immediately after reload on 61265f4. After paint it passed on 61265f4 and the fresh ${escape(row.commit)} WebView2 build using CDP input.</p>` : ""}
    ${wrap ? "<p>At the same width, moving the WebView2 scrollbar into the right margin shifted the break from column 72 on 516ba40 to the expected 73.</p>" : ""}
    ${searchNote}
    ${
      nativeNote || timing || partial
        ? `<details><summary>Native checks and shortcut timing</summary>
      ${nativeNote ? `<p>${escape(nativeNote)}</p>` : ""}
      ${partial ? "<p>Partial restore preserved later edits, blocked stale Undo and undid only owned changes after reload.</p>" : ""}
      ${timing}</details>`
        : ""
    }
    ${blocked ? "<p>Claude’s monthly spending limit stopped both review attempts before either judge issued a verdict.</p>" : ""}
    <div class="grid judges">${judges}</div></section>
    ${gallery(row)}
    <small>${threadCopy ? "Full selection · " : ""}${counts}${scenarioCount ? " · " + scenarioCount + " scenario logs" : ""}</small>
    ${orbitComparison(row, root)}
    ${followup ? `<details><summary>Separate follow-up · compact Git previews</summary><p>${escape(followup)}</p></details>` : ""}
    ${
      gaps.length
        ? `<section>${gitPaired ? "<p>Git diff · Both engines show a bottom toolbar where W Code opens an editor tab.</p>" : ""}
          <details><summary>Open integration gaps (${gaps.length})</summary>${gaps
            .map((gap) => `<p>${escape(gap)}</p>`)
            .join("")}</details></section>`
        : ""
    }`;
}
const shotsRoot = join(port, "shots");
const shotPath = (url: string) =>
  fileURLToPath(url).replaceAll("\\", "/").split("/.port/shots/")[1] ?? "";
const owned =
  !!manager &&
  !integrated &&
  /^[a-f0-9]{7,40}$/.test(manager.commit) &&
  manager.screenshots.length > 0 &&
  manager.screenshots.every((url) => ownerLabel(shotPath(url)));
// Owner samples from editor/selection-paint/README.md for states without a paired W Code capture.
const ownerSamples: Record<string, string> = {
  "editor/selection-paint/chromium/focused-selection.png":
    "Owner sample · W Code #273950 · Chromium #273950",
  "editor/selection-paint/native/focused-selection.png":
    "Owner sample · W Code #273950 · WebView2 #273950",
  "editor/selection-paint/chromium/prompt-7-5.png": "Owner sample · W Code #373d47 · Chromium #373d48",
  "editor/selection-paint/native/prompt-7-5.png": "Owner sample · W Code #373d47 · WebView2 #383d48",
};
function ownerReview(row: Row) {
  const root = join(port, "shots", "manager", row.commit);
  const { tests } = checks(root);
  const index = (file: string) => row.screenshots.indexOf(pathToFileURL(join(shotsRoot, file)).href);
  const behaviour: { layout: string; engine: string; name: string; matched: boolean }[] = JSON.parse(
    logText(join(shotsRoot, "changes/whitespace-a70c7e7"), "comparison.json"),
  );
  const pairs: number[][] = [];
  const unflagged = new Set<string>();
  const blocks = ownerComparisons.map((scene) => {
    const target = index(scene.reference);
    const engines = scene.replicas.map((file) => ({ file, i: index(file) }));
    if (target < 0 || engines.some((e) => e.i < 0)) throw Error("Missing capture for " + scene.title);
    const files = [scene.reference, ...scene.replicas].map((file) => join(shotsRoot, file));
    const sizes = files.map((file) => pngSize(file).join(" × "));
    const region = scene.region;
    const reference =
      region && files.length === 3 && new Set(sizes).size === 1 ? readPng(files[0]) : undefined;
    const rows = engines.map(({ file, i }) => {
      pairs.push([i, target]);
      const engine = ownerLabel(file)!.includes("Native WebView2") ? "WebView2" : "Chromium";
      const folder = file.split("/").slice(0, 2).join("/");
      if (
        engine === "WebView2" &&
        !logText(join(shotsRoot, folder), "replica.ts").includes("--force-color-profile=srgb")
      ) {
        if (!hasColorProfile(join(shotsRoot, file)))
          throw Error("Expected a display profile in " + file);
        unflagged.add(folder);
      }
      if (!reference || !region) {
        const [, layout, name] = file.match(/-(stacked|split)\/([\w-]+)\.png$/) ?? [];
        const result = behaviour.find(
          (r) =>
            r.layout === layout &&
            r.name === name &&
            r.engine === (engine === "WebView2" ? "native" : "chromium"),
        );
        const reason =
          scene.note ??
          (sizes[0] !== sizes[1]
            ? `Visual only · W Code ${sizes[0]}, replica ${sizes[1]}`
            : "Visual only");
        return {
          button: `<button data-slide="${i}" data-ref="${target}"><span class="engine">${engine}</span><span>${escape(reason)}${result ? " · compare.ts " + (result.matched ? "matched" : "differs") : ""}</span></button>`,
          panel: "",
        };
      }
      const image = readPng(join(shotsRoot, file));
      const scores = [
        { name: "Frame", box: [0, 0, image.width, image.height] },
        { name: region.name, box: region.box },
      ].map((r) => ({ ...r, ...differing(image, reference, r.box) }));
      return {
        button: `<button data-slide="${i}" data-ref="${target}"><span>${engine}</span><span class="track"><i style="width:${scores[1].percent}%"></i></span><b>${scores[1].percent}%</b></button>`,
        panel: `<div class="regions pair" hidden data-score="${i}" data-engine="${engine}"><small>${escape(scene.title)} · ${engine} against W Code</small>${scores
          .map(
            (s) =>
              `<div data-region="${s.name}"><b>${s.percent}%</b><small>${s.name} · ${s.changed.toLocaleString("en-US")} px</small><small>${s.box.join(", ")}</small></div>`,
          )
          .join("")}</div>`,
      };
    });
    return `<div class="${reference ? "comparison" : "examples"}"><h4>${escape(scene.title)}</h4>${rows.map((r) => r.button).join("")}${rows.map((r) => r.panel).join("")}</div>`;
  });
  const paired = new Set(pairs.flat());
  const alone = row.screenshots
    .map((url, i) => ({ url, i }))
    .filter(({ i }) => !paired.has(i))
    .map(({ url, i }) => {
      const note = ownerSamples[shotPath(url)];
      return `<button data-slide="${i}"><span>${escape(row.captions[i])}</span>${note ? `<span>${escape(note)}</span>` : ""}</button>`;
    });
  const inventory = row.screenshots.map((url, i) => {
    const path = fileURLToPath(url);
    const sha = createHash("sha256").update(readFileSync(path)).digest("hex");
    const utc = new Date(statSync(path).mtimeMs).toISOString();
    return `<p data-file="${escape(shotPath(url))}" data-sha256="${sha}" data-utc="${utc}"><b>${i + 1}</b> · ${escape(shotPath(url))} · ${pngSize(path).join(" × ")} · ${utc}<br><small>${sha}</small></p>`;
  });
  const summary = row.summary
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !/\b(Opus|Fable|judges|verdicts?|reviews)\b/i.test(sentence))
    .join(" ");
  const gaps = row.gaps.filter((gap) => !/\b(judges|verdicts|reviews of)\b/i.test(gap));
  const later = manager!.gaps.filter((gap) => !row.gaps.includes(gap));
  const seconds = (s: number) => (s < 60 ? s + " s" : Math.floor(s / 60) + " min " + (s % 60) + " s");
  const timing = ownerFolders
    .filter((owner) => owner.commit)
    .map((owner) => {
      const committed = Date.parse(
        Bun.spawnSync(["git", "log", "-1", "--format=%cI", owner.commit]).stdout.toString().trim(),
      );
      const leads = row.screenshots
        .filter(
          (url) =>
            shotPath(url).startsWith(owner.folder) &&
            !ownerLabel(shotPath(url))!.startsWith("Live W Code"),
        )
        .map((url) => Math.round((committed - statSync(fileURLToPath(url)).mtimeMs) / 1000));
      if (!leads.length || leads.some((s) => !(s > 0)))
        throw Error("Capture after commit " + owner.commit);
      return `${owner.owner} ${owner.commit} ${seconds(Math.min(...leads))} to ${seconds(Math.max(...leads))}`;
    });
  return `<section><header><h3>${title(row)} · ${escape(row.commit.slice(0, 7))}</h3><span class="done">${tests}</span></header>
    <p>${escape(summary)}</p>
    <p>Owner captures, not a capture run on ${escape(row.commit)}. Each replica capture comes from the owner’s working tree shortly before its commit · ${escape(timing.join(" · "))} earlier. Source files each owner commit changed are identical on ${escape(row.commit)}, except two added README lines for Chat.</p>
    <div class="grid judges">${judgeCards(false)}</div></section>
    ${gallery(row, { pairs, initial: pairs[0][0] })}
    <section><h3>Against live W Code</h3>
    <p><small>Scores count pixels where any channel differs by more than 12, on same-size triplets only. Frames include different fixtures outside the region.</small></p>
    <div class="grid measures">${blocks.join("")}</div>
    ${
      unflagged.size
        ? `<p>WebView2 colour · ${[...unflagged].map(escape).join(", ")} captured without --force-color-profile=srgb. Those PNGs embed this machine’s display ICC profile, so fills may differ from sRGB. Scores compare stored pixel values without colour conversion. The Editor and Changes WebView2 captures used the flag.</p>`
        : ""
    }
    <div class="examples"><h4>Replica-only states (${alone.length})</h4>${alone.join("")}</div></section>
    <section><details><summary>Integrated work (${row.completed.length})</summary>${row.completed.map((line) => `<p>${escape(line)}</p>`).join("")}</details>
    <details><summary>Open integration gaps (${gaps.length})</summary>${gaps.map((gap) => `<p>${escape(gap)}</p>`).join("")}</details>
    ${later.length ? `<details><summary>Added to the live report after the freeze (${later.length})</summary>${later.map((gap) => `<p>${escape(gap)}</p>`).join("")}</details>` : ""}
    <details class="inventory"><summary>Capture inventory · ${inventory.length} PNGs, SHA-256 and modified time</summary>${inventory.join("")}</details></section>`;
}
const shots = [
  capture(manager, "/reference/w-midnight/start.png"),
  capture(manager, "/reference/matched/chat.png"),
  capture(manager, "/reference/w-midnight/composer.png"),
  capture(theme, "/composer.png"),
].join("");
const time = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Europe/Berlin",
}).format(new Date());
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
body{margin:0;font:13px/1.45 var(--font-sans);overflow-wrap:anywhere}
a{color:inherit;text-decoration:none}a:hover{text-decoration:underline;color:var(--info)}
header,.line,.metrics,.bar{display:flex;align-items:center;gap:8px}
header{justify-content:space-between;margin-bottom:12px}
h3{font-size:14px;font-weight:600;margin:0}
small,span,.metrics{font-size:12px;color:var(--muted-foreground)}
.metrics{display:grid;grid-template-columns:repeat(4,1fr)}
strong{display:block;color:var(--foreground);font-size:23px;font-weight:600;letter-spacing:-.04em}
.bar{margin:9px 0 16px;gap:4px}
i{height:6px;flex:1;background:currentColor;border-radius:4px}
.done{color:var(--success)}.working{color:var(--info)}.review{color:var(--warning)}.blocked{color:var(--destructive)}i.idle{color:var(--border)}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:20px}
.judges{margin-top:10px;row-gap:8px;line-height:1.28}
.controls{display:flex;align-items:center;gap:8px;justify-content:space-between;margin:10px 0}
.controls button,.controls select{font:inherit;background:var(--secondary);border:1px solid var(--border);border-radius:var(--radius);color:var(--foreground);padding:6px 10px;cursor:pointer}
.controls select{flex:1;min-width:0}.controls button:hover{border-color:var(--ring)}
.comparison{margin-top:8px}.comparison button{display:grid;align-items:center;gap:12px;grid-template-columns:125px 1fr 48px;text-align:left;background:none;color:inherit;width:100%;height:28px;padding:0 6px;border:none;border-radius:var(--radius);cursor:pointer;font:inherit}
.comparison button:hover,.comparison button[aria-pressed=true]{background:var(--secondary)}.comparison b{text-align:right;font-variant-numeric:tabular-nums}.track{background:var(--border);border-radius:4px}.track i{display:block;color:var(--info)}
.measures{row-gap:8px}.comparison h4{margin:0 0 6px;font-weight:600}
.regions:not([hidden]){display:grid;grid-template-columns:repeat(5,minmax(0,1fr));font-size:12px;margin:8px 0;font-variant-numeric:tabular-nums}
.regions>small{grid-column:1/-1;margin-bottom:6px}
.regions b,.regions small{display:block}.regions b{font-size:16px}.regions small{font-size:11px}
@media(max-width:400px){.regions:not([hidden]){grid-template-columns:repeat(3,minmax(0,1fr));row-gap:6px}}
.ranges table{width:100%}.ranges td+td{padding-left:8px}
.readings.hovers button,.readings.hovers>div{grid-template-columns:minmax(0,2.4fr) repeat(2,minmax(0,1fr))}
.scores{border-collapse:collapse;font:12px/1.5 var(--font-sans);font-variant-numeric:tabular-nums}.scores :is(th,td){text-align:right;padding:2px;border-bottom:1px solid var(--border)}.scores :is(td,th):first-child{text-align:left}
.views{display:flex;flex-wrap:wrap;gap:4px;margin:10px 0 4px}
.views button,.examples button{cursor:pointer;color:inherit;background:transparent;border:0;border-radius:var(--radius);padding:5px 8px;font:inherit}
.views button[aria-pressed=true]{color:var(--primary-foreground);background:var(--primary)}
.views button:hover,.examples button:hover,.examples button[aria-pressed=true]{color:var(--foreground);background:var(--secondary)}
.examples h4{margin:8px 0 6px}.examples button{width:100%;display:flex;justify-content:space-between;text-align:left;padding:3px 4px;font-size:12px}
.examples button{gap:8px}.examples .engine{flex:none}.examples button span+span{text-align:right}
.regions.pair:not([hidden]){grid-template-columns:repeat(2,minmax(0,1fr))}
.readings button,.readings>div{display:grid;grid-template-columns:minmax(0,2.4fr) repeat(3,minmax(0,1fr));gap:4px;padding:0 4px;text-align:right;font-variant-numeric:tabular-nums}
.readings button{height:auto;min-height:23px}.readings span:first-child{text-align:left;color:inherit}.readings strong{font-size:13px;letter-spacing:normal}
.jump,summary{cursor:pointer;color:var(--info);padding:0;background:none;border:none;font:inherit}summary{margin-top:8px}
details p{display:block;overflow:visible}
#slides{aspect-ratio:1550/824}#slides img{height:100%;object-fit:contain}#slides [hidden],#caption{display:none}
figure{margin:10px 0 0}img{display:block;width:100%;border-radius:var(--radius)}figcaption{margin-top:5px;font-size:12px}
.line,section{border-top:1px solid var(--border);padding:5px 0}
.line{font-weight:500}
.line span{margin-left:auto;font-weight:400;text-align:right}
section{margin-top:8px}
p{margin:6px 0 0}
b{font-weight:550}
@media(max-width:660px){.grid{grid-template-columns:1fr}.metrics{grid-template-columns:repeat(2,1fr)}#caption{display:block;margin-top:6px}}
</style></head><body>
<header><h3>Feature progress</h3><small>${time} · Berlin</small></header>
<div class="metrics">
<div>Reporting<strong>${areas.filter((r) => r.reported).length} / ${areas.length}</strong></div>
<div>Ready for review<strong>${areas.filter((r) => r.status.toLowerCase() === "ready for review").length} / ${areas.length}</strong></div>
<div>Reported gaps<strong>${areas.reduce((sum, r) => sum + r.gaps.length, 0)}</strong></div>
<div>With evidence<strong>${areas.filter((r) => r.evidence.length).length} / ${areas.length}</strong></div>
</div>
<div class="bar">${areas.map((r) => `<i class="${r.tone}"></i>`).join("")}</div>
${warnings.map((w) => `<p class="blocked">${escape(w)}</p>`).join("")}
<div class="grid">${areas.map((r) => `<div class="line">${title(r)}<span class="${r.tone}">${escape(r.status)}</span></div>`).join("")}</div>
${
  integrated && selection
    ? combinedReview(selection)
    : owned
      ? ownerReview(capturedReport(manager))
      : `
${manager ? `<section><h3>${title(manager)}</h3><p>${escape(manager.summary)}</p></section>` : ""}
<section><h3>Theme &amp; judges</h3>${review.map(verdict).join("")}</section>
${shots ? `<section><h3>Visual references</h3><div class="grid">${shots}</div></section>` : ""}
${details("Recently completed", recent, "completed")}
${details("Reported gaps", recent, "gaps")}
${details("Evidence", recent, "evidence")}`
}
</body></html>`;
mkdirSync(output, { recursive: true });
if (Bun.argv.includes("--correction") && (integrated || owned)) {
  const name = threadCopy ? "thread" : "milestone";
  if (!existsSync(join(output, `${name}-${revision}.html`))) throw Error("Missing original gallery");
  writeFileSync(join(output, `corrected-${name}-${revision}.html`), page, { flag: "wx" });
} else if (threadCopy) writeFileSync(join(output, `thread-${revision}.html`), page);
else if (Bun.argv.includes("--draft")) writeFileSync(join(output, `draft-${revision}.html`), page);
else {
  if (integrated || owned)
    writeFileSync(join(output, `milestone-${revision}.html`), page, { flag: "wx" });
  writeFileSync(join(output, "snapshot.html"), page);
}
