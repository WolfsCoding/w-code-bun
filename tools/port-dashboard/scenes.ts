// File names are relative to the revision folder or to .port/shots/reference.
type Comparison = {
  title: string;
  file: string;
  label: string;
  log: string;
  reference: string;
  referenceLabel: string;
  region?:
    | "scored"
    | "activity"
    | "transcript"
    | "editor"
    | "group"
    | "single"
    | "hover"
    | "question"
    | "position"
    | "badge"
    | "command"
    | "status"
    | "goto"
    | "prompt"
    | "selection";
  source?: string;
  group?: string;
  engine?: string;
  promptOpen?: boolean;
  widget?: "find" | "replace";
};
export function referencePath(scene: Comparison) {
  return (scene.source ?? (scene.region === "position" ? "changes/" : "reference/")) + scene.reference;
}

const questionSource = "chat/question-8cff3f4/";
export const gotoSource = "changes/goto-b3a7c04/reference-working-stacked-1797863568002/";
// Prompt and source return are supporting captures, outside the scored destinations.
export const gotoContext = new Map([
  [gotoSource + "hash-prompt.png", "Go to Line · 45#5 prompt"],
  [gotoSource + "close.png", "Go to Line · return to source"],
]);
const selectionCaptures = [
  ["mounted-insert-forward", "Visible · insert forward"],
  ["mounted-insert-backward", "Visible · insert backward"],
  ["mounted-delete-forward", "Visible · delete forward"],
  ["mounted-touch-backward", "Visible · edit backward"],
  ["dormant-insert-forward", "Hidden · insert forward"],
  ["diff-touch-backward", "Diff · edit backward"],
];

