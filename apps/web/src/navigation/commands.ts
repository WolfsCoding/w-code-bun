import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Blocks,
  Bug,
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
  Maximize,
  MessagesSquare,
  Minimize,
  Palette,
  PanelLeft,
  PanelRight,
  PanelTop,
  Power,
  Redo2,
  Replace,
  RotateCcwSquare,
  Save,
  Search,
  Server,
  Settings,
  Smartphone2,
  SquareDashed,
  SquarePen,
  SquareTerminal,
  SunMoon,
  TextSelect,
  Undo2,
  X,
  type Icon,
} from "@w-code/icons";
import type { Command as CommandId } from "@w-code/preferences/keymap";
import { shownKey } from "@w-code/preferences/keys";
import type { Panel } from "../app/state";
import type { Project } from "@w-code/contracts";
import type { ProjectActions } from "../app/workspace";
import type { useHistory } from "./history";

export type Action = [icon: Icon, label: string, run: () => void, hint?: string];
export type NavigationTools = {
  terminal?: { run: () => void; active: boolean };
  browser?: { run: () => void; active: boolean };
  connect?: () => void;
  usage?: () => void;
  /** Ends the app. Absent where closing the window does that. */
  quit?: () => void;
  /** Only where the window can show a custom frontend. Without one there is nothing to restore. */
  frontend?: { use: () => void; restore?: () => void };
};
export type Menu = { label: string; groups: Action[][] };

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
  history: ReturnType<typeof useHistory>;
  reopenTab?: () => void;
  maximized: boolean;
  maximizePanel: () => void;
  changeTheme: () => void;
  switchAppearance: () => void;
  /** Starts a thread that belongs to no project. */
  withoutProject?: () => void;
  /** Opens a thread in which an agent looks into a problem with W Code. */
  triage?: () => void;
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
  if (o.withoutProject)
    threads.push([
      SquareDashed,
      "New Thread without a Project",
      o.withoutProject,
      shownKey("newThreadWithoutProject"),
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
        ...(tools.quit ? [[[Power, "Quit", tools.quit]] as Action[]] : []),
      ],
    },
  ];
  if (editor) {
    const action = (icon: Icon, name: string, id: string, command: CommandId): Action => [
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
  if (thread) panels.push([Smartphone2, "Devices", () => view("Devices"), shownKey("devices")]);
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
        [
          o.maximized ? Minimize : Maximize,
          o.maximized ? "Restore Side Panel" : "Maximize Side Panel",
          o.maximizePanel,
          shownKey("maximizePanel"),
        ],
      ],
      panels,
      [
        [Palette, "Change Theme…", o.changeTheme, shownKey("theme")],
        [SunMoon, "Switch Appearance", o.switchAppearance, shownKey("cycleAppearance")],
      ],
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
      ...(o.triage ? [[[Bug, "Triage an Issue", o.triage]] as Action[]] : []),
    ],
  });
  return menus;
}
