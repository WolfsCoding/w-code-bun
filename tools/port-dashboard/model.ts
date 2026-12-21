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
// The manager keeps older batches when main advances. Identify the captured revision by folder.
const firstBatch: Record<string, string> = {
  "desktop.png": "Native WebView2 · Desktop",
  "workbench.png": "Chromium · Workbench",
  "search/results.png": "Chromium · Search results",
  "changes/staged-split.png": "Chromium · Staged split diff",
  "dialogs/confirmation.png": "Chromium · Save confirmation",
  "worktrees/create-worktree.png": "Chromium · Create worktree",
};
const secondBatch: Record<string, string> = {
  "connect-demo/approval.png": "Local W Connect approval",
  "issues/detail.png": "GitHub issue detail (fixture)",
  "pulls/detail.png": "GitHub pull request detail (fixture)",
  "dialogs/confirmation.png": "Save confirmation",
  "search/occurrence.png": "Search occurrence",
  "worktrees.integration/linked-worktree.png": "Linked worktree",
};
const nativeViews: Record<string, string> = {
  "desktop.png": "Desktop",
  "composer.png": "Conversation draft",
  "explorer.png": "File Explorer",
  "extensions.png": "Extensions",
  "native-hunks/regex.png": "Regex capture replacement",
  "native-hunks/regex-repeat.png": "Three rapid regex replacements",
  "native-hunks/regex-invalid.png": "Invalid regular expression",
  "native-hunks/stage-hunks.png": "Stage a Git hunk",
  "native-hunks/partial-index.png": "Partially staged file",
  "native-hunks/unstage-hunks.png": "Unstage a Git hunk",
};
const browserViews: Record<string, string> = {
  ...secondBatch,
  "workbench.png": "Workbench",
  "aligned-expanded.png": "Aligned work log · Preparing workspace (supplemental)",
  "chat-demo/approval.png": "Provider approval (simulated)",
  "chat-demo/recovered.png": "Work log after reload",
  "chat-demo/live-thinking.png": "Live timer and Thinking indicator",
  "chat-demo/changes.png": "Chat changes (simulated)",
  "chat-demo/text-only.png": "Text-only work log",
  "chat-demo/text-only-expanded.png": "Expanded text-only work log",
  "review/history.png": "Turn history",
  "review/expanded.png": "Turn history with expanded diff context",
  "review/conflict.png": "Save conflict comparison",
  "editor-groups/quick-info.png": "TypeScript quick info",
  "editor-groups/split.png": "Split editors",
  "navigation/grouped-worktrees.png": "Grouped worktrees",
  "threadbar/narrow-issues.png": "Narrow Issues view (fixture)",
  "terminal/terminal-split.png": "Split terminal",
  "settings/settings.png": "Settings",
  "changes/staged-split.png": "Staged split diff",
  "explorer/split-renamed.png": "Rename across split editors",
  "explorer/matched.png": "File Explorer comparison",
};
function caption(url: string, key: string, commit: string) {
  const path = decodeURIComponent(new URL(url).pathname);
  const versioned = path.match(/\/\.port\/shots\/manager\/([a-f0-9]{7,40})\/(.+)$/i);
  if (versioned) {
    const [, revision, file] = versioned;
    const source = "Integrated replica " + revision.slice(0, 7) + " · ";
    if (file === "aligned.png" || file === "aligned-chat.png") {
      const state = file === "aligned.png" ? "Aligned workbench" : "Aligned full-width chat";
      return source + "Chromium · " + state + " (supplemental)";
    }
    if (nativeViews[file]) return source + "Native WebView2 · " + nativeViews[file];
    if (browserViews[file]) return source + "Chromium · " + browserViews[file];
    return source + file;
  }
  const first = path.split("/.port/shots/manager/first/")[1];
  if (first && firstBatch[first]) return "Integrated replica a38c254 · " + firstBatch[first];
  const second = path.split("/.port/shots/manager/second/")[1];
  if (second && secondBatch[second])
    return "Integrated replica dd27baa · Chromium · " + secondBatch[second];
  if (path.endsWith("/docs/w-code-current.png")) return "Live W Code · Editor and conversation";
  if (path.endsWith("/reference/work/expanded.png")) return "Live W Code · Preparing workspace";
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
  if (/review|ready|testing|validating|checking/.test(key)) return "review";
  if (/^(unknown|pending|queued|idle|not started|waiting|planned)$/.test(key)) return "idle";
  return "working";
}

export function readBoard(root = port) {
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
    const report = reports.get(key);
    const status = str(report?.status) || "Unknown";
    const commit = str(report?.commit);
    const screenshots = list(report?.screenshots).map(screenshot).filter(Boolean);
    const saved = baseline[key];
    const isBaseline = object(saved) && saved.commit === commit && saved.status === status;
    const prior =
      object(saved) && !isBaseline
        ? `Baseline ${str(saved.commit)} · ${str(saved.title)} · ${str(saved.status)} · ${saved.gaps} gaps`
        : "";
    const history: { label: string; time: number }[] = [];
    if (["opus", "fable"].includes(key)) {
      for (const rev of revisions) {
        if (commit.startsWith(rev) || (object(saved) && saved.commit === rev)) continue;
        const path = join(reviews, rev, key + ".json");
        if (!existsSync(path)) continue;
        try {
          const review = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
          if (!str(review.commit).startsWith(rev) || review.key !== key || !str(review.status))
            throw Error();
          history.push({
            time: statSync(path).mtimeMs,
            label: `${rev} · ${str(review.status)} · ${list(review.gaps).length} gaps`,
          });
        } catch {
          warnings.push(`Cannot read the ${rev} review for ${title}.`);
        }
      }
    }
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
