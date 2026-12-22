import { Fragment, useEffect, useRef, useState, type MouseEvent } from "react";
import { TerminalButton, TerminalPanel, useTerminal } from "./terminal";
import { createRoot } from "react-dom/client";
import {
  Search,
  GitBranch,
  GitFork,
  X,
  FolderOpen,
  Command,
  FilePlus2,
  Files,
  SquarePen,
} from "lucide-react";
import { EditorGroups } from "./editorGroups";
import { groupsOf, updateGroups, type GroupAction } from "../../packages/editor/groups";
import { editDirtyBuffers, type BufferEdit } from "../../packages/editor/bufferEdits";
import {
  runEditorAction,
  closeFile,
  confirmEditorRead,
  revealLine,
  getEditorIndentation,
  getEditorEol,
} from "../../packages/editor";
import { available, type Extension } from "../../packages/extensions";
import type { Info, Thread, State, Repo } from "../../packages/protocol";
import { initial, createThread, language, nameOf, positionLabel, type Panel } from "./state";
import { Chat, type ChatHandle } from "./chat/Chat";
import { Announcer } from "./chat/Announcer";
import { isPending } from "./chat/display";
import { useChatRuns } from "./chat/useChatRuns";
import { useAutoSettle } from "./threadbar/useAutoSettle";
import { Sidebar } from "./threadbar/Sidebar";
import { placement } from "./threadbar/model";
import { Panels } from "./panels";
import { Palette, type WorkbenchDialog, type Action } from "./dialogs";
import { ChangesDiff, type DiffMetadata, type Review } from "./changes-diff";
import type { GoToDiff } from "./changes-keys";
import type { DiffPosition } from "./changes-layout";
import { useExplorerActions } from "./explorer/useExplorerActions";
import { reconcileThread } from "./explorer/tabs";
import { call } from "./api";
import { Worktrees } from "./Worktrees";
import { IssuesPage } from "./issues/IssuesPage";
import type { IssueRef } from "../../packages/issues/types";
import { Settings as SettingsDialog } from "./settings/Settings";
import { appearance } from "./settings/look";
import { PreferencesContext } from "./settings/context";
import { chord, useSettings } from "./settings/preferences";
import { paletteVars } from "./themes/palette";
import { threadAlert } from "./settings/notifications";
import {
  binding,
  commands as bindings,
  freshThreadDefaults,
  type Command as CommandId,
} from "../../packages/preferences";

import { ActivityRail, Titlebar } from "./navigation";
import {
  navigationMenus,
  projectUsage,
  useThreadHistory,
  type NavigationTools,
} from "./navigation/commands";
import { useProjects } from "./navigation/projects";
import { fileDialog } from "./navigation/fileDialog";
import { TurnReview, SaveConflict, type Conflict } from "./Review";
import { Tooltip } from "./ui/Tooltip";
import { PullRequests } from "./pulls";
import type { PullLink, PullRef } from "../../packages/pulls/model";

type BufferState = { text: string; saved: string; version: string };

