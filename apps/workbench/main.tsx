import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Menu,
  Layers,
  ChevronDown,
  MessagesSquare,
  Search,
  Folder,
  GitBranch,
  Blocks,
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
import { Chat, Sidebar } from "./chat";
import { Panels, FileIcon } from "./panels";
import { call, run } from "./api";
import { PullRequests } from "./pulls";
import type { PullLink, PullRef } from "../../packages/pulls/model";

type BufferState = { text: string; saved: string; version: string };
type Action = [label: string, action: () => void, hint?: string];
type Dialog = { title: string; items: Action[]; submit?: (text: string) => void; value?: string };
function Palette({ dialog: d, close }: { dialog: Dialog; close: () => void }) {
  const [q, set] = useState(d.value || "");
  const [index, focus] = useState(0);
  const list = d.items.filter(([label]) => label.toLowerCase().includes(q.toLowerCase()));
  function select(fn: () => void) {
    close();
    fn();
  }
  return (
    <div className="overlay" onMouseDown={close}>
      <div className="popup palette" onMouseDown={(e) => e.stopPropagation()}>
        <div className="field">
          <Search />
          <input
            autoFocus
            aria-label={d.title}
            placeholder={d.title}
            value={q}
            onChange={(e) => {
              set(e.target.value);
              focus(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                if (d.submit && q.trim()) select(() => d.submit!(q.trim()));
                else if (list[index]) select(list[index][1]);
              }
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const next = Math.max(
                  0,
                  Math.min(list.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)),
                );
                focus(next);
                e.currentTarget
                  .closest(".palette")
                  ?.querySelectorAll(".item")
                  [next]?.scrollIntoView({ block: "nearest" });
              }
            }}
          />
        </div>
        <div className="scroll">
          {list.map(([name, fn, hint], i) => (
            <button
              key={name + i}
              className={"item " + (index === i ? "selected" : "")}
              onMouseMove={() => focus(i)}
              onClick={() => select(fn)}
            >
              {name}
              <small>{hint}</small>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
const rail = [
  ["Threads", MessagesSquare],
  ["Explorer", Folder],
  ["Search", Search],
  ["Source Control", GitBranch],
  ["Extensions", Blocks],
  ["Settings", Settings],
] as const;

function Workbench({ info }: { info: Info }) {
  const [state, set] = useState(() => initial(info));
  const [visited, remember] = useState<Panel[]>([]);
  const [panel, switchPanel] = useState<Panel>("Threads");
  const [pullTarget, setPullTarget] = useState<PullRef | null>(null);
  const [repo, setRepo] = useState<Repo>({ branch: "", changes: [] });
  const [revision, rev] = useState(0);
  const [status, activity] = useState<Record<string, string>>({});
  const [buffers, update] = useState<Record<string, BufferState>>(info.state?.recovery ?? {});
  const [failed, readError] = useState("");
  const [position, cursor] = useState("1:1");
  const [dialog, show] = useState<Dialog | null>(null);
  const [notice, notify] = useState("");
  const [left, sidebar] = useState(innerWidth >= 980);
  const pullsOpen = panel === "Pull Requests";
  const [right, rightPane] = useState(true);
  const [widths, resize] = useState([
    Math.min(322, innerWidth * 0.208),
    Math.min(555, innerWidth * 0.329),
  ]);
  const t = state.threads.find((item) => item.id === state.current)!;
  const active = t.active;
  const file = Object.hasOwn(buffers, active) ? buffers[active] : undefined;
  const dirty = (path: string) => buffers[path]?.text !== buffers[path]?.saved;
  const pending = useRef(new Set<string>());
  const requestedLine = useRef<{ path: string; line: number } | null>(null);
  const report = (e: unknown) => notify(e instanceof Error ? e.message : String(e));
  const change = (patch: Partial<State>) => set((s) => ({ ...s, ...patch }));
  function patch(p: Partial<Thread> | ((thread: Thread) => Partial<Thread>), id = t.id) {
    set((s) => ({
      ...s,
      threads: s.threads.map((x) =>
        x.id === id ? { ...x, ...(typeof p === "function" ? p(x) : p) } : x,
      ),
    }));
  }
  function view(name: Panel) {
    if (name === "Pull Requests") {
      switchPanel(name);
      return;
    }
    if (name !== "Threads") remember((old) => (old.includes(name) ? old : [...old, name]));
    switchPanel(name);
    rightPane(true);
  }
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
    change({ current: id });
    view("Threads");
  }
  function create(fork = false) {
    const next = createThread(t.provider, fork ? t : undefined);
    if (!fork) {
      next.model = t.model;
      next.effort = t.effort;
      next.tabs = t.tabs;
      next.active = t.active;
    }
    set((s) => ({ ...s, threads: [next, ...s.threads], current: next.id }));
    view("Threads");
  }
  function pullDraft(link: PullLink, draft: string) {
    const next = {
      ...createThread(t.provider),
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
  const refresh = () => {
    rev((x) => x + 1);
    call("git").then(setRepo).catch(report);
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
  function open(path: string, line?: number) {
    if (line && path === active && file) revealLine(line);
    else requestedLine.current = line ? { path, line } : null;
    patch((x) => ({ active: path, tabs: x.tabs.includes(path) ? x.tabs : [...x.tabs, path] }));
  }
  function closeTab(path: string, force = false) {
    const shared = state.threads.some((x) => x.id !== t.id && x.tabs.includes(path));
    if (dirty(path) && !force && !shared) {
      show({
        title: "Unsaved changes",
        items: [
          ["Keep editing", () => {}],
          [
            "Save and close",
            async () => {
              const b = buffers[path];
              try {
                await call("save", path, b.text, b.version);
                closeTab(path, true);
                refresh();
              } catch (e) {
                report(e);
              }
            },
          ],
          ["Discard edits to " + path, () => closeTab(path, true)],
        ],
      });
      return;
    }
    const tabs = t.tabs.filter((p) => p !== path);
    patch({ tabs, active: path === active ? tabs.at(-1) || "" : active });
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
  function reload() {
    call("read", active)
      .then((data) => update((b) => ({ ...b, [active]: { ...data, saved: data.text } })))
      .catch(report);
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
      change({ theme: ext.theme });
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
    if (pending.current.has(id)) return;
    pending.current.add(id);
    working(id, "Starting…");
    const title = thread.title === "New thread" ? titleSeed(thread.draft) : thread.title;
    patch(
      {
        draft: "",
        updated: Date.now(),
        title,
        messages: [
          ...thread.messages,
          { role: "user", text: thread.draft },
          { role: "assistant", text: "" },
        ],
      },
      id,
    );
    let response = "";
    try {
      await run(
        {
          id,
          provider: thread.provider,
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
            patch((x) => ({ messages: [...x.messages.slice(0, -1), { role: "assistant", text }] }), id);
          }
        },
      );
      if (!response)
        patch(
          (x) => ({
            messages: [
              ...x.messages.slice(0, -1),
              { role: "assistant", text: "Completed without a text response." },
            ],
          }),
          id,
        );
    } catch (e) {
      patch(
        (x) => ({
          messages: [
            ...(response ? x.messages : x.messages.slice(0, -1)),
            { role: "error", text: e instanceof Error ? e.message : String(e) },
          ],
        }),
        id,
      );
    } finally {
      pending.current.delete(id);
      working(id, "");
      refresh();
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
  function threadMenu() {
    show({
      title: "Thread actions",
      items: [
        ["Fork thread with context", () => create(true)],
        ["Link pull request…", () => showPulls(null)],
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
        [t.pinned ? "Unpin thread" : "Pin thread", () => patch({ pinned: !t.pinned })],
        ...(status[t.id]
          ? []
          : [
              [
                t.settled ? "Restore thread" : "Settle thread",
                () => {
                  patch({ settled: !t.settled });
                  if (!t.settled) {
                    const other = state.threads.find((x) => x.id !== t.id && !x.settled);
                    other ? select(other.id) : create();
                  }
                },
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
      ["New thread", () => create(), "Ctrl+N"],
      ["New file", newFile],
      ["Open project", chooseProject],
      ["Toggle thread sidebar", () => sidebar(!left), "Ctrl+B"],
      ["Thread actions", threadMenu],
      ["Show GitHub Pull Requests", () => showPulls(null)],
      ...rail.map(([p]) => [p, () => view(p)] as Action),
    ];
    if (file)
      items.push(
        ["Save file", save, "Ctrl+S"],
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
      if (e.key === "Escape") {
        show(null);
        return;
      }
      if (!e.ctrlKey && !e.metaKey) return;
      const key = e.key.toLowerCase();
      const shortcuts: Record<string, () => void> = {
        p: commands,
        b: () => sidebar(!left),
        n: () => create(),
        s: save,
        ...(e.shiftKey
          ? { f: () => view("Search"), e: () => view("Explorer"), x: () => view("Extensions") }
          : {}),
      };
      if (shortcuts[key]) {
        e.preventDefault();
        e.stopPropagation();
        shortcuts[key]();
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
    <div className="workbench" data-theme={state.theme}>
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
      <main className="fill">
        {left && (
          <>
            <div className="sidebar-host" style={{ width: widths[0] }}>
              <Sidebar
                {...{ info, status, state, thread: t, select }}
                create={() => create()}
                menu={commands}
                explore={() => view("Explorer")}
              />
            </div>
            {divider(0)}
          </>
        )}
        {pullsOpen && (
          <PullRequests
            target={pullTarget}
            choose={showPulls}
            {...{ state, change, select, patch, thread: t, sidebar }}
            draft={pullDraft}
          />
        )}
        <section className="pane editor-pane fill" style={pullsOpen ? { display: "none" } : undefined}>
          <nav className="row tabs">
            <div className="row tab-strip fill">
              {t.tabs.map((path) => (
                <div
                  key={path}
                  className={"tab row " + (path === active ? "active" : "")}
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
                  Browse files<kbd>Ctrl Shift E</kbd>
                </button>
                <button onClick={newFile}>
                  <FilePlus2 />
                  New file
                </button>
                <button onClick={commands}>
                  <Command />
                  Commands<kbd>Ctrl P</kbd>
                </button>
                <button onClick={() => view("Threads")}>
                  <SquarePen />
                  Ask an agent
                </button>
              </div>
            )}
          </div>
        </section>
        {right && !pullsOpen && (
          <>
            {divider(1)}
            <aside className="pane right" style={{ width: widths[1] }}>
              {panel === "Threads" ? (
                <Chat
                  key={t.id}
                  {...{ info, thread: t, status, patch, send }}
                  fileReady={!!file}
                  menu={threadMenu}
                  cancel={() => call("cancel", t.id).catch(report)}
                  fork={() => create(true)}
                  openParent={() => select(t.parent!)}
                />
              ) : null}
              {visited.map((name) => (
                <div className="panel-view" key={name} hidden={panel !== name}>
                  <Panels
                    panel={name}
                    {...{ info, state, change, open, repo, refresh, revision, activate }}
                    create={newFile}
                    error={report}
                  />
                </div>
              ))}
            </aside>
          </>
        )}
        <div className="rail">
          {rail.map(([name, Icon]) => (
            <button
              key={name}
              title={name}
              className={right && panel === name ? "selected" : ""}
              onClick={() => (panel === name && right ? rightPane(false) : view(name))}
            >
              <Icon />
            </button>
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
      {dialog && <Palette key={dialog.title} dialog={dialog} close={() => show(null)} />}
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
