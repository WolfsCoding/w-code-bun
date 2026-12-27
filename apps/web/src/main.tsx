import {RemotePicker} from "./settings/Environments";
import {
  createElement,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { TerminalPanel, useTerminal } from "./terminal";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  Blocks,
  Bot,
  Bug,
  Check,
  Copy as CopyIcon,
  Ellipsis,
  EthernetPort,
  Eye,
  EyeOff,
  FileDiff,
  FilePen,
  Folder,
  Globe,
  FolderGit2,
  FolderInput,
  GitBranch,
  GitFork,
  GitPullRequest,
  History,
  Laptop,
  Link,
  MessageCircleQuestionMark,
  MessageSquare,
  Pencil,
  PictureInPicture2,
  Pin,
  PinOff,
  Play,
  Replace,
  RotateCw,
  TextSearch,
  FolderPlus,
  Command,
  FilePlus2,
  Files,
  FileSearch,
  SquareArrowOutUpRight,
  SquarePen,
  X,
} from "@w-code/icons";
import { EditorGroups } from "./editor/editorGroups";
import { BrowserPane } from "./browser/BrowserPane";
import { FloatingPage } from "./browser/FloatingPage";
import { PageWindow } from "./browser/PageWindow";
import { useBrowser } from "./browser/useBrowser";
import { hasSource, showsPreview } from "./previews/kinds";
import { groupsOf, updateGroups, type GroupAction } from "@w-code/editor/groups";
import { closedFile, nextClosed, rememberClosed, reopenFile } from "@w-code/editor/closedTabs";
import type { ClosedTab } from "@w-code/editor/closedTabs";
import { editDirtyBuffers, type BufferEdit } from "@w-code/editor/bufferEdits";
import { editFiles } from "./editor/fileEdits";
import {
  runEditorAction,
  closeFile,
  confirmEditorRead,
  projectFilesChanged,
  revealLine,
  getEditorIndentation,
  getEditorEol,
  type FileEdits,
} from "@w-code/editor";
import { available, type Extension } from "@w-code/extensions";
import type {
  AddedProject,
  Attachment,
  Info,
  Project,
  ProjectPatch,
  Thread,
  State,
  Repo,
} from "@w-code/contracts";
import { heldAccess } from "@w-code/agents/providers";
import { useBackgroundPolicy } from "./app/background";
import { refreshAccounts, showAccounts, useAccounts } from "./agents/accounts";
import { AddProject } from "./projects/AddProject";
import { isFixedShortcut } from "./projects/model";
import { groupingRule, groupKeys, groupProjects, sortProjects } from "./projects/order";
import { useRemotes } from "./projects/useRemotes";
import { actionGlyphs, actionItems } from "./projects/ActionButtons";
import { ProjectIcon } from "./projects/ProjectIcon";
import { useActionRuns } from "./projects/useActionRuns";
import { useProjectConfigs } from "./projects/useProjectConfigs";
import { AllowActions } from "./projects/SharedActions";
import { OpenInContext, openIcon, openItems, placeIn, useOpenIn } from "./app/openIn";
import { Breadcrumbs } from "./editor/Breadcrumbs";
import {
  initial,
  createThread,
  isBlank,
  isClosed,
  isListed,
  isPage,
  nameOf,
  positionLabel,
  type Page,
  type Panel,
} from "./app/state";
import { OpenLinkedThread, LinkedConversation, type LinkedSelection } from "./connect/LinkedThreads";
import { moveThread } from "./connect/moveThread";
import { ShareThread } from "./connect/Guests";
import { OutsideSignIn } from "./connect/OutsideAgents";
import { JoinRequests, type Review as JoinReview } from "./connect/JoinRequests";
import { Chat, type ChatHandle } from "./chat/Chat";
import { Announcer } from "./chat/Announcer";
import { LineCounts } from "./chat/ChangeCounts";
import { fenceShell } from "./chat/reply/fence";
import { delegatesOf } from "./chat/delegates";
import { useProactivePanels } from "./chat/useProactivePanels";
import { addAttachments } from "./chat/attachments";
import { checkAttachments, copyPicture } from "./chat/files";
import { isPending } from "./chat/display";
import { useChatRuns, type SendMode } from "./chat/useChatRuns";
import { useHeldSends } from "./chat/heldSends";
import { holdDraft } from "./chat/queue";
import { firstMessage } from "./chat/titles";
import { useSnapShots } from "./chat/useSnapShots";
import { DeviceCard } from "./devices/DeviceCard";
import { useDevices } from "./devices/useDevices";
import { snapShotName, type SnapShot } from "@w-code/snapshots";
import { useTitles } from "./chat/useTitles";
import { useNextPrompt } from "./chat/useNextPrompt";
import { usePullWatches } from "./pulls/usePullWatches";
import { useAutoSettle } from "./threadbar/useAutoSettle";
import { useRunAlerts } from "./tasks/useRunAlerts";
import { useTaskEvents } from "./tasks/useTaskEvents";
import { useAgentEvents } from "./agents/useAgentEvents";
import { useLeftCommands } from "./agents/leftCommands";
import { Sidebar } from "./threadbar/Sidebar";
import { useRowFacts } from "./threadbar/useRowFacts";
import { createGroup } from "./threadbar/groups";
import { placement } from "./threadbar/model";
import { unarchive } from "@w-code/contracts/placement";
import { ImportDialog } from "./threads/ImportDialog";
import { MoveDialog } from "./threads/MoveDialog";
import { movedTo, noSession, withSideChats } from "./threads/moves";
import { useOwnFolders } from "./threads/useOwnFolders";
import { copiesOf, copyAction, threadLink, type Copy } from "./threads/copies";
import { PoppedOut, Popout } from "./threads/Popout";
import { promptLink } from "./threads/promptLinks";
import { usePopouts } from "./threads/usePopouts";
import { usePromptLinks } from "./threads/usePromptLinks";
import { LinkBadges } from "./threads/LinkBadges";
import { sendToModels, type ModelPick } from "./threads/severalModels";
import { SideChatHead, SideChatPane, SideChatsButton } from "./threads/SideChat";
import {contextOf} from "./chat/context";
import { detailSections, detailItems, MachineLoad, type ThreadDetail } from "./threads/ThreadDetails";
import { sideTarget } from "./threads/sideChats";
import { useSideChats } from "./threads/useSideChats";
import { GlobalPanel, Panels } from "./panels";
import { noteProblems } from "./app/problems";
import { Palette, type WorkbenchDialog, type Action } from "./ui/dialogs";
import type { DiffMetadata, Review } from "./changes/Diff";
import { RepositoryDiff, reviewPath, type StateAt } from "./changes/Repositories";
import type { GoToDiff } from "./changes/keys";
import type { DiffPosition } from "./changes/layout";
import { explorerActions } from "./explorer/explorerActions";
import { reconcileThread } from "./explorer/tabs";
import * as Effect from "effect/Effect";
import { call, callIn, runtime } from "./app/api";
import { callInEffect } from "./app/transport";
import { Disconnected } from "./app/connection";
import { useSync } from "./app/useSync";
import { moveTo as inFolder, startingBranch } from "./worktrees/start";
import { useWorktreeStarts } from "./worktrees/useWorktreeStarts";
import { Worktrees } from "./worktrees/Worktrees";
import { IssuesPage } from "./issues/IssuesPage";
import { issueName, type IssueRef } from "@w-code/issues/types";
import { Settings as SettingsDialog } from "./settings/Settings";
import { appearance } from "./settings/look";
import { Setup } from "./setup/Setup";
import { UpdateNotice } from "./update/Update";
import { ThemeCss } from "./themes/ThemeCss";
import { loadLanguage, useLanguage } from "./i18n";
import { PreferencesContext } from "./settings/context";
import { useSettings } from "./settings/preferences";
import { paletteVars } from "./themes/palette";
import { playAlert, threadAlert } from "./settings/notifications";
import { QuitShortcut } from "./settings/QuitShortcut";
import { branchPrefixOf, freshThreadDefaults, resolvePreferences } from "@w-code/preferences";
import { PolicyContext } from "./policy/Managed";
import { chord, isPlain, type Command as CommandId } from "@w-code/preferences/keymap";
import { ariaKey, commandOf, installKeymap, matchesAction, setKeymap, shownKey } from "@w-code/preferences/keys";

import { ActivityRail, PageLinks, Titlebar } from "./navigation";
import { BranchSwitcher } from "./navigation/BranchSwitcher";
import { useRecentThreads } from "./navigation/recentThreads";
import { RecentThreadSwitcher } from "./navigation/RecentThreadSwitcher";
import { LowOn } from "./navigation/LowOn";
import { navigationMenus, type NavigationTools } from "./navigation/commands";
import { useHistory } from "./navigation/history";
import { useMaximized } from "./navigation/useMaximized";
import { installAreas } from "./navigation/areas";
import { cycleAppearance, themeItems } from "./themes/commands";
import { UsageDialog } from "./usage/UsageDialog";
import { useLimits } from "./usage/limits";
import { fileDialog } from "./navigation/fileDialog";
import { useBroadcastMode, broadcastTitle } from "./settings/broadcast";
import { commandPalette } from "./palette/commandPalette";
import type { MessageHit } from "./palette/messages";
import { findAt } from "./chat/reply/find";
import { SaveConflict, type Conflict } from "./changes/Review";
import { Keys } from "./ui/Keys";
import { Notices, useNotices } from "./ui/Notices";
import { Tooltip } from "./ui/Tooltip";
import { LinkedPullRequests, PullRequests } from "./pulls";
import { Glyph } from "./pulls/Controls";
import { addTask, type Task } from "./pulls/findings";
import { samePull, type PullLink, type PullRef } from "@w-code/pulls/model";
import { WorkspaceContext, workspaceOf, type ProjectActions, type Workspace } from "./app/workspace";
import type { RemovedWorktree } from "@w-code/contracts/worktree";
import { RestoreWorktree, useRemovedWorktree } from "./worktrees/WorktreeRemoval";
import { MissingFolderNotice, useMissingFolder } from "./projects/MissingFolder";

type BufferState = { text: string; saved: string; version: string };
type OpenFiles = Record<string, BufferState>;
type Home = Pick<Thread, "project" | "worktree">;
const noFiles: OpenFiles = {};
const noRepo: Repo = { branch: "", changes: [] };
const firstSearch = { replace: false };
// Extensions and W Connect belong to the app. Every other panel shows one thread's workspace.
const needsThread = (panel: Panel) =>
  panel !== "Extensions" && panel !== "W Connect" && panel !== "Settings";
const showsFiles = (panel: Panel) =>
  panel === "Explorer" || panel === "Search" || panel === "Source Control";

