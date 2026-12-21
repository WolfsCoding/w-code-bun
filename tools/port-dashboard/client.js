const byId = (id) => document.getElementById(id);
let board,
  selected,
  signature,
  shown,
  heartbeat = 0;
const filter = byId("filter"),
  search = byId("search");
const special = ["theme", "opus", "fable"];
const matches = {
  all: () => true,
  reported: (row) => row.reported,
  unreported: (row) => !row.reported,
  gaps: (row) => row.gaps.length > 0,
  blocked: (row) => row.tone === "blocked",
  done: (row) => row.tone === "done",
};

function node(tag, className = "", text = "") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}
function state(row) {
  return node("span", "state " + row.tone, row.status);
}
function age(time) {
  const minutes = Math.floor((Date.now() - time) / 60000);
  if (!time) return "—";
  if (minutes < -1) return "Future";
  if (minutes < 1) return "Now";
  if (minutes < 60) return minutes + "m ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + "h ago";
  return Math.floor(minutes / 1440) + "d ago";
}
function workstream(row, text) {
  const a = node("a", "", text);
  a.href = row.link;
  a.title = "Open " + row.title + " in T3 Code";
  a.setAttribute("aria-label", a.title);
  return a;
}
function overview(areas) {
  const metrics = node("div", "metrics"),
    meter = node("div", "meter");
  const reports = areas.filter((r) => r.reported);
  const completed = areas.filter((r) => r.tone === "done").length;
  for (const [label, value, total] of [
    ["Areas reporting", reports.length, areas.length],
    ["Marked complete", completed, areas.length],
    ["Reported gaps", reports.reduce((n, r) => n + r.gaps.length, 0)],
    ["Areas with evidence", reports.filter((r) => r.evidence.length).length, areas.length],
  ]) {
    const stat = node("div", "metric", label);
    const number = node("b", label === "Marked complete" && completed ? "done" : "", value);
    if (total) number.append(node("small", "", " / " + total));
    stat.append(number);
    metrics.append(stat);
  }
  for (const row of areas) {
    const bar = node("i", row.tone);
    bar.title = row.title + " · " + row.status;
    meter.append(bar);
  }
  byId("overview").replaceChildren(metrics, meter);
  const manager = board.rows.find((row) => row.key === "manager" && row.reported);
  if (manager) {
    const summary = reportButton(manager, "milestone table");
    summary.append(
      node("strong", "", "Main · " + (manager.commit || manager.status)),
      node("span", "", manager.summary),
      node("span", "working", "View report ↗"),
    );
    byId("overview").append(summary);
  }
}
function reportButton(row, className) {
  const button = node("button", className);
  button.dataset.key = row.key;
  button.setAttribute("aria-pressed", String(selected === row.key));
  button.onclick = () => {
    selected = row.key;
    showDetail();
    if (matchMedia("(max-width: 1100px)").matches) {
      byId("detail").focus({ preventScroll: true });
      byId("focus").scrollIntoView({ block: "start" });
    }
  };
  return button;
}
function features() {
  if (!board) return;
  const query = search.value.toLowerCase().trim();
  const lines = [];
  board.rows
    .filter((r) => r.feature)
    .forEach((row, i) => {
      if (!matches[filter.value](row)) return;
      if (
        query &&
        ![row.title, row.status, row.summary, row.commit, ...row.completed, ...row.gaps, ...row.evidence]
          .join(" ")
          .toLowerCase()
          .includes(query)
      )
        return;
      const button = reportButton(row, "grid");
      const title = node("span", "title", row.title);
      title.prepend(node("span", "number", String(i + 1).padStart(2, "0")));
      const updated = node("time", "", age(row.time));
      if (row.time) {
        updated.dateTime = new Date(row.time).toISOString();
        updated.title = new Date(row.time).toLocaleString();
      }
      button.append(
        title,
        state(row),
        node("span", row.gaps.length ? "gaps" : "muted", row.reported ? row.gaps.length : "—"),
        node("span", "muted", row.reported ? row.evidence.length : "—"),
        updated,
      );
      button.title = row.summary;
      lines.push(button);
    });
  byId("features").replaceChildren(
    ...(lines.length ? lines : [node("div", "empty", "No matching areas.")]),
  );
}
function entry(row) {
  const line = node("div", "entry"),
    button = reportButton(row, "");
  const judge = ["opus", "fable"].includes(row.key);
  const main = board.rows.find((r) => r.key === "manager");
  const pending =
    judge && main?.commit && main.tone === "review" && !row.commit.startsWith(main.commit.slice(0, 7));
  const blocked =
    pending &&
    /monthly spend(ing)? limit/i.test(main.summary) &&
    /no verdict|before producing a verdict/i.test([main.summary, ...main.gaps].join(" "));
  button.append(
    node("span", "title", row.title),
    pending
      ? node(
          "span",
          blocked ? "state blocked" : "state review",
          main.commit.slice(0, 7) + (blocked ? " · Blocked" : " · Pending"),
        )
      : state(row),
  );
  if (blocked) button.append(node("small", "", "No verdict · Claude monthly spending limit"));
  if (row.reported && judge) {
    const meta = [
      row.isBaseline ? "Baseline " + row.commit : row.commit,
      pending ? row.status : "",
      row.gaps.length + (row.gaps.length === 1 ? " gap" : " gaps"),
    ];
    button.append(node("small", "judge", meta.filter(Boolean).join(" · ")));
  }
  for (const archived of row.reviewHistory) button.append(node("small", "prior", archived));
  if (row.prior) button.append(node("small", "prior", row.prior));
  if (row.screenshots.length && ["manager", "theme"].includes(row.key)) {
    const sources = [
      ...new Set(row.captions.filter((c) => c.includes(" · ")).map((c) => c.split(" · ")[0])),
    ];
    if (sources.length)
      button.append(
        node("small", "source", sources.join(" / ") + " · " + row.screenshots.length + " captures"),
      );
  }
  if (!pending && (row.verdict || row.summary))
    button.append(node("small", "", row.verdict || row.summary));
  line.append(button);
  if (row.link) line.append(workstream(row, "↗"));
  return line;
}
function showDetail() {
  if (!board) return;
  const row = selected
    ? board.rows.find((r) => r.key === selected)
    : board.rows.filter((r) => r.reported).sort((a, b) => b.sortTime - a.sortTime)[0];
  if (!row && selected) {
    selected = null;
    return showDetail();
  }
  for (const button of document.querySelectorAll("button[data-key]"))
    button.setAttribute("aria-pressed", String(button.dataset.key === selected));
  byId("follow").hidden = !selected;
  byId("mode").textContent = selected ? "Selected report" : "Latest report";
  const pane = byId("detail");
  const content = JSON.stringify(row || null);
  if (content === shown) return;
  shown = content;
  pane.replaceChildren();
  pane.scrollTop = 0;
  if (!row) {
    pane.append(
      node("div", "empty", "Waiting for the first report. Select an area to see its workstream."),
    );
    return;
  }
  const heading = node("div", "inline"),
    meta = node("div", "inline meta");
  heading.append(node("h3", "", row.title), state(row));
  if (row.time) meta.append(node("time", "", new Date(row.time).toLocaleString()));
  if (row.link) meta.append(workstream(row, "Open thread ↗"));
  if (row.milestone) {
    const link = node("a", "milestone", "Compare captures ↗");
    link.href = row.milestone;
    link.target = "_blank";
    link.rel = "noopener";
    meta.append(link);
  }
  pane.append(heading, meta);
  if (row.branch || row.commit)
    pane.append(
      node(
        "div",
        "branch",
        [row.branch, row.isBaseline ? "Baseline " + row.commit : row.commit].filter(Boolean).join(" · "),
      ),
    );
  for (const archived of row.reviewHistory) pane.append(node("p", "prior", archived));
  if (row.prior) pane.append(node("p", "prior", row.prior));
  if (!row.reported) pane.append(node("p", "muted", "No report received yet."));
  if (row.verdict) pane.append(node("p", "title", row.verdict));
  if (row.summary) pane.append(node("p", "", row.summary));
  if (row.screenshots.length) {
    let shots, previousGroup;
    row.screenshots.forEach((url, i) => {
      const label = row.captions[i];
      const group =
        ["manager", "theme"].includes(row.key) && label.includes(" · ") ? label.split(" · ")[0] : "";
      if (group !== previousGroup) {
        if (group) pane.append(node("h4", "", group));
        shots = node("div", "shots");
        pane.append(shots);
        previousGroup = group;
      }
      const a = node("a"),
        img = node("img");
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener";
      img.alt = label;
      img.src = url;
      a.setAttribute("aria-label", label);
      a.append(img, node("span", "", group ? label.slice(group.length + 3) : label));
      shots.append(a);
    });
  }
  for (const [title, items] of [
    ["Gaps", row.gaps],
    ["Completed", row.completed],
    ["Evidence", row.evidence],
  ]) {
    if (!items.length) continue;
    const list = node("ul");
    for (const item of items) list.append(node("li", "", item));
    pane.append(node("h4", title === "Gaps" ? "gaps" : "", title + " · " + items.length), list);
  }
}
function health() {
  const badge = byId("health");
  const live = Date.now() - heartbeat < 45000;
  badge.className = live ? "live" : "stale";
  badge.textContent = heartbeat
    ? (live ? "Live" : "Stale") + " · Checked " + new Date(heartbeat).toLocaleTimeString()
    : "Waiting for data.js";
  document
    .querySelectorAll("time[datetime]")
    .forEach((el) => (el.textContent = age(Date.parse(el.dateTime))));
}
window.portDashboard = (data, time) => {
  heartbeat = time;
  health();
  const next = JSON.stringify(data);
  if (signature === next) return;
  const manager = data.rows.find((row) => row.key === "manager");
  if (manager?.milestone && window.galleryCorrection === "corrected-" + manager.milestone)
    manager.milestone = window.galleryCorrection;
  if (manager && window.galleryLabels)
    manager.captions = manager.screenshots.map(
      (url, i) => window.galleryLabels[url] ?? manager.captions[i],
    );
  board = data;
  const focused = document.activeElement?.dataset.key;
  byId("warnings").textContent = data.warnings.join(" ");
  overview(data.rows.filter((r) => r.feature));
  features();
  byId("reviews").replaceChildren(...data.rows.filter((r) => special.includes(r.key)).map(entry));
  byId("support").replaceChildren(
    ...data.rows
      .filter((r) => !r.feature && !special.includes(r.key) && !(r.key === "manager" && r.reported))
      .map(entry),
  );
  showDetail();
  if (focused)
    [...document.querySelectorAll("button[data-key]")]
      .find((el) => el.dataset.key === focused)
      ?.focus({ preventScroll: true });
  signature = next;
};
search.oninput = features;
filter.onchange = features;
byId("follow").onclick = () => {
  selected = null;
  showDetail();
};

// A sibling script works from file:// without a server or cross-origin fetch.
function reload() {
  const script = document.createElement("script");
  script.src = "data.js?t=" + Date.now();
  script.onload = script.onerror = () => {
    script.remove();
    health();
  };
  document.head.append(script);
}
reload();
setInterval(() => {
  if (!document.hidden) reload();
}, 2500);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) reload();
});
