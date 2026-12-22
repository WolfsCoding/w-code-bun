import { useState } from "react";
import type { Panel } from "../state";
import type { Thread } from "../../../packages/protocol";
import type { Projects } from "./projects";

export type Action = [label: string, run: () => void, hint?: string];
export type NavigationTools = {
  terminal?: { run: () => void; active: boolean };
  connect?: () => void;
  usage?: { run: () => void; percent?: number; hidden?: boolean };
};
export type Menu = { label: string; groups: Action[][] };

// Show only local records. The CLI may omit usage, and a fork may share history
// with its parent, so never infer an account total or quota from these rows.
export function projectUsage(threads: Thread[], select: (id: string) => void): Action[] {
  return threads.map((thread) => {
    let tokens: number | undefined;
    let replies = 0;
    for (const message of thread.messages) {
      if (message.role !== "assistant") continue;
      if (message.text) replies++;
      const usage = (message as { usage?: { input: number; output: number } }).usage;
      if (usage) tokens = (tokens ?? 0) + usage.input + usage.output;
    }
    const count =
      tokens === undefined
        ? replies + (replies === 1 ? " reply" : " replies")
        : tokens.toLocaleString() + " reported tokens";
    return [
      thread.title,
      () => select(thread.id),
      (thread.provider === "codex" ? "Codex" : "Claude Code") + " · " + count,
    ];
  });
}

export function useThreadHistory(threads: Thread[], current: string, select: (id: string) => void) {
  const [history, setHistory] = useState({ ids: [current], at: 0 });
  const { ids, at } = history;
  if (ids[at] !== current) {
    const next = [...ids.slice(0, at + 1), current].slice(-100);
    setHistory({ ids: next, at: next.length - 1 });
  }
  function target(direction: number) {
    for (let i = at + direction; i >= 0 && i < ids.length; i += direction) {
      if (ids[i] === current || !threads.some((t) => t.id === ids[i])) continue;
      return () => {
        setHistory({ ids, at: i });
        select(ids[i]);
      };
    }
  }
  return { back: target(-1), forward: target(1) };
}

type Options = {
  projects: Projects;
  tools: NavigationTools;
  create: () => void;
  threadMenu: () => void;
  switchThread: () => void;
  view: (panel: Panel) => void;
  toggleLeft: () => void;
  toggleRight: () => void;
  history: ReturnType<typeof useThreadHistory>;
  newFile: () => void;
  goToLine?: () => void;
  editor?: { save: () => void; close: () => void; run: (command: string) => void };
  commands: () => void;
  goToFile: () => void;
  shortcuts: () => void;
};
export function navigationMenus(o: Options): Menu[] {
  const { projects, tools, editor, history, view } = o;
  const file: Action[] = [
    ["New File…", o.newFile],
    ["Select Projects…", projects.chooseProject, "Ctrl+O"],
  ];
  if (projects.add) file.push(["Add Project…", projects.add]);
  const menus: Menu[] = [
    {
      label: "File",
      groups: [
        [
          ["New Thread", o.create, "Ctrl+N"],
          ["New Thread in…", projects.newThreadIn],
        ],
        file,
        ...(editor
          ? [
              [
                ["Save", editor.save, "Ctrl+S"],
                ["Close Editor", editor.close],
              ] as Action[],
            ]
          : []),
        [["Settings", () => view("Settings"), "Ctrl+,"]],
      ],
    },
  ];
  if (editor) {
    const action = (name: string, id: string, hint?: string): Action => [
      name,
      () => editor.run(id),
      hint,
    ];
    menus.push(
      {
        label: "Edit",
        groups: [
          [action("Undo", "undo", "Ctrl+Z"), action("Redo", "redo", "Ctrl+Y")],
          [
            action("Find", "actions.find", "Ctrl+F"),
            action("Replace", "editor.action.startFindReplaceAction", "Ctrl+H"),
          ],
        ],
      },
      { label: "Selection", groups: [[action("Select All", "editor.action.selectAll", "Ctrl+A")]] },
    );
  }
  const panels: Action[] = [
    ["Conversation", () => view("Threads")],
    ["Thread Files", () => view("Explorer"), "Ctrl+Shift+E"],
    ["Search in Files", () => view("Search"), "Ctrl+Shift+F"],
    ["Git Changes", () => view("Source Control"), "Ctrl+Shift+G"],
    ["Extensions", () => view("Extensions"), "Ctrl+Shift+X"],
  ];
  if (tools.connect) panels.push(["W Connect", tools.connect]);
  if (tools.usage) panels.push(["Provider Usage", tools.usage.run, "Ctrl+U"]);
  menus.push({
    label: "View",
    groups: [
      [
        ["Command Palette…", o.commands, "Ctrl+Shift+P"],
        ["Go to File…", o.goToFile, "Ctrl+P"],
      ],
      [
        ["Toggle Thread Sidebar", o.toggleLeft, "Ctrl+B"],
        ["Toggle Side Panel", o.toggleRight, "Ctrl+Alt+B"],
      ],
      panels,
    ],
  });
  const go: Action[] = [];
  if (history.back) go.push(["Back", history.back, "Ctrl+["]);
  if (history.forward) go.push(["Forward", history.forward, "Ctrl+]"]);
  go.push(["Switch Thread…", o.switchThread], ["Thread Actions…", o.threadMenu]);
  const goToLine = o.goToLine ?? (editor && (() => editor.run("editor.action.gotoLine")));
  if (goToLine) go.push(["Go to Line…", goToLine, "Ctrl+G"]);
  menus.push({ label: "Go", groups: [go] });
  if (tools.terminal)
    menus.push({
      label: "Terminal",
      groups: [[["Toggle Thread Terminal", tools.terminal.run, "Ctrl+J"]]],
    });
  menus.push({
    label: "Help",
    groups: [
      [
        ["Keyboard Shortcuts", o.shortcuts],
        ["Show All Commands", o.commands, "Ctrl+Shift+P"],
      ],
    ],
  });
  return menus;
}
