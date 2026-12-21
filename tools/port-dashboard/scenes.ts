// File names are relative to the revision folder or to .port/shots/reference.
type Comparison = {
  title: string;
  file: string;
  label: string;
  log: string;
  reference: string;
  referenceLabel: string;
  region?: "activity" | "transcript" | "editor";
};
export const comparisons: Comparison[] = [
  {
    title: "Standard",
    file: "workbench.png",
    label: "Workbench",
    log: "compare",
    reference: "matched/workbench.png",
    referenceLabel: "Editor and conversation",
  },
  {
    title: "Aligned split",
    file: "aligned.png",
    label: "Aligned workbench (supplemental)",
    log: "split",
    reference: "matched/workbench.png",
    referenceLabel: "Editor and conversation",
  },
  {
    title: "Full-width chat",
    file: "aligned-chat.png",
    label: "Aligned full-width chat (supplemental)",
    log: "wide",
    reference: "matched/chat.png",
    referenceLabel: "Full-width conversation",
  },
  {
    title: "Expanded work log",
    file: "aligned-expanded.png",
    label: "Aligned work log · Preparing workspace (supplemental)",
    log: "expanded",
    reference: "work/expanded.png",
    referenceLabel: "Preparing workspace",
  },
  ...["running", "stopped", "failed"].map((state) => ({
    region: "activity" as const,
    title: state[0].toUpperCase() + state.slice(1),
    file: `chat-demo/command-${state}.png`,
    label: `Command ${state} (simulated)`,
    log: `command-${state}`,
    reference: `interrupted/${state}.png`,
    referenceLabel: `Command ${state} (synthetic ACP)`,
  })),
  ...["completed", "failed"].map((state) => ({
    region: "activity" as const,
    title: state === "completed" ? "After exit 0" : "Failed read",
    file: `chat-demo/tool-${state}.png`,
    label: state === "completed" ? "Running bun after exit 0 (simulated)" : "Failed read (simulated)",
    log: `tool-${state}`,
    reference: `tool-completion/${state}.png`,
    referenceLabel:
      state === "completed" ? "Running bun after exit 0 (synthetic ACP)" : "Failed read (synthetic ACP)",
  })),
  ...["find", "replace"].map((name) => {
    const title = name === "find" ? "Find" : "Replace";
    return {
      region: "editor" as const,
      title,
      file: `native-hunks/${name}-top.png`,
      label: `First line visible below ${title}`,
      log: name,
      reference: `find/${name}.png`,
      referenceLabel: title + " above the first line",
    };
  }),
  ...["native-hunks", "changes-hunks"].map((folder) => ({
    region: "editor" as const,
    title: folder === "native-hunks" ? "Git · WebView2" : "Git · Chromium",
    file: `${folder}/open-diff.png`,
    label: "Git diff with a bottom toolbar",
    log: folder + "-compare",
    reference: "git/open-diff.png",
    referenceLabel: "Git diff in an editor tab",
  })),
  ...[
    ["stopped", "Stopped reply"],
    ["failed", "Failed reply"],
    ["older", "Older turns"],
    ["expanded", "Expanded · raw"],
    ["expanded-top", "Scroll-aligned"],
  ].map(([state, title]) => ({
    region: "transcript" as const,
    title,
    file: `chat-demo/partial-${state}.png`,
    label: "Earlier activity · " + title,
    log: "partial-" + state,
    reference: "older/" + state.replace("-top", "") + ".png",
    referenceLabel: state.startsWith("expanded") ? "Earlier activity expanded" : title,
  })),
];

