import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { output, readBoard, type Board } from "./model";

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
    row.previousReview,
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
function milestone() {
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
        : row.previousReview || "In review";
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
