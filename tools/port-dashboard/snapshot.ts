import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
const integrated = manager?.captions.some((c) => c.startsWith(batch + " · "));
function gallery(row: Row) {
  const indexOf = (suffix: string) => row.screenshots.findIndex((url) => url.endsWith(suffix));
  const pairs = [
    ["/aligned.png", "/reference/matched/workbench.png"],
    ["/aligned-chat.png", "/reference/matched/chat.png"],
    ["/aligned-expanded.png", "/reference/work/expanded.png"],
  ]
    .map(([replica, reference]) => [indexOf(replica), indexOf(reference)])
    .filter((pair) => pair.every((i) => i >= 0));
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
    <div class="controls"><button id="compare">Show live W Code</button><small id="position" aria-live="polite"></small></div>
  </section>
  <script>
  const slides = [...document.querySelectorAll("#slides img")];
  if(location.protocol==="file:") for(const img of slides) img.src="file:///"+img.getAttribute("src");
  const picker=document.getElementById("index"), compare=document.getElementById("compare");
  const reference=slides.findIndex(img=>img.alt.startsWith("Live W Code"));
  const pairs=${JSON.stringify(pairs)};
  let current=0, replica=0;
  function show(n){
    current=(n+slides.length)%slides.length;
    slides.forEach((img,i)=>img.hidden=i!==current);
    picker.selectedIndex=current;
    const live=slides[current].alt.startsWith("Live W Code");
    if(!live) replica=current;
    compare.hidden=reference<0;
    compare.textContent=live?"Back to replica":"Show live W Code";
    document.querySelectorAll("[data-slide]").forEach(b=>b.setAttribute("aria-pressed",String(Number(b.dataset.slide)===current)));
    document.getElementById("position").textContent=(live?"Live W Code":"${escape(revision!)}")+" · "+(current+1)+" / "+slides.length;
  }
  picker.onchange=()=>show(picker.selectedIndex);
  document.getElementById("prev").onclick=()=>show(current-1);
  document.getElementById("next").onclick=()=>show(current+1);
  compare.onclick=()=>{
    const live=slides[current].alt.startsWith("Live W Code");
    const match=pairs.find(pair=>pair[live?1:0]===current);
    if(live && current===reference && !pairs.some(pair=>pair[0]===replica)) show(replica);
    else show(match ? match[live?0:1] : live ? replica : reference);
  };
  document.addEventListener("click",event=>{
    const button=event.target.closest("[data-slide]");
    if(button) show(Number(button.dataset.slide));
  });
  show(${indexOf("/aligned-expanded.png") >= 0 ? indexOf("/aligned-expanded.png") : indexOf("/aligned.png") >= 0 ? indexOf("/aligned.png") : 0});
  </script>`;
}
function orbitComparison(row: Row) {
  const views = [
    ["Standard", "compare", "workbench.png"],
    ["Aligned split", "split", "aligned.png"],
    ["Full-width chat", "wide", "aligned-chat.png"],
    ["Expanded work log", "expanded", "aligned-expanded.png"],
  ];
  return views
    .map(([title, log, file]) => {
      const bytes = readFileSync(join(port, "shots", "manager", row.commit, log + ".log"));
      const raw = bytes.toString(bytes[0] === 0xff && bytes[1] === 0xfe ? "utf16le" : "utf8");
      const result = raw.match(/│\s*viewport\s*│\s*(\d+)\s*│\s*([\d.]+)/);
      const index = row.screenshots.findIndex((url) => url.endsWith("/" + row.commit + "/" + file));
      if (!result || index < 0) throw Error("Missing Orbit comparison for " + title);
      const [, count, percent] = result;
      return `<button data-slide="${index}" aria-pressed="${file === "aligned-expanded.png"}" title="${Number(count).toLocaleString("en-US")} differing pixels"><span>${title}</span><span class="track"><i style="width:${(Number(percent) / 8) * 100}%"></i></span><b>${percent}%</b></button>`;
    })
    .join("");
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
  if (revision === "ac7436b")
    return `<section><header><h3>${title(row)} · ac7436b</h3><span class="done">142 tests passed · 1,202 assertions</span></header>
    <p>The main integration and 16 Chromium scenarios passed. WebView2 recorded no page errors at startup, on reload or during interaction. Three rapid regex replacements and three independent undos restored the original bytes.</p>
    <div class="grid judges">${judges}</div></section>
    ${gallery(row)}
    <section><h3>Pixels differing from live W Code · 1550 × 824</h3>
    <p>Choose a scene to inspect it above. Each bar measures one fixture using a threshold of 12 levels in any RGB channel.</p>
    <div class="comparison">${orbitComparison(row)}</div>
    <p>The expanded views show <b>Preparing workspace</b> on the first turn. The aligned fixture uses two simulated text-only turns with real checkout validation and elapsed times. The standard fixture has five threads, two tabs and legacy messages.</p></section>
    <section><h3>Open integration gaps</h3>${row.gaps
      .slice(0, 4)
      .map((gap) => `<p>${escape(gap)}</p>`)
      .join("")}</section>`;
  if (revision === "78e279b")
    return `<section><header><h3>${title(row)} · 78e279b</h3><span class="done">131 tests passed · 974 assertions</span></header>
    <p>The main integration and 16 Chromium scenarios passed. WebView2 passed regex replacement, undo and Git hunk checks.</p>
    <p><b class="review">Open startup issue</b> · WebView2 rejected a promise before interaction (remoteObjectId 0, callId 2). The native checks introduced no further errors.</p>
    <div class="grid judges">${judges}</div></section>
    ${gallery(row)}
    <section><h3>Aligned Orbit fixtures · 1550 × 824</h3>
    <p>Two simulated text-only turns recorded running and done events with measured durations. The replica displays a second work row that is absent in live W Code.</p>
    <div class="grid"><p><b>Split view</b> · 27,489 pixels differ (2.15%)</p><p><b>Full-width chat</b> · 19,220 pixels differ (1.50%)</p></div>
    <p>These measurements cover individual screens. The standard fixture uses five threads and two tabs. GitHub uses fixtures and W Connect runs locally.</p></section>
    <section><h3>Open integration gaps</h3>${row.gaps
      .slice(0, 4)
      .map((gap) => `<p>${escape(gap)}</p>`)
      .join("")}</section>`;
  return `<section><header><h3>${title(row)} · ${escape(revision!)}</h3><span class="done">14 branches merged</span></header>
  <p>117 tests passed with 826 assertions. The Chromium workbench, 15 browser scenarios and isolated WebView2 save and undo checks passed. Providers were simulated, GitHub used fixtures and W Connect ran locally.</p>
  <div class="grid judges">${judges}</div></section>
  ${gallery(row)}
  <section><h3>Orbit comparisons · 1550 × 824</h3>
  <p>The original workbench differed from the reference at <b>94,801 pixels (7.42%)</b>. The supplemental workbench differed at <b>51,978 pixels (4.07%)</b>. Each measurement covers one screen on the same build.</p>
  <p>The supplemental views use one thread, one editor tab or full-width chat, local Git, a simulated Read event and the Codex controls. The editor cursor starts at line 1, column 1.</p></section>
  <section><h3>Open integration gaps</h3>${row.gaps
    .slice(0, 4)
    .map((gap) => `<p>${escape(gap)}</p>`)
    .join("")}</section>`;
}
function milestone() {
  if (revision === "a5675d9" || revision === "78e279b" || revision === "ac7436b")
    return combinedReview(manager!);
  if (revision !== "a38c254" && revision !== "dd27baa")
    return gallery(manager!) + review.map(verdict).join("");
  const captures = manager!.screenshots
    .filter((url, i) => manager!.captions[i].startsWith(batch + " · "))
    .map((url) => capture(manager, url, batch))
    .join("");
  const judges = review
    .filter((row) => row.key !== "theme")
    .map((row) => {
      const current = row.commit.startsWith("a38c254");
      const baseline = row.isBaseline
        ? `Baseline ${row.commit} · ${row.status} · ${row.gaps.length} gaps`
        : row.prior;
      const outcome = current
        ? row.status + " · " + row.gaps.length + " gaps"
        : row.reviewHistory.find((t) => t.startsWith("a38c254")) || "In review";
      return `<div><b>${title(row)}</b> · <span class="${current ? row.tone : "review"}">${escape(outcome)}</span><br><small>${escape(baseline)}</small></div>`;
    })
    .join("");
  const second = revision === "dd27baa";
  const checks = second
    ? "Six Chromium checks passed on dd27baa. GitHub Issues and Pull Requests used fixtures. W Connect ran locally across two windows. Native coverage is outside this batch."
    : "Chromium and native WebView2 checks passed, including save and undo. Dialogs, worktrees, search and Git changes passed their integration checks.";
  return `<section><header><h3>${title(manager!)} · ${escape(revision!)}</h3><span class="done">${second ? "14 of 14 areas in local main" : "55 tests passed · 337 assertions"}</span></header>
  <p>${checks}</p>
  ${second ? "<p>Earlier checks covered 103 tests and 719 assertions on 71bad15, plus the main browser flow and editor groups on 86506ed.</p>" : ""}
  </section><section><h3>Reviews of a38c254</h3>
  <div class="grid judges">${judges}</div></section>
  <section><h3>${batch}</h3><div class="grid">${captures}</div></section>
  <section><h3>Live W Code reference</h3><div class="grid">${capture(manager, "/reference/matched/workbench.png", "Live W Code")}${capture(manager, "/reference/matched/chat.png", "Live W Code")}</div>
  ${theme?.commit === revision ? `<p><b>W Midnight</b> · ${escape(theme?.summary || "")} The comparison covers one Orbit fixture.</p>` : ""}</section>
  <section><h3>Open integration gaps</h3>${manager!.gaps
    .filter((gap) => !gap.includes("Both judges rated"))
    .slice(0, 3)
    .map((gap) => `<p>${escape(gap)}</p>`)
    .join("")}</section>`;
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
.judges{margin-top:12px;row-gap:8px}.judges small{color:var(--destructive)}
.controls{display:flex;align-items:center;gap:8px;justify-content:space-between;margin:10px 0}
.controls button,.controls select{font:inherit;background:var(--secondary);border:1px solid var(--border);border-radius:var(--radius);color:var(--foreground);padding:6px 10px;cursor:pointer}
.controls select{flex:1;min-width:0}.controls button:hover{border-color:var(--ring)}
.comparison{margin-top:8px}.comparison button{display:grid;align-items:center;gap:12px;grid-template-columns:125px 1fr 48px;text-align:left;background:none;color:inherit;width:100%;height:28px;padding:0 6px;border:none;border-radius:var(--radius);cursor:pointer;font:inherit}
.comparison button:hover,.comparison button[aria-pressed=true]{background:var(--secondary)}.comparison b{text-align:right;font-variant-numeric:tabular-nums}.track{background:var(--border);border-radius:4px}.track i{display:block;color:var(--info)}
#slides{aspect-ratio:1550/824}#slides img{height:100%;object-fit:contain}#slides [hidden]{display:none}
figure{margin:10px 0 0}img{display:block;width:100%;border-radius:var(--radius)}figcaption{margin-top:5px;font-size:12px}
.line,section{border-top:1px solid var(--border);padding:8px 0}
.line{font-weight:500}
.line span{margin-left:auto;font-weight:400;text-align:right}
section{margin-top:8px}
p{margin:6px 0 0;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
b{font-weight:550}
@media(max-width:600px){.grid{grid-template-columns:1fr}.metrics{grid-template-columns:repeat(2,1fr)}}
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
    ? milestone()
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
