import { Fragment, useEffect, useRef, useState, type MouseEvent } from "react";
import { TerminalButton, TerminalPanel, useTerminal } from "./terminal";
import { createRoot } from "react-dom/client";
import {
  Menu,
  Layers,
  ChevronDown,
  MessagesSquare,
  Search,
  Folder,
  GitBranch,
  GitFork,
  Blocks,
  Cloud,
  Settings,
  Minus,
  Square,
  Copy,
  X,
  FolderOpen,
  PanelRight,
  Save,
  Command,
  FilePlus2,
  Files,
  PanelLeft,
  SquarePen,
} from "lucide-react";
import { Editor, runEditorAction, closeFile, revealLine } from "../../packages/editor";
import { available, type Extension } from "../../packages/extensions";
import type { Info, Thread, State, Repo } from "../../packages/protocol";
import { initial, createThread, titleSeed, promptFor, language, nameOf, type Panel } from "./state";
import { Chat } from "./chat";
import { Sidebar } from "./threadbar/Sidebar";
import { placement } from "./threadbar/model";
import { Panels, FileIcon } from "./panels";
import { Palette, type WorkbenchDialog, type Action } from "./dialogs";
import { ChangesDiff, type Review } from "./changes-diff";
import { useExplorerActions } from "./explorer/useExplorerActions";
import { call, run } from "./api";
import { Worktrees } from "./Worktrees";
import { IssuesPage } from "./issues/IssuesPage";
import type { IssueRef } from "../../packages/issues/types";
import { Settings as SettingsDialog } from "./settings/Settings";
import { chord, useSettings } from "./settings/preferences";
import { threadAlert } from "./settings/notifications";
import {
  binding,
  commands as bindings,
  freshThreadDefaults,
  type Command as CommandId,
} from "../../packages/preferences";

type BufferState = { text: string; saved: string; version: string };
const rail = [
  ["Threads", MessagesSquare],
  ["Explorer", Folder],
  ["Search", Search],
  ["Source Control", GitBranch],
  ["Extensions", Blocks],
  ["W Connect", Cloud],
  ["Settings", Settings],
] as const;