function Workbench({ info: initialInfo }: { info: Info }) {
  const [providers, detected] = useState(initialInfo.providers);
  const info = providers === initialInfo.providers ? initialInfo : { ...initialInfo, providers };
  const [state, set] = useState(() => {
    const state = initial(info);
    if (!info.state && info.worktreeDraft) {
      state.threads[0].draft = info.worktreeDraft;
      state.threads[0].access = "approval-required";
    }
    return state;
  });
  const [visited, remember] = useState<Panel[]>([]);
  const [panel, switchPanel] = useState<Panel>("Threads");
  const [searchRequest, focusSearch] = useState({ replace: false });
  const [issue, selectIssue] = useState<IssueRef>();
  const [pullTarget, setPullTarget] = useState<PullRef | null>(null);
  const [repo, setRepo] = useState<Repo>({ branch: "", changes: [] });
  const [review, setReview] = useState<Review | null>(null);
  const [revision, rev] = useState(0);
  const [buffers, update] = useState<Record<string, BufferState>>(info.state?.recovery ?? {});
  const latestBuffers = useRef(buffers);
  latestBuffers.current = buffers;
  const [errors, readError] = useState<Record<string, string>>({});
  const [position, cursor] = useState("1:1");
  const [reviewPosition, setReviewPosition] = useState<DiffPosition | null>(null);
  const [reviewMetadata, setReviewMetadata] = useState<DiffMetadata | null>(null);
  const goToDiff = useRef<GoToDiff | null>(null);
  const chat = useRef<ChatHandle>(null);
  const [dialog, show] = useState<WorkbenchDialog | null>(null);
  const [notice, notify] = useState("");
  const [historyId, reviewTurn] = useState<string>();
  const [conflict, compare] = useState<Conflict>();
  const [worktreesOpen, showWorktrees] = useState(false);
  const hasWorktrees = info.worktrees && !!repo.branch;
  const [left, sidebar] = useState(() => {
    const startup = info.preferences?.device.startSidebar ?? "auto";
    return startup === "auto" ? innerWidth >= 980 : startup === "open";
  });
  const pullsOpen = panel === "Pull Requests";
  const [right, rightPane] = useState(true);
  const [widths, resize] = useState([
    Math.min(322, innerWidth * 0.208),
    Math.min(555, innerWidth * 0.329),
  ]);
  const t = state.threads.find((item) => item.id === state.current)!;
  const active = t.active;
  const file = Object.hasOwn(buffers, active) ? buffers[active] : undefined;
  const statusPath = review ? review.path : file && active;
  const metadata = review
    ? reviewMetadata
    : file && {
        eol: getEditorEol(active, file.text) === "\r\n" ? "CRLF" : "LF",
        indentation: getEditorIndentation(active, file.text).label,
      };
  const dirty = (path: string) => buffers[path]?.text !== buffers[path]?.saved;
  const requestedLine = useRef<{ path: string; line: number; column?: number; length?: number } | null>(
    null,
  );
  const report = (e: unknown) => notify(e instanceof Error ? e.message : String(e));
  const change = (patch: Partial<State>) => set((s) => ({ ...s, ...patch }));
  const settings = useSettings(info, state, change, report);
  const { preferences } = settings;
  const terminal = useTerminal(info, t.id, preferences.confirmTerminalClose);
  const activeThread = useRef({ id: t.id, preferences });
  activeThread.current = { id: t.id, preferences };
  const hint = (id: CommandId) => binding(preferences, id);
  function patch(p: Partial<Thread> | ((thread: Thread) => Partial<Thread>), id = t.id) {
    set((s) => ({
      ...s,
      threads: s.threads.map((x) =>
        x.id === id ? { ...x, ...(typeof p === "function" ? p(x) : p) } : x,
      ),
    }));
  }
  function view(name: Panel, replace = false) {
    if (name === "Settings") {
      show(null);
      settings.setOpen(true);
      return;
    }
    if (name === "Search") focusSearch({ replace });
    if (name !== "Source Control") setReview(null);
    if (name === "Issues" || name === "Pull Requests") {
      if (matchMedia("(max-width: 850px)").matches) sidebar(false);
      switchPanel(name);
      return;
    }
    if (name !== "Threads") remember((old) => (old.includes(name) ? old : [...old, name]));
    switchPanel(name);
    rightPane(true);
  }
  useEffect(() => {
    const showIssues = () => view("Issues");
    window.addEventListener("wcb:open-issues", showIssues);
    return () => window.removeEventListener("wcb:open-issues", showIssues);
  }, []);
  function showPulls(target: PullRef | null | undefined) {
    if (target === undefined) return view("Threads");
    setPullTarget(target);
    view("Pull Requests");
  }
  useEffect(() => {
    const show = (event: Event) => showPulls((event as CustomEvent<PullRef>).detail ?? null);
    window.addEventListener("wcb:open-pulls", show);
    return () => window.removeEventListener("wcb:open-pulls", show);
  }, []);
  function select(id: string) {
    const target = state.threads.find((item) => item.id === id);
    if (!target) return;
    if (
      target.unread ||
      target.archivedAt ||
      (target.snoozedUntil && target.snoozedUntil <= Date.now())
    ) {
      patch(
        {
          unread: false,
          ...(target.archivedAt ? placement("Active", Date.now()) : {}),
          ...(target.snoozedUntil && target.snoozedUntil <= Date.now()
            ? { snoozedUntil: undefined }
            : {}),
        },
        id,
      );
    }
    change({ current: id });
    view("Threads");
  }
  function create(fork = false, source = t, through?: number) {
    const next = createThread(source.provider, fork ? source : undefined);
    if (fork && through !== undefined) next.messages = next.messages.slice(0, through + 1);
    if (!fork) {
      Object.assign(next, freshThreadDefaults(t, preferences));
    }
    if (fork || preferences.reuseTabs) {
      next.editorGroups = source.editorGroups;
      next.activeGroup = source.activeGroup;
    }
    set((s) => ({ ...s, threads: [next, ...s.threads], current: next.id }));
    view("Threads");
  }
  function pullDraft(link: PullLink, draft: string) {
    const next = {
      ...createThread(t.provider),
      access: preferences.defaultAccess,
      model: t.model,
      effort: t.effort,
      tabs: t.tabs,
      active: t.active,
      title: "#" + link.number + " " + link.title,
      pullRequests: [link],
      draft,
    };
    set((s) => ({ ...s, threads: [next, ...s.threads], current: next.id }));
    view("Threads");
  }
  const gitRequest = useRef(0);
  const refresh = async () => {
    const request = ++gitRequest.current;
    rev((x) => x + 1);
    try {
      const current = await call("git");
      if (request === gitRequest.current) setRepo(current);
    } catch (error) {
      if (request === gitRequest.current) report(error);
    }
  };
  useEffect(() => {
    refresh();
    if (!info.state)
      call("list", "")
        .then((entries) => {
          const welcome = entries.find((e) => e.name.toLowerCase() === "readme.md" && !e.directory);
          if (welcome)
            patch((prev) => (prev.tabs.length ? {} : { active: welcome.path, tabs: [welcome.path] }));
        })
        .catch(report);
  }, []);
  const { providerCheckSeconds, gitFetchSeconds } = preferences;
  useEffect(() => {
    if (!providerCheckSeconds) return;
    const check = () => void call("checkProviders").then(detected, () => {});
    const timer = setInterval(check, providerCheckSeconds * 1000);
    return () => clearInterval(timer);
  }, [providerCheckSeconds]);
  useEffect(() => {
    if (!gitFetchSeconds || !repo.branch) return;
    let active = true;
    let fetching = false;
    async function fetchRemote() {
      if (fetching) return;
      fetching = true;
      const request = gitRequest.current;
      // Being offline is not worth a notice. The next round tries again.
      const next = await call("fetchRemote").catch(() => undefined);
      fetching = false;
      if (next && active && request === gitRequest.current)
        setRepo((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    }
    void fetchRemote();
    const timer = setInterval(fetchRemote, gitFetchSeconds * 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [gitFetchSeconds, repo.branch]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(""), 4800);
    return () => clearTimeout(timer);
  }, [notice]);
  const writes = useRef(Promise.resolve());
  useEffect(() => {
    const timer = setTimeout(() => {
      const recovery = Object.fromEntries(Object.entries(buffers).filter(([, b]) => b.text !== b.saved));
      writes.current = writes.current
        .then(async () => {
          await call("persist", { ...state, recovery });
        })
        .catch(report);
    }, 120);
    return () => clearTimeout(timer);
  }, [state, buffers]);
  const visibleFiles = JSON.stringify([
    ...new Set(
      groupsOf(t)
        .map((group) => group.active)
        .filter(Boolean),
    ),
  ]);
  useEffect(() => {
    readError({});
    let alive = true;
    for (const path of JSON.parse(visibleFiles) as string[]) {
      if (dirty(path)) continue;
      call("read", path)
        .then((data) => {
          if (!alive) return;
          confirmEditorRead(path, data.text);
          update((b) => {
            const old = Object.hasOwn(b, path) ? b[path] : undefined;
            return old && (old.version === data.version || old.text !== old.saved)
              ? b
              : { ...b, [path]: { ...data, saved: data.text } };
          });
        })
        .catch((e) => {
          if (alive) {
            readError((errors) => ({ ...errors, [path]: e.message }));
            if (Object.hasOwn(buffers, path)) report(e);
          }
        });
    }
    return () => {
      alive = false;
    };
  }, [visibleFiles, revision, t.id]);
  useEffect(() => {
    const target = requestedLine.current;
    if (target && file && target.path === active) {
      requestedLine.current = null;
      requestAnimationFrame(() => revealLine(target.line, target.column, target.length));
    }
  }, [active, t.activeGroup, !!file]);
  const explorer = useExplorerActions({
    root: info.root,
    thread: t,
    threads: state.threads,
    buffers,
    set,
    update,
    patch,
    open,
    release: closeFile,
    chat: () => view("Threads"),
  });
  const windowsPaths = info.root.includes("\\");
  const pathKey = (path: string) => (windowsPaths ? path.toLowerCase() : path);
  const unsaved = new Set(
    historyId === undefined ? [] : Object.keys(buffers).filter(dirty).map(pathKey),
  );
  function checkpointChanged(removed: string[]) {
    if (removed.length) {
      const deleted = new Set(removed.map(pathKey));
      const paths = Object.keys(buffers).filter((path) => deleted.has(pathKey(path)));
      update((old) => {
        const next = { ...old };
        for (const path of paths) delete next[path];
        return next;
      });
      set((s) => ({
        ...s,
        threads: s.threads.map((thread) =>
          thread.tabs
            .filter((path) => deleted.has(pathKey(path)))
            .reduce(
              (t, path) => reconcileThread(t, { kind: "delete", path, directory: false }, windowsPaths),
              thread,
            ),
        ),
      }));
      setTimeout(() => paths.forEach(closeFile), 0);
    }
    explorer.reveal();
    void refresh();
  }
  function dispatch(action: GroupAction) {
    if (action.type === "open") setReview(null);
    patch((thread) => ({
      ...updateGroups(thread, action),
      ...("path" in action && action.type !== "view" && action.path === thread.preview
        ? { preview: undefined }
        : {}),
    }));
  }
  function open(path: string, line?: number, column?: number, length?: number) {
    explorer.reveal();
    if (line && path === active && file) revealLine(line, column, length);
    else requestedLine.current = line ? { path, line, column, length } : null;
    dispatch({ type: "open", path });
  }
  // W Code opens to the side in the group right of the active one, or in a new group.
  function openToSide(path: string, line?: number, column?: number) {
    const groups = groupsOf(t);
    const at = Math.max(
      0,
      groups.findIndex((g) => g.id === t.activeGroup),
    );
    const source = groups[at];
    explorer.reveal();
    requestedLine.current = line ? { path, line, column } : null;
    if (groups[at + 1]) return dispatch({ type: "open", id: groups[at + 1].id, path });
    if (!source.active) return dispatch({ type: "open", path });
    const id = crypto.randomUUID();
    dispatch({ type: "split", id: source.id, newId: id });
    dispatch({ type: "open", id, path });
    if (source.active !== path) dispatch({ type: "close", id, path: source.active });
  }
  function closeTab(path: string, group: string, force = false) {
    const anotherGroup = groupsOf(t).some((g) => g.id !== group && g.tabs.includes(path));
    const shared = anotherGroup || state.threads.some((x) => x.id !== t.id && x.tabs.includes(path));
    if (dirty(path) && !force && !anotherGroup) {
      show({
        title: "Save changes to " + nameOf(path) + "?",
        description:
          "Discarding changes to " + path + " removes your edits" + (shared ? " in all threads." : "."),
        cancelLabel: "Keep editing",
        confirmLabel: "Discard edits",
        destructive: true,
        onConfirm: () => {
          if (shared) update((b) => ({ ...b, [path]: { ...b[path], text: b[path].saved } }));
          closeTab(path, group, true);
        },
        secondary: [
          "Save and close",
          async () => {
            await saveBuffer(path, group);
          },
        ],
      });
      return;
    }
    dispatch({ type: "close", id: group, path });
    if (!shared) {
      update((b) => {
        const next = { ...b };
        delete next[path];
        return next;
      });
      setTimeout(() => closeFile(path), 0);
    }
  }
  function edit(text: string, path = active) {
    if (t.preview === path) patch({ preview: undefined });
    update((b) => ({ ...b, [path]: { ...b[path], text } }));
  }
  function applySearchEdits(edits: BufferEdit[]) {
    editDirtyBuffers(edits, latestBuffers.current);
    update((prior) => {
      const next = { ...prior };
      for (const { path, after } of edits) next[path] = { ...prior[path], text: after };
      return next;
    });
  }
  async function saveBuffer(path: string, group?: string) {
    const buffer = buffers[path];
    try {
      const { version } = await call("save", path, buffer.text, buffer.version);
      update((b) => (b[path] ? { ...b, [path]: { ...b[path], saved: buffer.text, version } } : b));
      if (group) closeTab(path, group, true);
      refresh();
    } catch (e) {
      if (!(e instanceof Error && e.message.startsWith("Conflict:"))) throw e;
      const disk = await call("read", path);
      compare({ path, group, local: buffer.text, disk });
    }
  }
  function save() {
    if (review) {
      notify("Git previews are read-only. Close the preview to save the source.");
      return;
    }
    if (file && dirty(active)) void saveBuffer(active).catch(report);
  }
  function reload(force = false) {
    if (!force && dirty(active)) {
      show({
        title: "Discard changes to " + nameOf(active) + "?",
        description: "Reloading " + active + " from disk will replace your unsaved edits.",
        destructive: true,
        confirmLabel: "Discard and reload",
        onConfirm: () => reload(true),
      });
      return;
    }
    const read = call("read", active).then((data) =>
      update((b) => ({ ...b, [active]: { ...data, saved: data.text } })),
    );
    if (force) return read;
    void read.catch(report);
  }
  function newFile() {
    show({
      title: "New file path, e.g. src/index.ts",
      items: [],
      submit: (path) =>
        call("save", path, "", null)
          .then(() => {
            open(path);
            refresh();
          })
          .catch(report),
    });
  }
  function activate(ext: Extension) {
    if (!file) {
      notify("Open a file first");
      return;
    }
    if ("prompt" in ext) {
      patch({ draft: [t.draft, ext.prompt + "\nFile: " + active].filter(Boolean).join("\n\n") });
      view("Threads");
      return;
    }
    try {
      edit(
        ext.id === "trim"
          ? file.text.replace(/[ \t]+$/gm, "")
          : JSON.stringify(JSON.parse(file.text), null, 2) + "\n",
      );
    } catch (e) {
      report(e);
    }
  }
  const { status, requests, send, respond } = useChatRuns(
    state,
    set,
    patch,
    refresh,
    report,
    (id, message) => {
      const current = activeThread.current;
      if (document.hasFocus()) {
        if (current.preferences.notifications && current.id !== id) notify(message);
      } else {
        try {
          threadAlert(current.preferences, message, id, () => select(id));
        } catch (error) {
          report(error);
        }
      }
    },
    info.activeTurns,
  );
  useAutoSettle(state, set, status, preferences);
  const activity = status[t.id];
  const windowTitle = [
    ...(preferences.announceTitle
      ? [activity && (isPending(activity) ? activity : "Working"), t.title]
      : []),
    "W Code Bun",
  ]
    .filter(Boolean)
    .join(" - ");
  useEffect(() => {
    document.title = windowTitle;
    if (info.desktop) call("windowTitle", windowTitle).catch(report);
  }, [windowTitle]);
  async function removeThread(id: string) {
    await call("forgetThread", id);
    set((s) => {
      const threads = s.threads
        .filter((x) => x.id !== id)
        .map((x) => (x.parent === id ? { ...x, parent: undefined } : x));
      if (s.current !== id) return { ...s, threads };
      const next = threads.find((x) => !x.settled) ?? createThread(t.provider);
      return {
        ...s,
        threads: threads.includes(next) ? threads : [next, ...threads],
        current: next.id,
      };
    });
  }
  function confirmAction(ask: boolean, title: string, action: () => void) {
    if (ask)
      show({
        title: title + "?",
        items: [
          ["Cancel", () => {}],
          [title, action],
        ],
      });
    else action();
  }
  const menuOpen = !!(dialog && "anchor" in dialog && dialog.anchor);
  function threadMenu(event?: MouseEvent<HTMLButtonElement>) {
    if (event && menuOpen) return show(null);
    show({
      anchor: event?.currentTarget,
      keyboard: event?.detail === 0,
      title: "Thread actions",
      items: [
        ...(t.issues ?? []).map((link): Action => [
          `Issue #${link.number} · ${link.title}`,
          () => {
            selectIssue(link);
            view("Issues");
          },
        ]),
        ["Fork thread with context", () => create(true)],
        ["Link pull request…", () => showPulls(null)],
        ["Turn history", () => reviewTurn("")],
        ...(t.pullRequests ?? []).map(
          (link) => ["#" + link.number + " " + link.title, () => showPulls(link), "Linked"] as Action,
        ),
        [
          "Rename thread",
          () =>
            show({
              title: "Thread title",
              items: [],
              value: t.title,
              submit: (title) => patch({ title }),
            }),
        ],
        [
          t.pinned ? "Unpin thread" : "Pin thread",
          () =>
            confirmAction(t.pinned && preferences.confirmUnpin, "Unpin thread", () =>
              patch(placement(t.pinned ? "Active" : "Pinned", Date.now())),
            ),
        ],
        ...(status[t.id]
          ? []
          : [
              [
                t.settled ? "Restore thread" : "Settle thread",
                () =>
                  confirmAction(!t.settled && preferences.confirmArchive, "Settle thread", () => {
                    patch(placement(t.settled ? "Active" : "Settled", Date.now()));
                    if (!t.settled) {
                      const other = state.threads.find(
                        (x) => x.id !== t.id && !x.settled && !x.archivedAt,
                      );
                      other ? select(other.id) : create();
                    }
                  }),
              ] as Action,
            ]),
        ...(t.parent && !status[t.id] && t.messages.at(-1)?.role === "assistant"
          ? [
              [
                "Copy reply into parent draft",
                () => {
                  const text = t.messages.at(-1)!.text;
                  patch(
                    (parent) => ({
                      draft: [parent.draft, "Review this reply from " + t.title + ":\n" + text]
                        .filter(Boolean)
                        .join("\n\n"),
                    }),
                    t.parent,
                  );
                  select(t.parent!);
                },
              ] as Action,
            ]
          : []),
        ...(!status[t.id]
          ? [["Start fresh provider session", () => patch({ sessionId: undefined })] as Action]
          : []),
      ],
    });
  }
  const fullChat = right && panel === "Threads" && !t.tabs.length;
  const projects = useProjects({
    info,
    preferences,
    threads: state.threads,
    create: () => create(),
    explore: () => view("Explorer"),
    show,
    report,
  });
  const { chooseProject } = projects;
  const history = useThreadHistory(state.threads, t.id, select);
  const tools: NavigationTools = {
    terminal: terminal.profiles.length
      ? { run: terminal.toggle, active: terminal.drawer.open }
      : undefined,
    connect: () => view("W Connect"),
    usage: {
      hidden: preferences.hiddenNavigationEntries.includes("usage"),
      run: () =>
        show({ title: "Provider usage in " + info.name, items: projectUsage(state.threads, select) }),
    },
  };
  const toggleLeft = () => sidebar(!left);
  const toggleRight = () => rightPane(!right);
  useEffect(() => {
    if (info.newThread && info.state) create();
  }, []);
  const switchThread = () =>
    show({
      title: "Switch thread",
      items: state.threads
        .filter((thread) => !thread.settled)
        .map((thread) => [
          thread.title,
          () => select(thread.id),
          thread.id === t.id ? "Current" : info.name,
        ]),
    });
  function goToReviewLine() {
    show({
      title: "Go to Line/Column…",
      items: [],
      resolve: (value) =>
        goToDiff.current?.resolve(value) ?? { hint: "Line unavailable in this preview" },
      preview: (value) => goToDiff.current?.preview(value),
      submit: (value) => {
        const go = goToDiff.current;
        if (!go) return notify("Line unavailable in this preview");
        const { target, hint } = go.resolve(value);
        if (!target) return notify(hint);
        if (!go(target.line, target.column)) notify("Line unavailable in this preview");
      },
    });
  }
  const reviewLine = review && reviewPosition ? goToReviewLine : undefined;
  const menus = navigationMenus({
    projects,
    tools,
    view,
    history,
    newFile,
    commands,
    threadMenu,
    switchThread,
    toggleLeft,
    toggleRight,
    create: () => create(),
    goToLine: reviewLine,
    goToFile,
    editor:
      file && !review
        ? { save, close: () => closeTab(active, t.activeGroup ?? "main"), run: runEditorAction }
        : undefined,
    shortcuts: () =>
      show({ title: "Keyboard shortcuts", items: menuActions.filter((action) => action[2]) }),
  });
  const menuActions = menus.flatMap((menu) => menu.groups.flat());
  function goToFile() {
    const recent = [...new Set(groupsOf(t).flatMap((group) => group.tabs))];
    show(fileDialog({ recent, open, openToSide, commands }));
  }
  function commands(value = "") {
    const items: Action[] = menuActions
      .filter(([, run]) => run !== commands)
      .map(([label, run, hint]) => [label === "New Thread" ? "New thread" : label, run, hint]);
    items.push(
      [
        "Find Thread",
        () => {
          sidebar(true);
          requestAnimationFrame(() =>
            document.querySelector<HTMLInputElement>(".threadbar input[type=search]")?.focus(),
          );
        },
      ],
      ["Replace in files", () => view("Search", true), "Ctrl+Shift+H"],
      ["Show GitHub Pull Requests", () => showPulls(null)],
      ["Turn history", () => reviewTurn("")],
      [
        "Rewind, Fork or Start a Side Chat",
        () => (chat.current ? chat.current.forks() : notify("Open an active conversation first.")),
      ],
      ...Object.keys(buffers)
        .filter(dirty)
        .map((path): Action => ["Open unsaved file · " + path, () => open(path)]),
      ["Issues", () => view("Issues")],
    );
    if (hasWorktrees) items.push(["Manage Worktrees", () => showWorktrees(true), "Ctrl+Shift+L"]);
    for (const ext of available(state))
      if (state.installed.includes(ext.id)) items.push([ext.command, () => activate(ext), "Extension"]);
    for (const project of projects.scoped ? [projects.current] : projects.projects)
      items.push([
        project.name,
        () => projects.open(project),
        project.root === info.root ? "Current project" : "Project",
      ]);
    for (const thread of state.threads)
      if (!thread.settled) items.push([thread.title, () => select(thread.id), "Thread"]);
    if (file && !review)
      items.push(["Reload from disk" + (dirty(active) ? " and discard edits" : ""), reload]);
    show({ title: "Type a command", items, value });
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (settings.open || e.defaultPrevented || worktreesOpen || document.querySelector("dialog:modal"))
        return;
      if (terminal.closing || (!dialog && terminal.keys(e))) return;
      if (e.key === "F1" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        commands();
        return;
      }
      if (e.isComposing || (!e.ctrlKey && !e.metaKey)) return;
      const rawKey = e.key.toLowerCase();
      // The editor owns indentation and the Ctrl+K, Ctrl+I quick-info chord.
      if (
        !e.altKey &&
        !e.shiftKey &&
        e.target instanceof Element &&
        e.target.closest(".we-input") &&
        ["[", "]", "k"].includes(rawKey)
      )
        return;
      if (panel === "Issues" && e.altKey && rawKey === "b") return;
      if (
        hasWorktrees &&
        rawKey === "l" &&
        e.shiftKey &&
        !e.altKey &&
        !dialog &&
        !(e.target instanceof Element && e.target.closest(".we-editor, .xterm"))
      ) {
        e.preventDefault();
        e.stopPropagation();
        showWorktrees(true);
        return;
      }
      if (e.shiftKey && rawKey === "h") {
        e.preventDefault();
        view("Search", true);
        return;
      }
      const key = chord(e);
      if (!key) return;
      const shortcuts: Record<CommandId, () => void> = {
        palette: commands,
        quickOpen: goToFile,
        sidebar: () => sidebar(!left),
        newThread: () => create(),
        save,
        search: () => view("Search"),
        explorer: () => view("Explorer"),
        extensions: () => view("Extensions"),
        settings: () => view("Settings"),
        changes: () => view("Source Control"),
        panel: () => rightPane(!right),
      };
      const id = (Object.keys(bindings) as CommandId[]).find((id) => hint(id) === key);
      if (id) {
        e.preventDefault();
        e.stopPropagation();
        shortcuts[id]();
      } else if (!e.altKey) {
        const run = e.shiftKey
          ? ({ p: commands, o: () => create() } as Record<string, () => void>)[rawKey]
          : (
              {
                k: commands,
                g:
                  e.target instanceof Element &&
                  e.target.closest("input, textarea, select, [contenteditable=true]")
                    ? undefined
                    : reviewLine,
                o: chooseProject,
                "[": history.back,
                "]": history.forward,
                u: tools.usage?.run,
              } as Record<string, (() => void) | undefined>
            )[rawKey];
        if (run) {
          e.preventDefault();
          e.stopPropagation();
          run();
        }
      }
    }
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  });
  const panelWidth = Math.min(
    (!preferences.sharedPanelWidth && t.panelWidth) || widths[1],
    innerWidth * 0.48,
  );
  function divider(index: number) {
    return (
      <div
        className="divider"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
          const value = index === 0 ? e.clientX - 4 : innerWidth - e.clientX - 42;
          const width = Math.min(innerWidth * 0.48, Math.max(index === 0 ? 195 : 300, value));
          if (index === 1 && !preferences.sharedPanelWidth) return patch({ panelWidth: width });
          const next = widths.slice();
          next[index] = width;
          resize(next);
        }}
      />
    );
  }
  const { style, ...attributes } = appearance(preferences);
  const workbench = (
    <div
      className="workbench"
      data-theme={settings.look.base}
      data-palette={settings.look.palette && ""}
      {...attributes}
      style={{ ...style, ...paletteVars(settings.look) }}
    >
      <Titlebar windows={info.windows} {...{ menus, projects }} sidebarWidth={widths[0]} />
      <main className={terminal.drawer.open ? "fill term-layout" : "fill"}>
        <div className="sidebar-host" hidden={!left} style={{ width: widths[0] }}>
          <Sidebar
            {...{ info, status, state, select, preferences }}
            update={set}
            create={() => create()}
            fork={(source) => create(true, source)}
            onProjects={chooseProject}
            openPullRequests={(link) =>
              window.dispatchEvent(new CustomEvent("wcb:open-pulls", { detail: link }))
            }
            openIssues={() => window.dispatchEvent(new Event("wcb:open-issues"))}
          />
        </div>
        {left && divider(0)}
        {panel === "Issues" && (
          <IssuesPage {...{ state, change, select, issue, selectIssue }} close={() => view("Threads")} />
        )}
        {pullsOpen && (
          <PullRequests
            target={pullTarget}
            choose={showPulls}
            {...{ state, change, select, patch, thread: t, sidebar }}
            draft={pullDraft}
          />
        )}
        {!fullChat && (
          <EditorGroups
            covered={pullsOpen || panel === "Issues"}
            onGoToLine={(prompt) => show({ title: "Go to line", items: [], ...prompt })}
            onFindOptionChange={(key, enabled) =>
              set((s) => ({ ...s, findOptions: { ...s.findOptions, [key]: enabled } }))
            }
            review={
              review && (
                <ChangesDiff
                  {...{ review, repo, revision, open, dirty, preferences }}
                  save={(patch) => settings.write("device", patch)}
                  onPositionChange={setReviewPosition}
                  onMetadataChange={setReviewMetadata}
                  goToRef={goToDiff}
                  close={() => setReview(null)}
                />
              )
            }
            thread={t}
            {...{ state, repo, buffers, errors, dispatch, edit, save, cursor }}
            close={closeTab}
            togglePanel={() => rightPane(!right)}
          >
            <div className="welcome">
              <img src="/mark.svg" alt="W Code" />
              <strong>{info.name}</strong>
              <button onClick={() => view("Explorer")}>
                <Files />
                Browse files<kbd>Ctrl Shift E</kbd>
              </button>
              <button onClick={newFile}>
                <FilePlus2 />
                New file
              </button>
              <button onClick={() => commands()}>
                <Command />
                Commands<kbd>Ctrl Shift P</kbd>
              </button>
              <button onClick={() => view("Threads")}>
                <SquarePen />
                Ask an agent
              </button>
            </div>
          </EditorGroups>
        )}
        {right && !pullsOpen && panel !== "Issues" && (
          <>
            {!fullChat && divider(1)}
            <aside
              className={fullChat ? "pane right full-chat" : "pane right"}
              style={fullChat ? undefined : { width: panelWidth }}
            >
              {panel === "Threads" ? (
                <Chat
                  ref={chat}
                  key={t.id}
                  {...{ info, thread: t, status, patch, open }}
                  requests={requests[t.id] ?? []}
                  respond={(id, answer) => respond(t.id, id, answer)}
                  send={(compare, queued) => send(t, compare, queued)}
                  editorText={file?.text}
                  branch={repo.branch}
                  menu={threadMenu}
                  menuOpen={menuOpen}
                  onReviewTurn={reviewTurn}
                  unsaved={(path) =>
                    Object.keys(buffers).some((open) => pathKey(open) === pathKey(path) && dirty(open))
                  }
                  onFilesRestored={checkpointChanged}
                  cancel={() => call("cancel", t.id).catch(report)}
                  fork={(through) => create(true, t, through)}
                  openParent={() => select(t.parent!)}
                />
              ) : null}
              {visited.map((name) => (
                <div className="panel-view" key={name} hidden={panel !== name}>
                  <Panels
                    panel={name}
                    searchRequest={searchRequest}
                    {...{ review, setReview, dirty, buffers, applySearchEdits }}
                    {...{ info, state, change, open, repo, refresh, revision, activate }}
                    visible={panel === name}
                    explorer={explorer.actions}
                    error={report}
                  />
                </div>
              ))}
            </aside>
          </>
        )}
        <TerminalPanel terminal={terminal} look={settings.look} />
        <ActivityRail
          panel={right ? panel : null}
          tools={tools}
          toggle={(name) => (panel === name && right ? rightPane(false) : view(name))}
        />
      </main>
      <footer className="row">
        <button data-tip={info.root} onClick={() => view("Explorer")}>
          <FolderOpen />
          {info.name}
        </button>
        {repo.branch && (
          <button onClick={() => view("Source Control")}>
            <GitBranch />
            {repo.branch}
            {repo.changes.length ? " · " + repo.changes.length : ""}
          </button>
        )}
        {hasWorktrees && (
          <button
            data-tip="Manage Worktrees"
            aria-keyshortcuts="Control+Shift+L"
            onClick={() => showWorktrees(true)}
          >
            <GitFork /> Worktrees
          </button>
        )}
        <span className="fill" />
        {review
          ? reviewPosition && (
              <button
                onClick={goToReviewLine}
                data-tip="Go to Line/Column"
                aria-keyshortcuts="Control+G"
              >
                {positionLabel(reviewPosition.line, reviewPosition.column, reviewPosition.selected)}
              </button>
            )
          : file && (
              <button onClick={() => runEditorAction("editor.action.gotoLine")}>{position}</button>
            )}
        {metadata?.eol && (
          <>
            <span>{metadata.eol}</span>
            <span>UTF-8</span>
          </>
        )}
        {metadata && <span>{metadata.indentation}</span>}
        {statusPath && <span>{"{} " + language(statusPath)}</span>}
      </footer>
      <Announcer key={t.id} busy={activity ?? ""} messages={t.messages} />
      {historyId !== undefined && (
        <TurnReview
          thread={t.id}
          selected={historyId}
          close={() => reviewTurn(undefined)}
          dirty={(path) => unsaved.has(pathKey(path))}
          refreshed={checkpointChanged}
        />
      )}
      {conflict && (
        <SaveConflict
          conflict={conflict}
          close={() => compare(undefined)}
          done={(disk) => {
            const { path, group } = conflict;
            update((b) => ({ ...b, [path]: { ...disk, saved: disk.text } }));
            if (group) closeTab(path, group, true);
            compare(undefined);
            refresh();
          }}
        />
      )}
      {worktreesOpen && (
        <Worktrees
          key={t.id}
          thread={t.id}
          desktop={info.desktop}
          preferences={preferences}
          close={() => showWorktrees(false)}
        />
      )}
      {dialog && (
        <Palette
          key={dialog.title}
          dialog={dialog}
          close={() => show((current) => (current === dialog ? null : current))}
        />
      )}
      {settings.open && (
        <SettingsDialog
          controller={settings}
          {...{ info, state, detected }}
          restore={(id) => patch(placement("Active", Date.now()), id)}
          remove={removeThread}
          setFolders={(folders) => change({ threadbar: { ...state.threadbar, folders } })}
        />
      )}
      {notice && (
        <button className="popup notice" onClick={() => notify("")}>
          {notice}
          <X />
        </button>
      )}
      <Tooltip />
    </div>
  );
  return <PreferencesContext value={preferences}>{workbench}</PreferencesContext>;
}
const root = createRoot(document.getElementById("root")!);
call("init")
  .then((info) => root.render(<Workbench info={info} />))
  .catch((e) => root.render(<p>Unable to load workspace. {e.message}</p>));