const positionScenes = [
  ["fresh", "First change"],
  ["click", "Click last change"],
  ["staged", "After staging"],
  ["insert", "After insertion"],
  ["reopen", "Reopen preview"],
  ["new", "Switch file"],
  ["close", "Return to source"],
];
const locationSource = "manager/031c9c8-follow-up/location/";
export const hintSource = locationSource + "reference-working-stacked-1797866324002/";
export const sourcePreview = locationSource + "source-working-stacked-1797866624808/";
export const gitPreview = {
  stacked: "changes/goto-preview-a0e4005/reference-stacked-stacked-1797866518658/",
  split: "changes/goto-preview-a0e4005/reference-split-split-1797866518655/",
};
function scored(
  group: string,
  folder: string,
  source: string,
  titles: Record<string, string>,
  prompt = false,
) {
  return Object.entries(titles).flatMap(([name, title]) =>
    ["chromium", "native"].map((engine): Comparison => {
      const stem = folder.replace("{engine}", engine) + "/" + name;
      const label = group + " · " + title;
      return {
        region: "scored",
        group,
        engine,
        title,
        label,
        referenceLabel: label,
        source,
        reference: name + ".png",
        file: stem + ".png",
        log: stem.replaceAll("/", "-"),
        promptOpen: prompt || name.endsWith("-prompt"),
      };
    }),
  );
}
export const comparisons: Comparison[] = [
  ...scored("Split edits", "input/{engine}", "editor/split-input/reference/", {
    "enter-forward": "Enter forward",
    "enter-backward": "Enter backward",
    "backspace-caret": "Backspace · caret",
    "paste-forward": "Paste forward",
    "indent-backward": "Indent backward",
  }),
  ...scored("Split edits", "input/lines/{engine}", "editor/split-input/lines/reference/", {
    "move-down-forward": "Move down forward",
    "delete-line-backward": "Delete line backward",
  }),
  ...scored(
    "Source",
    "source-final-{engine}",
    sourcePreview,
    { line: "Preview 120#3", origin: "Preview 7#5" },
    true,
  ),
  ...scored(
    "Git hints",
    "replica-{engine}",
    hintSource,
    {
      invalid: "Invalid · abc",
      range: "Range · 45:",
      inside: "Inside tab · 45#3",
      offset: "Offset · :1181",
    },
    true,
  ),
  ...Object.entries(gitPreview).flatMap(([mode, source]) =>
    scored(mode === "split" ? "Git split" : "Git stacked", "verified-{engine}-" + mode, source, {
      "visible-prompt": "Visible · 45#5",
      "near-prompt": "Nearby · 52:4",
      "wrap-prompt": "Wrapped · 49:100",
      hash: "Accepted · 45#5",
    }),
  ),
  ...["chromium", "native"].flatMap((engine) =>
    [
      ["thread-forward", "Thread switch"],
      ["start-forward-replaced", "Replace All"],
      ["start-forward", "Start forward"],
      ["end-backward", "End backward"],
      ["start-backward", "Start backward"],
    ].map(([name, title]): Comparison => {
      const edge = name === "start-backward" ? "edges/" : "";
      const stem = "edits/" + edge + engine + "/" + name;
      return {
        region: "status",
        title,
        log: stem.replaceAll("/", "-"),
        file: stem + ".png",
        label: "Selection · " + title,
        source: "editor/split-edits/" + edge + "reference/",
        reference: name + ".png",
        referenceLabel: "Selection · " + title,
      };
    }),
  ),
  ...["chromium", "native"].map((engine): Comparison => ({
    region: "prompt",
    title: "45#5",
    log: "",
    file: engine + "-lf/hash-prompt.png",
    source: gotoSource,
    reference: "hash-prompt.png",
    label: "Go to Line · 45#5 prompt · LF",
    referenceLabel: gotoContext.get(gotoSource + "hash-prompt.png")!,
  })),
  ...["chromium", "native"].flatMap((engine) =>
    [
      ["reopen-forward", "Reopen forward"],
      ["wheel-backward", "Wheel backward"],
      ["split-forward", "Split forward"],
      ["dormant-forward", "Hidden forward"],
      ["mounted-insert-backward", "Visible · insert backward"],
      ["mounted-insert-forward", "Visible · insert forward"],
    ].map(([name, title]): Comparison => {
      const suite = name.startsWith("mounted") ? "reload-moves" : "reload-reopen";
      return {
        region: "status",
        title,
        log: engine + "-" + name,
        file: suite + "/" + engine + "/" + name + ".png",
        label: "Selection · " + title,
        source: "editor/" + suite + "/reference/",
        reference: name + ".png",
        referenceLabel: "Selection · " + title,
      };
    }),
  ),
  ...["chromium-goto", "native-goto", "chromium-lf", "native-lf"].flatMap((folder) =>
    [
      ["high", "high", "9999"],
      ["low", "zero", "0"],
      ["negative", "last", "-1"],
      ["hash", "hash", "45#5"],
      ["offset", "offset", "::10"],
    ].map(([file, ref, title]): Comparison => ({
      region: "goto",
      title,
      log: "",
      file: folder + "/" + file + ".png",
      source: gotoSource,
      reference: ref + ".png",
      label: "Go to Line · " + title + " (destination and focus only)",
      referenceLabel: "Go to Line · " + title + " (destination and focus only)",
    })),
  ),
  ...["chat-demo", "native-question"].flatMap((folder) =>
    [
      ["question", "At rest"],
      ["question-radio-focus", "Radio focus"],
      ["question-hover", "Option hover"],
      ["question-action-hover", "Action hover"],
      ["question-action-focus", "Action focus"],
      ["question-pointer", "Pointer"],
    ].map(([name, title]): Comparison => ({
      region: "question",
      title,
      log: folder + "-" + name,
      file: folder + "/" + name + ".png",
      label: "Question · " + title + " (simulated)",
      source: questionSource,
      reference: "radio/" + name + ".png",
      referenceLabel: "Radio question · " + title,
    })),
  ),
  ...[
    ["threadbar/question", "Chromium"],
    ["threadbar/question-reload", "After reload"],
    ["native-question/question", "WebView2"],
  ].map(([name, title]): Comparison => ({
    region: "badge",
    title,
    log: name.replace("/", "-") + "-badge",
    file: name + ".png",
    label: "Input badge · " + title,
    reference: "8cff3f4/question.png",
    referenceLabel: "Question at rest",
  })),
  ...[
    ["success-detail", "Success"],
    ["success-detail-hover", "Success hover"],
    ["failed-detail", "Failure"],
    ["failed-detail-hover", "Failure hover"],
    ["failed-detail-replay", "Failure replay"],
  ].map(([log, title]): Comparison => {
    const success = log.startsWith("success");
    const reference = log.replace("-replay", "");
    return {
      region: "command",
      title,
      log,
      file: "chat-demo/" + (success ? "" : "single-") + log + ".png",
      label: "Command detail · " + title,
      source: questionSource,
      reference: (success ? "success/" : "failure/") + reference + ".png",
      referenceLabel: "Command detail · " + title.replace(" replay", ""),
    };
  }),
  ...["native", "chromium"].flatMap((engine) =>
    selectionCaptures.map(([name, title]): Comparison => ({
      region: "selection",
      title,
      log: "",
      file: "editor-moves/" + engine + "/" + name + ".png",
      label: "Selection · " + title,
      source: "editor/reload-moves/reference/",
      reference: name + ".png",
      referenceLabel: "Selection · " + title,
    })),
  ),
  ...["stacked", "split"].flatMap((mode) =>
    ["native", "chromium"].flatMap((engine) =>
      positionScenes.map(([name, title]): Comparison => {
        const fixture =
          mode === "split"
            ? "reference-split-split-1797859844876"
            : "reference-stacked-stacked-1797859844875";
        const label = `Git · ${mode} · ${title} (coordinates only)`;
        return {
          region: "position",
          title,
          log: "",
          label,
          referenceLabel: label,
          file: `${engine}-${mode}/${name}.png`,
          reference: `update-ef3b549/${fixture}/${name === "click" ? "click-last" : name}.png`,
        };
      }),
    ),
  ),
  ...["chat-demo", "native-question"].flatMap((folder) =>
    [
      ["question", "At rest"],
      ["question-pointer", "Pointer"],
      ["question-reload", "Keyboard vs pointer"],
    ].map(([name, title]): Comparison => ({
      region: "question",
      title,
      file: folder + "/" + name + ".png",
      label:
        "Question · " +
        (name === "question-reload" ? "Keyboard focus after reload" : title) +
        " (simulated)",
      log: (folder === "native-question" ? "native-" : "") + name,
      reference: "8cff3f4/" + (name === "question" ? "question" : "selected") + ".png",
      referenceLabel: name === "question" ? "Question at rest" : "Question with pointer-selected option",
    })),
  ),
  ...[
    ["message", "Message"],
    ["next", "Next operation"],
    ["replay", "Replay"],
  ].map(([state, title]): Comparison => ({
    region: "single",
    title,
    log: "between-" + state,
    file: "chat-demo/between-" + state + ".png",
    label: "Intervening message · " + title + " (simulated)",
    reference: "8cff3f4/" + (state === "replay" ? "expanded" : state) + ".png",
    referenceLabel: "Intervening message · " + title,
  })),
  ...[
    ["lone-wait", "Failure waiting"],
    ["lone-open", "Failure open"],
    ["lone-failed", "Failure done"],
    ["late-answer", "Late answer"],
    ["late-wait", "Late waiting"],
    ["late-finished", "Late finished"],
    ["late-open", "Late expanded"],
    ["hover-Approve", "Hover Approve"],
    ["hover-Decline", "Hover Decline"],
  ].map(([log, title]): Comparison => {
    const hover = log.startsWith("hover-");
    const label = hover ? title + " · controls only" : "Ordered activity · " + title;
    return {
      region: hover ? "hover" : "single",
      title,
      log,
      file: "chat-demo/" + log + ".png",
      label: label + " (simulated)",
      reference: "2a0536b/" + log + ".png",
      referenceLabel: label,
    };
  }),
  ...[
    ["read-running", "Read running"],
    ["read-live-open", "Read live detail"],
    ["read-done", "Read done"],
    ["read-answer", "Read answer"],
    ["read-finished", "Read finished"],
    ["edit-running", "Edit running"],
    ["edit-live-open", "Edit live detail"],
    ["edit-done", "Edit done"],
    ["edit-answer", "Edit answer"],
    ["edit-finished", "Edit finished"],
    ["edit-expanded", "Edit expanded"],
    ["edit-detail", "Edit detail"],
    ["edit-closed", "Edit closed"],
    ["pending", "Pending approval"],
    ["failed-wait", "Failure waiting"],
    ["failed", "Failed"],
    ["failed-open", "Failure open"],
    ["failed-detail", "Failure output"],
  ].map(([name, title]) => ({
    region: "single" as const,
    title,
    file: `chat-demo/single-${name}.png`,
    label: "Single tool · " + title + " (simulated)",
    log: "single-" + name,
    reference: `7b54dff/single-${name}.png`,
    referenceLabel: "Single tool · " + title,
  })),
  ...[
    ["whole-lines-split", "Split lines"],
    ["whole-lines-split-reopen", "Split reopened"],
    ["whole-lines-stacked-reopen", "Stacked reopened"],
    ["wrap-delete-split-reopen", "Delete reopened"],
    ["wrap-insert-split", "Wrapped insert"],
    ["wrap-delete", "Wrapped delete"],
  ].flatMap(([name, title]) =>
    ["native-hunks", "changes-hunks"].map((folder) => ({
      region: "editor" as const,
      title,
      file: folder + "/" + name + ".png",
      log: folder + "-" + name,
      label: "Git · " + title,
      reference: "7b54dff/" + name + ".png",
      referenceLabel: "Git · " + title,
    })),
  ),
  ...[
    ["running", "Running"],
    ["expanded", "Expanded"],
    ["first-pair", "First pair"],
    ["second-read", "Second read"],
    ["last", "Last tool"],
    ["answer", "Answer"],
    ["finished", "Finished"],
    ["output", "Output"],
    ["closed", "Closed"],
  ].map(([name, title]) => ({
    region: "group" as const,
    title,
    file: `chat-demo/${name}.png`,
    label: "Grouped tools · " + title + " (simulated)",
    log: "group-" + name,
    reference: `grouped/${name}.png`,
    referenceLabel: "Grouped tools · " + title,
  })),
  ...["native-hunks", "changes-hunks"].map((folder) => ({
    region: "editor" as const,
    title: folder === "native-hunks" ? "Delete · WebView2" : "Delete · Chromium",
    file: folder + "/whole-lines.png",
    label: "Git · whole-line deletions",
    log: folder + "-whole-lines",
    reference: "git/whole-lines.png",
    referenceLabel: "Git · whole-line deletions",
  })),
  ...[
    ["auto-900", "Auto · 900 stacked"],
    ["auto-901", "Auto · 901 split"],
    ["split-660", "Split · 660"],
    ["stacked-1200", "Stacked · 1200"],
    ["opened-wide", "Open wide · 1200"],
    ["split-narrow", "Narrow split · 660"],
  ].map(([name, title]) => ({
    title,
    file: "native-hunks/" + name + ".png",
    log: "",
    label: "Git · " + title + " (visual only)",
    reference: "responsive/" + name + ".png",
    referenceLabel: "Git · " + title + " (visual only)",
  })),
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
  ...(["running", "completed"] as const).map((state) => ({
    region: "activity" as const,
    title: state === "running" ? "Read running" : "Read complete",
    file: `chat-demo/read-${state}.png`,
    label: `Read ${state} (simulated)`,
    log: `read-${state}`,
    reference: `read-completion/${state}.png`,
    referenceLabel: `Read ${state} (synthetic ACP)`,
  })),
  ...(["find", "replace"] as const).map((name) => {
    const title = name === "find" ? "Find" : "Replace";
    return {
      region: "editor" as const,
      widget: name,
      title: title + " left · y86",
      file: `native-hunks/${name}-top.png`,
      label: `${title} · “import” at left, line one at y86`,
      log: name,
      reference: `find/${name}.png`,
      referenceLabel: title + " · “import” at left, line one at y86",
    };
  }),
  ...(
    [
      ["f-first-open", "Find first", "Find · first open over selection", 119, "find"],
      ["h-first-open", "Replace first", "Replace · first open over selection", 119, "replace"],
      ["from-typed", "Type “from”", "Find · typed “from”", 86, "find"],
      ["from-reopen", "Reopen", "Find · reopen “from”", 86, "find"],
      ["from-f3", "F3", "Find · F3 on “from”", 86, "find"],
      ["from-wheel", "Find wheel", "Find · wheel up", 119, "find"],
      ["from-replace-wheel", "Replace wheel", "Replace · wheel up", 148, "replace"],
    ] as const
  ).map(([name, title, label, y, widget]) => ({
    region: "editor" as const,
    widget,
    title: title + " · y" + y,
    file: `native-find/${name}.png`,
    label: label + " · line one at y" + y,
    log: name,
    reference: `find-match/${name}.png`,
    referenceLabel: label + " · line one at y" + y,
  })),
  ...["native-hunks", "changes-hunks"].map((folder) => ({
    region: "editor" as const,
    title: folder === "native-hunks" ? "Wrap · WebView2" : "Wrap · Chromium",
    file: `${folder}/wrap-punctuation.png`,
    label: "Git · punctuation wraps and full-line additions",
    log: folder + "-wrap",
    reference: "git/wrap-punctuation.png",
    referenceLabel: "Git · punctuation wraps and full-line additions",
  })),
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
    ["expanded", "Natural · y2"],
    ["expanded-top", "At top · y0"],
  ].map(([state, title]) => ({
    region: "transcript" as const,
    title,
    file: `chat-demo/partial-${state}.png`,
    label: "Earlier activity · " + title,
    log: "partial-" + state,
    reference:
      "older/" + (state === "expanded" ? "expanded-no-scroll" : state.replace("-top", "")) + ".png",
    referenceLabel: state.startsWith("expanded") ? "Expanded · " + title : title,
  })),
];