function Workbench({ info: initialInfo }: { info: Info }) {
  const [providers, detected] = useState(initialInfo.providers);
  const info = providers === initialInfo.providers ? initialInfo : { ...initialInfo, providers };
  const [state, set] = useState(() => initial(info));
  const [visited, remember] = useState<Panel[]>([]);
  const [panel, switchPanel] = useState<Panel>("Threads");
  const [searchRequest, focusSearch] = useState({ replace: false });
  const [issue, selectIssue] = useState<IssueRef>();
  const [repo, setRepo] = useState<Repo>({ branch: "", changes: [] });
  const [review, setReview] = useState<Review | null>(null);
  const [revision, rev] = useState(0);
  const [status, activity] = useState<Record<string, string>>({});
  const [buffers, update] = useState<Record<string, BufferState>>(info.state?.recovery ?? {});
  const [failed, readError] = useState("");
  const [position, cursor] = useState("1:1");
  const [dialog, show] = useState<WorkbenchDialog | null>(null);
  const [notice, notify] = useState("");
  const [worktreesOpen, showWorktrees] = useState(false);
  const hasWorktrees = info.worktrees && !!repo.branch;
  const [left, sidebar] = useState(() => {
    const startup = info.preferences?.device.startSidebar ?? "auto";
    return startup === "auto" ? innerWidth >= 980 : startup === "open";
  });
  const [right, rightPane] = useState(true);
  const [widths, resize] = useState([
    Math.min(322, innerWidth * 0.208),
    Math.min(555, innerWidth * 0.329),
  ]);
  const t = state.threads.find((item) => item.id === state.current)!;
  const terminal = useTerminal(info, t.id);
  const active = t.active;
  const file = Object.hasOwn(buffers, active) ? buffers[active] : undefined;
  const dirty = (path: string) => buffers[path]?.text !== buffers[path]?.saved;
  const pending = useRef(new Set<string>());
  const requestedLine = useRef<{ path: string; line: number } | null>(null);
  const report = (e: unknown) => notify(e instanceof Error ? e.message : String(e));
  const change = (patch: Partial<State>) => set((s) => ({ ...s, ...patch }));
  const settings = useSettings(info, state, change, report);
  const { preferences } = settings;
  const activeThread = useRef({ id: t.id, preferences });
  activeThread.current = { id: t.id, preferences };
  const hint = (id: CommandId) => binding(preferences, id);
  function panelChange(patch: Partial<State>) {
    if (patch.theme) settings.applyTheme(patch.theme);
    change(patch);
  }
  function patch(p: Partial<Thread> | ((thread: Thread) => Partial<Thread>), id = t.id) {
    set((s) => ({
      ...s,
      threads: s.threads.map((x) =>
        x.id === id ? { ...x, ...(typeof p === "function" ? p(x) : p) } : x,
      ),
    }));
  }
  function view(name: Panel, replace = false) {
    if (name === "Search") focusSearch({ replace });
    if (name !== "Source Control") setReview(null);
    if (name === "Issues") {
      switchPanel(name);
      return;
    }
    if (name === "Settings") {
      show(null);
      settings.setOpen(true);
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
  function create(fork = false, source = t) {
    const next = createThread(source.provider, fork ? source : undefined);
    if (!fork) {
      Object.assign(next, freshThreadDefaults(t, preferences));
    }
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
  useEffect(() => {
    readError("");
    if (!active || (file && file.text !== file.saved)) return;
    let alive = true;
    call("read", active)
      .then((data) => {
        if (alive)
          update((b) => {
            const old = b[active];
            return old && (old.version === data.version || old.text !== old.saved)
              ? b
              : { ...b, [active]: { ...data, saved: data.text } };
          });
      })
      .catch((e) => {
        if (alive) {
          readError(e.message);
          if (file) report(e);
        }
      });
    return () => {
      alive = false;
    };
  }, [active, revision]);
  useEffect(() => {
    const target = requestedLine.current;
    if (target && file && target.path === active) {
      requestedLine.current = null;
      requestAnimationFrame(() => revealLine(target.line));
    }
  }, [active, !!file]);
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
  function open(path: string, line?: number) {
    setReview(null);
    explorer.reveal();
    if (line && path === active && file) revealLine(line);
    else requestedLine.current = line ? { path, line } : null;
    patch((x) => ({
      active: path,
      preview: x.preview === path ? undefined : x.preview,
      tabs: x.tabs.includes(path) ? x.tabs : [...x.tabs, path],
    }));
  }
  function closeTab(path: string, force = false) {
    const shared = state.threads.some((x) => x.id !== t.id && x.tabs.includes(path));
    if (dirty(path) && !force && !shared) {
      show({
        title: "Save changes to " + nameOf(path) + "?",
        description: "If you discard your changes, your edits to " + path + " will be lost.",
        cancelLabel: "Keep editing",
        confirmLabel: "Discard edits",
        destructive: true,
        onConfirm: () => closeTab(path, true),
        secondary: [
          "Save and close",
          async () => {
            const b = buffers[path];
            await call("save", path, b.text, b.version);
            closeTab(path, true);
            refresh();
          },
        ],
      });
      return;
    }
    const tabs = t.tabs.filter((p) => p !== path);
    patch({
      tabs,
      preview: t.preview === path ? undefined : t.preview,
      active: path === active ? tabs.at(-1) || "" : active,
    });
    if (!shared) {
      update((b) => {
        const next = { ...b };
        delete next[path];
        return next;
      });
      setTimeout(() => closeFile(path), 0);
    }
  }
  function edit(text: string) {
    if (t.preview === active) patch({ preview: undefined });
    update((b) => ({ ...b, [active]: { ...b[active], text } }));
  }
  async function save() {
    if (!file || !dirty(active)) return;
    try {
      const { version } = await call("save", active, file.text, file.version);
      update((b) => (b[active] ? { ...b, [active]: { ...b[active], saved: file.text, version } } : b));
      refresh();
    } catch (e) {
      report(e);
    }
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
    if (ext.kind === "Theme") {
      settings.applyTheme(ext.theme);
      return;
    }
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
  function working(id: string, text: string) {
    activity((value) => ({ ...value, [id]: text }));
  }
  async function launch(thread: Thread, prompt: string) {
    const id = thread.id;
    const turnId = crypto.randomUUID();
    if (pending.current.has(id)) return;
    pending.current.add(id);
    working(id, "Starting…");
    const title = thread.title === "New thread" ? titleSeed(thread.draft) : thread.title;
    patch(
      {
        draft: "",
        updated: Date.now(),
        snoozedUntil: undefined,
        unread: false,
        ...(!thread.pinned ? { order: undefined } : {}),
        title,
        messages: [
          ...thread.messages,
          { role: "user", text: thread.draft, turnId },
          { role: "assistant", turnId, text: "" },
        ],
      },
      id,
    );
    let response = "";
    let failed = false;
    try {
      await run(
        {
          id,
          provider: thread.provider,
          turnId,
          userText: thread.draft,
          model: thread.model,
          effort: thread.effort,
          access: thread.access,
          sessionId: thread.sessionId,
          prompt: promptFor(thread, prompt),
        },
        (event) => {
          if (event.type === "session") patch({ sessionId: event.value }, id);
          if (event.type === "status")
            working(id, event.value === "running" ? "Working…" : event.value.replaceAll("_", " "));
          if (event.type === "text") {
            response += event.value;
            const text = response;
            patch(
              (x) => ({ messages: [...x.messages.slice(0, -1), { role: "assistant", turnId, text }] }),
              id,
            );
          }
        },
      );
      if (!response)
        patch(
          (x) => ({
            messages: [
              ...x.messages.slice(0, -1),
              { role: "assistant", turnId, text: "Completed without a text response." },
            ],
          }),
          id,
        );
    } catch (e) {
      failed = true;
      patch(
        (x) => ({
          messages: [
            ...(response ? x.messages : x.messages.slice(0, -1)),
            { role: "error", turnId, text: e instanceof Error ? e.message : String(e) },
          ],
        }),
        id,
      );
    } finally {
      pending.current.delete(id);
      const completed = Date.now();
      set((s) => ({
        ...s,
        threads: s.threads.map((item) =>
          item.id === id ? { ...item, updated: completed, unread: s.current !== id } : item,
        ),
      }));
      working(id, "");
      refresh();
      const message = title + (failed ? " failed" : " finished");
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
    }
  }
  function send(compare: boolean, attach: boolean) {
    const prompt =
      t.draft + (attach && file ? "\n\nAttached editor buffer " + active + ":\n" + file.text : "");
    if (!compare) {
      void launch(t, prompt);
      return;
    }
    const other = createThread(t.provider === "codex" ? "claude" : "codex", t);
    other.model = "";
    other.draft = t.draft;
    other.title = "Compare · " + titleSeed(t.draft);
    set((s) => ({ ...s, threads: [other, ...s.threads] }));
    if (t.access === "workspace-write") {
      const safe = {
        ...createThread(t.provider, t),
        draft: t.draft,
        title: "Compare · " + titleSeed(t.draft),
      };
      set((s) => ({ ...s, threads: [safe, ...s.threads], current: safe.id }));
      void launch(safe, prompt);
    } else void launch(t, prompt);
    void launch(other, prompt);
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
                      const other = state.threads.find((x) => x.id !== t.id && !x.settled && !x.archivedAt);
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
        ["Start fresh provider session", () => patch({ sessionId: undefined })],
      ],
    });
  }
  const chooseProject = () =>
    show({
      title: "Projects",
      items: [
        [info.root, () => view("Explorer"), "Current"],
        ...(info.desktop
          ? [["Open folder…", () => call("open", "workspace").catch(report), "New window"] as Action]
          : []),
      ],
    });
  function commands() {
    const items: Action[] = [
      ["New thread", () => create(), hint("newThread")],
      [
        "Find Thread",
        () => {
          sidebar(true);
          requestAnimationFrame(() =>
            document.querySelector<HTMLInputElement>(".threadbar input[type=search]")?.focus(),
          );
        },
      ],
      ["New file", newFile],
      ["Open project", chooseProject],
      ["Toggle thread sidebar", () => sidebar(!left), hint("sidebar")],
      ["Thread actions", threadMenu],
      ["Replace in files", () => view("Search", true), "Ctrl+Shift+H"],
      ["Issues", () => view("Issues")],
      ...(terminal.profiles.length ? [["Terminal", terminal.toggle, "Ctrl+J"] as Action] : []),
      ...rail.map(
        ([p]) => [p, () => view(p), p === "Settings" ? hint("settings") : undefined] as Action,
      ),
    ];
    if (hasWorktrees) items.push(["Manage Worktrees", () => showWorktrees(true), "Ctrl+Shift+L"]);
    if (file)
      items.push(
        ["Save file", save, hint("save")],
        ["Find in file", () => runEditorAction("actions.find"), "Ctrl+F"],
        ["Go to line", () => runEditorAction("editor.action.gotoLine"), "Ctrl+G"],
        ["Reload from disk" + (dirty(active) ? " and discard edits" : ""), reload],
      );
    for (const ext of available(state))
      if (state.installed.includes(ext.id))
        items.push(["command" in ext ? ext.command : ext.name, () => activate(ext), "Extension"]);
    show({ title: "Type a command", items });
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (settings.open || e.defaultPrevented || worktreesOpen || document.querySelector("dialog:modal")) return;
      if (terminal.closing || (!dialog && terminal.keys(e))) return;
      if (e.isComposing || (!e.ctrlKey && !e.metaKey)) return;
      const rawKey = e.key.toLowerCase();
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
      if(e.shiftKey && rawKey==="h"){ e.preventDefault(); view("Search", true); return; }
      const key = chord(e);
      if (!key) return;
      const shortcuts: Record<CommandId, () => void> = {
        palette: commands,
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
      }
    }
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  });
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
          const next = widths.slice();
          next[index] = Math.min(innerWidth * 0.48, Math.max(index === 0 ? 195 : 300, value));
          resize(next);
        }}
      />
    );
  }
  return (
    <div
      className="workbench"
      data-theme={settings.theme}
      data-reduced-motion={preferences.reducedMotion}
      data-diff-colors={preferences.diffColors}
      data-wrap-diff={preferences.wrapDiff}
      style={{ "--chat-font-size": preferences.chatFontSize + "px" } as React.CSSProperties}
    >
      <header className="wc-titlebar row">
        <img className="brand" src="/mark.svg" alt="W Code" />
        <button title="Menu" onClick={commands}>
          <Menu />
        </button>
        <button onClick={chooseProject} title={info.root}>
          <Layers />
          <span className="clip project-name">{info.name}</span>
          <ChevronDown />
        </button>
        <span className="fill" />
        <button onClick={() => create()}>
          <MessagesSquare />
          New Thread
        </button>
        <button title="Search project" onClick={() => view("Search")}>
          <Search />
        </button>
        {info.windows && (
          <div className="wc-window-controls row">
            <button data-window-action="minimize" title="Minimize">
              <Minus />
            </button>
            <button data-window-action="maximize" title="Maximize">
              <Square />
            </button>
            <button data-window-action="restore" title="Restore">
              <Copy />
            </button>
            <button data-window-action="close" title="Close">
              <X />
            </button>
          </div>
        )}
      </header>
      <main className={terminal.drawer.open ? "fill term-layout" : "fill"}>
        <div className="sidebar-host" hidden={!left} style={{ width: widths[0] }}>
          <Sidebar
            {...{ info, status, state, select }}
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
        <section
          className="pane editor-pane fill"
          style={panel === "Issues" ? { display: "none" } : undefined}
        >
          <nav className="row tabs">
            <div className="row tab-strip fill">
              {t.tabs.map((path) => (
                <div
                  key={path}
                  data-preview={(path === t.preview && !dirty(path)) || undefined}
                  className={"tab row " + (path === active && !review ? "active" : "")}
                  onMouseDown={(e) => {
                    if (e.button === 1) closeTab(path);
                  }}
                >
                  <button onClick={() => open(path)} title={path}>
                    <FileIcon path={path} />
                    <span className="clip">{nameOf(path)}</span>
                  </button>
                  <button title={"Close " + nameOf(path)} onClick={() => closeTab(path)}>
                    {dirty(path) ? <i className="dot" /> : <X />}
                  </button>
                </div>
              ))}
            </div>
            {file && (
              <button title="Save" disabled={!dirty(active)} onClick={save}>
                <Save />
              </button>
            )}
            <button title="Toggle side panel" onClick={() => rightPane(!right)}>
              <PanelRight />
            </button>
          </nav>
          <div className="fill editor-space">
            {review && (
              <ChangesDiff {...{ review, repo, revision, open, dirty }} close={() => setReview(null)} />
            )}
            {file ? (
              <Editor
                path={active}
                value={file.text}
                onChange={edit}
                onSave={save}
                onCursor={(line, col) => cursor(line + ":" + col)}
                theme={state.theme}
                fontSize={state.fontSize}
                wordWrap={state.wordWrap}
              />
            ) : active ? (
              <div className="welcome">
                {failed || "Opening file…"}
                {failed && <button onClick={() => closeTab(active)}>Close tab</button>}
              </div>
            ) : (
              <div className="welcome">
                <img src="/mark.svg" alt="W Code" />
                <strong>{info.name}</strong>
                <button onClick={() => view("Explorer")}>
                  <Files />
                  Browse files<kbd>{hint("explorer")}</kbd>
                </button>
                <button onClick={newFile}>
                  <FilePlus2 />
                  New file
                </button>
                <button onClick={commands}>
                  <Command />
                  Commands<kbd>{hint("palette")}</kbd>
                </button>
                <button onClick={() => view("Threads")}>
                  <SquarePen />
                  Ask an agent
                </button>
              </div>
            )}
          </div>
        </section>
        {right && panel !== "Issues" && (
          <>
            {divider(1)}
            <aside className="pane right" style={{ width: widths[1] }}>
              {panel === "Threads" ? (
                <Chat
                  key={t.id}
                  {...{ info, thread: t, status, patch, send, preferences }}
                  fileReady={!!file}
                  menu={threadMenu}
                  menuOpen={menuOpen}
                  cancel={() => call("cancel", t.id).catch(report)}
                  fork={() => create(true)}
                  openParent={() => select(t.parent!)}
                />
              ) : null}
              {visited.map((name) => (
                <div className="panel-view" key={name} hidden={panel !== name}>
                  <Panels
                    panel={name}
                    searchRequest={searchRequest}
                    {...{ review, setReview, dirty }}
                    {...{ info, state, change: panelChange, open, repo, refresh, revision, activate }}
                    visible={panel === name}
                    explorer={explorer.actions}
                    error={report}
                  />
                </div>
              ))}
            </aside>
          </>
        )}
        <TerminalPanel terminal={terminal} theme={state.theme} />
        <div className="rail">
          {rail.map(([name, Icon]) => (
            <Fragment key={name}>
              {name === "Settings" && <TerminalButton terminal={terminal} />}
              <button
                title={name}
                className={right && panel === name ? "selected" : ""}
                onClick={() => (panel === name && right ? rightPane(false) : view(name))}
              >
                <Icon />
              </button>
            </Fragment>
          ))}
          <button title="Toggle thread sidebar" onClick={() => sidebar(!left)}>
            <PanelLeft />
          </button>
        </div>
      </main>
      <footer className="row">
        <button title={info.root} onClick={() => view("Explorer")}>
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
          <button title="Manage Worktrees (Ctrl+Shift+L)" onClick={() => showWorktrees(true)}>
            <GitFork /> Worktrees
          </button>
        )}
        <span className="fill" />
        {file && (
          <>
            <button onClick={() => runEditorAction("editor.action.gotoLine")}>{position}</button>
            <span>{file.text.includes("\r\n") ? "CRLF" : "LF"}</span>
            <span>UTF-8</span>
            <span>{"{} " + language(active)}</span>
          </>
        )}
      </footer>
      {worktreesOpen && <Worktrees desktop={info.desktop} close={() => showWorktrees(false)} />}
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
          restore={(id) => patch(placement("Active",Date.now()), id)}
        />
      )}
      {notice && (
        <button className="popup notice" onClick={() => notify("")}>
          {notice}
          <X />
        </button>
      )}
    </div>
  );
}
const root = createRoot(document.getElementById("root")!);
call("init")
  .then((info) => root.render(<Workbench info={info} />))
  .catch((e) => root.render(<p>Unable to load workspace. {e.message}</p>));