const labels: Record<string, string> = {
  "desktop.png": "Desktop",
  "connect-demo/approval.png": "Local W Connect approval",
  "issues/detail.png": "GitHub issue detail (fixture)",
  "pulls/detail.png": "GitHub pull request detail (fixture)",
  "dialogs/confirmation.png": "Save confirmation",
  "search/occurrence.png": "Search occurrence",
  "worktrees.integration/linked-worktree.png": "Linked worktree",
  "worktrees/create-worktree.png": "Create worktree",
  "composer.png": "Conversation draft",
  "explorer.png": "File Explorer",
  "extensions.png": "Extensions",
  "native-hunks/regex.png": "Regex capture replacement",
  "native-hunks/regex-repeat.png": "Three rapid regex replacements",
  "native-hunks/regex-invalid.png": "Invalid regular expression",
  "native-hunks/stage-hunks.png": "Stage a Git hunk",
  "native-hunks/partial-index.png": "Partially staged file",
  "native-hunks/unstage-hunks.png": "Unstage a Git hunk",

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
  "chat-demo/waiting.png": "Live timer before the reply",
  "chat-demo/replayed-count.png": "Recovered response and marker count",
  "chat-demo/empty.png": "Empty response",
  "review/large-rewrite.png": "600-line replacement comparison",
  "native-hunks/stage-lines.png": "Stage selected lines",
  "native-hunks/partial-lines.png": "Partially staged lines",
  "native-hunks/unstage-lines.png": "Unstage selected lines",
  "native-hunks/find-selection.png": "Find in Selection",
  "native-hunks/preserve-case.png": "Preserve Case in selection",
  "native-hunks/restore-checkpoint.png": "Confirm restore of two recorded files",
  "native-hunks/undo-checkpoint.png": "Confirm Undo after reload",
  "native-hunks/stage-across-hunks.png": "Stage four lines across two hunks",
  "native-hunks/partial-across-hunks.png": "Remaining changes after staging across hunks",
  "native-hunks/unstage-across-hunks.png": "Unstage four lines across two hunks",
  "native-hunks/split-horizontal.png": "Synchronized horizontal scrolling in split diff",
  "review/repeated-context.png": "Align repeated lines in a large rewrite",
  "review/activity.png": "Turn history with two reasoning markers",
  "chat-demo/unfolded-replay.png": "Failed and stopped work after restart",
  "chat-demo/stopped-reload.png": "Stopped response after reload",
  "chat-demo/markers.png": "Follow-up without a second work row",
  "search/unsaved.png": "Search unsaved edits across threads",
  "review/scattered.png": "Navigate scattered edits in a large file",
  "review/short-file.png": "Short file in Turn history",
  "native-hunks/short-file.png": "Short comparison without scrollbars",
  "search/dismissed.png": "Dismiss a match in an unsaved file",
  "chat-demo/older-interruptions.png": "Interrupted work in earlier turns",
  "chat-demo/command-replay.png": "Failed command replay (replica self-check)",
  "native-hunks/scattered.png": "Scattered edits in Turn history",
  "native-hunks/find-scroll-gap.png": "Space above the first line after scrolling",
  "review/undo-owned-only.png": "Undo only files changed by restore",
  "chat-demo/partial-replay.png": "Older conversation replay (replica self-check)",
  "search/stale-preview.png": "Search · Stale replacement preview",
  "search/dirty-replace.png": "Search · Replace in an unsaved file",
  "search/dirty-batch.png": "Search · Batch replacement with unsaved edits",
  "search/recovered-batch.png": "Search · Recover replacements after reload",
};

// Native captures are either top-level desktop views or collected under native-*.
export function sceneLabel(file: string) {
  const native = /^(?:desktop|composer|extensions|explorer)\.png$|^native(?:-[^/]+)?\//.test(file);
  const title =
    comparisons.find((scene) => scene.file === file)?.label ||
    labels[file.replace(/^native-search\//, "search/")] ||
    file
      .replace(/\.png$/i, "")
      .split("/")
      .map((part) => part.replace(/[-_.]+/g, " ").replace(/^./, (c) => c.toUpperCase()))
      .join(" · ");
  return (native ? "Native WebView2" : "Chromium") + " · " + title;
}
