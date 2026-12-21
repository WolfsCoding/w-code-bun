import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { comparisons } from "./scenes";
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
const { rows, warnings } = readBoard();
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
  const seen = new Set<string>();
  return pairs.map((pair) => {
    const index = row.screenshots.indexOf(pathToFileURL(join(root, pair.file)).href);
    const other = pair.kind === "replay" ? join(root, pair.other) : pair.other;
    const target = row.screenshots.indexOf(pathToFileURL(other).href);
    if (
      index < 0 ||
      target < 0 ||
      seen.has(pair.file) ||
      !["reference", "replay"].includes(pair.kind) ||
      !row.screenshots[index].includes("/manager/" + row.commit + "/") ||
      !row.screenshots[target].includes(
        pair.kind === "reference" ? "/shots/reference/" : "/manager/" + row.commit + "/",
      ) ||
      !/^[\w.-]+\.log$/.test(pair.log) ||
      !existsSync(join(root, pair.log))
    )
      throw Error("Invalid or missing comparison for " + pair.file);
    seen.add(pair.file);
    return { ...pair, index, target, log: pair.log.slice(0, -4) };
  });
}
const mapped = integrated ? readPairs(manager) : [];
const replays = mapped.filter((pair) => pair.kind === "replay");
function selectedScenes(row: Row) {
  return comparisons.flatMap((scene) => {
    const pair = mapped.find((p) => p.kind === "reference" && p.file === scene.file);
    const index =
      pair?.index ??
      row.screenshots.findIndex((url) => url.endsWith("/" + row.commit + "/" + scene.file));
    if (index < 0) return [];
    const referenceIndex =
      pair?.target ?? row.screenshots.findIndex((url) => url.endsWith("/reference/" + scene.reference));
    return [{ ...scene, index, referenceIndex, log: pair?.log ?? scene.log }];
  });
}
function gallery(row: Row) {
  const scenes = selectedScenes(row);
  const pairs = scenes
    .filter((scene) => scene.referenceIndex >= 0)
    .map((scene) => [scene.index, scene.referenceIndex]);
  const initial =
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
    <header><h3>${escape(batch)}</h3><small>${row.captions.filter((c) => c.startsWith(batch)).length} replica · ${row.captions.filter((c) => c.startsWith("Live W Code")).length} live W Code</small></header>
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
  const replays=${JSON.stringify(replays.map((pair) => [pair.index, pair.target]))};
  let current=0, replica=-1, target=-1, returning=-1;
  function show(n){
    current=(n+slides.length)%slides.length;
    slides.forEach((img,i)=>img.hidden=i!==current);
    picker.selectedIndex=current;
    document.getElementById("caption").textContent=picker.selectedOptions[0].textContent;
    const live=slides[current].alt.startsWith("Live W Code");
    if(!live) replica=current;
    const match = pairs.find(([index,ref])=>index===replica && (!live || ref===current));
    target=live ? (match || pairs.findLast(([,ref])=>ref===current))?.[0] : match?.[1];
    compare.hidden=target===undefined;
    compare.textContent=live?"Back to replica":"Show live W Code";
    const replay=replays.find(([index])=>index===current);
    if(replay || returning>=0){
      target=replay?replay[1]:returning;
      compare.hidden=false;
      compare.textContent=replay?"Show original replica":"Back to replay";
    }
    returning=-1;
    document.querySelectorAll("[data-slide]").forEach(b=>b.setAttribute("aria-pressed",String(Number(b.dataset.slide)===current)));
    document.getElementById("position").textContent=(live?"Live W Code":"${escape(revision!)}")+" · "+(current+1)+" / "+slides.length;
  }
  picker.onchange=()=>show(picker.selectedIndex);
  document.getElementById("prev").onclick=()=>show(current-1);
  document.getElementById("next").onclick=()=>show(current+1);
  compare.onclick=()=>{
    if(replays.some(([index])=>index===current)) returning=current;
    show(target);
  };
  document.addEventListener("click",event=>{
    const button=event.target.closest("[data-slide]");
    if(button) show(Number(button.dataset.slide));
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
function orbitComparison(row: Row, root: string) {
  const scenes = selectedScenes(row).filter((scene) => scene.referenceIndex >= 0);
  const measures = scenes.flatMap((scene) => {
    if (mapped.length && !mapped.some((pair) => pair.index === scene.index)) return [];
    const log = logText(root, scene.log + ".log");
    if (!log) return [];
    return [{ ...scene, data: log, viewport: measurement(log, "viewport") }];
  });
  if (mapped.length && measures.length + replays.length !== mapped.length)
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
    region: "activity" | "editor" | "transcript",
    heading: string,
    metric: string,
    secondary: string,
    widgets = false,
  ) {
    const rows = measures
      .filter((scene) => scene.region === region && Boolean(scene.widget) === widgets)
      .map((scene) => {
        const area = measurement(scene.data, region);
        const primary = region === "activity" ? area.count + " px" : area.percent;
        const column = region !== "editor" ? "conversation" : (scene.widget ?? "panel");
        const extra = column ? measurement(scene.data, column).percent : "—";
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
      return index >= 0 && data
        ? `<button class="jump" data-slide="${index}">${escape(replayTitles[log] || log)}</button> · ${measurement(data, "viewport").count} px`
        : "";
    })
    .filter(Boolean);
  const note = row.evidence.find((line) => /RGB channel/i.test(line)) || "";
  const threshold = note.match(/>\s*(\d+)\s*max RGB/i)?.[1];
  const fixture =
    logText(root, "aligned.log").includes("CLI resume with fixture session") &&
    row.evidence.some((line) => /synthetic CLI/i.test(line) && /no model requests/i.test(line))
      ? "<p>The aligned scenes used a synthetic local CLI with session resume. No live model calls.</p>"
      : "";
  return `<section><h3>Pixels differing from live W Code</h3>
    <p>Select a row to compare captures.${threshold ? " A pixel counts when any RGB channel differs by more than " + threshold + "." : ""}</p>
    <div class="grid measures">
    <div>
    ${table("transcript", "Older turns · 482 × 680 transcript", "Region", "Panel")}
    ${table("editor", "Git diff · 663 × 710 editor", "Editor", "Panel")}
    ${table("activity", "Simulated activity · 482 × 211 at (1010, 408)", "Activity", "Panel")}
    </div><div>
    ${table("editor", "Find and Replace · line one position", "Editor", "Widget", true)}
    ${buttons ? `<div class="comparison"><h4>Workbench · 1550 × 824 viewport</h4>${buttons}</div>` : ""}
    </div></div>
    ${mapped.some((pair) => pair.other.endsWith("/expanded-no-scroll.png")) ? "<p>Natural expansion compares both transcripts at scrollTop 2. At top compares both at 0. A Playwright click retry scrolled the earlier W Code reference.</p>" : ""}
    ${replayLinks.length ? `<p>Replica replays · viewport differences &nbsp; ${replayLinks.join(" &nbsp; · &nbsp; ")}</p>` : ""}
    ${fixture}</section>`;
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
    ? "WebView2 recorded no page errors in the restore, Find and Git checks."
    : native && /Native exception|Startup errors before interaction \[[^\]]+/.test(native)
      ? "The WebView2 log reports an exception."
      : "";
  const scenarioCount = existsSync(root)
    ? readdirSync(root).filter((name) => existsSync(join(root, name, "run.log"))).length
    : 0;
  return { tests, nativeNote, scenarioCount };
}
function combinedReview(row: Row) {
  const judges = review
    .filter((r) => r.key !== "theme")
    .map((r) => {
      const current = r.commit.startsWith(revision!);
      const history = [...r.reviewHistory, r.prior];
      if (!current && r.reported) history.unshift(`${r.commit} · ${r.status} · ${r.gaps.length} gaps`);
      return `<div><b>${title(r)}</b> · <span class="${current ? r.tone : "review"}">${current ? escape(r.status) + " · " + r.gaps.length + " gaps" : "Pending"}</span>${history
        .filter(Boolean)
        .map((label) => `<br><small>${escape(label)}</small>`)
        .join("")}</div>`;
    })
    .join("");
  const root = join(port, "shots", "manager", row.commit);
  const { tests, nativeNote, scenarioCount } = checks(root);
  const counts = ["Native WebView2", "Chromium", "Live W Code"]
    .map((name) => {
      const count = row.captions.filter((c) =>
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
        !/\b(Opus|Fable|judges|verdicts|reviews|both rated|separate .*follow-up)\b/i.test(sentence),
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
  const gaps = row.gaps.filter((gap) => !/\b(judges|verdicts|reviews of)\b/i.test(gap));
  return `<section><header><h3>${title(row)} · ${escape(row.commit.slice(0, 7))}</h3><span class="done">${tests}</span></header>
    <p>${escape(summary)}</p>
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
    <div class="grid judges">${judges}</div></section>
    ${gallery(row)}
    <small>${counts}${scenarioCount ? " · " + scenarioCount + " scenario logs" : ""}</small>
    ${orbitComparison(row, root)}
    ${
      gaps.length
        ? `<section>${gitPaired ? "<p>Git diff · Both engines show a bottom toolbar where W Code opens an editor tab.</p>" : ""}
          <details><summary>Open integration gaps (${gaps.length})</summary>${gaps
            .map((gap) => `<p>${escape(gap)}</p>`)
            .join("")}</details></section>`
        : ""
    }`;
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
  integrated
    ? combinedReview(manager)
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
writeFileSync(join(output, "snapshot.html"), page);
if (integrated) writeFileSync(join(output, `milestone-${revision}.html`), page);