export function Workbench({ info }: { info: Info }) {
  const [state, set] = useState(() => initial(info));
  const latestState = useRef(state);
  latestState.current = state;
  const [importing, setImporting] = useState(false);
  const [moving, setMoving] = useState<{ thread: Thread; to?: string }>();
  const askMove = (thread: Thread, to?: string) => setMoving({ thread, to });
  const [everyProject, setProjects] = useState(info.projects);
  // An archived project is only seen in Settings. Its threads are not loaded and never saved.
  const projects = useMemo(() => everyProject.filter((project) => !project.archived), [everyProject]);
  const { scratch } = info;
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
  const [branchAnchor, pickBranch] = useState<HTMLElement | null>(null);
  const [pullTarget, setPullTarget] = useState<PullRef | null>(null);
  const [errors, readError] = useState<Record<string, string>>({});
  const [position, cursor] = useState("1:1");
  const [reviewPosition, setReviewPosition] = useState<DiffPosition | null>(null);
  const [reviewMetadata, setReviewMetadata] = useState<DiffMetadata | null>(null);
  const goToDiff = useRef<GoToDiff | null>(null);
  const chat = useRef<ChatHandle>(null);
  const order = useRef<string[]>([]);
  const keyHandler = useRef<(e: KeyboardEvent) => void>(null);
  const [dialog, show] = useState<WorkbenchDialog | null>(null);
  // `draft` is the thread whose unsent message moves to the added project.
  const [adding, setAdding] = useState<{
    start: "sources" | "new" | { clone: string };
    draft?: string;
  }>();
  const notices = useNotices();
  const [reviewRequest, reviewJoin] = useState<JoinReview>();
  const { notify, report } = notices;
  const [conflict, compare] = useState<{ thread: string; conflict: Conflict }>();
  const [worktreesOpen, showWorktrees] = useState<boolean | "new">(false);
  const [usageOpen, showUsage] = useState(false);
  const [floats, setFloats] = useState<Record<string, boolean>>({});
  const [shared, shareThread] = useState<Thread>();
  const [setupOpen, showSetup] = useState(!!info.setup);
  const limits = useLimits();
  const accounts = useAccounts();
  const [docked, setDocked] = useState(info.preferences?.device.startSidebar !== "closed");
  const [drawer, setDrawer] = useState(info.preferences?.device.startSidebar === "open");
  const [viewport, setViewport] = useState(innerWidth);
  useEffect(() => {
    const update = () => setViewport(innerWidth);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  const [right, rightPane] = useState(true);
  const [filesWidth, setFilesWidth] = useState(310);
  const [widths, resize] = useState([
    Math.min(322, innerWidth * 0.208),
    Math.min(555, innerWidth * 0.329),
  ]);
  const selected = state.threads.find((item) => item.id === state.current);
  const workspace = selected && workspaceOf(selected, projects);
  const at = workspace ? selected.id : "";
  // Browsing a project's files doesn't require a message or a row in the thread list.
  const listed = !!workspace && !isBlank(selected);
  const canBrowse = !!workspace && (listed || selected.project !== scratch);
  const kept = panels[at] ?? "Threads";
  const panel = !canBrowse && showsFiles(kept) ? "Threads" : kept;
  const requestedLine = useRef<{
    thread: string;
    path: string;
    line: number;
    column?: number;
    length?: number;
  } | null>(null);
  const change = (patch: Partial<State>) => set((s) => ({ ...s, ...patch }));
  const settings = useSettings(info, state, change, report, workspace?.project);
  const { preferences } = settings;
  useBroadcastMode(preferences.broadcastMode);
  useLanguage(preferences.language, report);
  const openIn = useOpenIn(info.desktop, preferences.openIn, settings.write, report);
  const terminal = useTerminal(info, preferences, workspace && selected.id, workspace?.root);
  const browser = useBrowser({
    enabled: !!info.browser,
    windowed: !!info.popouts,
    view: { preferences, look: settings.look, desktop: info.desktop },
    thread: at,
    linkTarget: preferences.browserLinkTarget,
    reveal: () => page && view("Threads"),
    async picked(id, picked) {
      const attachment = await copyPicture(picked);
      const thread = latestState.current.threads.find((x) => x.id === id);
      if (!thread) return;
      try {
        patch(
          { attachments: checkAttachments(addAttachments(thread.attachments ?? [], [attachment])) },
          id,
        );
      } catch (error) {
        report(error);
      }
    },
    report,
  });
  const toggleHiddenFiles = () =>
    settings.write("device", { showHiddenFiles: !preferences.showHiddenFiles });
  const toggleIgnoredFiles = () =>
    settings.write("device", { showIgnoredFiles: !preferences.showIgnoredFiles });
  function setHidden(path: string, hidden: boolean) {
    const paths = preferences.hiddenPaths.filter((other) => other !== path);
    if (hidden) paths.push(path);
    settings.write("project", { hiddenPaths: paths.length ? paths : null });
  }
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
  const sides = useSideChats(state, set, patch);
  const [linked, setLinked] = useState<LinkedSelection & { host: string; main: boolean }>();
  const linkedHere = linked?.host === at && panel === "Threads" ? linked : undefined;
  const side = sides.shown(at);
  const sideMain = !!side && sides.target(at) === "main";
  function openRelated(id: string, alternate = false) {
    setLinked(undefined);
    const thread = state.threads.find((item) => item.id === id);
    if (!thread) return;
    if (popouts.has(id)) return popOut(id);
    // A delegate started from a side chat shares the host's workspace with that chat.
    const source = state.threads.find((item) => item.id === thread.parent);
    const parent = source?.side ? source.parent : source?.id;
    const target = sideTarget(preferences.sideThreadOpenTarget, alternate, !!parent && !popouts.has(parent));
    if (!parent && thread.side) return;
    if (!parent || (!thread.side && target === "main")) {
      if (side?.id === id) sides.show(at);
      select(id);
      view("Threads", false, id);
      return;
    }
    if (parent !== at) select(parent);
    sides.show(parent, thread, target);
    view("Threads", false, parent);
    setDrawer(false);
  }
  const activeThread = useRef({
    shown: [at],
    preferences,
    open: select,
    own: (_id: string): boolean => false,
  });
  function view(name: Panel, replace = false, id = at) {
    if (name === "Settings") {
      show(null);
      settings.setOpen(true);
      return;
    }
    if (!id && needsThread(name) && name !== "Threads") return;
    if (!canBrowse && showsFiles(name)) return;
    showUsage(false);
    if (name === "Search") focusSearch((old) => ({ ...old, [id]: { replace } }));
    if (name !== "Source Control") setReviews((old) => (old[id] ? { ...old, [id]: null } : old));
    setPanels((old) => ({ ...old, [id]: name }));
    if (isPage(name)) {
      setDrawer(false);
      return;
    }
    if (name !== "Threads")
      remember((old) => (old[id]?.includes(name) ? old : { ...old, [id]: [...(old[id] ?? []), name] }));
    rightPane(true);
  }
  function select(id: string) {
    setLinked(undefined);
    const target = state.threads.find((item) => item.id === id);
    if (!target) return;
    setDrawer(false);
    if (target.side && target.parent) {
      return openRelated(id);
    }
    if (
      target.unread ||
      target.archivedAt ||
      (target.snoozedUntil && target.snoozedUntil <= Date.now())
    ) {
      patch(
        {
          unread: false,
          ...(target.archivedAt ? unarchive(target) : {}),
          ...(target.snoozedUntil && target.snoozedUntil <= Date.now()
            ? { snoozedUntil: undefined }
            : {}),
        },
        id,
      );
    }
    showUsage(false);
    change({ current: id });
    // Selecting the open thread again shows its conversation. Coming back to another thread
    // shows the panel it was left on, except the pages that cover the editor.
    if (id === at) {
      if (sideMain) sides.show(at);
      view("Threads");
    }
    else setPanels((old) => (isPage(old[id]) ? { ...old, [id]: "Threads" } : old));
  }
  function openMatch(id: string, { message, find }: MessageHit) {
    select(id);
    // A thread in a window of its own has no conversation here.
    if (popouts.has(id)) return;
    view("Threads", false, id);
    findAt({ thread: id, message, text: find });
  }
  const closed = (tab: ClosedTab) =>
    set((old) => ({ ...old, closedTabs: rememberClosed(old.closedTabs, tab) }));
  function reopenTab() {
    const next = nextClosed(state.closedTabs, state.threads);
    change({ closedTabs: next.closed });
    const { tab } = next;
    if (!tab) return;
    const { thread } = tab;
    if (thread !== at) select(thread);
    else if (isPage(panel)) view("Threads");
    if (!("path" in tab)) return browser.open(tab.url, thread);
    setReviews((old) => ({ ...old, [thread]: null }));
    browser.show(false, thread);
    setReveals((old) => ({ ...old, [thread]: (old[thread] ?? 0) + 1 }));
    patch((old) => reopenFile(old, tab), thread);
  }
  function showPulls(target: PullRef | null | undefined, thread = at) {
    if (!thread) return;
    if (target === undefined) return view("Threads");
    if (thread !== at) select(thread);
    setPullTarget(target);
    view("Pull Requests", false, thread);
  }
  function showIssue(link: IssueRef, thread = at) {
    if (thread !== at) select(thread);
    selectIssue(link);
    view("Issues", false, thread);
  }
  const openPullLink = useEffectEvent((e: Event) => showPulls((e as CustomEvent<PullRef>).detail));
  useEffect(() => {
    const open = (e: Event) => openPullLink(e);
    window.addEventListener("wcb:open-pulls", open);
    return () => window.removeEventListener("wcb:open-pulls", open);
  }, []);
  function start(next: Thread) {
    setDrawer(false);
    set((s) => ({
      ...s,
      threads: [next, ...s.threads.filter((x) => x.id !== next.id)],
      current: next.id,
    }));
    setPanels((old) => ({ ...old, [next.id]: "Threads" }));
    setReviews((old) => ({ ...old, [next.id]: null }));
    showUsage(false);
    rightPane(true);
  }
  const scoped = state.projectScope?.length
    ? projects.filter((project) => state.projectScope!.includes(project.id))
    : projects;
  function freshThread(target: Home) {
    const source = workspace ? selected : state.threads[0];
    const next = createThread(source?.provider ?? "codex", target);
    // The thread starts with its own project's defaults, permissions included.
    const defaults = settings.preferencesOf(target.project);
    Object.assign(
      next,
      freshThreadDefaults(source ?? next, defaults, { limits: limits.limits?.list ?? [], accounts }),
    );
    if (!source || rootOf(source) !== rootOf(next)) Object.assign(next, { tabs: [], active: "" });
    else if (defaults.reuseTabs) {
      next.editorGroups = source.editorGroups;
      next.activeGroup = source.activeGroup;
    }
    return next;
  }
  function newThread(home?: Home, extra?: Partial<Thread>) {
    const listed = scoped.length ? scoped : projects;
    const first = listed.find((project) => project.id !== scratch) ?? listed[0];
    // Threads that get a worktree each do not share the selected one's.
    const beside = (thread: Thread): Home =>
      settings.preferencesOf(thread.project).threadStart === "worktree"
        ? { project: thread.project }
        : thread;
    // A sidebar that hides the selected thread's project would hide the new thread too.
    const target =
      home ??
      (workspace && listed.some((project) => project.id === selected.project)
        ? beside(selected)
        : first && { project: first.id });
    if (!target) return void addProject();
    // A thread without a project gets a folder of its own once its first message is sent.
    const next = freshThread(target.project === scratch ? { project: scratch } : target);
    const blank = state.threads.find(
      (x) =>
        !x.side &&
        isBlank(x) &&
        x.project === next.project &&
        x.worktree === next.worktree &&
        x.group?.id === extra?.group?.id,
    );
    if (blank) next.id = blank.id;
    start(Object.assign(next, extra));
    return next;
  }
  const balance=useRef(info.balanceEnvironments);
  useEffect(()=>{
    const update=(e:Event)=>{balance.current=(e as CustomEvent<boolean>).detail};
    window.addEventListener("balance-environments",update);
    const requested=new URLSearchParams(location.search).get("draftProject");
    if(requested && projects.some(p=>p.id===requested)){
      window.history.replaceState(null,"",location.pathname);
      newThread({project:requested});
    }
    return ()=>window.removeEventListener("balance-environments",update);
  },[]);
  async function startBalanced(project?:string){
    const id=project??workspace?.project??scoped[0]?.id;
    if(balance.current&&id&&id!==scratch&&!info.remote?.device){
      const tab=info.desktop?null:window.open("about:blank");
      if(tab)tab.opener=null;
      try{
        const route=await call("balanceProject",id);
        if(route){
          const {url}=await call("machines",{type:"draft",...route});
          if(!url)return;
          if(tab)tab.location.replace(url);
          else location.assign(url);
          return;
        }
      }catch(error){report(error)}
      tab?.close();
    }
    newThread(project?{project}:undefined);
  }
  function openProject(project: string) {
    const ids = groups.find((group) => group.some(({ id }) => id === project))?.map(({ id }) => id);
    change({ projectScope: ids ?? [project] });
    if (workspace && (ids ?? [project]).includes(workspace.project)) return;
    const latest = state.threads
      .filter(
        (x) => (ids ?? [project]).includes(x.project) && !x.settled && !x.archivedAt && isListed(x),
      )
      .sort((a, b) => b.updated - a.updated)[0];
    const next = latest ?? newThread({ project });
    if (!next) return;
    if (latest) select(latest.id);
    // What is open on a page belongs to the project it was opened in. The page itself stays.
    selectIssue(undefined);
    setPullTarget(null);
    if (isPage(panel)) setPanels((old) => ({ ...old, [next.id]: panel }));
  }
  // A thread belongs to one project, so an unsent message moves to a new thread there.
  function moveDraft(project: string, source: Thread) {
    const { draft, attachments, group } = source;
    const unsent = draft.trim() || attachments?.length ? { draft, attachments } : undefined;
    const next = newThread({ project }, { ...unsent, ...(preferences.threadGroupsEnabled && group && { group }) });
    if (unsent) patch({ draft: "", attachments: [] }, source.id);
    if (state.projectScope?.length && !state.projectScope.includes(project))
      change({ projectScope: [project] });
    return next;
  }
  async function sendToSeveral(source: Thread, picks: ModelPick[]) {
    const { failed, error } = await sendToModels({
      ...{ source, picks },
      call: callIn,
      root: rootOf(source)!,
      branchPrefix: branchPrefixOf(preferences),
      send(next) {
        set((s) => ({ ...s, threads: [next, ...s.threads] }));
        send(next);
      },
    });
    const count = picks.length - failed.length;
    const started = count ? `Started ${count} thread${count === 1 ? "" : "s"}. ` : "";
    const models = failed.map(({ model }) => model).join(", ");
    const reason = error instanceof Error ? error.message : String(error);
    if (models) report(started + `${models} could not start: ${reason}`);
    else notify(started);
    return failed;
  }
  /** Where Ctrl+Enter goes from here: on through the list, or from a new thread to another one. */
  function moveOn(from: Thread) {
    const place = order.current.indexOf(from.id);
    const following = place < 0 ? undefined : order.current[place + 1];
    const fresh = !from.messages.length;
    return () => {
      flushSync(() => {
        if (fresh) newThread(from, preferences.threadGroupsEnabled && from.group ? { group: from.group } : undefined);
        else if (following) {
          select(following);
          view("Threads", false, following);
        } else newThread({ project: from.project });
      });
      if (fresh) notify("Started in the background.");
      chat.current?.focus();
    };
  }
  function askAside(parent: Thread, question?: string, alternate = false) {
    setLinked(undefined);
    const next = sides.start(parent, sideTarget(preferences.sideThreadOpenTarget, alternate));
    if (question) send({ ...next, draft: question });
  }
  function removeSide(target: Thread) {
    show({
      title: "Delete side chat?",
      description: `“${target.title}” is deleted. The thread and its files stay as they are.`,
      confirmLabel: "Delete",
      destructive: true,
      onConfirm: () => removeThread(target.id),
    });
  }
  function fork(source: Thread, through?: number) {
    const next = createThread(source.provider, source, source);
    if (through !== undefined) next.messages = next.messages.slice(0, through + 1);
    else if (status[source.id]) {
      // The reply that is still being written stays behind, with its question.
      const running = source.messages.at(-1)?.turnId;
      next.messages = next.messages.filter((m) => m.turnId !== running);
      if (!next.messages.length) return notify("No completed responses are available.");
    }
    if (source.side) {
      // It becomes a thread of its own, with the part of the parent the side chat knew.
      const parent = state.threads.find((x) => x.id === source.parent);
      const known = parent?.messages.filter((m) => (m.createdAt ?? 0) < (source.createdAt ?? 0));
      next.messages = [...(known ?? []), ...next.messages];
      next.parent = parent?.id;
    } else if (preferences.threadGroupsEnabled) {
      next.group = source.group ?? createGroup(source.title);
      if (!source.group) patch({ group: next.group }, source.id);
    }
    next.editorGroups = source.editorGroups;
    next.activeGroup = source.activeGroup;
    start(next);
  }
  // Opens a worktree of `thread`'s project as a workspace: the thread already there, or a new one.
  function openWorktree(thread: Thread, root: string, draft: string | undefined, created: boolean) {
    const project = projects.find((item) => item.id === thread.project);
    if (!project) return;
    const home = { project: project.id, worktree: root === project.root ? undefined : root };
    const existing = state.threads
      .filter((x) => x.project === project.id && rootOf(x) === root && !x.archivedAt && !x.side)
      .sort((a, b) => b.updated - a.updated)[0];
    if (existing && draft === undefined) select(existing.id);
    else {
      const next = newThread(
        home,
        // This checkout was picked, also where new threads get a worktree by default.
        {
          start: { kind: "checkout" },
          ...(draft !== undefined && { draft, access: "approval-required" }),
        },
      );
      if (next && created) void actionRuns.setUp(next, root);
    }
  }
  const [removedWorktree, checkWorktree] = useRemovedWorktree(selected?.worktree, at);
  function worktreeRemoved({ root }: RemovedWorktree) {
    setBuffers(({ [root]: _, ...rest }) => rest);
    setRepos(({ [root]: _, ...rest }) => rest);
    checkWorktree();
  }
  function load(added: AddedProject) {
    const { project, threads, preferences: overrides, recovery, activeTurns } = added;
    if (overrides) settings.adopt(project.id, overrides, added.shared);
    // A clone can take minutes, and threads can start meanwhile.
    const known = new Set(latestState.current.threads.map((x) => x.id));
    const returned = threads.filter((x) => !known.has(x.id));
    set((s) => ({ ...s, threads: [...returned, ...s.threads] }));
    if (recovery) setBuffers((old) => ({ ...recovery, ...old }));
    if (activeTurns?.length) follow(activeTurns, threads);
  }
  function adopt(added: AddedProject, draft?: string) {
    load(added);
    const { project, threads } = added;
    const source = draft && latestState.current.threads.find((x) => x.id === draft);
    const latest =
      !source &&
      threads.filter((x) => !x.archivedAt && !x.side).sort((a, b) => b.updated - a.updated)[0];
    if (latest) {
      change({ current: latest.id });
      return;
    }
    const first = source ? moveDraft(project.id, source) : newThread({ project: project.id });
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
  // Only this project: the host may already list another one whose threads are on their way.
  const enlist = (project: Project) =>
    setProjects((list) =>
      list.some((item) => item.id === project.id)
        ? list.map((item) => (item.id === project.id ? project : item))
        : [...list, project],
    );
  function attach(added: AddedProject, shown: boolean) {
    enlist(added.project);
    if (shown) {
      flushSync(() => setAdding(undefined));
      adopt(added, adding?.draft);
    } else {
      load(added);
      notify("Added " + added.project.name + ".");
    }
  }
  // An agent changed the list. A folder it added still has to be loaded.
  function relist(list: Project[]) {
    for (const project of list)
      if (everyProject.some((item) => item.id === project.id)) enlist(project);
      else if (!project.archived)
        call("addProject", project.root)
          .then((added) => added && attach(added, false))
          .catch(report);
  }
  const addProject = () => setAdding({ start: "sources" });
  usePromptLinks({
    ...{ info, projects, threads: state.threads, show, notify, report },
    draft: (project, extra) => flushSync(() => newThread({ project }, extra)),
    openThread: (id) =>
      state.threads.some((thread) => thread.id === id)
        ? select(id)
        : notify("The thread of this link is not on this computer."),
    clone: (url, draft) => setAdding({ start: { clone: url }, draft }),
  });
  async function copyPromptLink({ draft, provider, model, project }: Thread, context: boolean) {
    const repository = context ? (await call("projectRepositories"))[project] : undefined;
    const link = promptLink(draft, context ? { repository, provider, model } : {});
    if (!link) return notify("This prompt is too long for a link.");
    await navigator.clipboard.writeText(link);
    notify(
      context && !repository
        ? "Copied a prompt link without a repository, because this project has none on GitHub."
        : "Copied the prompt link.",
    );
  }
  // `leave` tells the host, and returns the project when it stays on the list as an archived one.
  async function detach(project: Project, leave: () => Promise<Project | void>) {
    await save();
    const archived = await leave();
    const kept = latestState.current.threads.filter((x) => x.project !== project.id);
    saves.forget(project.id);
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
  function removeProject(...ids: string[]) {
    const removed = everyProject.filter((item) => ids.includes(item.id));
    const [project] = removed;
    if (!project) return;
    if (removed.some(({ id }) => id === scratch))
      return notify("Threads without a project cannot be removed. Delete them instead.");
    const several = removed.length > 1;
    show({
      title: "Remove " + project.name + (several ? ` and its ${removed.length} checkouts?` : "?"),
      description: several
        ? "Their threads leave the sidebar. The files stay on disk, and adding a folder again brings its threads back."
        : "Its threads leave the sidebar. The files stay on disk, and adding the folder again brings the threads back.",
      confirmLabel: several ? "Remove all entries" : "Remove project",
      destructive: true,
      async onConfirm() {
        for (const item of removed)
          await detach(item, async () => void (await call("removeProject", item.id)));
      },
    });
  }
  async function archiveProject(id: string) {
    if (id === scratch) throw Error("Archive the threads without a project one by one.");
    const project = projects.find((item) => item.id === id);
    if (project) await detach(project, () => call("archiveProject", id));
  }
  /** Asks where the folder of `project` is now. */
  function changeFolder(project: Project) {
    const run = async (folder: string) => {
      await save();
      const added = await call("changeProjectFolder", project.id, folder);
      enlist(added.project);
      set((s) => ({
        ...s,
        // Replies the host had not handed over yet, since it could not open the folder, come along.
        threads: s.threads.map((x) => {
          const saved = added.threads.find((item) => item.id === x.id);
          if (!saved) return x;
          const { messages, sessionId } = saved;
          return { ...x, messages, sessionId, ...(x.worktree ? undefined : noSession) };
        }),
      }));
      setBuffers(({ [project.root]: _, ...rest }) => rest);
      load(added);
      notify(added.project.name + " now uses " + added.project.root + ".");
    };
    if (info.desktop)
      call("pickFolder", project.root)
        .then((folder) => (folder ? run(folder) : undefined))
        .catch(report);
    else
      show({
        title: "Change project folder",
        placeholder: "Full path of the folder",
        value: project.root,
        items: [],
        submit: (folder) => void run(folder).catch(report),
      });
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
      return true;
    } catch (error) {
      report(error);
      return false;
    }
  }
  const shownProjects = projects.filter(
    ({ id }) =>
      id !== scratch ||
      state.projectScope?.includes(id) ||
      state.threads.some((thread) => thread.project === id && isListed(thread)),
  );
  const sortedProjects = sortProjects(
    shownProjects,
    state.threads,
    preferences.projectOrder,
    state.threadbar?.projects,
  );
  const remotes = useRemotes(
    everyProject.filter(({ id }) => groupingRule(id, preferences) !== "separate"),
  );
  const groupedBy = groupKeys(remotes, preferences);
  const groups = groupProjects(sortedProjects, shownProjects, groupedBy);
  const archivedProjects = everyProject.filter((project) => project.archived);
  const listedProjects = [...shownProjects, ...archivedProjects];
  const projectActions: ProjectActions = {
    list: sortedProjects,
    groups,
    every: groupProjects(listedProjects, listedProjects, groupedBy).sort(([a], [b]) =>
      a.name.localeCompare(b.name),
    ),
    archived: archivedProjects,
    scope: state.projectScope?.length ? state.projectScope : undefined,
    setScope: (ids) => change({ projectScope: ids?.length ? ids : undefined }),
    choose: (ids) =>
      change({
        projectScope: ids.length ? ids : undefined,
        ...(workspace && ids.length && !ids.includes(workspace.project) ? { current: null } : {}),
      }),
    scratch,
    open: openProject,
    add: addProject,
    remove: removeProject,
    archive: archiveProject,
    restore: restoreProject,
    changeFolder,
    update: updateProject,
    settings: (id) => settings.openPage("Projects", id),
    newThread: (project, group) =>
      group?void newThread(project===undefined?undefined:{project},{group}):void startBalanced(project),
  };
  function pickProject(title: string, run: (project: Project) => void) {
    show({
      title,
      items: projectActions.list.map((project): Action => [
        project.name,
        () => run(project),
        project.root,
        <ProjectIcon project={project} />,
      ]),
    });
  }
  useEffect(() => {
    if (!scratch || projects.some((project) => project.id === scratch)) return;
    call("openScratch")
      .then((added) => {
        enlist(added.project);
        load(added);
      })
      .catch(report);
  }, []);
  // With no thread selected the chat holds a new one. It joins the list with its first change.
  const openerId = useMemo(() => crypto.randomUUID(), [at]);
  const choices = scoped.filter((project) => project.id !== scratch);
  const openerProject =
    choices.length === 1 ||
    (choices.length && groups.some((group) => choices.every((x) => group.includes(x))))
      ? choices[0]
      : scratch
        ? projects.find((project) => project.id === scratch)
        : choices.at(0);
  const opener: Thread | undefined =
    workspace || !openerProject
      ? undefined
      : {
          ...freshThread({ project: openerProject.id }),
          id: openerId,
          tabs: [],
          active: "",
          editorGroups: undefined,
          activeGroup: undefined,
        };
  function writeOpener(written: Partial<Thread> | ((thread: Thread) => Partial<Thread>)) {
    if (!opener) return;
    start({ ...opener, ...(typeof written === "function" ? written(opener) : written) });
    const { projectScope } = state;
    if (projectScope?.length && !projectScope.includes(opener.project))
      change({ projectScope: [...projectScope, opener.project] });
  }
  const gitRequest = useRef<Record<string, number>>({});
  const refresh = async (root: string, ran?: string) => {
    const request = (gitRequest.current[root] = (gitRequest.current[root] ?? 0) + 1);
    rev((old) => ({ ...old, [root]: (old[root] ?? 0) + 1 }));
    projectFilesChanged();
    try {
      const current = await callIn(root, "git");
      if (request === gitRequest.current[root]) setRepos((old) => ({ ...old, [root]: current }));
      const branch = current.branch === "(detached)" ? undefined : current.branch || undefined;
      if (ran) patch((thread) => ({ branch: thread.worktree ? undefined : branch }), ran);
    } catch (error) {
      // The thread itself says that its worktree is gone, and offers to restore it.
      const gone = (error as Error).message === "This worktree was removed.";
      if (request === gitRequest.current[root] && !gone) report(error);
    }
  };
  useEffect(() => {
    if (workspace) void refresh(workspace.root);
  }, [workspace?.root]);
  const mayProbe = useBackgroundPolicy(preferences);
  const { providerCheckSeconds, defaultAutoPull } = preferences;
  const gitFetchSeconds = preferences.gitFetchSeconds;
  useEffect(() => {
    if (!providerCheckSeconds) return;
    return runtime.runCallback(
      Effect.scoped(
        Effect.forever(
          Effect.sleep(providerCheckSeconds * 1000).pipe(
            Effect.andThen(() => mayProbe() ? Effect.ignore(refreshAccounts("background")) : Effect.void),
          ),
        ),
      ),
    );
  }, [providerCheckSeconds]);
  const fetchRoot = workspace && repos[workspace.root]?.branch ? workspace.root : undefined;
  useEffect(() => {
    if (!gitFetchSeconds || !fetchRoot) return;
    const root = fetchRoot;
    // Skip ticks during a slow fetch. Cancelling the scope also cancels the in-flight call.
    const fetchRemote = Effect.gen(function* () {
      const request = gitRequest.current[root];
      const clean = !Object.values(latestBuffers.current[root] ?? {}).some(
        (file) => file.text !== file.saved,
      );
      const next = yield * callInEffect(root, "fetchRemote", defaultAutoPull && clean);
      if (next && request === gitRequest.current[root])
        setRepos((old) =>
          JSON.stringify(old[root]) === JSON.stringify(next) ? old : { ...old, [root]: next },
        );
    }).pipe(Effect.ignore);
    return runtime.runCallback(
      Effect.scoped(
        Effect.gen(function* () {
          let fetching = false;
          while (true) {
            if (!fetching && mayProbe()) {
              fetching = true;
              yield* Effect.forkScoped(
                fetchRemote.pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      fetching = false;
                    }),
                  ),
                ),
              );
            }
            yield* Effect.sleep(gitFetchSeconds * 1000);
          }
        }),
      ),
    );
  }, [gitFetchSeconds, fetchRoot, defaultAutoPull]);
  function snapshot() {
    const recovery = Object.fromEntries(
      Object.entries(latestBuffers.current)
        .map(([root, files]) => [
          root,
          Object.fromEntries(Object.entries(files).filter(([, b]) => b.text !== b.saved)),
        ])
        .filter(([, files]) => Object.keys(files).length),
    );
    return { ...latestState.current, recovery };
  }
  function save() {
    return runtime.runPromise(
      saves.save(snapshot, projects, scratch).pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (!(error instanceof Disconnected)) report(error);
          }),
        ),
      ),
    );
  }
  // Saves at the first pause, or after two seconds of typing or streaming without one.
  const unsavedSince = useRef<number>(undefined);
  useEffect(() => {
    unsavedSince.current ??= performance.now();
    const delay = Math.min(120, unsavedSince.current + 2000 - performance.now());
    // Only the debounce belongs to this render. Once started, a save must drain in order.
    return Effect.runCallback(
      Effect.sleep(Math.max(0, delay)).pipe(
        Effect.map(() => {
          unsavedSince.current = undefined;
          void save().catch(() => {});
        }),
      ),
    );
  }, [state, buffers, projects]);
  const titles = useTitles(patch, rootOf, notify, report);
  const nextPrompt = useNextPrompt(rootOf);
  const { status, requests, sendQueued, wake, respond, follow, resume, ...runs } = useChatRuns(
    state,
    set,
    patch,
    rootOf,
    (root, id) => void refresh(root, id),
    report,
    (id, title, outcome, news) => {
      const { preferences, shown } = activeThread.current;
      const watched = popouts.focused(id);
      const front = watched || document.hasFocus();
      void playAlert(preferences, news, front);
      if (watched) return;
      if (front) {
        if (preferences.notifications && !shown.includes(id)) notices.tell(id, title, outcome, news);
      } else {
        threadAlert(preferences, { id, message: title + outcome, news }, () => {
          const { open, own } = activeThread.current;
          open(id);
          if (info.popouts && !own(id)) void call("showMainWindow").catch(report);
        }).catch(report);
      }
    },
    (thread, message) => {
      if (settings.preferencesOf(thread.project).generateTitles) titles.name(thread, message);
    },
    (thread) => settings.preferencesOf(thread.project),
    info.activeTurns,
    info.cutShort,
    projects,
    (thread) => {
      // Nobody asked for it, so a failure stays quiet.
      if (settings.preferencesOf(thread.project).suggestPrompts)
        nextPrompt.predict(thread).catch(() => {});
    },
  );
  usePullWatches(state.threads, status, rootOf, patch, wake);
  useAutoSettle(state, set, status, settings.preferencesOf, settings.stored, rootOf);
  const send = useOwnFolders({
    ...{ scratch, patch, report },
    threads: state.threads,
    send: (thread, how) =>
      thread.id === at && missingFolder.root
        ? notify("The folder of this thread is missing. Choose where it goes on first.")
        : runs.send(thread, how),
  });
  const rowFacts = useRowFacts({
    threads: state.threads,
    status,
    drawers: terminal.drawers,
    branch: workspace && repos[workspace.root]?.branch,
    scratch,
    rootOf,
  });
  const configs = useProjectConfigs(projects, preferences.defaultActions, workspace?.project);
  const actionRuns = useActionRuns({
    terminal,
    threads: state.threads,
    rootOf,
    configs,
    sendQueued,
    notify,
    report,
  });
  // A thread whose worktree is being set up keeps the message until that is done.
  const deliver = (thread: Thread, how?: SendMode) =>
    actionRuns.waiting(thread.id) ? flushSync(() => patch(holdDraft, thread.id)) : send(thread, how);
  const worktreeStarts = useWorktreeStarts({
    threads: state.threads,
    preferencesOf: settings.preferencesOf,
    setUp: (thread, root) => void actionRuns.setUp(thread, root),
    ...{ rootOf, patch, deliver, report },
  });
  const sendDraft = (thread: Thread, how?: SendMode) =>
    worktreeStarts.begin(thread) || deliver(thread, how);
  useHeldSends(state.threads, sendDraft);
  // The host starts a scheduled run and keeps its thread until a saved state holds it.
  const taskVersion = useTaskEvents(({ threads, activeTurns, continued }) => {
    const held = latestState.current.threads;
    const known = new Set(held.map((x) => x.id));
    const created = threads.filter((x) => !known.has(x.id) && rootOf(x));
    if (created.length) set((s) => ({ ...s, threads: [...created, ...s.threads] }));
    follow(activeTurns, created);
    // A turn in a thread that is already here shows as if it had been started here.
    const shown = new Set(held.flatMap((x) => x.messages.map((m) => m.turnId)));
    follow(
      continued.filter((turn) => !shown.has(turn.id)),
      held,
    );
  });
  useRunAlerts(taskVersion, (message, run) => {
    const front = document.hasFocus();
    void playAlert(preferences, "asks", front);
    if (front) return notify(message);
    const news = { id: "run-" + run, message, news: "asks" as const };
    threadAlert(preferences, news, () => settings.openPage("Workflows")).catch(report);
  });
  useAgentEvents({ threads: state.threads, status, rootOf, set, follow, projects: relist });
  async function addOutput(id: string, output: Promise<Attachment>) {
    try {
      const file = await output;
      const { attachments = [] } = latestState.current.threads.find((x) => x.id === id) ?? {};
      patch({ attachments: checkAttachments([...attachments, file]) }, id);
      notify("Added to your next message.");
    } catch (error) {
      report(error);
    }
  }
  const attachSnapShot = ({ image, source }: SnapShot) =>
    attachPicture({ name: snapShotName(source), image, source });
  async function attachPicture(picture: Attachment) {
    const file = await copyPicture(picture);
    const thread = latestState.current.threads.find((x) => x.id === at);
    try {
      if (thread && !isClosed(thread))
        patch({ attachments: checkAttachments([...(thread.attachments ?? []), file]) });
      else if (thread)
        newThread({ project: thread.project, worktree: thread.worktree }, { attachments: [file] });
      else writeOpener({ attachments: [file] });
      showUsage(false);
      view("Threads");
    } catch (error) {
      report(error);
    }
  }
  const snapShotProblem = useSnapShots(info.snapShots, attachSnapShot, report);
  const deviceState = useDevices(preferences.devices);
  const openDevices = deviceState?.open[at];
  const device = deviceState?.devices.find((item) => item.id === openDevices?.shown);
  const floatKey = at + "\0" + device?.id;
  // A device an agent opened shows over the chat until the user puts it elsewhere.
  const deviceTab = openDevices?.tabs.find((item) => item.id === device?.id);
  const deviceFloats = floats[floatKey] ??
    (deviceTab?.agent && (deviceTab.floating ?? preferences.browserAutoShowFloatingPreview));
  const floatDevice = (on: boolean) => {
    setFloats((old) => ({ ...old, [floatKey]: on }));
    if (on) view("Threads");
  };
  // Another window or device works on the same host.
  const saves = useSync(info, (update, changes) => {
    // Publish the new baseline before a waiting save reads latestState.
    flushSync(() => {
      if (changes.projects) setProjects(changes.projects);
      set(update);
    });
    const next = latestState.current;
    if (changes.removed.length) terminal.keep(new Set(next.threads.map((x) => x.id)));
    follow(changes.activeTurns, next.threads);
  });
  const foreground = sideMain ? side : selected;
  const activity = foreground && !linkedHere?.main ? status[foreground.id] : undefined;
  const rawWindowTitle = [
    ...(preferences.announceTitle && (workspace || linkedHere?.main)
      ? [activity && (isPending(activity) ? activity : "Working"), linkedHere?.main ? linkedHere.thread.title : foreground?.title]
      : []),
    "W Code Bun",
  ]
    .filter(Boolean)
    .join(" - ");
  const windowTitle = preferences.broadcastMode ? broadcastTitle(rawWindowTitle) : rawWindowTitle;
  useEffect(() => {
    document.title = windowTitle;
    if (info.desktop) call("windowTitle", windowTitle).catch(report);
  }, [windowTitle]);
  async function removeThread(id: string) {
    for (const x of latestState.current.threads) if (x.side && x.parent === id) await removeThread(x.id);
    const thread = state.threads.find((x) => x.id === id);
    const root = thread && rootOf(thread);
    if (root)
      for (const folder of new Set([root, ...(thread.moved?.from ?? [])]))
        await call("forgetThread", folder, id);
    terminal.keep(new Set(latestState.current.threads.map((x) => x.id).filter((x) => x !== id)));
    set((s) => ({
      ...s,
      threads: s.threads
        .filter((x) => x.id !== id)
        .map((x) => (x.parent === id ? { ...x, parent: undefined } : x)),
      current: s.current === id ? null : s.current,
    }));
  }
  const canMove = (thread: Thread) =>
    !thread.movedTo && withSideChats(state.threads, thread.id).every((x) => !status[x.id]);
  async function moveToProject({ id }: Thread, project: Project) {
    const threads = withSideChats(state.threads, id);
    const from = threads[0] && rootOf(threads[0]);
    if (!from) return;
    if (!threads.every(canMove)) return notify("Wait for the thread to finish before you move it.");
    const own = project.id === scratch ? await call("ownFolder", id, threads[0].title) : undefined;
    for (const thread of threads) patch(movedTo(thread, project.id, from, own), thread.id);
    // Its panels show the folder it left.
    remember((old) => ({ ...old, [id]: [] }));
    setPanels((old) => ({ ...old, [id]: "Threads" }));
    setReviews((old) => ({ ...old, [id]: null }));
    // A sidebar that shows other projects would hide it.
    if (state.projectScope?.length && !state.projectScope.includes(project.id))
      change({ projectScope: [...state.projectScope, project.id] });
    notify("Moved to " + (project.id === scratch ? "No project" : project.name) + ".");
  }
  /** The threads that work in the own folder of `thread`, when that can become a project. */
  const sharesFolder = ({ project, worktree }: Thread) =>
    project === scratch && worktree
      ? state.threads.filter((x) => x.project === scratch && x.worktree === worktree)
      : [];
  const canBecomeProject = (thread: Thread) => {
    const threads = sharesFolder(thread);
    return threads.length > 0 && threads.every(canMove);
  };
  async function turnIntoProject(thread: Thread) {
    const folder = thread.worktree;
    if (!folder) return;
    const ids = new Set(sharesFolder(thread).map((x) => x.id));
    const added = await call("addProject", folder);
    if (!added) return;
    const project = await call("updateProject", added.project.id, { name: thread.title });
    enlist(project);
    load({ ...added, project });
    set((s) => ({
      ...s,
      threads: s.threads.map((x) =>
        ids.has(x.id) ? { ...x, project: project.id, worktree: undefined } : x,
      ),
      ...(s.projectScope?.length ? { projectScope: [...s.projectScope, project.id] } : {}),
    }));
    notify(project.name + " is a project now.");
  }
  const copies = (thread: Thread) =>
    copiesOf(thread, { root: rootOf(thread), branch: rowFacts(thread).branch });
  const copy = ({ label, text }: Copy) =>
    void navigator.clipboard.writeText(text).then(() => notify(label + " copied."), report);
  const copyLink = (thread: Thread) => copy({ label: "Link", text: threadLink(thread.id) });
  /** Files dropped on the row of a thread. A folder does not say where it is. */
  function attachTo(id: string, data: DataTransfer) {
    if ([...data.items].some((item) => item.webkitGetAsEntry()?.isDirectory))
      return notify("A dropped folder does not say where it is. Use Attach folder… instead.");
    if (popouts.has(id)) return notify("This thread is in its own window. Drop the files there.");
    const files = [...data.files];
    flushSync(() => {
      if (id !== at) select(id);
      view("Threads", false, id);
    });
    chat.current?.attach(files);
  }
  const missingFolder = useMissingFolder(
    workspace?.root,
    at,
    () => workspace && void refresh(workspace.root),
  );
  const history = useHistory(
    state.current === null
      ? undefined
      : {
          thread: state.current,
          ...(panel === "Pull Requests"
            ? { page: panel, pull: pullTarget }
            : panel === "Issues" && { page: panel, issue }),
        },
    (id) => state.threads.some((thread) => thread.id === id),
    (place) => {
      if (place.page === "Pull Requests") return showPulls(place.pull, place.thread);
      if (place.thread !== at) select(place.thread);
      if (place.page) selectIssue(place.issue);
      if (place.page || place.thread === at) view(place.page ?? "Threads", false, place.thread);
    },
  );
  const recent = useRecentThreads(state.threads, state.current);
  useEffect(() => {
    // The app was started on a folder. Stay on the saved thread when it is in that project.
    const started = projects.find((project) => project.id === info.startProject);
    if (!started || selected?.project === started.id) return;
    adopt({
      project: started,
      threads: state.threads.filter((x) => x.project === started.id),
    });
  }, []);

  const stateAt: StateAt = (root) => ({
    repo: repos[root] ?? noRepo,
    revision: revisions[root] ?? 0,
    refresh: () => refresh(root),
  });
  // What one thread does in its workspace. The selected thread gets one, and so does every
  // thread whose panels stay mounted while another thread is selected.
  function session(thread: Thread, ws: Workspace) {
    const { root } = ws;
    const { id, active } = thread;
    const files = buffers[root] ?? noFiles;
    const file = Object.hasOwn(files, active) ? files[active] : undefined;
    const group = groupsOf(thread).find((g) => g.id === thread.activeGroup) ?? groupsOf(thread)[0];
    const rendered = showsPreview(active, group);
    const review = reviews[id] ?? null;
    const peers = state.threads.filter((x) => rootOf(x) === root);
    const dirty = (path: string) => files[path]?.text !== files[path]?.saved;
    const windowsPaths = root.includes("\\");
    const pathKey = (path: string) => (windowsPaths ? path.toLowerCase() : path);
    const update = (change: (files: OpenFiles) => OpenFiles) =>
      setBuffers((all) => ({ ...all, [root]: change(all[root] ?? noFiles) }));
    const setReview = (next: Review | null) => {
      if (next) browser.show(false, id);
      setReviews((old) => ({ ...old, [id]: next }));
    };
    const reviewTurn = (turn: string, step?: string, file?: string, proactive = false) => {
      // A page would cover the editor.
      if (isPage(panels[id])) view("Threads", false, id);
      setReview({ scope: "unstaged", turn, step, file, proactive, refresh: () => refresh(root), error: report });
    };
    /** Opens the active file at its cursor, or else the project, in another app. */
    function openElsewhere() {
      const path = review ? "" : active;
      const place = path && file && !rendered ? placeIn(file.text, group.views[path]) : undefined;
      openIn?.open({ ws, path, place });
    }
    const reveal = () => setReveals((old) => ({ ...old, [id]: (old[id] ?? 0) + 1 }));
    const release = (path: string) => closeFile(path, root);
    function dispatch(action: GroupAction) {
      if (action.type === "open") {
        setReview(null);
        browser.show(false, id);
      }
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
      if (line && path === active && (file || errors[path]) && !rendered && id === at)
        revealLine(line, column, length);
      else requestedLine.current = line ? { thread: id, path, line, column, length } : null;
      dispatch({ type: "open", path });
      // Only the source has lines.
      if (line) dispatch({ type: "render", path, on: false });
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
    function closeTabs(paths: string[], group: string, force = false) {
      const anotherGroup = (path: string) =>
        groupsOf(thread).some((g) => g.id !== group && g.tabs.includes(path));
      const shared = (path: string) =>
        anotherGroup(path) || peers.some((x) => x.id !== id && x.tabs.includes(path));
      const unsaved = paths.filter((path) => dirty(path) && !anotherGroup(path));
      if (unsaved.length && !force) {
        const one = unsaved.length === 1;
        show({
          title: "Save changes to " + (one ? nameOf(unsaved[0]) : unsaved.length + " files") + "?",
          description:
            "Discarding changes to " +
            unsaved.join(", ") +
            " removes your edits" +
            (unsaved.some(shared) ? " in all threads." : "."),
          cancelLabel: "Keep editing",
          confirmLabel: "Discard edits",
          destructive: true,
          onConfirm: () => {
            for (const path of unsaved.filter(shared))
              update((b) => ({ ...b, [path]: { ...b[path], text: b[path].saved } }));
            closeTabs(paths, group, true);
          },
          secondary: [
            "Save and close",
            async () => {
              for (const path of unsaved) await saveBuffer(path, group);
              closeTabs(
                paths.filter((path) => !unsaved.includes(path)),
                group,
                true,
              );
            },
          ],
        });
        return;
      }
      for (const path of paths) {
        closed(closedFile(thread, path, group));
        dispatch({ type: "close", id: group, path });
      }
      const unused = paths.filter((path) => !shared(path));
      update((b) => {
        const next = { ...b };
        for (const path of unused) delete next[path];
        return next;
      });
      setTimeout(() => unused.forEach(release), 0);
    }
    const closeTab = (path: string, group: string, force = false) => closeTabs([path], group, force);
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
    // A rename reaches past the file in the editor.
    async function renameFiles(edits: FileEdits[]) {
      try {
        await editFiles(edits, ws.call, {
          buffers: () => latestBuffers.current[root] ?? noFiles,
          apply: applySearchEdits,
        });
        return true;
      } catch (error) {
        report(error);
        return false;
      } finally {
        void refresh(root);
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
      return refresh(root);
    }
    function addPullTask(task: Task, show = false) {
      try {
        const added = addTask(thread, task);
        checkAttachments(added.attachments);
        patch((t) => addTask(t, task), id);
      } catch (error) {
        return report(error);
      }
      if (show) view("Threads", false, id);
      else notify(`Added to the message in “${thread.title}”.`);
    }
    /** Checks a pull request out and opens the thread that works on it there, or a new one. */
    async function checkoutPull(ref: PullRef | number, place: "worktree" | "checkout") {
      if (place === "checkout" && Object.keys(files).some(dirty))
        throw Error("Save your unsaved files first.");
      const done = await ws.call("checkoutPull", ref, place);
      if (place === "checkout") await checkpointChanged(done.removed);
      const { link, branch, created, fork } = done;
      const folder = place === "checkout" ? root : done.root;
      const here = latestState.current.threads.find(
        (x) =>
          rootOf(x) === folder &&
          !(x.settled || x.archivedAt || x.side) &&
          x.pullRequests?.some((other) => samePull(other, link)),
      );
      if (here) select(here.id);
      else {
        const moved = folder !== root && inFolder(thread, folder);
        const next = pullDraft(link, "", { ...moved, start: { kind: "checkout" } });
        if (created && !fork) void actionRuns.setUp(next, folder);
      }
      if (!done.onHead)
        notify(`Your branch ${branch} differs from the pull request, so it was left as it is.`);
      else if (created && fork && configs.actionsOf(ws.project).some((x) => x.runOnWorktreeCreate))
        notify("This code comes from a fork, so the setup actions did not run. Start them yourself.");
    }
    function pullDraft(link: PullLink, draft: string, change?: Partial<Thread>) {
      const next: Thread = {
        ...createThread(thread.provider, thread),
        account: thread.account,
        access: heldAccess(
          thread.provider,
          settings.preferencesOf(change?.project ?? thread.project).defaultAccess,
        ),
        model: thread.model,
        effort: thread.effort,
        tabs: thread.tabs,
        active: thread.active,
        title: "#" + link.number + " " + link.title,
        pullRequests: [link],
        draft,
        ...change,
      };
      start(next);
      return next;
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
      rendered,
      active,
      review,
      setReview,
      reviewTurn,
      ...stateAt(root),
      stateAt,
      dirty,
      pathKey,
      update,
      dispatch,
      open,
      openElsewhere,
      openToSide,
      closeTab,
      closeTabs,
      edit,
      renameFiles,
      applySearchEdits,
      save: saveActive,
      reload,
      newFile,
      activate,
      checkpointChanged,
      pullDraft,
      checkoutPull,
      addPullTask,
      explorer,
      reveal,
    };
  }
  const s = workspace ? session(selected, workspace) : undefined;
  function sessionOf(id: string) {
    const thread = latestState.current.threads.find((x) => x.id === id && !x.archivedAt);
    const ws = thread && workspaceOf(thread, projects);
    return ws && session(thread, ws);
  }
  const leftCommands = useLeftCommands();
  const popouts = usePopouts(
    (id) => {
      const own = sessionOf(id);
      const project = own && projects.find((item) => item.id === own.ws.project);
      return (
        project && {
          ...{ project, scratch, accounts, stash: state.stash ?? [] },
          commands: leftCommands.filter((item) => item.thread === id),
          info: {
            ...{ providers: info.providers, desktop: info.desktop },
            ...{ scratch, policy: info.policy },
          },
          suggestion: nextPrompt.of(own.thread),
          ...{ thread: own.thread, status: status[id], requests: requests[id] },
          titling: !!titles.writing[id],
          branch: (project.id !== scratch && own.repo.branch) || "",
          unsaved: Object.keys(own.files).filter(own.dirty),
          preferences: settings.preferencesOf(project.id),
          look: settings.look,
        }
      );
    },
    (id) => {
      const own = sessionOf(id)!;
      const { thread } = own;
      const showHere = () => {
        if (id !== at) select(id);
        void call("showMainWindow").catch(report);
      };
      return {
        patch: (change) => patch(change, id),
        send: (how) => send(thread, how),
        sendQueued: (item) => sendQueued(thread, item),
        resume: (prompt) => resume(thread, prompt),
        cancel: () => void call("cancel", id).catch(report),
        dismissSuggestion: () => nextPrompt.dismiss(id),
        stash: (stash) => change({ stash }),
        respond: (request, answer) => void respond(id, request, answer),
        fork(through) {
          fork(thread, through);
          void call("showMainWindow").catch(report);
        },
        openParent() {
          select(thread.parent!);
          void call("showMainWindow").catch(report);
        },
        open(path, line) {
          showHere();
          own.open(path, line);
        },
        review(turn, step, file) {
          showHere();
          own.reviewTurn(turn, step, file);
        },
        restored: own.checkpointChanged,
        favorites: (favoriteModels) => settings.write("device", { favoriteModels }),
        chatDiffs: (chatDiffs) => settings.write("device", { chatDiffs }),
      };
    },
  );
  const canPopOut = (thread: Thread) => !!info.popouts && preferences.threadPopoutWindowsEnabled && !thread.side && !!thread.messages.length;
  const popOut = (id: string) => void call("popOut", id).catch(report);
  const popIn = (id: string) => void call("popIn", id).catch(report);
  // A thread in its own window is only a placeholder here.
  const shown = [sideMain || linkedHere?.main ? "" : at, side?.id ?? ""].filter((id) => !popouts.has(id));
  const openThread = (id: string) => (popouts.has(id) ? popOut(id) : select(id));
  activeThread.current = { shown, preferences, open: openThread, own: popouts.has };
  const hasWorktrees = !!s && info.worktrees && !!s.repo.branch;
  const page = s && isPage(panel) ? panel : undefined;
  const [maximized, maximize] = useMaximized([
    ...[at, page, browser.shown, reveals[at]],
    ...[s?.thread.active, s?.review],
  ]);
  const statusPath = s && (s.review ? reviewPath(s.review) : (s.file || s.rendered) && s.active);
  const metadata = s
    ? s.review
      ? reviewMetadata
      : s.file && !s.rendered
        ? {
            eol: getEditorEol(s.active, s.file.text, s.ws.root) === "\r\n" ? "CRLF" : "LF",
            indentation: getEditorIndentation(s.active, s.file.text, s.ws.root).label,
          }
        : null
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
  useEffect(() => readError({}), [at]);
  useEffect(() => {
    if (!s) return;
    const { root } = s.ws;
    let alive = true;
    for (const path of JSON.parse(visibleFiles) as string[]) {
      if (s.dirty(path) || !hasSource(path)) continue;
      s.ws
        .call("read", path)
        .then((data) => {
          if (!alive) return;
          readError((errors) => (errors[path] ? { ...errors, [path]: "" } : errors));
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
  const readable = !!s && (!!s.file || !!errors[s.active]);
  useEffect(() => {
    const target = requestedLine.current;
    if (target && readable && !s.rendered && target.thread === at && target.path === s.active) {
      requestedLine.current = null;
      requestAnimationFrame(() => revealLine(target.line, target.column, target.length));
    }
  }, [s?.active, s?.thread.activeGroup, readable, s?.rendered, at]);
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
  // Another device that uses this machine cannot send its threads further.
  const machine = info.remote && !info.remote.device ? info.remote.host : undefined;
  const canSend = (t: Thread) => !!machine && !status[t.id] && !t.movedTo && !!t.messages.length;
  const sendAway = (thread: Thread, anchor?: HTMLElement) =>
    void moveThread({
      ...{ thread, show, save, anchor, host: machine! },
      addMachine: () => view("W Connect"),
    }).catch(report);
  const menuOpen = dialog?.title === "Thread actions" && "anchor" in dialog && !!dialog.anchor;
  const settlesItself = preferences.autoSettleMerged || preferences.autoSettleInactive;
  function threadDetails(): ThreadDetail[][] {
    if (!s) return [];
    const { thread: t, repo, ws } = s;
    const openChanges = () => view("Source Control");
    const folder = () => ({ ws, path: "" });
    const [app] = openIn?.targets(folder()) ?? [];
    const first = actions.at(0);
    const workspace: ThreadDetail[] = [
      ...(info.remote
        ? [
            {
              id: "environment" as const,
              label: info.remote.host,
              icon: <Laptop />,
              run: (anchor?: HTMLElement) => (canSend(t) ? sendAway(t, anchor) : view("W Connect")),
              picks: canSend(t),
            },
          ]
        : []),
      {
        id: "workspace" as const,
        label: t.worktree
          ? t.worktree.split(/[\\/]/).pop()!
          : t.project === scratch
            ? "No project"
            : "Current checkout",
        icon: t.worktree ? <FolderGit2 /> : <Folder />,
        run: () => view("Explorer"),
      },
    ];
    if (openIn && app)
      workspace.push({
        id: "openIn" as const,
        label: "Open in " + app.label,
        icon: createElement(openIcon(app.id, true)),
        run: () => openIn.open(folder()),
        more: { label: "Open in", items: openItems(openIn, folder), opened: openIn.refresh },
      });
    if (runnable)
      workspace.push(
        first
          ? {
              id: "scripts" as const,
              label: first.name,
              hint: first.shortcut && <Keys keys={first.shortcut} />,
              icon: createElement(actionGlyphs[first.icon]),
              run: () => runAction(first),
              more: { label: "Project actions", items: actionItems(runnable) },
            }
          : { id: "scripts" as const, label: "Add project action", icon: <Play />, run: runnable.edit },
      );
    const links: ThreadDetail[] = [
      ...(t.pullRequests ?? []).map((link) => ({
        id: "branch" as const,
        label: `#${link.number}: ${link.title}`,
        icon: <Glyph item={link} />,
        run: () => showPulls(link),
      })),
      ...(t.issues ?? []).map((link) => ({
        id: "branch" as const,
        label: `Issue ${issueName(link)}: ${link.title}`,
        icon: <Bug />,
        run: () => showIssue(link),
      })),
    ];
    // Looking up servers fetches their titles. Wait for a click before contacting local apps.
    const showServers = () => {
      const servers = call("devServers");
      show({
        title: "Servers",
        items: [],
        pick: (query) => ({
          picks: [],
          pending: servers
            .then((list) => ({
              picks: (list ?? [])
                .filter((server) =>
                  (server.title + " " + server.url).toLowerCase().includes(query.toLowerCase()),
                )
                .map(({ title, url }) => ({
                  label: title,
                  description: url,
                  open: () => browser.open(url, t.id),
                })),
              note:
                list === null
                  ? "Servers are not shared on this device."
                  : !list.length
                    ? "No servers found."
                    : undefined,
            }))
            .catch((error) => ({ picks: [], note: String(error) })),
        }),
      });
    };
    const context = contextOf(t);
    const tasks = t.messages.at(-1)?.tasks ?? [];
    const usage = limits.limits?.list.find(
      (entry) => entry.provider === t.provider && entry.account === t.account,
    );
    return [
      workspace,
      repo.branch
        ? [
            {
              id: "branch" as const,
              label: repo.branch === "(detached)" ? "Detached HEAD" : repo.branch,
              hint: [
                repo.checkout?.behind && `↓${repo.checkout.behind}`,
                repo.checkout?.ahead && `↑${repo.checkout.ahead}`,
              ]
                .filter(Boolean)
                .join(" "),
              icon: <GitBranch />,
              run: (anchor) => (anchor ? pickBranch(anchor) : openChanges()),
              picks: true,
            },
            ...links,
            {
              id: "gitActions",
              label: "Git actions",
              icon: <GitFork />,
              run: openChanges,
              more: {
                label: "Git actions",
                items: [
                  ["Refresh", () => void s.refresh()],
                  ["Source Control", openChanges],
                  ["Pull Requests", () => showPulls(null)],
                ],
              },
            },
            {
              id: "changes" as const,
              label: "Changes",
              note: "Uncommitted",
              hint: repo.lines ? <LineCounts {...repo.lines} /> : String(repo.changes.length || "None"),
              icon: <FileDiff />,
              run: openChanges,
            },
          ]
        : links,
      [
        ...delegatesOf(state.threads, t.id).map((thread) => ({
          label: thread.title,
          hint: status[thread.id],
          id: "lineage" as const,
          icon: <Bot />,
          run: () => openRelated(thread.id),
          alternate: () => openRelated(thread.id, true),
        })),
        ...sides.list(t.id).map((thread) => ({
          label: thread.title,
          hint: status[thread.id],
          id: "sideChats" as const,
          icon: <MessageCircleQuestionMark />,
          run: () => openRelated(thread.id),
          alternate: () => openRelated(thread.id, true),
        })),
      ],
      [{ id: "servers", label: "Servers", icon: <Globe />, run: showServers, picks: true }],
      [{ id: "repositories", label: "Repositories", icon: <FolderGit2 />, run: openChanges }],
      t.scheduled !== undefined
        ? [
            {
              id: "automations",
              label: t.scheduled,
              icon: <RotateCw />,
              run: () =>
                settings.openPage(
                  "Scheduled tasks",
                  undefined,
                  t.scheduledTaskId && "task-" + t.scheduledTaskId,
                ),
            },
          ]
        : [],
      tasks.map((task) => ({
        id: "tasks" as const,
        label: task.text,
        icon: task.status === "completed" ? <Check /> : <Bot />,
        hint: task.status,
        run: () => document.querySelector<HTMLElement>('.agent-chat [aria-label="Tasks"] button')?.click(),
      })),
      [
        {
          id: "usage",
          label: "Usage limits",
          icon: <History />,
          hint:
            usage && "windows" in usage
              ? usage.windows
                  .map((w) =>
                    preferences.usageLimitsShowUsed
                      ? Math.round(w.usedPercent) + "% used"
                      : Math.round(100 - w.usedPercent) + "% left",
                  )
                  .join(" \u00b7 ")
              : undefined,
          run: () => showUsage(true),
        },
      ],
      context
        ? [
            {
              id: "context",
              label: "Context window",
              icon: <MessageSquare />,
              hint: <span data-tip={context.tip}>{context.label}</span>,
              run: () => showUsage(true),
            },
          ]
        : [],
      [
        {
          id: "machineLoad",
          label: "Machine load",
          hint: <MachineLoad />,
          icon: <Laptop />,
          run: () => settings.openPage("Diagnostics", undefined, "resources"),
        },
      ],
    ];
  }
  /** `room` is whether the card with the thread's details fits beside the conversation. */
  function threadMenu(event?: MouseEvent<HTMLButtonElement>, room = false) {
    if (!s) return;
    const t = s.thread;
    if (event && menuOpen) return show(null);
    const anchor = event?.currentTarget;
    const details =
      room && !state.detailsHidden ? [] : detailSections(threadDetails(), preferences.threadDetails);
    const main: Action[] = [
      [
        "Rename thread",
        () =>
          show({
            title: "Thread title",
            items: [],
            value: t.title,
            submit: (title) => patch({ title }, t.id),
          }),
        undefined,
        <Pencil />,
      ],
      ["Fork thread with context", () => fork(t), undefined, <GitFork />],
      [
        t.pinned ? "Unpin thread" : "Pin thread",
        () =>
          confirmAction(t.pinned && preferences.confirmUnpin, "Unpin thread", () =>
            patch(placement(t.pinned ? "Active" : "Pinned", Date.now()), t.id),
          ),
        undefined,
        t.pinned ? <PinOff /> : <Pin />,
      ],
    ];
    if (room)
      main.unshift([
        state.detailsHidden ? "Show thread details" : "Hide thread details",
        () => change({ detailsHidden: !state.detailsHidden }),
        undefined,
        state.detailsHidden ? <Eye /> : <EyeOff />,
      ]);
    if (!status[t.id])
      main.push([
        t.settled ? "Un-settle thread" : "Settle thread",
        () =>
          confirmAction(t.pinned && preferences.confirmUnpin, "Unpin thread", () => {
            patch(placement(t.settled ? "Active" : "Settled", Date.now()), t.id);
            if (!t.settled) {
              const other = state.threads.find(
                (x) =>
                  x.id !== t.id && x.project === t.project && !x.settled && !x.archivedAt && isListed(x),
              );
              other ? select(other.id) : change({ current: null });
            }
          }),
        undefined,
        t.settled ? <History /> : <Check />,
      ]);
    const copying = [{ label: "Link", text: threadLink(t.id) }, ...copies(t)].map((it) => ({
      label: it.label,
      action: () => copy(it),
    }));
    if (t.parent && !status[t.id] && t.messages.at(-1)?.role === "assistant")
      copying.push({
        label: "Reply into parent draft",
        action() {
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
      });
    const moving: Action[] = [];
    if (canMove(t)) moving.push(["Move to project…", () => askMove(t)]);
    if (canSend(t)) moving.push(["Move to another machine…", () => sendAway(t)]);
    if (preferences.guestSharingEnabled && machine && t.messages.length)
      moving.push(["Share with a guest…", () => void save().then(() => shareThread(t), report)]);
    if (canBecomeProject(t))
      moving.push(["Turn into project", () => void turnIntoProject(t).catch(report)]);
    if (popouts.has(t.id)) moving.push(["Return to main window", () => popIn(t.id)]);
    else if (canPopOut(t)) moving.push(["Pop out into window", () => popOut(t.id)]);
    const more: Action[] = [
      ["Link pull request…", () => showPulls(null)],
      ["Turn history", () => s.reviewTurn("")],
    ];
    if (firstMessage(t) && !titles.writing[t.id])
      more.push(["Regenerate title", () => titles.regenerate(t)]);
    if (settlesItself || t.neverAutoSettle)
      more.push([
        t.neverAutoSettle ? "Let auto-settle settle this thread" : "Never auto-settle this thread",
        () => patch({ neverAutoSettle: !t.neverAutoSettle || undefined }, t.id),
      ]);
    if (!status[t.id])
      more.push(["Start fresh provider session", () => patch({ sessionId: undefined }, t.id)]);
    show({
      anchor,
      keyboard: event?.detail === 0,
      title: "Thread actions",
      menu: [
        ...detailItems(details, anchor),
        ...main.map(([label, action, , icon], index) => ({
          ...{ label, action, icon },
          separatorBefore: !index,
        })),
        { label: "Copy", icon: <CopyIcon />, separatorBefore: true, children: copying },
        ...(moving.length ? [{ label: "Move or share", icon: <FolderInput />, children: moving }] : []),
        { label: "More", icon: <Ellipsis />, children: more },
      ],
      items: [
        ...details.flat().map(({ label, icon, run }): Action => [label, () => run(), undefined, icon]),
        ...main,
        ...moving,
        ...copying.map((it): Action => [copyAction(it), it.action]),
        ...more,
      ],
    });
  }
  const names = Object.fromEntries(projects.map((project) => [project.id, project.name]));
  const tools: NavigationTools = {
    terminal:
      s && terminal.profiles.length ? { run: terminal.toggle, active: terminal.drawer.open } : undefined,
    browser:
      s && browser.enabled ? { run: () => toggleBrowser(), active: browser.shown && !page } : undefined,
    connect: () => view("W Connect"),
    usage: () => showUsage(!usageOpen),
    quit: info.windows && preferences.closeToTray ? () => void call("quit").catch(report) : undefined,
    frontend: info.frontend && {
      use: () => void call("useFrontend").catch(report),
      restore: info.frontend.saved ? () => void call("restoreFrontend").catch(report) : undefined,
    },
  };
  function toggleBrowser() {
    browser.show(!browser.shown || !!page);
    if (page) view("Threads");
  }
  const automatic = useProactivePanels({
    enabled: preferences.proactivePanels && viewport > 850,
    thread: s?.thread,
    workspace,
    threads: state.threads,
    status,
    blocked:
      panel !== "Threads" || !right || maximized || browser.shown || !!side ||
      popouts.has(at) || (!!s?.review &&
        (!s.review.proactive || s.review.turn === s.thread.messages.at(-1)?.turnId)),
    review: (turn) => s?.reviewTurn(turn, undefined, undefined, true),
  });
  const PullView = automatic.panel === "pulls" ? LinkedPullRequests : PullRequests;
  const fullChat =
    panel === "Threads" &&
    !automatic.panel &&
    !browser.shown &&
    (s ? right && !s.thread.tabs.length && !s.review : !!opener);
  const sideShown = fullChat || (right && !page && (!!s || !needsThread(panel)));
  const previews = (
    <>
      {browser.floating && (
        <FloatingPage
          thread={at}
          expand={() => browser.show(true)}
          popOut={browser.popOut}
          close={() => browser.float(false)}
        />
      )}
      {device && deviceFloats && (
        <DeviceCard
          key={device.id}
          device={device}
          expand={() => {
            floatDevice(false);
            view("Devices");
          }}
          close={() => floatDevice(false)}
        />
      )}
    </>
  );
  const fills = fullChat || (maximized && sideShown);
  // An overlay has its own visibility so resizing back restores the user's docked layout.
  const overlay = viewport <= 850 || (viewport < 1160 && sideShown && !fills);
  const left = overlay ? drawer : docked;
  const sidebar = overlay ? setDrawer : setDocked;
  const toggleLeft = () => sidebar(!left);
  const closeDrawer = () => {
    setDrawer(false);
    document.querySelector<HTMLButtonElement>(".wc-hamburger")?.focus();
  };
  useEffect(() => {
    if (!overlay) setDrawer(false);
    else if (drawer)
      document.querySelector<HTMLInputElement>('#thread-sidebar input[type="search"]')?.focus();
  }, [overlay, drawer]);
  const toggleRight = () => rightPane(!right);
  function maximizePanel() {
    if (page || fullChat) return;
    if (!right) rightPane(true);
    if (right || !maximized) maximize();
  }
  const changeTheme = () => show({ title: "Change theme", items: themeItems(settings) });
  const switchAppearance = () => notify(cycleAppearance(settings));
  const withoutProject = scratch ? () => void newThread({ project: scratch }) : undefined;
  const triage = scratch
    ? () =>
        void call("triage").then(
          (draft) => void newThread({ project: scratch }, { draft }),
          ({ message }: Error) =>
            report(
              "Could not start triage. " + message + " Run this in a terminal instead: w-code triage",
            ),
        )
    : undefined;
  const switchThread = () =>
    show({
      title: "Switch thread",
      items: recent()
        .threads.filter((thread) => !thread.settled)
        .map((thread) => [
          thread.title,
          () => select(thread.id),
          thread.id === at ? "Current" : names[thread.project],
          <MessageSquare />,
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
  // Set before the menus and everything below them read a shortcut to show.
  setKeymap(preferences.bindings, () => ({
    isDesktop: info.desktop,
    terminalOpen: terminal.drawer.open,
    terminalSelection: terminal.current?.terminal.current?.hasSelection(),
    threadOpen: !!s,
    threadRunning: !!status[((sideMain || document.activeElement?.closest(".side-chat")) && side?.id) || at],
    editorOpen: !!s?.file && !s.review,
    diffOpen: !!s?.review,
  }));
  const menus = navigationMenus({
    projects: projectActions,
    pick: pickProject,
    importThreads: () => setImporting(true),
    tools,
    view,
    history,
    reopenTab: nextClosed(state.closedTabs, state.threads).tab && reopenTab,
    commands,
    switchThread,
    toggleLeft,
    toggleRight,
    ...{ maximized, maximizePanel, changeTheme, switchAppearance, withoutProject, triage },
    files: canBrowse,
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
  const menuActions = menus
    .flatMap((menu) => menu.groups.flat())
    .map(([Glyph, label, run, hint]): Action => [label, run, hint, <Glyph />]);
  const actions = s && terminal.profiles.length ? configs.actionsOf(s.ws.project) : [];
  const runAction = (action: (typeof actions)[number]) => s && void actionRuns.run(action, s.ws.project);
  const runnable =
    s && terminal.profiles.length
      ? { actions, run: runAction, edit: () => settings.openPage("Projects", s.ws.project) }
      : undefined;
  function goToFile() {
    if (!s) return;
    const recent = [...new Set(groupsOf(s.thread).flatMap((group) => group.tabs))];
    show(fileDialog({ ws: s.ws, recent, open: s.open, openToSide: s.openToSide, commands }));
  }
  function commands(value = "") {
    const items: Action[] = menuActions
      .filter(([, run]) => run !== commands)
      .map(([label, ...rest]) => [label === "New Thread" ? "New thread" : label, ...rest]);
    items.push(["New project", () => setAdding({ start: "new" }), undefined, <FolderGit2 />]);
    if (info.remote && !info.remote.device)
      items.push([
        "Forward a port from another machine",
        () => view("W Connect"),
        undefined,
        <EthernetPort />,
      ]);
    items.push([
      "Find Thread",
      () => {
        sidebar(true);
        requestAnimationFrame(() =>
          document.querySelector<HTMLInputElement>(".threadbar input[type=search]")?.focus(),
        );
      },
      undefined,
      <TextSearch />,
    ]);
    if (s) {
      items.push(
        ["New File…", s.newFile, undefined, <FilePlus2 />],
        ["Show Pull Requests", () => showPulls(null), undefined, <GitPullRequest />],
        ["Turn history", () => s.reviewTurn(""), undefined, <History />],
        [
          "Rewind, Fork or Start a Side Chat",
          () => (chat.current ? chat.current.forks() : notify("Open an active conversation first.")),
          undefined,
          <GitFork />,
        ],
        ...Object.keys(s.files)
          .filter(s.dirty)
          .map((path): Action => [
            "Open unsaved file · " + path,
            () => s.open(path),
            undefined,
            <FilePen />,
          ]),
        ["Issues", () => view("Issues"), undefined, <Bug />],
        ...(openIn
          ? [
              [
                `Open ${s.active && !s.review ? "file" : "project"} in another app`,
                s.openElsewhere,
                shownKey("openIn"),
                <SquareArrowOutUpRight />,
              ] as Action,
            ]
          : []),
        ...(browser.enabled
          ? [["Toggle browser", toggleBrowser, shownKey("browser"), <Globe />] as Action]
          : []),
        ...actions.map((item): Action => [
          "Run " + item.name,
          () => runAction(item),
          item.shortcut,
          createElement(actionGlyphs[item.icon]),
        ]),
      );
      if (popouts.has(at))
        items.push(["Return to main window", () => popIn(at), undefined, <PictureInPicture2 />]);
      else if (canPopOut(s.thread))
        items.push(["Pop out into window", () => popOut(at), undefined, <PictureInPicture2 />]);
      if (s.thread.draft.trim())
        for (const context of [false, true])
          items.push([
            "Copy prompt link" + (context ? " with repo and model" : ""),
            () => void copyPromptLink(s.thread, context).catch(report),
            undefined,
            <Link />,
          ]);
      if (canMove(s.thread))
        items.push(["Move to project…", () => askMove(s.thread), undefined, <FolderInput />]);
      if (canBrowse)
        items.push([
          "Replace in files",
          () => view("Search", true),
          shownKey("replaceInFiles"),
          <Replace />,
        ]);
      if (hasWorktrees)
        items.push([
          "Manage Worktrees",
          () => showWorktrees(true),
          shownKey("worktrees"),
          <FolderGit2 />,
        ]);
    }
    if (s)
      for (const ext of available(state))
        if (state.installed.includes(ext.id))
          items.push([ext.command, () => s.activate(ext), "Extension", <Blocks />]);
    if (s?.file && !s.review)
      items.push([
        "Reload from disk" + (s.dirty(s.active) ? " and discard edits" : ""),
        s.reload,
        undefined,
        <RotateCw />,
      ]);
    show(
      commandPalette({
        ...{ value, info, settings, openMatch, openProject, notify },
        commands: items,
        threads: state.threads,
        projects: projectActions.list,
        current: at,
        openThread: select,
      }),
    );
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (
        settings.open ||
        setupOpen ||
        e.defaultPrevented ||
        worktreesOpen ||
        document.querySelector("dialog:modal")
      )
        return;
      if (terminal.closing || (!dialog && terminal.keys(e))) return;
      const inside = (selector: string) => e.target instanceof Element && !!e.target.closest(selector);
      // Without a selected thread the workspace commands have nothing to act on and do nothing.
      // A command that is not here, or has no action now, is left to the part that has focus.
      const shortcuts: Partial<Record<CommandId, () => void>> = {
        palette: () => commands(),
        quickOpen: goToFile,
        goToLine: inside("input, textarea, select, [contenteditable=true]") ? undefined : reviewLine,
        back: history.back,
        forward: history.forward,
        reopenTab,
        sidebar: toggleLeft,
        // The issue list has a side panel of its own.
        panel: panel === "Issues" ? undefined : () => rightPane(!right),
        explorer: () => view("Explorer"),
        hiddenFiles: toggleHiddenFiles,
        search: () => view("Search"),
        replaceInFiles: () => view("Search", true),
        changes: () => view("Source Control"),
        extensions: () => view("Extensions"),
        usage: tools.usage,
        conversation: () => view("Threads"),
        pulls: s && (() => showPulls(null)),
        issues: () => view("Issues"),
        browser: tools.browser?.run,
        connect: tools.connect,
        devices: () => view("Devices"),
        settings: () => view("Settings"),
        newThread: () => void startBalanced(),
        newThreadWithoutProject: withoutProject,
        maximizePanel,
        theme: changeTheme,
        cycleAppearance: () => !e.repeat && switchAppearance(),
        addProject,
        openIn: openIn && s?.openElsewhere,
        worktrees: hasWorktrees && !dialog ? () => showWorktrees(true) : undefined,
        switchThread,
        save: () => s?.save(),
      };
      const id = commandOf(e);
      if (id) {
        const run = shortcuts[id];
        if (!run) return;
        e.preventDefault();
        e.stopPropagation();
        run();
        return;
      }
      const key = chord(e);
      const action =
        !e.isComposing && !e.getModifierState("AltGraph") && actions.find((item) =>
          item.shortcut && !isFixedShortcut(item.shortcut) && matchesAction(e, item.shortcut, item.shortcutWhen)
        );
      if (!action || inside(".xterm")) return;
      if (isPlain(key) && inside("input, textarea, select, [contenteditable=true]")) return;
      // The tooltip is a popover too. It holds no keys and is still closing here.
      if (dialog || document.querySelector(":popover-open:not([role=tooltip])")) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) runAction(action);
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
  const sidebarWidth = overlay ? 312 : Math.min(widths[0], viewport * 0.24);
  const panelWidth = Math.min(
    panel === "Explorer"
      ? filesWidth
      : (!preferences.sharedPanelWidth && s?.thread.panelWidth) || widths[1],
    viewport * (overlay ? 0.4 : 0.46),
    Math.max(300, viewport - (left && !overlay ? sidebarWidth + 6 : 0) - 72 - 440),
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
          const pane =
            index === 0 ? e.currentTarget.previousElementSibling : e.currentTarget.nextElementSibling;
          const bounds = pane!.getBoundingClientRect();
          const value = index === 0 ? e.clientX - bounds.left - 3 : bounds.right - e.clientX - 3;
          const width = Math.min(innerWidth * 0.48, Math.max(index === 0 ? 195 : 300, value));
          if (index === 1 && panel === "Explorer") return setFilesWidth(width);
          if (index === 1 && s && !preferences.sharedPanelWidth) return patch({ panelWidth: width });
          const next = widths.slice();
          next[index] = width;
          resize(next);
        }}
      />
    );
  }
  const chatThread = s?.thread ?? opener;
  const mounted = Object.entries(visited).flatMap(([id, names]) => {
    const thread = state.threads.find((x) => x.id === id);
    const ws = thread && workspaceOf(thread, projects);
    return ws ? [{ names, owner: id === at && s ? s : session(thread, ws) }] : [];
  });
  const unsaved = s && conflict?.thread === at ? conflict.conflict : undefined;
  const branchTools = s && {
    unsaved: Object.keys(s.files).some(s.dirty),
    changed: s.checkpointChanged,
    checkoutPull: s.checkoutPull,
  };
  const { style, ...attributes } = appearance(preferences);
  const [mainTimeline, setMainTimeline] = useState<HTMLElement | null>(null);
  const [panelTimeline, setPanelTimeline] = useState<HTMLElement | null>(null);
  const sideChat = s && side && !page && (
    <SideChatPane id={side.id} main={sideMain} delegate={!side.side}>
      <Chat
        key={side.id}
        ref={sideMain ? chat : undefined}
        inPanel={!sideMain}
        oppositePane={sideMain ? panelTimeline : mainTimeline}
        {...{ info, thread: side, threads: state.threads, status, limits }}
        suggestion={nextPrompt.of(side)}
        dismissSuggestion={() => nextPrompt.dismiss(side.id)}
        stash={state.stash ?? []}
        setStash={(stash) => change({ stash })}
        delegates={{
          threads: delegatesOf(state.threads, side.id),
          ...{ requests, respond, open: openRelated },
          cancel: (id) => void call("cancel", id).catch(report),
        }}
        patch={(change, id = side.id) => patch(change, id)}
        tools={
          !side.side && (
            <button data-tip aria-label="Close subagent" onClick={() => sides.show(at)}>
              <X />
            </button>
          )
        }
        head={
          side.side ? (
            <SideChatHead
              thread={side}
              busy={!!status[side.id]}
              bring={() => {
                sides.bring(side);
                notify("Added to the next message.");
              }}
              remove={() => removeSide(side)}
              close={() => sides.show(at)}
            />
          ) : undefined
        }
        projects={projectActions}
        moveTo={() => {}}
        titling={titles.writing[side.id]}
        setFavoriteModels={(favoriteModels) => settings.write("device", { favoriteModels })}
        setChatDiffs={(chatDiffs) => settings.write("device", { chatDiffs })}
        open={s.open}
        requests={requests[side.id] ?? []}
        respond={(id, answer) => respond(side.id, id, answer)}
        send={(how) => send(side, how)}
        sendQueued={(item) => sendQueued(side, item)}
        resume={(prompt) => resume(side, prompt)}
        editorText={s.file?.text}
        branch=""
        onFilesRestored={s.checkpointChanged}
        cancel={() => call("cancel", side.id).catch(report)}
        fork={(through) => fork(side, through)}
        openParent={() => sides.show(at)}
      />
    </SideChatPane>
  );
  function openLinked(item: LinkedSelection, alternate: boolean) {
    const main =
      sideTarget(preferences.sideThreadOpenTarget, alternate, !!at && !popouts.has(at)) === "main";
    if (side) sides.show(at);
    settings.setOpen(false);
    setLinked({ ...item, host: at, main });
    view("Threads");
  }
  const linkedView = linkedHere && (
    <LinkedConversation
      key={linkedHere.machine.id + "/" + linkedHere.thread.id}
      item={linkedHere}
      close={() => setLinked(undefined)}
    />
  );
  const workbench = (
    <WorkspaceContext.Provider value={workspace ?? null}>
      <div
        className="workbench"
        data-theme={settings.look.base}
        data-palette={settings.look.palette && ""}
        {...attributes}
        style={{ ...style, ...paletteVars(settings.look) }}
      >
        <Titlebar windows={info.windows} menus={menus} projects={projectActions}>
          {listed && branchTools && s.repo.branch && (
            <BranchSwitcher
              key={s.ws.root}
              anchor={branchAnchor}
              open={pickBranch}
              repo={s.repo}
              {...branchTools}
              refresh={s.refresh}
              openChanges={() => view("Source Control")}
              newWorktree={hasWorktrees ? () => showWorktrees("new") : undefined}
            />
          )}
        </Titlebar>
        <main
          className={
            "fill" + (terminal.drawer.open ? " term-layout" : "") + (setupOpen ? " setting-up" : "")
          }
        >
          {setupOpen && (
            <Setup
              language={preferences.language}
              setLanguage={(language) => settings.write("device", { language })}
              projects={projects.filter((project) => project.id !== scratch)}
              close={() => showSetup(false)}
              openImport={() => {
                showSetup(false);
                setImporting(true);
              }}
              connect={
                info.remote && !info.remote.device
                  ? () => {
                      showSetup(false);
                      settings.openPage("Sharing & access");
                    }
                  : undefined
              }
              {...{ addProject, report }}
            />
          )}
          {overlay && left && <div className="sidebar-shade" onClick={closeDrawer} />}
          <div
            className="sidebar-host"
            id="thread-sidebar"
            data-overlay={overlay || undefined}
            hidden={!left}
            style={{ width: sidebarWidth }}
            onKeyDown={(e) => {
              if (
                !overlay ||
                e.key !== "Escape" ||
                e.defaultPrevented ||
                (e.target instanceof HTMLInputElement && e.target.value)
              )
                return;
              closeDrawer();
            }}
          >
            <Sidebar
              returnPopout={id => popouts.has(id) ? () => popIn(id) : undefined}
              setFolders={(boringSidebarEnabled) => settings.write("device", { boringSidebarEnabled })}
              customTheme={!!preferences.customThemes[settings.activeTheme.id]}
              closeDrawer={overlay ? closeDrawer : undefined}
              {...{ info, status, state, select, order, preferences, fork, titles, canMove }}
              {...{ openMatch, openRelated, askMove, canPopOut, popOut }}
              editSnoozes={() => settings.openPage("Threads")}
              projects={projectActions}
              update={set}
              openPullRequest={showPulls}
              openIssue={showIssue}
              {...{ canBecomeProject, turnIntoProject, copies, copy, copyLink, rowFacts }}
              attach={attachTo}
              remove={removeThread}
              report={report}
            >
              <PageLinks
                page={page}
                open={(name) => (name === "Pull Requests" ? showPulls(null) : view(name))}
                back={() => view("Threads")}
                hidden={preferences.hiddenNavigationEntries}
                thread={!!s}
                usage={tools.usage}
              />
            </Sidebar>
          </div>
          {left && !overlay && divider(0)}
          {s ? (
            <>
              {page === "Issues" && (
                <IssuesPage
                  key={s.ws.root}
                  {...{ state, change, select, issue, selectIssue }}
                  projects={projects.filter((project) => project.id !== scratch)}
                />
              )}
              {automatic.panel === "agents" && (
                <section className="pane fill" aria-label="Subagents">
                  <div className="panel-title row">
                    <Bot />
                    <span className="fill">Subagents</span>
                    <button data-tip aria-label="Close subagents" onClick={automatic.close}>
                      <X />
                    </button>
                  </div>
                  <div className="chat-subagents chat-queue scroll panel-body" ref={automatic.setAgentHost} />
                </section>
              )}
              {(page === "Pull Requests" || automatic.panel === "pulls") && (
                <PullView
                  key={automatic.panel ? at : s.ws.root}
                  projects={projects.filter((project) => project.id !== scratch)}
                  target={pullTarget}
                  choose={(target) => {
                    if (automatic.panel && target === undefined) automatic.close();
                    else showPulls(target);
                  }}
                  {...{ state, change, select, patch, thread: s.thread, sidebar }}
                  draft={s.pullDraft}
                  save={(patch) => settings.write("device", patch)}
                  checkout={(ref, place) => s.checkoutPull(ref, place).catch(report)}
                  worktrees={hasWorktrees}
                  addTask={s.addPullTask}
                />
              )}
              {browser.shown && !page && !fills && (
                <BrowserPane
                  thread={at}
                  desktop={info.desktop}
                  attach={browser.attach}
                  closed={(url) => closed({ thread: at, url })}
                  float={() => {
                    browser.float(true);
                    view("Threads");
                  }}
                  popOut={browser.popOut}
                  close={() => browser.show(false)}
                />
              )}
              {!fullChat && (
                <EditorGroups
                  covered={!!page || browser.shown || fills}
                  behindPanel={!!automatic.panel}
                  onGoToLine={(prompt) => show({ title: "Go to line", items: [], ...prompt })}
                  onFindOptionChange={(key, enabled) =>
                    set((old) => ({ ...old, findOptions: { ...old.findOptions, [key]: enabled } }))
                  }
                  review={
                    s.review && (
                      <RepositoryDiff
                        review={s.review}
                        stateAt={s.stateAt}
                        open={s.open}
                        error={report}
                        dirty={(path) =>
                          Object.keys(s.files).some(
                            (open) => s.pathKey(open) === s.pathKey(path) && s.dirty(open),
                          )
                        }
                        thread={s.thread.id}
                        restored={s.checkpointChanged}
                        preferences={preferences}
                        save={(patch) => settings.write("device", patch)}
                        onPositionChange={setReviewPosition}
                        onMetadataChange={setReviewMetadata}
                        goToRef={goToDiff}
                        close={() => s.setReview(null)}
                        comment={
                          isClosed(s.thread)
                            ? undefined
                            : (added) => {
                                patch(
                                  ({ attachments = [] }) => ({ attachments: [...attachments, added] }),
                                  s.thread.id,
                                );
                                notify("Comment added to your next message.");
                              }
                        }
                      />
                    )
                  }
                  thread={s.thread}
                  workspace={s.ws.root}
                  revision={s.revision}
                  buffers={s.files}
                  repo={s.repo}
                  dispatch={s.dispatch}
                  edit={s.edit}
                  openAt={s.open}
                  editFiles={s.renameFiles}
                  save={s.save}
                  {...{ state, errors, cursor }}
                  close={s.closeTabs}
                  report={report}
                  togglePanel={() => rightPane(!right)}
                >
                  <div className="welcome">
                    <img src="/mark.svg" alt="W Code" />
                    <strong>{s.ws.name}</strong>
                    {canBrowse && (
                      <button onClick={() => view("Explorer")}>
                        <Files />
                        Browse files
                        <Keys keys={shownKey("explorer")} />
                      </button>
                    )}
                    <button onClick={s.newFile}>
                      <FilePlus2 />
                      New file
                    </button>
                    <button onClick={() => commands()}>
                      <Command />
                      Commands
                      <Keys keys={shownKey("palette")} />
                    </button>
                    <button onClick={() => view("Threads")}>
                      <SquarePen />
                      Ask an agent
                    </button>
                  </div>
                </EditorGroups>
              )}
            </>
          ) : fills ? null : (
            <section className="pane editor-pane fill" aria-label="No thread selected">
              <div className="welcome fill">
                <img src="/mark.svg" alt="W Code" />
                <strong>No thread selected</strong>
                {projects.length > 0 && (
                  <button onClick={() => void startBalanced()}>
                    <SquarePen />
                    New Thread
                    <Keys keys={shownKey("newThread")} />
                  </button>
                )}
                <button onClick={addProject}>
                  <FolderPlus />
                  Add Project
                  <Keys keys={shownKey("addProject")} />
                </button>
              </div>
            </section>
          )}
          {sideShown && !fills && divider(1)}
          <aside
            className={fills ? "pane right full-chat" : "pane right"}
            data-closed={!sideShown||undefined}
            style={sideShown ? (fills ? undefined : { width: panelWidth }) : { display: "none" }}
          >
            {linkedHere?.main && linkedView}
            {!sideMain && !linkedHere?.main && sideShown && panel === "Threads" && popouts.has(at) && (
              <PoppedOut show={() => popOut(at)} bringBack={() => popIn(at)} />
            )}
            {sideMain && sideShown && panel === "Threads" && sideChat}
            {!linkedHere?.main && !sideMain && chatThread && sideShown && panel === "Threads" && !popouts.has(chatThread.id) && (
              <WorkspaceContext.Provider value={workspaceOf(chatThread, projects) ?? null}>
                <Chat
                  ref={chat}
                  oppositePane={panelTimeline}
                  key={chatThread.id}
                  subagentPanel={automatic.agentHost}
                  {...{ info, thread: chatThread, threads: state.threads, status, limits }}
                  suggestion={nextPrompt.of(chatThread)}
                  dismissSuggestion={() => nextPrompt.dismiss(chatThread.id)}
                  stash={state.stash ?? []}
                  setStash={(stash) => change({ stash })}
                  patch={s ? patch : writeOpener}
                  projects={projectActions}
                  moveTo={(project) => {
                    if (project === undefined) setAdding({ start: "sources", draft: s?.thread.id });
                    else moveDraft(project, chatThread);
                  }}
                  titling={titles.writing[chatThread.id]}
                  setFavoriteModels={(favoriteModels) => settings.write("device", { favoriteModels })}
                  setChatDiffs={(chatDiffs) => settings.write("device", { chatDiffs })}
                  open={(path, line) => s?.open(path, line)}
                  requests={requests[chatThread.id] ?? []}
                  respond={(id, answer) => respond(chatThread.id, id, answer)}
                  delegates={{
                    threads: delegatesOf(state.threads, chatThread.id),
                    ...{ requests, respond, open: openRelated },
                    cancel: (id) => void call("cancel", id).catch(report),
                  }}
                  sendToModels={(picks) => sendToSeveral(chatThread, picks)}
                  send={(how) => sendDraft(chatThread, how)}
                  moveOn={s && (() => moveOn(chatThread))}
                  checkedOut={info.worktrees ? (s ? startingBranch(s.repo) : "") : undefined}
                  preparing={worktreeStarts.preparing(chatThread.id)}
                  sendQueued={(item) => sendQueued(chatThread, item)}
                  resume={(prompt) => resume(chatThread, prompt)}
                  openDiff={(turn, step) => s?.reviewTurn(turn, step)}
                  openProviders={() => settings.openPage("Providers")}
                  editorText={s?.file?.text}
                  branch={s?.repo.branch ?? ""}
                  branchTools={branchTools}
                  links={s && <LinkBadges thread={s.thread} {...{ showPulls, showIssue }} />}
                  menu={s && threadMenu}
                  menuOpen={menuOpen}
                  details={s && !state.detailsHidden ? threadDetails() : undefined}
                  saveDetails={(layout) => settings.write("device", { threadDetails: layout })}

                  projectActions={runnable}
                  onReviewTurn={(turn, step, file) => s?.reviewTurn(turn, step, file)}
                  runCommand={
                    s && terminal.profiles.length
                      ? (command, language) =>
                          terminal.add(undefined, fenceShell(terminal.profiles, language), undefined, {
                            id: "chat-code-block",
                            name: "Chat code block",
                            command,
                          })
                      : undefined
                  }
                  unsaved={(path) =>
                    !!s &&
                    Object.keys(s.files).some(
                      (open) => s.pathKey(open) === s.pathKey(path) && s.dirty(open),
                    )
                  }
                  onFilesRestored={s?.checkpointChanged}
                  cancel={() => call("cancel", chatThread.id).catch(report)}
                  fork={(through) => fork(chatThread, through)}
                  openParent={() => select(chatThread.parent!)}
                  openSender={(id) =>
                    state.threads.some((x) => x.id === id && !x.archivedAt)
                      ? () => select(id)
                      : undefined
                  }
                  askAside={s && ((question) => askAside(chatThread, question))}
                  tools={
                    listed &&
                    chatThread.messages.length > 0 && (
                      <SideChatsButton
                        chats={sides.list(at)}
                        shown={side?.id}
                        status={status}
                        open={(id, alternate) => (id ? openRelated(id, alternate) : askAside(chatThread, undefined, alternate))}
                      />
                    )
                  }
                  banner={
                    s &&
                    missingFolder.root &&
                    !removedWorktree && (
                      <MissingFolderNotice
                        folder={missingFolder}
                        thread={chatThread}
                        {...{ projects, scratch, show, changeFolder }}
                        move={(project) => void moveToProject(chatThread, project).catch(report)}
                      />
                    )
                  }
                  notice={
                    removedWorktree ? (
                      <RestoreWorktree
                        worktree={removedWorktree}
                        restored={() => {
                          checkWorktree();
                          void refresh(removedWorktree.root);
                        }}
                      />
                    ) : (
                      actionRuns.waiting(chatThread.id) && (
                        <div className="row wt-removed" role="status">
                          This worktree is being set up. Messages wait in the queue until it is ready.
                        </div>
                      )
                    )
                  }
                />
              </WorkspaceContext.Provider>
            )}
            {sideShown && panel === "Threads" && previews}
            {mounted.map(({ names, owner }) => (
              <WorkspaceContext.Provider key={owner.thread.id} value={owner.ws}>
                {names.map((name) => {
                  const visible = sideShown && owner === s && panel === name;
                  return (
                    <div className="panel-view" key={name} hidden={!visible}>
                      <Panels
                        reviewRequest={visible ? reviewRequest : undefined}
                        panel={name}
                        thread={owner.thread}
                        searchRequest={searchRequests[owner.thread.id] ?? firstSearch}
                        review={owner.review}
                        setReview={owner.setReview}
                        linkPull={(link) =>
                          patch(
                            ({ pullRequests = [] }) => ({
                              pullRequests: [...pullRequests.filter((x) => !samePull(x, link)), link],
                            }),
                            owner.thread.id,
                          )
                        }
                        openPull={(link) => showPulls(link, owner.thread.id)}
                        changed={owner.checkpointChanged}
                        dirty={owner.dirty}
                        buffers={owner.files}
                        applySearchEdits={owner.applySearchEdits}
                        open={owner.open}
                        repo={owner.repo}
                        refresh={owner.refresh}
                        stateAt={owner.stateAt}
                        revision={owner.revision}
                        activate={owner.activate}
                        explorer={owner.explorer}
                        toggleHiddenFiles={toggleHiddenFiles}
                        toggleIgnoredFiles={toggleIgnoredFiles}
                        hiddenPaths={settings.preferencesOf(owner.ws.project).hiddenPaths}
                        setHidden={setHidden}
                        setFileGroups={(fileGroups) => settings.write("device", { fileGroups })}
                        devices={{
                          state: deviceState,
                          enable: (agentDevices) =>
                            void settings.write("device", { devices: true, agentDevices }),
                          float: () => floatDevice(true),
                          attach: attachPicture,
                        }}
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
                  reviewRequest={reviewRequest}
                  panel={panel}
                  info={info}
                  state={state}
                  change={change}
                  activate={() => notify("Select a thread first")}
                  error={report}
                />
              </div>
            )}
            <div className="th-main-timeline" ref={setMainTimeline} />
          </aside>
          {!sideShown && !page && previews}
          {!sideMain && sideChat}
          {linkedHere && !linkedHere.main && (
            <aside className="pane side-chat" aria-label="Linked thread panel">{linkedView}</aside>
          )}
          <aside className="pane side-chat th-panel-timeline" aria-label="Subagent timeline" ref={setPanelTimeline} />
          <TerminalPanel
            terminal={terminal}
            look={settings.look}
            open={(...place) => {
              if (page) view("Threads");
              s?.open(...place);
            }}
            addToChat={s && !isClosed(s.thread) ? addOutput : undefined}
          />
          <ActivityRail
            panel={right ? panel : null}
            tools={tools}
            thread={!!s}
            files={canBrowse}
            notice={<LowOn show={(row) => settings.openPage("Diagnostics", undefined, row)} />}
            toggle={(name) => {
              if (panel !== name || !right) return view(name);
              if (panel === "Devices" && device && preferences.browserAutoShowFloatingPreview)
                setFloats(old => ({ ...old, [floatKey]: true }));
              rightPane(false);
            }}
          />
        </main>
        <footer className="row status-bar">
          {s ? (
            <Breadcrumbs
              ws={s.ws}
              path={statusPath || undefined}
              explore={canBrowse ? () => view("Explorer") : undefined}
              // The explorer follows the open file, which a diff need not be of.
              reveal={
                s.review || !canBrowse
                  ? undefined
                  : () => {
                      view("Explorer");
                      s.reveal();
                    }
              }
            />
          ) : (
            <span className="fill" />
          )}
          {s?.review
            ? reviewPosition && (
                <button
                  onClick={goToReviewLine}
                  data-tip="Go to Line/Column"
                  aria-keyshortcuts={ariaKey("goToLine")}
                >
                  {positionLabel(reviewPosition.line, reviewPosition.column, reviewPosition.selected)}
                </button>
              )
            : s?.file &&
              !s.rendered && (
                <button onClick={() => runEditorAction("editor.action.gotoLine")}>{position}</button>
              )}
          {metadata?.eol && (
            <>
              <span>{metadata.eol}</span>
              <span>UTF-8</span>
            </>
          )}
          {metadata && (
            <span className="indentation">
              <FileSearch />
              {metadata.indentation}
            </span>
          )}
          {hasWorktrees && (
            <button
              data-tip="Manage Worktrees"
              aria-keyshortcuts={ariaKey("worktrees")}
              onClick={() => showWorktrees(true)}
            >
              <GitFork /> Worktrees
            </button>
          )}
        </footer>
        {s && <Announcer key={s.thread.id} busy={activity ?? ""} messages={s.thread.messages} />}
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
        {actionRuns.request && (
          <AllowActions
            key={JSON.stringify(actionRuns.request.actions)}
            project={actionRuns.request.project}
            actions={actionRuns.request.actions}
            close={actionRuns.request.answer}
            running
          />
        )}
        {s && worktreesOpen && (
          <Worktrees
            key={s.thread.id}
            thread={s.thread.id}
            open={(root, draft, created) => openWorktree(s.thread, root, draft, created)}
            preferences={{ ...preferences, branchPrefix: branchPrefixOf(preferences) }}
            startCreating={worktreesOpen === "new"}
            removal={{ project: s.ws.project, flush: save, removed: worktreeRemoved }}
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
        {importing && (
          <ImportDialog
            threads={state.threads}
            preferencesOf={settings.preferencesOf}
            attach={(added) => {
              enlist(added.project);
              load(added);
            }}
            done={(threads, notice) => {
              setImporting(false);
              set((old) => ({
                ...old,
                threads: [...threads, ...old.threads],
                // A sidebar that shows other projects would hide what was just imported.
                projectScope: threads.every((x) => old.projectScope?.includes(x.project))
                  ? old.projectScope
                  : undefined,
              }));
              start(threads[0]);
              notify(notice);
            }}
            close={() => setImporting(false)}
          />
        )}
        {moving && (
          <MoveDialog
            thread={moving.thread}
            to={moving.to}
            folder={rootOf(moving.thread) ?? ""}
            {...{ projects, scratch }}
            move={(project) => void moveToProject(moving.thread, project).catch(report)}
            close={() => setMoving(undefined)}
          />
        )}
        {adding && (
          <AddProject
            info={info}
            startIn={settings.preferencesOf().addProjectFolder}
            ghqCloneLayout={settings.preferencesOf().ghqCloneLayout}
            start={adding.start}
            close={() => setAdding(undefined)}
            added={attach}
            setup={() => {
              flushSync(() => setAdding(undefined));
              settings.openPage("Source control & issues");
            }}
            notify={notify}
          />
        )}
        {info.desktop && <QuitShortcut mode={preferences.confirmQuit} report={report} />}
        {info.remote && !info.remote.device && <OutsideSignIn />}
        {shared && <ShareThread thread={shared} close={() => shareThread(undefined)} />}
        {usageOpen && (
          <UsageDialog
            threads={state.threads}
            running={Object.values(status).filter(Boolean).length}
            close={() => showUsage(false)}
            projects={everyProject}
            limits={limits.limits}
            readLimits={limits.read}
            save={(patch) => settings.write("device", patch)}
            {...{ select, report }}
          />
        )}
        {settings.open && (
          <SettingsDialog
            deviceState={deviceState}
            controller={settings}
            {...{ info, state }}
            projects={projectActions}
            restore={(id) => patch(unarchive, id)}
            remove={removeThread}
            openSetup={() => showSetup(true)}
            openImport={() => setImporting(true)}
            importNative={(thread) =>
              set((old) =>
                old.threads.some(
                  (item) =>
                    item.account === thread.account &&
                    item.sessionId === thread.sessionId &&
                    item.project === thread.project,
                )
                  ? old
                  : { ...old, threads: [thread, ...old.threads] },
              )
            }
            taskVersion={taskVersion}
            snapShotProblem={snapShotProblem}
            openThread={select}
          />
        )}
        <RecentThreadSwitcher
          {...{ recent, projects, status, select }}
          threads={state.threads}
          current={page ? undefined : at}
        />
        {info.updates && <UpdateNotice />}
        <ThemeCss controller={settings} />
        <Notices {...{ notices, shown }} asking={(id) => !!requests[id]?.length} open={openThread}>
          {info.desktop && info.connectAvailable && preferences.hostRequestNotificationsEnabled && (
            <JoinRequests report={report} review={(target) => {
              reviewJoin(target);
              view("W Connect");
            }} />
          )}
        </Notices>
        <Tooltip />
      </div>
    </WorkspaceContext.Provider>
  );
  return (
    <PreferencesContext value={preferences}>
      <OpenInContext value={openIn}><OpenLinkedThread value={openLinked}>{workbench}</OpenLinkedThread></OpenInContext>
    </PreferencesContext>
  );
}
const container = document.getElementById("root")!;
// Bun's dev server cannot run this with `?.`.
if (import.meta.hot)
  import.meta.hot.on("bun:beforeUpdate", () => {
    container.dataset.updated = "true";
  });
// A hot update runs this file again with the workbench already in place, or after it crashed.
if (!container.dataset.started) {
  container.dataset.started = "true";
  installKeymap();
  installAreas();
  noteProblems();
  const root = createRoot(container, {
    onUncaughtError(error) {
      reportError(error);
      // The new code can be fine and only not fit the page it came into. A fresh load tells.
      if (container.dataset.updated) location.reload();
    },
  });
  const poppedOut = new URLSearchParams(location.search).get("thread");
  const pages = new URLSearchParams(location.search).get("browser");
  if(new URLSearchParams(location.search).has("remoteOnly"))root.render(<RemotePicker/>);
  else if (poppedOut) root.render(<Popout id={poppedOut} />);
  else if (pages) root.render(<PageWindow thread={pages} />);
  else
    call("init")
      .then(async (info) => {
        showAccounts(info);
        // English shows when the chosen language cannot be loaded.
        const stored = { device: {}, project: {}, ...info.preferences, policy: info.policy };
        await loadLanguage(resolvePreferences(stored, "device").language).catch(console.error);
        root.render(
          <PolicyContext value={info.policy}>
            <Workbench info={info} />
          </PolicyContext>,
        );
      })
      .catch((e) => root.render(<p>Unable to load workspace. {e.message}</p>));
}
