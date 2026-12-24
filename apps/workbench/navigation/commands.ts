import { useState } from "react";
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Blocks,
  ChartNoAxesColumn,
  Command,
  Ellipsis,
  Files,
  FileSearch,
  FolderMinus,
  FolderPen,
  FolderPlus,
  GitBranch,
  Globe,
  Hash,
  Import,
  Keyboard,
  MessagesSquare,
  PanelLeft,
  PanelRight,
  PanelTop,
  Redo2,
  Replace,
  RotateCcwSquare,
  Save,
  Search,
  Server,
  Settings,
  Smartphone,
  SquarePen,
  SquareTerminal,
  TextSelect,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";
import type { Command as CommandId } from "../../../packages/preferences/keymap";
import { shownKey } from "../../../packages/preferences/keys";
import type { Panel } from "../app/state";
import type { Project, Thread } from "../../../packages/protocol";
import type { ProjectActions } from "../app/workspace";

export type Action = [icon: LucideIcon, label: string, run: () => void, hint?: string];
export type NavigationTools = {
  terminal?: { run: () => void; active: boolean };
  browser?: { run: () => void; active: boolean };
  connect?: () => void;
  usage?: () => void;
  /** Only where the window can show a custom frontend. Without one there is nothing to restore. */
  frontend?: { use: () => void; restore?: () => void };
};
export type Menu = { label: string; groups: Action[][] };

export function useThreadHistory(
  threads: Thread[],
  current: string | null,
  select: (id: string) => void,
) {
  const [history, setHistory] = useState({ ids: current === null ? [] : [current], at: 0 });
  const { ids, at } = history;
  if (current !== null && ids[at] !== current) {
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
  projects: ProjectActions;
  /** Asks which project, then runs with it. */
  pick: (title: string, run: (project: Project) => void) => void;
  tools: NavigationTools;
  /** Whether the panels that show a thread's files can open. */
  files: boolean;
  /** What needs a selected thread. Absent while none is selected. */
  thread?: {
    menu: () => void;
    goToFile: () => void;
    goToLine?: () => void;
    editor?: { save: () => void; close: () => void; run: (command: string) => void };
  };
  switchThread: () => void;
  importThreads: () => void;
  view: (panel: Panel) => void;
  toggleLeft: () => void;
  toggleRight: () => void;
  history: ReturnType<typeof useThreadHistory>;
  reopenTab?: () => void;
  commands: () => void;
  shortcuts: () => void;
};
export function navigationMenus(o: Options): Menu[] {
  const { projects, tools, thread, history, view } = o;
  const editor = thread?.editor;
  const some = projects.list.length > 0;
  const threads: Action[] = [
    [SquarePen, "New Thread", () => projects.newThread(), shownKey("newThread")],
  ];
  if (some)
    threads.push([
      FolderPen,
      "New Thread in…",
      () => o.pick("New thread in project", (p) => projects.newThread(p.id)),
    ]);
  threads.push([Import, "Import Conversations…", o.importThreads]);
  const file: Action[] = [[FolderPlus, "Add Project…", projects.add, shownKey("addProject")]];
  if (some)
    file.push([
      FolderMinus,
      "Remove Project…",
      () => o.pick("Remove project", (p) => projects.remove(p.id)),
    ]);
  const menus: Menu[] = [
    {
      label: "File",
      groups: [
        threads,
        file,
        ...(editor
          ? [
              [
                [Save, "Save", editor.save, shownKey("save")],
                [X, "Close Editor", editor.close, shownKey("closeEditor")],
              ] as Action[],
            ]
          : []),
        [[Settings, "Settings", () => view("Settings"), shownKey("settings")]],
      ],
    },
  ];
  if (editor) {
    const action = (icon: LucideIcon, name: string, id: string, command: CommandId): Action => [
      icon,
      name,
      () => editor.run(id),
      shownKey(command),
    ];
    menus.push(
      {
        label: "Edit",
        groups: [
          [action(Undo2, "Undo", "undo", "undo"), action(Redo2, "Redo", "redo", "redo")],
          [
            action(Search, "Find", "actions.find", "find"),
            action(Replace, "Replace", "editor.action.startFindReplaceAction", "replace"),
          ],
        ],
      },
      {
        label: "Selection",
        groups: [[action(TextSelect, "Select All", "editor.action.selectAll", "selectAll")]],
      },
    );
  }
  const panels: Action[] = [];
  if (thread)
    panels.push([MessagesSquare, "Conversation", () => view("Threads"), shownKey("conversation")]);
  if (o.files)
    panels.push(
      [Files, "Thread Files", () => view("Explorer"), shownKey("explorer")],
      [Search, "Search in Files", () => view("Search"), shownKey("search")],
      [GitBranch, "Git Changes", () => view("Source Control"), shownKey("changes")],
    );
  if (thread) panels.push([Smartphone, "Devices", () => view("Devices"), shownKey("devices")]);
  panels.push([Blocks, "Extensions", () => view("Extensions"), shownKey("extensions")]);
  if (tools.browser) panels.push([Globe, "Browser", tools.browser.run, shownKey("browser")]);
  if (tools.connect) panels.push([Server, "W Connect", tools.connect, shownKey("connect")]);
  if (tools.usage) panels.push([ChartNoAxesColumn, "Usage", tools.usage, shownKey("usage")]);
  const find: Action[] = [[Command, "Command Palette…", o.commands, shownKey("palette")]];
  if (thread) find.push([FileSearch, "Go to File…", thread.goToFile, shownKey("quickOpen")]);
  const frontend: Action[] = [];
  if (tools.frontend) frontend.push([PanelTop, "Use Custom Frontend…", tools.frontend.use]);
  if (tools.frontend?.restore)
    frontend.push([Undo2, "Restore Bundled Frontend", tools.frontend.restore]);
  menus.push({
    label: "View",
    groups: [
      find,
      [
        [PanelLeft, "Toggle Thread Sidebar", o.toggleLeft, shownKey("sidebar")],
        [PanelRight, "Toggle Side Panel", o.toggleRight, shownKey("panel")],
      ],
      panels,
      ...(frontend.length ? [frontend] : []),
    ],
  });
  const go: Action[] = [];
  if (history.back) go.push([ArrowLeft, "Back", history.back, shownKey("back")]);
  if (history.forward) go.push([ArrowRight, "Forward", history.forward, shownKey("forward")]);
  if (o.reopenTab) go.push([RotateCcwSquare, "Reopen Closed Tab", o.reopenTab, shownKey("reopenTab")]);
  go.push([ArrowLeftRight, "Switch Thread…", o.switchThread, shownKey("switchThread")]);
  if (thread) go.push([Ellipsis, "Thread Actions…", thread.menu]);
  const goToLine = thread?.goToLine ?? (editor && (() => editor.run("editor.action.gotoLine")));
  if (goToLine) go.push([Hash, "Go to Line…", goToLine, shownKey("goToLine")]);
  menus.push({ label: "Go", groups: [go] });
  if (tools.terminal)
    menus.push({
      label: "Terminal",
      groups: [[[SquareTerminal, "Toggle Thread Terminal", tools.terminal.run, shownKey("terminal")]]],
    });
  menus.push({
    label: "Help",
    groups: [
      [
        [Keyboard, "Keyboard Shortcuts", o.shortcuts],
        [Command, "Show All Commands", o.commands, shownKey("palette")],
      ],
    ],
  });
  return menus;
}