const labels: Record<string, string> = {
  "native-options/find-options.png": "Workspace Find flags · stale sibling toggle",
  "native-options/find-options-reloaded.png": "Workspace flags after reload · empty queries",
  "editor-groups/find-options.png": "Workspace Find flags · stale sibling toggle",
  "editor-groups/find-options-reloaded.png": "Workspace flags after reload · empty queries",
  "native-hunks/grow-hold-901.png": "Drag 900 to 901 · stacked",
  "native-hunks/reopen-wide.png": "Reopen at 1210 · split",
  "native-hunks/stacked-reopen.png": "Reopen stacked at 1200",
  "native-hunks/split-reopen.png": "Reopen split at 660",
  "native-hunks/wide-roundtrip-hold-901.png": "Wide round trip · 901 split",
  "chat-demo/late-replay-output.png": "Two turns · lint output reopened after restart",
  "chat-demo/between-reload.png": "Intervening message after reload",
  "chat-demo/between-resumed.png": "Intervening message after resume",
  "chat-demo/single-failed-output-replay.png": "Failed command output after reload · replica replay",
  "chat-demo/single-failed-output.png": "Failed command output · before reload",
  "chat-demo/success-output-replay.png":
    "Successful output after reload · unscored, different turn count",
  "chat-demo/success-output.png": "Successful command output",
  "chat-demo/success-output-focus.png": "Successful command output · focus",
  "threadbar/approval-reload.png": "Approval badge after reload",
  "threadbar/question-stopped.png": "Question badge after Stop",
  "native-question/answered.png": "Submitted question after reload (simulated Claude)",
  "chat-demo/late-replay.png": "Two turns · lint output closed after restart",
  "chat-demo/late-zero.png": "Two turns · lint output expanded before restart",
  "chat-demo/late-live.png": "Late command · live",
  "chat-demo/late-failure.png": "Failure after answer",
  "chat-demo/late-failure-open.png": "Failure after answer · expanded",
  "chat-demo/late-replay-open.png": "Reopened lint output · unscored",
  "review/interrupted-restore.png": "Interrupted restore",
  "review/resume-history.png": "Resume restore from Turn history",
  "native-crash/interrupted-restore.png": "Restore interrupted after two writes",
  "native-crash/recovery-confirm.png": "Confirm two writes and two additions to Undo",
  "native-crash/recovery-complete.png": "Recovery complete across four files",
  "native-crash/undo-after-reload.png": "Confirm Undo after recovery and reload",
  "native-crash/undo-complete.png": "Undo complete across four files",
  "native-dialogue/live.png": "Live reply and commentary",
  "native-dialogue/live-reload.png": "Live reply after reload",
  "native-dialogue/completed.png": "Completed reply",
  "native-dialogue/reloaded.png": "Completed reply after reload",
  "native-dialogue/expanded.png": "Expanded activity after reload",
  "native-hunks/wrap-delete-manual.png": "Wrapped deletion · manual scroll",
  "native-hunks/wrap-delete-switch.png": "Wrapped deletion · selection change",
  "native-pending/interrupted-restore.png": "Interrupted restore",
  "native-pending/pending-batch.png": "Pending restore across files",
  "native-pending/forget-attempt.png": "Forget attempt and keep an independent revert",
  "native-pending/resume-history.png": "Resume restore from Turn history",
  "native-pending/undo-after-reload.png": "Undo resumed changes after reload",
  "native-group-find/cold-find.png": "Find after switching to an unloaded file",
  "native-group-find/closed-f3.png": "F3 with Find closed",
  "native-group-find/split-find.png": "Independent Find in split editors",
  "editor-groups/split-find.png": "Independent Find in split editors",
  "chat-demo/pending.png": "Pending tool activity",
  "chat-demo/failed-wait.png": "Waiting after a tool failure",
  "chat-demo/failed.png": "Failed tool activity",
  "chat-demo/failed-replay.png": "Failed activity after reload (unscored)",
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
  "chat-demo/partial-expanded-replay.png": "Expanded conversation replay (replica self-check)",
  "chat-demo/parallel-running.png": "Overlapping commands running (simulated)",
  "chat-demo/parallel-partial.png": "Overlapping commands · partial completion",
  "chat-demo/parallel-replay.png": "Overlapping commands after reload",
  "chat-demo/unfinished-final.png": "Final answer with unfinished work",
  "native-partial/independent-revert.png": "Independent revert before restore",
  "native-partial/restore-remaining.png": "Restore remaining files",
  "native-partial/undo-owned-only.png": "Undo only files changed by restore",
  "search/stale-preview.png": "Search · Stale replacement preview",
  "search/dirty-replace.png": "Search · Replace in an unsaved file",
  "search/dirty-batch.png": "Search · Batch replacement with unsaved edits",
  "search/recovered-batch.png": "Search · Recover replacements after reload",
};

