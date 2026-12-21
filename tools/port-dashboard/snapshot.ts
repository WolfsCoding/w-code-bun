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
const recent = [...areas].sort((a, b) => b.time - a.time);
const review = rows.filter((r) => ["theme", "opus", "fable"].includes(r.key));
function verdict(row: Row) {
  const info =
    row.key === "theme"
      ? [row.evidence[0]]
      : [row.isBaseline ? "Baseline " + row.commit : row.commit, row.gaps.length + " gaps"];
  const context = row.reported ? [...info, row.verdict || row.summary].filter(Boolean) : [];
  return `<p><b>${title(row)}</b> · <span class="${row.tone}">${escape(row.status)}</span>${context.length ? " · " + escape(context.join(" · ")) : ""}</p>${row.prior ? `<small class="review">${escape(row.prior)}</small>` : ""}`;
}
const manager = rows.find((r) => r.key === "manager" && r.reported);
function capture(row: Row | undefined, suffix: string) {
  if (!row) return "";
  const i = row.screenshots.findIndex((url) => url.endsWith(suffix));
  if (i < 0) return "";
  const path = fileURLToPath(row.screenshots[i]);
  if (!existsSync(path)) return "";
  const caption = escape(row.captions[i]);
  return `<figure><img alt="${caption}" src="${escape(path.replaceAll("\\", "/"))}"><figcaption>${caption}</figcaption></figure>`;
}
const theme = rows.find((r) => r.key === "theme");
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
<div>Marked complete<strong>${areas.filter((r) => r.tone === "done").length} / ${areas.length}</strong></div>
<div>Reported gaps<strong>${areas.reduce((sum, r) => sum + r.gaps.length, 0)}</strong></div>
<div>With evidence<strong>${areas.filter((r) => r.evidence.length).length} / ${areas.length}</strong></div>
</div>
<div class="bar">${areas.map((r) => `<i class="${r.tone}"></i>`).join("")}</div>
${warnings.map((w) => `<p class="blocked">${escape(w)}</p>`).join("")}
<div class="grid">${areas.map((r) => `<div class="line">${title(r)}<span class="${r.tone}">${escape(r.status)}</span></div>`).join("")}</div>
${manager ? `<section><h3>${title(manager)}</h3><p>${escape(manager.summary)}</p></section>` : ""}
<section><h3>Theme &amp; judges</h3>${review.map(verdict).join("")}</section>
${shots ? `<section><h3>Visual references</h3><div class="grid">${shots}</div></section>` : ""}
${details("Recently completed", recent, "completed")}
${details("Reported gaps", recent, "gaps")}
${details("Evidence", recent, "evidence")}
</body></html>`;
mkdirSync(output, { recursive: true });
writeFileSync(join(output, "snapshot.html"), page);
