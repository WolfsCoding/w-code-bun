import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { TerminalPanel, useTerminal } from "./terminal";
import { createRoot } from "react-dom/client";
import { GitBranch, GitFork, X, FolderPlus, Command, FilePlus2, Files, SquarePen } from "lucide-react";
import { EditorGroups } from "./editorGroups";
import { groupsOf, updateGroups, type GroupAction } from "../../packages/editor/groups";
import { editDirtyBuffers, type BufferEdit } from "../../packages/editor/bufferEdits";
import { editFile } from "../../packages/editor/edits";
import {
  runEditorAction,
  closeFile,
  confirmEditorRead,
  projectFilesChanged,
  revealLine,
  getEditorIndentation,
  getEditorEol,
  type FileEdits,
} from "../../packages/editor";
import { available, type Extension } from "../../packages/extensions";
import type {
  AddedProject,
  Info,
  Project,
  ProjectPatch,
  Thread,
  State,
  Repo,
} from "../../packages/protocol";
import { isFixedShortcut, orderProjects } from "./projects/model";
import { ProjectIcon } from "./projects/ProjectIcon";
import { initial, createThread, language, nameOf, positionLabel, type Panel } from "./state";
import { Chat, type ChatHandle } from "./chat/Chat";
import { Announcer } from "./chat/Announcer";
import { isPending } from "./chat/display";
import { useChatRuns } from "./chat/useChatRuns";
import { firstMessage } from "./chat/titles";
import { useTitles } from "./chat/useTitles";
import { useAutoSettle } from "./threadbar/useAutoSettle";
import { useTaskEvents } from "./tasks/useTaskEvents";
import { Sidebar } from "./threadbar/Sidebar";
import { placement } from "./threadbar/model";
import { GlobalPanel, Panels } from "./panels";
import { Palette, type WorkbenchDialog, type Action } from "./dialogs";
import { ChangesDiff, type DiffMetadata, type Review } from "./changes-diff";
import type { GoToDiff } from "./changes-keys";
import type { DiffPosition } from "./changes-layout";
import { explorerActions } from "./explorer/explorerActions";
import { reconcileThread } from "./explorer/tabs";
import { call, callIn } from "./api";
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
import { navigationMenus, useThreadHistory, type NavigationTools } from "./navigation/commands";
import { UsageDialog } from "./usage/UsageDialog";
import { useLimits } from "./usage/limits";
import { ring } from "./usage/model";
import { fileDialog } from "./navigation/fileDialog";
import { TurnReview, SaveConflict, type Conflict } from "./Review";
import { Tooltip } from "./ui/Tooltip";
import { PullRequests } from "./pulls";
import type { PullLink, PullRef } from "../../packages/pulls/model";
import { WorkspaceContext, workspaceOf, type ProjectActions, type Workspace } from "./workspace";

type BufferState = { text: string; saved: string; version: string };
type OpenFiles = Record<string, BufferState>;
type Home = Pick<Thread, "project" | "worktree">;
const noFiles: OpenFiles = {};
const noRepo: Repo = { branch: "", changes: [] };
const firstSearch = { replace: false };
// Extensions and W Connect belong to the app. Every other panel shows one thread's workspace.
const needsThread = (panel: Panel) =>
  panel !== "Extensions" && panel !== "W Connect" && panel !== "Settings";

