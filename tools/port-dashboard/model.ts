import { comparisons, gotoContext, ownerLabel, referencePath, sceneLabel } from "./scenes";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const port = "C:/Users/Poyixq/code/w-code-bun/.port";
export const output = join(port, "dashboard");

const features = {
  threadbar: "Threadbar",
  chat: "Chat",
  explorer: "File Explorer",
  changes: "Git Changes view",
  search: "Search",
  pulls: "Git Pull Requests",
  issues: "Git Issues",
  settings: "Settings",
  terminal: "Terminal",
  dialogs: "Popovers / Dialogs",
  editor: "Editor",
  navigation: "Navigation Menu",
  connect: "W Connect",
  other: "Other W Code / T3 Code features",
};
const support = {
  theme: "W Midnight",
  opus: "Opus",
  fable: "Fable",
  manager: "Managing",
  showcase: "Showcase",
  dashboard: "Dashboard",
};

type Fields = Record<string, unknown>;
function object(value: unknown): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function str(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}
function list(value: unknown) {
  return (Array.isArray(value) ? value : [value]).map(str).filter(Boolean);
}
function link(value: unknown) {
  const raw = str(value).replace(/^\[.*?\]\((.+)\)$/, "$1");
  return /^t3-thread:\/\/[^\s<>"']+$/i.test(raw) ? raw : "";
}
function screenshot(file: string) {
  if (!/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(file) || !/\.(?:png|webp|jpe?g|gif)$/i.test(file)) return "";
  return pathToFileURL(file).href;
}
function caption(url: string, key: string, commit: string) {
  const path = decodeURIComponent(new URL(url).pathname);
  const versioned = path.match(/\/\.port\/shots\/manager\/([a-f0-9]{7,40}|first|second)\/(.+)$/i);
  if (versioned) {
    const [, folder, file] = versioned;
    const revision =
      folder === "first" ? "a38c254" : folder === "second" ? "dd27baa" : folder.slice(0, 7);
    return "Integrated replica " + revision + " · " + sceneLabel(file, revision);
  }
  const match = comparisons.find((scene) => path.endsWith("/shots/" + referencePath(scene)));
  if (match) return "Live W Code · " + match.referenceLabel;
  const context = gotoContext.get(path.split("/.port/shots/")[1]);
  if (context) return "Live W Code · " + context;
  const owned = ownerLabel(path.split("/.port/shots/")[1] ?? "");
  if (owned) return owned;
  if (path.endsWith("/reference/git/changes.png")) return "Live W Code · Git changes";
  if (path.endsWith("/docs/w-code-current.png")) return "Live W Code · Editor and conversation";
  const name = path
    .split("/")
    .at(-1)!
    .replace(/\.[^.]+$/, "");
  const reference = path.includes("/.port/shots/reference/");
  const replica = !reference && (key === "theme" || path.includes("/.port/shots/showcase/"));
  const source = reference ? "Live W Code" : replica ? "Replica" + (commit ? " " + commit : "") : "";
  const states: Record<string, string> = reference
    ? {
        start: "Start screen",
        editor: "Empty new thread",
        composer: "New-thread draft",
        workbench: "Editor and conversation",
        chat: "Full-width conversation",
        explorer: "File Explorer",
      }
    : replica
      ? {
          composer: "Conversation draft",
          desktop: "Editor and conversation",
          workbench: "Browser workbench",
          extensions: "Extensions",
          explorer: "File Explorer",
        }
      : {};
  return [source, states[name] || name.replace(/[-_]/g, " ")].filter(Boolean).join(" · ");
}

function tone(status: string) {
  const key = status.toLowerCase().replace(/[-_ ]+/g, " ");
  if (/^(done|complete|completed|merged|verified|passed|accepted|approved|landed|shipped)$/.test(key))
    return "done";
  if (/^(blocked|failed|error|rejected|needs work|changes requested)$/.test(key)) return "blocked";
  if (key === "pass with gaps") return "review";
  if (/review|ready|testing|validating|checking/.test(key)) return "review";
  if (/^(unknown|pending|queued|idle|not started|waiting|planned)$/.test(key)) return "idle";
  return "working";
}

// `revision` rebuilds an earlier milestone from the manager report frozen for its reviews.
export function readBoard(root = port, revision?: string) {
  const warnings: string[] = [];
  const roster = new Map<string, Fields>();
  const reports = new Map<string, Fields>();
  const sortTimes = new Map<string, number>();
  const keys = new Map<string, string>(Object.entries({ ...features, ...support }));
  try {
    const data = JSON.parse(readFileSync(join(root, "threads.json"), "utf8").replace(/^\uFEFF/, ""));
    if (!Array.isArray(data)) throw Error();
    for (const entry of data) {
      if (!object(entry) || !str(entry.key)) continue;
      const key = str(entry.key);
      keys.set(key, str(entry.title) || keys.get(key) || key);
      roster.set(key, entry);
    }
  } catch {
    warnings.push("Cannot read threads.json. Showing the default roster.");
  }
  const folder = join(root, "reports");
  try {
    for (const file of readdirSync(folder).sort()) {
      if (!file.endsWith(".json")) continue;
      try {
        const report = JSON.parse(readFileSync(join(folder, file), "utf8").replace(/^\uFEFF/, ""));
        const key = file.slice(0, -5);
        if (!object(report) || (report.key && report.key !== key) || !str(report.status)) throw Error();
        // A misconfigured report clock must not hold the latest-report pane indefinitely.
        const modified = statSync(join(folder, file)).mtimeMs;
        const reported = Date.parse(str(report.updatedAt));
        sortTimes.set(key, reported > modified + 60_000 ? modified : reported || 0);
        if (!keys.has(key)) keys.set(key, str(report.title) || key);
        reports.set(key, report);
      } catch {
        warnings.push(`Cannot read ${file}. Check the report format.`);
      }
    }
  } catch {
    warnings.push("Cannot read the reports directory.");
  }

  if (revision) {
    const file = join(root, "reviews", revision, "manager.json");
    reports.set("manager", JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, "")));
    sortTimes.set("manager", statSync(file).mtimeMs);
  }
  let baseline: Fields = {};
  const archive = join(root, "dashboard", "baseline.json");
  if (existsSync(archive)) {
    try {
      const saved = JSON.parse(readFileSync(archive, "utf8"));
      if (!object(saved)) throw Error();
      baseline = saved;
    } catch {
      warnings.push("Cannot read the archived baseline reviews.");
    }
  }
  const reviews = join(root, "reviews");
  const revisions = existsSync(reviews)
    ? readdirSync(reviews).filter((name) => /^[a-f0-9]{7,40}$/.test(name))
    : [];
  const rows = [...keys].map(([key, title]) => {
    const thread = roster.get(key);
    let report = reports.get(key);
    const saved = baseline[key];
    const main = str(reports.get("manager")?.commit);
    const history: { label: string; time: number }[] = [];
    if (["opus", "fable"].includes(key)) {
      // A judge can deliver into the revision archive before the live report is promoted.
      const archived = new Map<string, { data: Fields; modified: number }>();
      for (const rev of revisions) {
        const path = join(reviews, rev, key + ".json");
        if (!existsSync(path)) continue;
        try {
          const data = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
          if (
            !object(data) ||
            !str(data.commit).startsWith(rev) ||
            data.key !== key ||
            !str(data.status)
          )
            throw Error();
          archived.set(rev, { data, modified: statSync(path).mtimeMs });
        } catch {
          warnings.push(`Cannot read the ${rev} review for ${title}.`);
        }
      }
      const current = [...archived].find(([rev]) => main.startsWith(rev));
      if (current && !str(report?.commit).startsWith(current[0])) {
        const old = str(report?.commit);
        if (
          report &&
          /^[a-f0-9]{7,40}$/.test(old) &&
          ![...archived.keys()].some((rev) => old.startsWith(rev))
        )
          archived.set(old, { data: report, modified: sortTimes.get(key) || 0 });
        report = current[1].data;
        sortTimes.set(key, current[1].modified);
      }
      for (const [rev, { data, modified }] of archived) {
        if (str(report?.commit).startsWith(rev) || (object(saved) && saved.commit === rev)) continue;
        history.push({
          time: modified,
          label: `${rev} · ${str(data.status)} · ${list(data.gaps).length} gaps`,
        });
      }
    }
    const status = str(report?.status) || "Unknown";
    const commit = str(report?.commit);
    const milestone =
      key === "manager" && /^[a-f0-9]{7,40}$/.test(commit)
        ? "milestone-" + commit.slice(0, 7) + ".html"
        : "";
    const screenshots = list(report?.screenshots).map(screenshot).filter(Boolean);
    const isBaseline = object(saved) && saved.commit === commit && saved.status === status;
    const prior =
      object(saved) && !isBaseline
        ? `Baseline ${str(saved.commit)} · ${str(saved.title)} · ${str(saved.status)} · ${saved.gaps} gaps`
        : "";
    return {
      key,
      title: ["opus", "fable"].includes(key) ? str(report?.title) || title : title,
      feature: Object.hasOwn(features, key),
      link: link(thread?.link),
      branch: str(thread?.branch),
      reported: !!report,
      status: status[0].toUpperCase() + status.slice(1).replaceAll("_", " "),
      tone: tone(status),
      summary: str(report?.summary),
      verdict: str(report?.verdict),
      completed: list(report?.completed),
      gaps: list(report?.gaps),
      evidence: list(report?.evidence),
      screenshots,
      captions: screenshots.map((url) => caption(url, key, commit)),
      milestone: milestone
        ? ["corrected-" + milestone, milestone].find((file) => existsSync(join(root, "dashboard", file)))
        : undefined,
      commit,
      isBaseline,
      prior,
      reviewHistory: history.sort((a, b) => b.time - a.time).map((item) => item.label),
      sortTime: sortTimes.get(key) || 0,
      time: Date.parse(str(report?.updatedAt)) || 0,
    };
  });
  return { rows, warnings };
}
export type Board = ReturnType<typeof readBoard>;

export function serialize(value: unknown) {
  return JSON.stringify(value).replaceAll("<", "\\u003c");
}