// Earlier galleries used these filenames for different transcripts.
const commandReplay: Record<string, string> = {
  "chat-demo/success-detail.png": "Command input · before restart",
  "chat-demo/success-detail-replay.png": "Command input · replay",
  "chat-demo/success-output.png": "Open output · before restart",
  "chat-demo/success-output-replay.png": "Open output · keyboard replay",
  "chat-demo/success-output-focus.png": "Command output · keyboard focus",
};
export function sceneLabel(file: string, revision?: string) {
  const scene = comparisons.find((s) => s.file === file);
  const native =
    scene?.engine === "native" ||
    /^(?:desktop|composer|extensions|explorer)\.png$|^native(?:-[^/]+)?\/|^(?:editor-moves|reload-\w+|edits(?:\/edges)?)\/native\/|^(?:gutter|fixed)-native-|^scroll-\w+-native\//.test(
      file,
    );
  const scroll = file.match(/^scroll-(staged|large)-(?:native|chromium)\/(before|after)\.png$/);
  const gutter = file.match(/^gutter-(?:native|chromium)-(split|stacked)\/(fresh|external)\.png$/);
  const timing = file.match(/^fixed-(?:native|chromium)-(truncated|working)\/scroll\.png$/);
  const gotoLabels: Record<string, string> = {
    "source-prompt": "Source · Go to Line prompt",
    dirty: "Unsaved source",
    staged: "Staged · 2 spaces",
    working: "Working · CRLF · tab size 4",
    "source-selection": "Source selection before Git preview",
    "file-menu": "File menu in Git preview",
    "hash-prompt": "Go to Line · 45#5 prompt",
  };
  const keys = file.match(/^(?:native|chromium)-check-([a-z]+)\/([\w-]+)\.png$/);
  const actions: Record<string, string> = {
    fresh: "First change",
    scroll: "After scrolling",
    "shell-ctrl-g": "Ctrl+G",
    "shell-unavailable": "Unavailable line",
    close: "Return to source",
    "shell-prompt": "Go to Line prompt",
    "shell-palette": "Command palette",
    emoji: "Emoji navigation",
    wrap: "Wrapped line",
  };
  const backward = file.match(/^(?:chromium|native)-backward\/(close|conflict|remount|restore)\.png$/);
  const source = file.match(/^(?:chromium|native)-(split|stacked)\/no-source\.png$/);
  const git = file.match(/^(?:native|chromium)-(lf|crlf)\/([\w-]+)\.png$/);
  const split = file.match(/^(?:native|chromium)-split-(3|4)\/line-(\d+)\.png$/);
  const title =
    (revision === "031c9c8" && commandReplay[file]) ||
    scene?.label ||
    (git &&
      gotoLabels[git[2]] &&
      "Git · " + (git[2] === "dirty" ? git[1].toUpperCase() + " · " : "") + gotoLabels[git[2]]) ||
    (split && "Split gutter · " + split[1] + " digits · line " + split[2]) ||
    (scroll &&
      `Compact preview · ${scroll[1]} · ${scroll[2]} ${scroll[1] === "staged" ? "unstaging" : "staging"}`) ||
    (gutter && `Gutter · ${gutter[1]} · ${gutter[2] === "fresh" ? "initial" : "after external edit"}`) ||
    (timing && "ArrowDown · " + timing[1] + " preview") ||
    gotoLabels[file.replace(/^(native|chromium)-goto\//, "").replace(/\.png$/, "")] ||
    (keys && "Git · " + keys[1] + " · " + (actions[keys[2]] ?? keys[2])) ||
    (file.startsWith("editor-moves/") &&
      file.endsWith("/conflict.png") &&
      "Selection after save conflict") ||
    (backward && "Backward selection · " + backward[1]) ||
    (source && "Git · " + source[1] + " · no source tab") ||
    labels[file.replace(/^native-search\//, "search/")] ||
    file
      .replace(/\.png$/i, "")
      .split("/")
      .map((part) => part.replace(/[-_.]+/g, " ").replace(/^./, (c) => c.toUpperCase()))
      .join(" · ");
  return (native ? "Native WebView2" : "Chromium") + " · " + title;
}

// Captures integrated from the owners' folders instead of a manager run, by the owner commit that took them.
export const ownerFolders = [
  { folder: "chat/rewind-13b7c44/", owner: "Chat", commit: "94e2abd", reference: "wc/" },
  {
    folder: "editor/selection-paint/",
    owner: "Editor",
    commit: "8a151a2",
    reference: "wcode/reference/",
  },
  { folder: "changes/whitespace-a70c7e7/", owner: "Git Changes", commit: "44dccf5", reference: "" },
  { folder: "changes/whitespace-e9868db/", owner: "Git Changes", commit: "", reference: "reference-" },
];
const ownerStates: Record<string, string> = {
  "rewind-modal": "Rewind Conversation dialog",
  "edit-modal": "Edit from Here dialog",
  "actions-hover": "Message actions · hover",
  actions: "Message actions",
  "rewind-conflict": "Rewind · restore conflict",
  "rewind-restored": "Rewind · files restored",
  "rewind-turn-history": "Turn history after rewind",
  "rewind-edit-draft": "Edit from Here · draft",
  "enter-forward": "Passive split · Enter forward",
  "indent-backward": "Passive split · Indent backward",
  "focused-selection": "Focused selection · line 7",
  "prompt-7-5": "Go to Line 7#5 · held selection",
  "terms-default": "Terms · whitespace hidden",
  "terms-show": "Terms · whitespace shown",
  "control-default": "Control · whitespace hidden",
  "spaces-show": "Spaces · whitespace shown",
  "whitespace-shown": "Staging · whitespace shown",
  "whitespace-raw": "Staging · raw changes",
};
// `file` is relative to .port/shots.
export function ownerLabel(file: string) {
  const source = ownerFolders.find((entry) => file.startsWith(entry.folder));
  const state =
    ownerStates[
      file
        .split("/")
        .at(-1)!
        .replace(/\.png$/, "")
    ];
  if (!source || !state) return undefined;
  const rest = file.slice(source.folder.length);
  const layout = rest.match(/(?:^|-)(stacked|split)\b/)?.[1];
  const title = (layout ? layout[0].toUpperCase() + layout.slice(1) + " · " : "") + state;
  if (source.reference && rest.startsWith(source.reference))
    return "Live W Code · " + source.owner + " · " + title;
  const engine = /^(?:webview2|native)\b/.test(rest)
    ? "Native WebView2"
    : rest.startsWith("replica-demo/")
      ? "Chromium demo"
      : "Chromium";
  return source.owner + " " + source.commit + " · " + engine + " · " + title;
}
const chat = "chat/rewind-13b7c44/";
const editor = "editor/selection-paint/";
const changes = "changes/whitespace-a70c7e7/";
const changesReference = "changes/whitespace-e9868db/reference-";
type OwnerComparison = {
  title: string;
  replicas: string[];
  reference: string;
  region?: { name: string; box: number[] };
  note?: string;
};
export const ownerComparisons: OwnerComparison[] = [
  ...["rewind-modal", "edit-modal"].map((name) => ({
    title: ownerStates[name],
    replicas: [chat + "chromium/" + name + ".png", chat + "webview2/" + name + ".png"],
    reference: chat + "wc/" + name + ".png",
    // Dialog boxes from replica-chromium.log, replica-webview2.log and wc.log, rounded outward.
    region: {
      name: "Dialog",
      box: name === "rewind-modal" ? [541, 250, 468, 324] : [541, 230, 468, 364],
    },
  })),
  {
    title: "Message actions",
    replicas: [chat + "chromium/actions-hover.png"],
    reference: chat + "wc/actions.png",
    note: "Chromium hovered, W Code at rest",
  },
  ...["enter-forward", "indent-backward"].map((name) => ({
    title: ownerStates[name],
    replicas: [editor + "chromium/" + name + ".png", editor + "native/" + name + ".png"],
    reference: editor + "wcode/reference/" + name + ".png",
    region: { name: "Editor", box: [331, 86, 660, 709] },
  })),
  ...[
    ["stacked", "terms-default"],
    ["stacked", "terms-show"],
    ["split", "control-default"],
    ["stacked", "spaces-show"],
  ].map(([layout, name]) => ({
    title: layout[0].toUpperCase() + layout.slice(1) + " · " + ownerStates[name],
    replicas: ["chromium", "native"].map(
      (engine) => changes + engine + "-" + layout + "/" + name + ".png",
    ),
    reference:
      changesReference +
      (layout === "split" ? "split-split-1797867727024/" : "stacked-stacked-1797867727023/") +
      name +
      ".png",
  })),
];
