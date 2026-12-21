// File names are relative to the revision folder or to .port/shots/reference.
export const comparisons = [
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
};

// Native captures are either top-level desktop views or collected under native-*.
export function sceneLabel(file: string) {
  const native = /^(?:desktop|composer|extensions|explorer)\.png$|^native(?:-[^/]+)?\//.test(file);
  const title =
    comparisons.find((scene) => scene.file === file)?.label ||
    labels[file] ||
    file
      .replace(/\.png$/i, "")
      .split("/")
      .map((part) => part.replace(/[-_.]+/g, " ").replace(/^./, (c) => c.toUpperCase()))
      .join(" · ");
  return (native ? "Native WebView2" : "Chromium") + " · " + title;
}