function Workbench({ info: initialInfo }: { info: Info }) {
  const [providers, detected] = useState(initialInfo.providers);
  const info = providers === initialInfo.providers ? initialInfo : { ...initialInfo, providers };
  const [state, set] = useState(() => initial(info));
  const latestState = useRef(state);
  latestState.current = state;
  const [everyProject, setProjects] = useState(info.projects);
  // An archived project is only seen in Settings. Its threads are not loaded and never saved.
  const projects = useMemo(() => everyProject.filter((project) => !project.archived), [everyProject]);
  // Everything below that is keyed by thread is that thread's own: which panel it shows, the
  // panels it has opened, its search request and its open diff. The key "" is no thread.
  const [panels, setPanels] = useState<Record<string, Panel>>({});
  const [visited, remember] = useState<Record<string, Panel[]>>({});
  const [searchRequests, focusSearch] = useState<Record<string, { replace: boolean }>>({});
  const [reveals, setReveals] = useState<Record<string, number>>({});
  const [reviews, setReviews] = useState<Record<string, Review | null>>({});
  // Files, git status and the reload counter are shared by the threads of one workspace root.
  const [buffers, setBuffers] = useState<Record<string, OpenFiles>>(info.state.recovery ?? {});
  const latestBuffers = useRef(buffers);
  latestBuffers.current = buffers;
  const [repos, setRepos] = useState<Record<string, Repo>>({});
  const [revisions, rev] = useState<Record<string, number>>({});
  const [issue, selectIssue] = useState<IssueRef>();
  const [pullTarget, setPullTarget] = useState<PullRef | null>(null);
  const [errors, readError] = useState<Record<string, string>>({});
  const [position, cursor] = useState("1:1");
  const [reviewPosition, setReviewPosition] = useState<DiffPosition | null>(null);
  const [reviewMetadata, setReviewMetadata] = useState<DiffMetadata | null>(null);
  const goToDiff = useRef<GoToDiff | null>(null);
  const chat = useRef<ChatHandle>(null);
  const keyHandler = useRef<(e: KeyboardEvent) => void>(null);
  const [dialog, show] = useState<WorkbenchDialog | null>(null);
  const [notice, notify] = useState("");
  const [historyId, reviewTurn] = useState<string>();
  const [conflict, compare] = useState<{ thread: string; conflict: Conflict }>();
  const [worktreesOpen, showWorktrees] = useState(false);
  const [usageOpen, showUsage] = useState(false);
  const limits = useLimits();
  const [left, sidebar] = useState(() => {
    const startup = info.preferences?.device.startSidebar ?? "auto";
    return startup === "auto" ? innerWidth >= 980 : startup === "open";
  });
  const [right, rightPane] = useState(true);
  const [widths, resize] = useState([
    Math.min(322, innerWidth * 0.208),
    Math.min(555, innerWidth * 0.329),
  ]);
  const selected = state.threads.find((item) => item.id === state.current);
  const workspace = selected && workspaceOf(selected, projects);
  const at = workspace ? selected.id : "";
  const panel = panels[at] ?? "Threads";
  const requestedLine = useRef<{
    thread: string;
    path: string;
    line: number;
    column?: number;
    length?: number;
  } | null>(null);
  const report = (e: unknown) => notify(e instanceof Error ? e.message : String(e));
  const change = (patch: Partial<State>) => set((s) => ({ ...s, ...patch }));
  const settings = useSettings(info, state, change, report, workspace?.project);
  const { preferences } = settings;
  const terminal = useTerminal(
    info,
    preferences.confirmTerminalClose,
    workspace && selected.id,
    workspace?.root,
  );
  const activeThread = useRef({ id: at, preferences });
  activeThread.current = { id: at, preferences };
  const hint = (id: CommandId) => binding(preferences, id);
  const rootOf = (thread: Home) =>
    thread.worktree ?? projects.find((project) => project.id === thread.project)?.root;
  function patch(p: Partial<Thread> | ((thread: Thread) => Partial<Thread>), id = at) {
    set((s) => ({
      ...s,
      threads: s.threads.map((x) =>
        x.id === id ? { ...x, ...(typeof p === "function" ? p(x) : p) } : x,
      ),
    }));
  }
  function view(name: Panel, replace = false, id = at) {
    if (name === "Settings") {
      show(null);
      settings.setOpen(true);
      return;
    }
    if (!id && needsThread(name) && name !== "Threads") return;
    showUsage(false);
    if (name === "Search") focusSearch((old) => ({ ...old, [id]: { replace } }));
    if (name !== "Source Control") setReviews((old) => (old[id] ? { ...old, [id]: null } : old));
    setPanels((old) => ({ ...old, [id]: name }));
    if (name === "Issues" || name === "Pull Requests") {
      if (matchMedia("(max-width: 850px)").matches) sidebar(false);
      return;
    }
    if (name !== "Threads")
      remember((old) => (old[id]?.includes(name) ? old : { ...old, [id]: [...(old[id] ?? []), name] }));
    rightPane(true);
  }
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
    reviewTurn(undefined);
    showUsage(false);
    change({ current: id });
    // Selecting the open thread again shows its conversation. Coming back to another thread
    // shows the panel it was left on, except the pages that cover the editor.
    if (id === at) view("Threads");
    else
      setPanels((old) =>
        old[id] === "Issues" || old[id] === "Pull Requests" ? { ...old, [id]: "Threads" } : old,
      );
  }
  function showPulls(target: PullRef | null | undefined, thread = at) {
    if (!thread) return;
    if (target === undefined) return view("Threads");
    if (thread !== at) select(thread);
    setPullTarget(target);
    view("Pull Requests", false, thread);
  }
  function start(next: Thread) {
    set((s) => ({ ...s, threads: [next, ...s.threads], current: next.id }));
    setPanels((old) => ({ ...old, [next.id]: "Threads" }));
    showUsage(false);
    rightPane(true);
  }
  function newThread(home?: Home, extra?: Partial<Thread>) {
    const scoped = state.projectScope?.length
      ? projects.filter((project) => state.projectScope!.includes(project.id))
      : projects;
    const listed = scoped.length ? scoped : projects;
    // A sidebar that hides the selected thread's project would hide the new thread too.
    const target =
      home ??
      (workspace && listed.some((project) => project.id === selected.project)
        ? selected
        : listed[0] && { project: listed[0].id });
    if (!target) return addProject();
    const source = workspace ? selected : state.threads[0];
    const next = createThread(source?.provider ?? "codex", target);
    // The thread starts with its own project's defaults, permissions included.
    const defaults = settings.preferencesOf(target.project);
    Object.assign(next, freshThreadDefaults(source ?? next, defaults));
    if (!source || rootOf(source) !== rootOf(next)) Object.assign(next, { tabs: [], active: "" });
    else if (defaults.reuseTabs) {
      next.editorGroups = source.editorGroups;
      next.activeGroup = source.activeGroup;
    }
    start(Object.assign(next, extra));
    return next;
  }
  function fork(source: Thread, through?: number) {
    const next = createThread(source.provider, source, source);
    if (through !== undefined) next.messages = next.messages.slice(0, through + 1);
    next.editorGroups = source.editorGroups;
    next.activeGroup = source.activeGroup;
    start(next);
  }
  // Opens a worktree of `thread`'s project as a workspace: the thread already there, or a new one.
  function openWorktree(thread: Thread, root: string, draft?: string) {
    const project = projects.find((item) => item.id === thread.project);
    if (!project) return;
    const home = { project: project.id, worktree: root === project.root ? undefined : root };
    const existing = state.threads
      .filter((x) => x.project === project.id && rootOf(x) === root && !x.archivedAt)
      .sort((a, b) => b.updated - a.updated)[0];
    if (existing && draft === undefined) select(existing.id);
    else newThread(home, draft === undefined ? undefined : { draft, access: "approval-required" });
  }
  function load({ project, threads, preferences: overrides, recovery, activeTurns }: AddedProject) {
    if (overrides) settings.adopt(project.id, overrides);
    const known = new Set(state.threads.map((x) => x.id));
    const returned = threads.filter((x) => !known.has(x.id));
    set((s) => ({ ...s, threads: [...returned, ...s.threads] }));
    if (recovery) setBuffers((old) => ({ ...recovery, ...old }));
    if (activeTurns?.length) follow(activeTurns, threads);
  }
  function adopt(added: AddedProject) {
    load(added);
    const { project, threads } = added;
    const latest = threads.filter((x) => !x.archivedAt).sort((a, b) => b.updated - a.updated)[0];
    if (latest) {
      change({ current: latest.id });
      return;
    }
    const first = newThread({ project: project.id });
    if (!first) return;
    callIn(project.root, "list", "")
      .then((entries) => {
        const welcome = entries.find((e) => e.name.toLowerCase() === "readme.md" && !e.directory);
        if (welcome)
          patch(
            (prev) => (prev.tabs.length ? {} : { active: welcome.path, tabs: [welcome.path] }),
            first.id,
          );
      })
      .catch(report);
  }
  async function attach(path?: string) {
    try {
      const added = await call("addProject", path);
      if (!added) return;
      // Only this project: the host may already list another one whose threads are on their way.
      setProjects((list) =>
        list.some((item) => item.id === added.project.id)
          ? list.map((item) => (item.id === added.project.id ? added.project : item))
          : [...list, added.project],
      );
      adopt(added);
    } catch (error) {
      report(error);
    }
  }
  function addProject() {
    if (info.desktop) void attach();
    // Without a desktop shell the host cannot show a folder dialog.
    else
      show({
        title: "Add project",
        placeholder: "Full path of a folder on this computer",
        items: [],
        submit: (path) => void attach(path.trim()),
      });
  }
  // `leave` tells the host, and returns the project when it stays on the list as an archived one.
  async function detach(project: Project, leave: () => Promise<Project | void>) {
    await save();
    const archived = await leave();
    const kept = latestState.current.threads.filter((x) => x.project !== project.id);
    sent.current.delete(project.id);
    setProjects((list) => list.flatMap((item) => (item.id === project.id ? (archived ?? []) : item)));
    set((s) => ({
      ...s,
      threads: s.threads.filter((x) => x.project !== project.id),
      current: s.threads.some((x) => x.id === s.current && x.project !== project.id) ? s.current : null,
      projectScope: s.projectScope?.filter((id) => id !== project.id),
    }));
    // The project's unsaved text stays in its saved row and returns with it. A thread of
    // another project can work in this folder as a worktree, and then keeps the text.
    if (!kept.some((x) => rootOf(x) === project.root))
      setBuffers(({ [project.root]: _, ...rest }) => rest);
    terminal.keep(new Set(kept.map((x) => x.id)));
  }
  function removeProject(id: string) {
    const project = everyProject.find((item) => item.id === id);
    if (!project) return;
    show({
      title: "Remove " + project.name + "?",
      description:
        "Its threads leave the sidebar. The files stay on disk, and adding the folder again brings the threads back.",
      confirmLabel: "Remove project",
      destructive: true,
      onConfirm: () => detach(project, async () => void (await call("removeProject", id))),
    });
  }
  async function archiveProject(id: string) {
    const project = projects.find((item) => item.id === id);
    if (project) await detach(project, () => call("archiveProject", id));
  }
  async function restoreProject(id: string) {
    const added = await call("restoreProject", id);
    setProjects((list) => list.map((item) => (item.id === id ? added.project : item)));
    load(added);
  }
  // The list changes once the host has saved, so an icon is never read before it is there.
  async function updateProject(id: string, patch: ProjectPatch) {
    try {
      const next = await call("updateProject", id, patch);
      setProjects((list) => list.map((item) => (item.id === id ? next : item)));
    } catch (error) {
      report(error);
    }
  }
  const projectActions: ProjectActions = {
    list: orderProjects(projects),
    archived: everyProject.filter((project) => project.archived),
    scope: state.projectScope?.length ? state.projectScope : undefined,
    setScope: (ids) => change({ projectScope: ids?.length ? ids : undefined }),
    add: addProject,
    remove: removeProject,
    archive: archiveProject,
    restore: restoreProject,
    update: (id, patch) => void updateProject(id, patch),
    settings: settings.openProject,
    newThread: (project) => void newThread(project === undefined ? undefined : { project }),
  };
  function pickProject(title: string, run: (project: Project) => void) {
    show({
      title,
      items: projects.map((project): Action => [project.name, () => run(project), project.root]),
    });
  }
  const gitRequest = useRef<Record<string, number>>({});
  const refresh = async (root: string) => {
    const request = (gitRequest.current[root] = (gitRequest.current[root] ?? 0) + 1);
    rev((old) => ({ ...old, [root]: (old[root] ?? 0) + 1 }));
    projectFilesChanged();
    try {
      const current = await callIn(root, "git");
      if (request === gitRequest.current[root]) setRepos((old) => ({ ...old, [root]: current }));
    } catch (error) {
      if (request === gitRequest.current[root]) report(error);
    }
  };
  useEffect(() => {
    if (workspace) void refresh(workspace.root);
  }, [workspace?.root]);
  const { providerCheckSeconds, gitFetchSeconds } = preferences;
  useEffect(() => {
    if (!providerCheckSeconds) return;
    const check = () => void call("checkProviders").then(detected, () => {});
    const timer = setInterval(check, providerCheckSeconds * 1000);
    return () => clearInterval(timer);
  }, [providerCheckSeconds]);
  const fetchRoot = workspace && repos[workspace.root]?.branch ? workspace.root : undefined;
  useEffect(() => {
    if (!gitFetchSeconds || !fetchRoot) return;
    const root = fetchRoot;
    let active = true;
    let fetching = false;
    async function fetchRemote() {
      if (fetching) return;
      fetching = true;
      const request = gitRequest.current[root];
      // Being offline is not worth a notice. The next round tries again.
      const next = await callIn(root, "fetchRemote").catch(() => undefined);
      fetching = false;
      if (next && active && request === gitRequest.current[root])
        setRepos((old) =>
          JSON.stringify(old[root]) === JSON.stringify(next) ? old : { ...old, [root]: next },
        );
    }
    void fetchRemote();
    const timer = setInterval(fetchRemote, gitFetchSeconds * 1000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [gitFetchSeconds, fetchRoot]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(""), 4800);
    return () => clearTimeout(timer);
  }, [notice]);
  const writes = useRef(Promise.resolve());
  // What the host last got: each project's part under its id, the state they share under "".
  const sent = useRef(new Map<string, string>());
  function save() {
    const recovery = Object.fromEntries(
      Object.entries(latestBuffers.current)
        .map(([root, files]) => [
          root,
          Object.fromEntries(Object.entries(files).filter(([, b]) => b.text !== b.saved)),
        ])
        .filter(([, files]) => Object.keys(files).length),
    );
    const { threads, ...shared } = { ...latestState.current, recovery };
    const { current, installed, theme, fontSize, wordWrap } = shared;
    // A project's threads go in a request of their own, so the host's size limit applies to
    // each project. A project is sent again only when what its saved row holds has changed.
    const changed = projects
      .map((project) => {
        const mine = threads.filter((thread) => thread.project === project.id);
        const selected = mine.some((thread) => thread.id === current) && current;
        const row = [mine, recovery[project.root], selected, installed, theme, fontSize, wordWrap];
        return { id: project.id, loaded: [project.id], threads: mine, json: JSON.stringify(row) };
      })
      .filter((part) => sent.current.get(part.id) !== part.json);
    // The shared state travels with every request. It goes alone when no project changed.
    const rest = JSON.stringify(shared);
    if (!changed.length && sent.current.get("") !== rest)
      changed.push({ id: "", loaded: [], threads: [], json: rest });
    for (const part of changed) sent.current.set(part.id, part.json);
    if (changed.length) sent.current.set("", rest);
    writes.current = writes.current.then(async () => {
      try {
        for (const part of changed)
          await call("persist", { ...shared, threads: part.threads }, part.loaded);
      } catch (error) {
        for (const part of changed) sent.current.delete(part.id);
        sent.current.delete("");
        throw error;
      }
    });
    const done = writes.current;
    writes.current = done.catch(report);
    return done;
  }
  useEffect(() => {
    const timer = setTimeout(() => void save().catch(() => {}), 120);
    return () => clearTimeout(timer);
  }, [state, buffers, projects]);
  const titles = useTitles(patch, rootOf, notify);
  const { status, requests, send, sendQueued, respond, follow } = useChatRuns(
    state,
    set,
    patch,
    rootOf,
    (root) => void refresh(root),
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
    (thread, message) => {
      if (settings.preferencesOf(thread.project).generateTitles) titles.name(thread, message);
    },
    info.activeTurns,
  );
  useAutoSettle(state, set, status, preferences, rootOf);
  // The host starts a scheduled run and keeps its thread until a saved state holds it.
  const taskVersion = useTaskEvents((threads, turns) => {
    const known = new Set(latestState.current.threads.map((x) => x.id));
    const created = threads.filter((x) => !known.has(x.id) && rootOf(x));
    if (!created.length) return;
    set((s) => ({ ...s, threads: [...created, ...s.threads] }));
    follow(turns, created);
  });
  const activity = workspace ? status[selected.id] : undefined;
  const windowTitle = [
    ...(preferences.announceTitle && workspace
      ? [activity && (isPending(activity) ? activity : "Working"), selected.title]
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
    const thread = state.threads.find((x) => x.id === id);
    const root = thread && rootOf(thread);
    if (root) await call("forgetThread", root, id);
    set((s) => ({
      ...s,
      threads: s.threads
        .filter((x) => x.id !== id)
        .map((x) => (x.parent === id ? { ...x, parent: undefined } : x)),
      current: s.current === id ? null : s.current,
    }));
  }
  const history = useThreadHistory(state.threads, state.current, select);
  useEffect(() => {
    // The app was started on a folder. Stay on the saved thread when it is in that project.
    const started = projects.find((project) => project.id === info.startProject);
    if (!started || selected?.project === started.id) return;
    adopt({
      project: started,
      threads: state.threads.filter((x) => x.project === started.id),
    });
  }, []);

  // What one thread does in its workspace. The selected thread gets one, and so does every
  // thread whose panels stay mounted while another thread is selected.
  function session(thread: Thread, ws: Workspace) {
    const { root } = ws;
    const { id, active } = thread;
    const files = buffers[root] ?? noFiles;
    const file = Object.hasOwn(files, active) ? files[active] : undefined;
    const review = reviews[id] ?? null;
    const peers = state.threads.filter((x) => rootOf(x) === root);
    const dirty = (path: string) => files[path]?.text !== files[path]?.saved;
    const windowsPaths = root.includes("\\");
    const pathKey = (path: string) => (windowsPaths ? path.toLowerCase() : path);
    const update = (change: (files: OpenFiles) => OpenFiles) =>
      setBuffers((all) => ({ ...all, [root]: change(all[root] ?? noFiles) }));
    const setReview = (next: Review | null) => setReviews((old) => ({ ...old, [id]: next }));
    const reveal = () => setReveals((old) => ({ ...old, [id]: (old[id] ?? 0) + 1 }));
    const release = (path: string) => closeFile(path, root);
    function dispatch(action: GroupAction) {
      if (action.type === "open") setReview(null);
      patch(
        (thread) => ({
          ...updateGroups(thread, action),
          ...("path" in action && action.type !== "view" && action.path === thread.preview
            ? { preview: undefined }
            : {}),
        }),
        id,
      );
    }
    function open(path: string, line?: number, column?: number, length?: number) {
      reveal();
      if (line && path === active && file && id === at) revealLine(line, column, length);
      else requestedLine.current = line ? { thread: id, path, line, column, length } : null;
      dispatch({ type: "open", path });
    }
    // W Code opens to the side in the group right of the active one, or in a new group.
    function openToSide(path: string, line?: number, column?: number) {
      const groups = groupsOf(thread);
      const index = Math.max(
        0,
        groups.findIndex((g) => g.id === thread.activeGroup),
      );
      const source = groups[index];
      reveal();
      requestedLine.current = line ? { thread: id, path, line, column } : null;
      if (groups[index + 1]) return dispatch({ type: "open", id: groups[index + 1].id, path });
      if (!source.active) return dispatch({ type: "open", path });
      const group = crypto.randomUUID();
      dispatch({ type: "split", id: source.id, newId: group });
      dispatch({ type: "open", id: group, path });
      if (source.active !== path) dispatch({ type: "close", id: group, path: source.active });
    }
    function closeTab(path: string, group: string, force = false) {
      const anotherGroup = groupsOf(thread).some((g) => g.id !== group && g.tabs.includes(path));
      const shared = anotherGroup || peers.some((x) => x.id !== id && x.tabs.includes(path));
      if (dirty(path) && !force && !anotherGroup) {
        show({
          title: "Save changes to " + nameOf(path) + "?",
          description:
            "Discarding changes to " +
            path +
            " removes your edits" +
            (shared ? " in all threads." : "."),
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
        setTimeout(() => release(path), 0);
      }
    }
    function edit(text: string, path = active) {
      if (thread.preview === path) patch({ preview: undefined }, id);
      update((b) => ({ ...b, [path]: { ...b[path], text } }));
    }
    function applySearchEdits(edits: BufferEdit[]) {
      editDirtyBuffers(edits, latestBuffers.current[root] ?? noFiles, root);
      update((prior) => {
        const next = { ...prior };
        for (const { path, after } of edits) next[path] = { ...prior[path], text: after };
        return next;
      });
    }
    // A rename reaches past the file in the editor. An unsaved tab changes in place, where
    // it can be undone, and every other file changes on disk.
    async function editFiles(edits: FileEdits[]) {
      const open = latestBuffers.current[root] ?? noFiles;
      const change = (path: string, before: string, changes: FileEdits["edits"]) => {
        const after = editFile(before, changes);
        if (after === undefined) throw Error(path + " changed. Try the rename again.");
        return { path, before, after };
      };
      const unsaved: BufferEdit[] = [];
      const saved: (BufferEdit & { version: string })[] = [];
      try {
        for (const { path, edits: changes } of edits) {
          const tab = Object.hasOwn(open, path) ? open[path] : undefined;
          if (tab && tab.text !== tab.saved) unsaved.push(change(path, tab.text, changes));
          else {
            const { text, version } = await ws.call("read", path);
            saved.push({ ...change(path, text, changes), version });
          }
        }
        // Every file was checked before the first one changes.
        for (const { path, after, version } of saved) await ws.call("save", path, after, version);
        if (unsaved.length) applySearchEdits(unsaved);
        return true;
      } catch (error) {
        report(error);
        return false;
      } finally {
        if (saved.length) void refresh(root);
      }
    }
    async function saveBuffer(path: string, group?: string) {
      const buffer = files[path];
      try {
        const { version } = await ws.call("save", path, buffer.text, buffer.version);
        update((b) => (b[path] ? { ...b, [path]: { ...b[path], saved: buffer.text, version } } : b));
        if (group) closeTab(path, group, true);
        void refresh(root);
      } catch (e) {
        if (!(e instanceof Error && e.message.startsWith("Conflict:"))) throw e;
        const disk = await ws.call("read", path);
        compare({ thread: id, conflict: { path, group, local: buffer.text, disk } });
      }
    }
    function saveActive() {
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
      const read = ws
        .call("read", active)
        .then((data) => update((b) => ({ ...b, [active]: { ...data, saved: data.text } })));
      if (force) return read;
      void read.catch(report);
    }
    function newFile() {
      show({
        title: "New file path, e.g. src/index.ts",
        items: [],
        submit: (path) =>
          ws
            .call("save", path, "", null)
            .then(() => {
              open(path);
              void refresh(root);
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
        patch(
          { draft: [thread.draft, ext.prompt + "\nFile: " + active].filter(Boolean).join("\n\n") },
          id,
        );
        view("Threads", false, id);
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
    function checkpointChanged(removed: string[]) {
      if (removed.length) {
        const deleted = new Set(removed.map(pathKey));
        const paths = Object.keys(files).filter((path) => deleted.has(pathKey(path)));
        const here = new Set(peers.map((x) => x.id));
        update((old) => {
          const next = { ...old };
          for (const path of paths) delete next[path];
          return next;
        });
        set((s) => ({
          ...s,
          threads: s.threads.map((x) =>
            here.has(x.id)
              ? x.tabs
                  .filter((path) => deleted.has(pathKey(path)))
                  .reduce(
                    (t, path) =>
                      reconcileThread(t, { kind: "delete", path, directory: false }, windowsPaths),
                    x,
                  )
              : x,
          ),
        }));
        setTimeout(() => paths.forEach(release), 0);
      }
      reveal();
      void refresh(root);
    }
    function pullDraft(link: PullLink, draft: string) {
      start({
        ...createThread(thread.provider, thread),
        access: settings.preferencesOf(thread.project).defaultAccess,
        model: thread.model,
        effort: thread.effort,
        tabs: thread.tabs,
        active: thread.active,
        title: "#" + link.number + " " + link.title,
        pullRequests: [link],
        draft,
      });
    }
    const explorer = explorerActions({
      ws,
      thread,
      threads: peers,
      buffers: files,
      set,
      update,
      patch: (fields) => patch(fields, id),
      release,
      open,
      chat: () => view("Threads", false, id),
      revealId: reveals[id] ?? 0,
      reveal,
    });
    return {
      thread,
      ws,
      files,
      file,
      active,
      review,
      setReview,
      repo: repos[root] ?? noRepo,
      revision: revisions[root] ?? 0,
      refresh: () => refresh(root),
      dirty,
      pathKey,
      update,
      dispatch,
      open,
      openToSide,
      closeTab,
      edit,
      editFiles,
      applySearchEdits,
      save: saveActive,
      reload,
      newFile,
      activate,
      checkpointChanged,
      pullDraft,
      explorer,
    };
  }
  const s = workspace ? session(selected, workspace) : undefined;
  const hasWorktrees = !!s && info.worktrees && !!s.repo.branch;
  const pullsOpen = !!s && panel === "Pull Requests";
  const issuesOpen = !!s && panel === "Issues";
  const statusPath = s && (s.review ? s.review.path : s.file && s.active);
  const metadata = s
    ? s.review
      ? reviewMetadata
      : s.file && {
          eol: getEditorEol(s.active, s.file.text, s.ws.root) === "\r\n" ? "CRLF" : "LF",
          indentation: getEditorIndentation(s.active, s.file.text, s.ws.root).label,
        }
    : null;
  const visibleFiles = JSON.stringify(
    s
      ? [
          ...new Set(
            groupsOf(s.thread)
              .map((group) => group.active)
              .filter(Boolean),
          ),
        ]
      : [],
  );
  useEffect(() => {
    readError({});
    if (!s) return;
    const { root } = s.ws;
    let alive = true;
    for (const path of JSON.parse(visibleFiles) as string[]) {
      if (s.dirty(path)) continue;
      s.ws
        .call("read", path)
        .then((data) => {
          if (!alive) return;
          confirmEditorRead(path, data.text, root);
          s.update((b) => {
            const old = Object.hasOwn(b, path) ? b[path] : undefined;
            return old && (old.version === data.version || old.text !== old.saved)
              ? b
              : { ...b, [path]: { ...data, saved: data.text } };
          });
        })
        .catch((e) => {
          if (alive) {
            readError((errors) => ({ ...errors, [path]: e.message }));
            if (Object.hasOwn(s.files, path)) report(e);
          }
        });
    }
    return () => {
      alive = false;
    };
  }, [visibleFiles, s?.revision, at]);
  useEffect(() => {
    const target = requestedLine.current;
    if (target && s?.file && target.thread === at && target.path === s.active) {
      requestedLine.current = null;
      requestAnimationFrame(() => revealLine(target.line, target.column, target.length));
    }
  }, [s?.active, s?.thread.activeGroup, !!s?.file, at]);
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
    if (!s) return;
    const t = s.thread;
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
        ["Fork thread with context", () => fork(t)],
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
              submit: (title) => patch({ title }, t.id),
            }),
        ],
        ...(firstMessage(t) && !titles.writing[t.id]
          ? [["Regenerate title", () => titles.regenerate(t)] as Action]
          : []),
        [
          t.pinned ? "Unpin thread" : "Pin thread",
          () =>
            confirmAction(t.pinned && preferences.confirmUnpin, "Unpin thread", () =>
              patch(placement(t.pinned ? "Active" : "Pinned", Date.now()), t.id),
            ),
        ],
        ...(status[t.id]
          ? []
          : [
              [
                t.settled ? "Restore thread" : "Settle thread",
                () =>
                  confirmAction(!t.settled && preferences.confirmArchive, "Settle thread", () => {
                    patch(placement(t.settled ? "Active" : "Settled", Date.now()), t.id);
                    if (!t.settled) {
                      const other = state.threads.find(
                        (x) => x.id !== t.id && x.project === t.project && !x.settled && !x.archivedAt,
                      );
                      other ? select(other.id) : change({ current: null });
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
          ? [["Start fresh provider session", () => patch({ sessionId: undefined }, t.id)] as Action]
          : []),
      ],
    });
  }
  const names = Object.fromEntries(projects.map((project) => [project.id, project.name]));
  const tools: NavigationTools = {
    terminal:
      s && terminal.profiles.length ? { run: terminal.toggle, active: terminal.drawer.open } : undefined,
    connect: () => view("W Connect"),
    usage: () => showUsage(!usageOpen),
  };
  const toggleLeft = () => sidebar(!left);
  const toggleRight = () => rightPane(!right);
  const switchThread = () =>
    show({
      title: "Switch thread",
      items: state.threads
        .filter((thread) => !thread.settled)
        .map((thread) => [
          thread.title,
          () => select(thread.id),
          thread.id === at ? "Current" : names[thread.project],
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
  const reviewLine = s?.review && reviewPosition ? goToReviewLine : undefined;
  const menus = navigationMenus({
    projects: projectActions,
    pick: pickProject,
    tools,
    view,
    history,
    commands,
    switchThread,
    toggleLeft,
    toggleRight,
    thread: s && {
      menu: threadMenu,
      goToFile,
      goToLine: reviewLine,
      editor:
        s.file && !s.review
          ? {
              save: s.save,
              close: () => s.closeTab(s.active, s.thread.activeGroup ?? "main"),
              run: runEditorAction,
            }
          : undefined,
    },
    shortcuts: () =>
      show({ title: "Keyboard shortcuts", items: menuActions.filter((action) => action[2]) }),
  });
  const menuActions = menus.flatMap((menu) => menu.groups.flat()).map(([, ...action]): Action => action);
  const actions =
    (terminal.profiles.length && projects.find((item) => item.id === s?.ws.project)?.actions) || [];
  function goToFile() {
    if (!s) return;
    const recent = [...new Set(groupsOf(s.thread).flatMap((group) => group.tabs))];
    show(fileDialog({ ws: s.ws, recent, open: s.open, openToSide: s.openToSide, commands }));
  }
  function commands(value = "") {
    const items: Action[] = menuActions
      .filter(([, run]) => run !== commands)
      .map(([label, run, hint]) => [label === "New Thread" ? "New thread" : label, run, hint]);
    items.push([
      "Find Thread",
      () => {
        sidebar(true);
        requestAnimationFrame(() =>
          document.querySelector<HTMLInputElement>(".threadbar input[type=search]")?.focus(),
        );
      },
    ]);
    if (s) {
      items.push(
        ["New File…", s.newFile],
        ["Replace in files", () => view("Search", true), "Ctrl+Shift+H"],
        ["Show GitHub Pull Requests", () => showPulls(null)],
        ["Turn history", () => reviewTurn("")],
        [
          "Rewind, Fork or Start a Side Chat",
          () => (chat.current ? chat.current.forks() : notify("Open an active conversation first.")),
        ],
        ...Object.keys(s.files)
          .filter(s.dirty)
          .map((path): Action => ["Open unsaved file · " + path, () => s.open(path)]),
        ["Issues", () => view("Issues")],
        ...actions.map((item): Action => ["Run " + item.name, () => terminal.run(item), item.shortcut]),
      );
      if (hasWorktrees) items.push(["Manage Worktrees", () => showWorktrees(true), "Ctrl+Shift+L"]);
    }
    if (s)
      for (const ext of available(state))
        if (state.installed.includes(ext.id))
          items.push([ext.command, () => s.activate(ext), "Extension"]);
    for (const thread of state.threads)
      if (!thread.settled) items.push([thread.title, () => select(thread.id), "Thread"]);
    if (s?.file && !s.review)
      items.push(["Reload from disk" + (s.dirty(s.active) ? " and discard edits" : ""), s.reload]);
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
      // Without a selected thread the workspace commands have nothing to act on and do nothing.
      const shortcuts: Record<CommandId, () => void> = {
        palette: commands,
        quickOpen: goToFile,
        sidebar: () => sidebar(!left),
        newThread: () => void newThread(),
        save: () => s?.save(),
        search: () => view("Search"),
        explorer: () => view("Explorer"),
        extensions: () => view("Extensions"),
        settings: () => view("Settings"),
        changes: () => view("Source Control"),
        panel: () => rightPane(!right),
      };
      const id = (Object.keys(bindings) as CommandId[]).find((id) => hint(id) === key);
      const action = actions.find((item) => item.shortcut === key && !isFixedShortcut(key));
      if (id) {
        e.preventDefault();
        e.stopPropagation();
        shortcuts[id]();
      } else if (action) {
        // The tooltip is a popover too. It holds no keys and is still closing here.
        if (dialog || document.querySelector(":popover-open:not([role=tooltip])")) return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) terminal.run(action);
      } else if (!e.altKey) {
        const run = e.shiftKey
          ? ({ p: commands, o: () => void newThread() } as Record<string, () => void>)[rawKey]
          : (
              {
                k: commands,
                g:
                  e.target instanceof Element &&
                  e.target.closest("input, textarea, select, [contenteditable=true]")
                    ? undefined
                    : reviewLine,
                o: addProject,
                "[": history.back,
                "]": history.forward,
                u: tools.usage,
              } as Record<string, (() => void) | undefined>
            )[rawKey];
        if (run) {
          e.preventDefault();
          e.stopPropagation();
          run();
        }
      }
    }
    keyHandler.current = keys;
  });
  // A listener that is removed and added again while a key is being dispatched misses that key.
  // The tooltip renders on keydown, so this one stays for the life of the window.
  useEffect(() => {
    const listener = (e: KeyboardEvent) => keyHandler.current?.(e);
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, []);
  const panelWidth = Math.min(
    (!preferences.sharedPanelWidth && s?.thread.panelWidth) || widths[1],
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
          if (index === 1 && s && !preferences.sharedPanelWidth) return patch({ panelWidth: width });
          const next = widths.slice();
          next[index] = width;
          resize(next);
        }}
      />
    );
  }
  const fullChat = !!s && right && panel === "Threads" && !s.thread.tabs.length;
  // The side pane holds the conversation and the panels. It stays mounted while hidden, so
  // every thread finds its search, files and changes as it left them.
  const sideShown = right && !pullsOpen && !issuesOpen && (!!s || !needsThread(panel));
  const mounted = Object.entries(visited).flatMap(([id, names]) => {
    const thread = state.threads.find((x) => x.id === id);
    const ws = thread && workspaceOf(thread, projects);
    return ws ? [{ names, owner: id === at && s ? s : session(thread, ws) }] : [];
  });
  const unsaved = s && conflict?.thread === at ? conflict.conflict : undefined;
  const { style, ...attributes } = appearance(preferences);
  const workbench = (
    <WorkspaceContext.Provider value={workspace ?? null}>
      <div
        className="workbench"
        data-theme={settings.look.base}
        data-palette={settings.look.palette && ""}
        {...attributes}
        style={{ ...style, ...paletteVars(settings.look) }}
      >
        <Titlebar windows={info.windows} menus={menus} />
        <main className={terminal.drawer.open ? "fill term-layout" : "fill"}>
          <div className="sidebar-host" hidden={!left} style={{ width: widths[0] }}>
            <Sidebar
              {...{ info, status, state, select, preferences, fork, titles }}
              projects={projectActions}
              update={set}
              openPullRequests={(link, thread) => showPulls(link ?? null, thread)}
              openIssues={() => view("Issues")}
            />
          </div>
          {left && divider(0)}
          {s ? (
            <>
              {issuesOpen && (
                <IssuesPage
                  key={s.ws.root}
                  {...{ state, change, select, issue, selectIssue }}
                  close={() => view("Threads")}
                />
              )}
              {pullsOpen && (
                <PullRequests
                  key={s.ws.root}
                  target={pullTarget}
                  choose={showPulls}
                  {...{ state, change, select, patch, thread: s.thread, sidebar }}
                  draft={s.pullDraft}
                />
              )}
              {!fullChat && (
                <EditorGroups
                  covered={pullsOpen || issuesOpen}
                  onGoToLine={(prompt) => show({ title: "Go to line", items: [], ...prompt })}
                  onFindOptionChange={(key, enabled) =>
                    set((old) => ({ ...old, findOptions: { ...old.findOptions, [key]: enabled } }))
                  }
                  review={
                    s.review && (
                      <ChangesDiff
                        review={s.review}
                        repo={s.repo}
                        revision={s.revision}
                        open={s.open}
                        dirty={s.dirty}
                        preferences={preferences}
                        save={(patch) => settings.write("device", patch)}
                        onPositionChange={setReviewPosition}
                        onMetadataChange={setReviewMetadata}
                        goToRef={goToDiff}
                        close={() => s.setReview(null)}
                      />
                    )
                  }
                  thread={s.thread}
                  workspace={s.ws.root}
                  buffers={s.files}
                  repo={s.repo}
                  dispatch={s.dispatch}
                  edit={s.edit}
                  openAt={s.open}
                  editFiles={s.editFiles}
                  save={s.save}
                  {...{ state, errors, cursor }}
                  close={s.closeTab}
                  togglePanel={() => rightPane(!right)}
                >
                  <div className="welcome">
                    <img src="/mark.svg" alt="W Code" />
                    <strong>{s.ws.name}</strong>
                    <button onClick={() => view("Explorer")}>
                      <Files />
                      Browse files<kbd>Ctrl+Shift+E</kbd>
                    </button>
                    <button onClick={s.newFile}>
                      <FilePlus2 />
                      New file
                    </button>
                    <button onClick={() => commands()}>
                      <Command />
                      Commands<kbd>Ctrl+Shift+P</kbd>
                    </button>
                    <button onClick={() => view("Threads")}>
                      <SquarePen />
                      Ask an agent
                    </button>
                  </div>
                </EditorGroups>
              )}
            </>
          ) : (
            <section className="pane editor-pane fill" aria-label="No thread selected">
              <div className="welcome fill">
                <img src="/mark.svg" alt="W Code" />
                <strong>No thread selected</strong>
                {projects.length > 0 && (
                  <button onClick={() => void newThread()}>
                    <SquarePen />
                    New Thread<kbd>Ctrl+N</kbd>
                  </button>
                )}
                <button onClick={addProject}>
                  <FolderPlus />
                  Add Project<kbd>Ctrl+O</kbd>
                </button>
              </div>
            </section>
          )}
          {sideShown && !fullChat && divider(1)}
          <aside
            className={fullChat ? "pane right full-chat" : "pane right"}
            style={sideShown ? (fullChat ? undefined : { width: panelWidth }) : { display: "none" }}
          >
            {s && sideShown && panel === "Threads" && (
              <Chat
                ref={chat}
                key={s.thread.id}
                {...{ info, thread: s.thread, status, patch }}
                titling={titles.writing[s.thread.id]}
                setFavoriteModels={(favoriteModels) => settings.write("device", { favoriteModels })}
                open={s.open}
                requests={requests[s.thread.id] ?? []}
                respond={(id, answer) => respond(s.thread.id, id, answer)}
                send={(how) => send(s.thread, how)}
                sendQueued={(item) => sendQueued(s.thread, item)}
                editorText={s.file?.text}
                branch={s.repo.branch}
                menu={threadMenu}
                menuOpen={menuOpen}
                projectActions={
                  terminal.profiles.length
                    ? { actions, run: terminal.run, edit: () => settings.openProject(s.ws.project) }
                    : undefined
                }
                onReviewTurn={reviewTurn}
                unsaved={(path) =>
                  Object.keys(s.files).some(
                    (open) => s.pathKey(open) === s.pathKey(path) && s.dirty(open),
                  )
                }
                onFilesRestored={s.checkpointChanged}
                cancel={() => call("cancel", s.thread.id).catch(report)}
                fork={(through) => fork(s.thread, through)}
                openParent={() => select(s.thread.parent!)}
              />
            )}
            {mounted.map(({ names, owner }) => (
              <WorkspaceContext.Provider key={owner.thread.id} value={owner.ws}>
                {names.map((name) => {
                  const visible = sideShown && owner === s && panel === name;
                  return (
                    <div className="panel-view" key={name} hidden={!visible}>
                      <Panels
                        panel={name}
                        thread={owner.thread}
                        searchRequest={searchRequests[owner.thread.id] ?? firstSearch}
                        review={owner.review}
                        setReview={owner.setReview}
                        dirty={owner.dirty}
                        buffers={owner.files}
                        applySearchEdits={owner.applySearchEdits}
                        open={owner.open}
                        repo={owner.repo}
                        refresh={owner.refresh}
                        revision={owner.revision}
                        activate={owner.activate}
                        explorer={owner.explorer}
                        {...{ info, state, change, visible }}
                        error={report}
                      />
                    </div>
                  );
                })}
              </WorkspaceContext.Provider>
            ))}
            {!s && sideShown && (
              <div className="panel-view">
                <GlobalPanel
                  panel={panel}
                  state={state}
                  change={change}
                  activate={() => notify("Select a thread first")}
                  error={report}
                />
              </div>
            )}
          </aside>
          <TerminalPanel terminal={terminal} look={settings.look} />
          <ActivityRail
            panel={right ? panel : null}
            tools={tools}
            thread={!!s}
            usage={
              preferences.hiddenNavigationEntries.includes("usage")
                ? undefined
                : ring(limits.limits?.list)
            }
            toggle={(name) => (panel === name && right ? rightPane(false) : view(name))}
          />
        </main>
        <footer className="row">
          {s && (
            <button data-tip={s.ws.root} onClick={() => view("Explorer")}>
              <ProjectIcon project={{ id: s.ws.project, name: s.ws.name, icon: s.ws.icon }} />
              {s.ws.name}
            </button>
          )}
          {s?.repo.branch && (
            <button onClick={() => view("Source Control")}>
              <GitBranch />
              {s.repo.branch}
              {s.repo.changes.length ? " · " + s.repo.changes.length : ""}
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
          {s?.review
            ? reviewPosition && (
                <button
                  onClick={goToReviewLine}
                  data-tip="Go to Line/Column"
                  aria-keyshortcuts="Control+G"
                >
                  {positionLabel(reviewPosition.line, reviewPosition.column, reviewPosition.selected)}
                </button>
              )
            : s?.file && (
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
        {s && <Announcer key={s.thread.id} busy={activity ?? ""} messages={s.thread.messages} />}
        {s && historyId !== undefined && (
          <TurnReview
            thread={s.thread.id}
            selected={historyId}
            close={() => reviewTurn(undefined)}
            dirty={(path) =>
              Object.keys(s.files).some((open) => s.pathKey(open) === s.pathKey(path) && s.dirty(open))
            }
            refreshed={s.checkpointChanged}
          />
        )}
        {s && unsaved && (
          <SaveConflict
            conflict={unsaved}
            close={() => compare(undefined)}
            done={(disk) => {
              const { path, group } = unsaved;
              s.update((b) => ({ ...b, [path]: { ...disk, saved: disk.text } }));
              if (group) s.closeTab(path, group, true);
              compare(undefined);
              void s.refresh();
            }}
          />
        )}
        {s && worktreesOpen && (
          <Worktrees
            key={s.thread.id}
            thread={s.thread.id}
            open={(root, draft) => openWorktree(s.thread, root, draft)}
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
        {usageOpen && (
          <UsageDialog
            threads={state.threads}
            running={Object.values(status).filter(Boolean).length}
            close={() => showUsage(false)}
            projects={everyProject}
            limits={limits.limits}
            readLimits={limits.read}
            {...{ select, report }}
          />
        )}
        {settings.open && (
          <SettingsDialog
            controller={settings}
            {...{ info, state, detected }}
            projects={projectActions}
            restore={(id) => patch(placement("Active", Date.now()), id)}
            remove={removeThread}
            setFolders={(folders) => change({ threadbar: { ...state.threadbar, folders } })}
            taskVersion={taskVersion}
            openThread={select}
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
    </WorkspaceContext.Provider>
  );
  return <PreferencesContext value={preferences}>{workbench}</PreferencesContext>;
}
const root = createRoot(document.getElementById("root")!);
call("init")
  .then((info) => root.render(<Workbench info={info} />))
  .catch((e) => root.render(<p>Unable to load workspace. {e.message}</p>));
