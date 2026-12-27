import { Stage } from "./Stage";
import {
  createElement,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type MouseEvent,
  type ReactNode,
  type DragEvent,
  type RefObject,
} from "react";
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Bell,
  Check,
  ChevronRight,
  Clock,
  Copy as CopyIcon,
  CornerLeftUp,
  Ellipsis,
  FolderInput,
  FolderMinus,
  FolderPlus,
  GitFork,
  GitPullRequest,
  History,
  Link as LinkIcon,
  ListTree,
  Mail,
  MailOpen,
  Pencil,
  PictureInPicture2,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SquarePen,
  Timer,
  TimerOff,
  Trash2,
  Ungroup,
  X,
} from "@w-code/icons";
import type { IssueLink } from "@w-code/issues/types";
import { defaults } from "@w-code/preferences";
import { commandOf, shownKey } from "@w-code/preferences/keys";
import { focusedThread, listKeys } from "./listKeys";
import { snoozeForever, snoozeOptions } from "@w-code/preferences/snooze";
import type { Info, Project, State, Thread, ThreadGroup } from "@w-code/contracts";
import type { PullLink } from "@w-code/pulls/model";
import { ConfirmDialog } from "../ui/dialogs";
import { clock } from "../app/time";
import type { ProjectActions } from "../app/workspace";
import { mentionType, threadMention } from "../chat/mentions";
import { firstMessage } from "../chat/titles";
import type { Titles } from "../chat/useTitles";
import { isListed, isUnsent, titleOf } from "../app/state";
import { ActivityGraph } from "./ActivityGraph";
import { DraftRow } from "./DraftRow";
import { useDrafts } from "./drafts";
import { Menu, type MenuItem, type MenuState } from "./Menu";
import {
  finishRun,
  folded,
  inScope,
  inverse,
  linkedPull,
  placement,
  projectRows,
  reorder,
  sections,
  type Edit,
  type Preferences,
  type Row,
  type Section,
  type SidebarPreferences,
} from "./model";
import { NewThreadButton, ProjectScopeMenu } from "./ProjectMenus";
import { useMessageHits, type MessageHit } from "../palette/messages";
import { groupId, isPinnedGroup, placeGroup, type ProjectGroup } from "../projects/order";
import { ProjectIcon } from "../projects/ProjectIcon";
import type { Copy } from "../threads/copies";
import { AddToGroup, EditGroup, GroupIcon } from "../threads/GroupDialogs";
import { SnoozeDialog } from "../threads/SnoozeDialog";
import { blocks, groupLabel, joinable, type Block } from "./groups";
import type { RowFacts } from "./RowItems";
import { statuses, ThreadRow, type RowVariant } from "./ThreadRow";
import { useSweep } from "./useSweep";
import "./sidebar.css";

type Props = {
  commands: () => void;
  customTheme?: boolean;
  closeDrawer?: () => void;
  info: Info;
  state: State;
  projects: ProjectActions;
  preferences?: SidebarPreferences;
  setFolders?: (enabled: boolean) => void;
  status: Record<string, string>;
  update: Dispatch<SetStateAction<State>>;
  select: (id: string) => void;
  openRelated?: (id: string, alternate: boolean) => void;
  /** Opens a thread at a message the search found. */
  openMatch: (id: string, hit: MessageHit) => void;
  /** Gets the threads that can be worked on, in the order the list shows them. */
  order?: RefObject<string[]>;
  fork: (thread: Thread) => void;
  /** Whether neither the thread nor one of its side chats runs. */
  canMove: (thread: Thread) => boolean;
  /** Opens the dialog that moves a thread to another project. */
  askMove: (thread: Thread, project?: string) => void;
  /** Attaches dropped files to the message of a thread and shows it. */
  attach: (thread: string, data: DataTransfer) => void;
  /** Whether the thread works alone in a folder that can become a project. */
  canBecomeProject: (thread: Thread) => boolean;
  turnIntoProject: (thread: Thread) => Promise<void>;
  copyLink: (thread: Thread) => void;
  copies: (thread: Thread) => Copy[];
  copy: (copy: Copy) => void;
  canPopOut: (thread: Thread) => boolean;
  returnPopout?: (id: string) => (() => void) | undefined;
  /** Shows a thread in a window of its own, or raises that window. */
  popOut: (id: string) => void;
  /** Opens the settings of the snooze menu. */
  editSnoozes: () => void;
  titles: Titles;
  /** Shows a pull request linked to `thread`. */
  openPullRequest: (link: PullLink, thread: string) => void;
  openIssue: (link: IssueLink, thread: string) => void;
  /** What a row shows besides what its thread holds. */
  rowFacts: (thread: Thread) => RowFacts;
  /** Deletes a thread and its turn history. */
  remove: (id: string) => Promise<void>;
  report: (error: unknown) => void;
  /** Stays below the list. */
  children?: ReactNode;
};
type Shelf = "Pinned" | "Active" | "Settled" | "Archived";
const singleProjectLayout: typeof defaults.sidebarRowLayout = {
  top: ["title", "time"],
  middle: [],
  bottom: ["terminals", "subagents", "pullRequest", "issues"],
  hidden: ["projectIcon", "projectName", "environment", "agent", "branch"],
};
const verbs = { Pinned: "Pinned", Active: "Moved to active", Settled: "Settled", Archived: "Archived" };
const initialLimit = 10;
const rootOf = (project: Project) => project.root;

export function Sidebar({
  commands,
  customTheme,
  closeDrawer,
  info,
  state,
  projects,
  preferences = {},
  setFolders,
  status,
  update,
  select,
  openRelated,
  openMatch,
  order,
  fork,
  canMove,
  askMove,
  attach,
  canBecomeProject,
  turnIntoProject,
  copyLink,
  copies,
  copy,
  canPopOut,
  returnPopout,
  popOut,
  editSnoozes,
  titles,
  openPullRequest,
  openIssue,
  rowFacts,
  remove,
  report,
  children,
}: Props) {
  const { current, threadbar: local = {} } = state;
  const { scope } = projects;
  const kept = useMemo(() => inScope(state.threads, scope).filter(isListed), [state.threads, scope]);
  const threads = useMemo(() => kept.filter((t) => !t.archivedAt && !isUnsent(t))
    .map(t => t.group && !preferences.threadGroupsEnabled ? {...t,group:undefined} : t),
    [kept, preferences.threadGroupsEnabled]);
  // The title bar already names the only project. Preserve saved row layouts verbatim.
  const simpleRows =
    preferences.sidebarRowLayout === defaults.sidebarRowLayout &&
    projects.list.length === 1 &&
    threads.every((t) => t.project === projects.list[0].id);
  const unsent = useDrafts(state.threads, current);
  const listed = projects.groups.flatMap((group) => {
    const [first, ...rest] = group.filter((project) => !scope?.length || scope.includes(project.id));
    return first ? [[first, ...rest] satisfies ProjectGroup] : [];
  });
  const names = Object.fromEntries(projects.list.map((project) => [project.id, project.name]));
  const previousStatus = useRef(status);
  useLayoutEffect(() => {
    const previous = previousStatus.current;
    previousStatus.current = status;
    const finished = Object.keys(status).filter((id) => !status[id] && previous[id] !== status[id]);
    if (!finished.length) return;
    update((s) => ({
      ...s,
      threads: s.threads.map((t) => (finished.includes(t.id) ? finishRun(t) : t)),
    }));
  }, [status, update]);
  const {
    projectOrder = "updated_at",
    snoozePresets = defaults.snoozePresets,
    timeFormat,
  } = preferences;
  const snoozes = () => snoozeOptions(new Date(), snoozePresets, (time) => clock(time, timeFormat));
  const prefs = {
    ...local,
    sort: local.sort ?? ("updated_at" as const),
    folders: preferences.boringSidebarEnabled ?? local.folders,
    workingSection: preferences.workingSection,
  };
  const [query, filter] = useState("");
  const [searchOpen, setSearchOpen] = useState<Record<string, boolean>>({});
  const [limit, setLimit] = useState(initialLimit);
  const [menu, show] = useState<MenuState | null>(null);
  const [pending, confirm] = useState<{
    action: "Archive" | "Unpin" | "Settle and unpin";
    edits: Map<string, Edit>;
    label: string;
    targets: string[];
  }>();
  const [deleting, askDelete] = useState<{ ids: string[]; title: string }>();
  const [renaming, rename] = useState<string>();
  const [selection, mark] = useState<string[]>([]);
  const anchor = useRef<string>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [notice, announce] = useState<{ label: string; previous: Map<string, Edit> }>();
  const [, tick] = useState(0);
  const now = Date.now();
  const [joining, joinGroup] = useState<{ ids: string[]; moving: boolean }>();
  const [editing, editGroup] = useState<ThreadGroup>();
  const [snoozing, askSnooze] = useState<string[]>();
  const [dragging, drag] = useState<string[]>([]);
  // Whether a group's heading is dragged, with all its threads.
  const [carried, carry] = useState(false);
  // The project folder that is dragged, by its groupId.
  const [folder, dragFolder] = useState<string>();
  const [marker, highlight] = useState<{ id: string; side: string }>();
  const { swept, start: sweep } = useSweep((ids, action) => move(ids, action));
  const searching = !!query.trim();
  const drafts = inScope(unsent, scope).filter((t) =>
    [names[t.project] ?? "", titleOf(t), t.draft].some((text) =>
      folded(text).includes(folded(query.trim())),
    ),
  );
  const empty = !threads.length && !unsent.length;
  const messages = useMessageHits(threads, query);
  const buckets = projectRows(threads, names, status, prefs, query, now, messages.hits);
  const byId = new Map(threads.map((t) => [t.id, t]));
  const targets = (id: string) => (selection.includes(id) ? selection : [id]);
  const expanded = searching ? searchOpen : (prefs.expanded ?? {});
  // Sections are keyed by their name, project folders by groupId and thread groups by
  // groupKey. What is set aside starts closed.
  const isOpen = (key: string) => expanded[key] ?? (searching || !/^(Snoozed|Settled)(:|$)/.test(key));
  const grouped = (section: Section) => section === "Active" && !!prefs.folders;
  const collapsible = (section: Section) => section !== "Pinned" && section !== "Active";
  const groupKey = (section: Section, group: ThreadGroup) =>
    collapsible(section) ? section + ":" + group.id : group.id;
  const rows = (section: Section) => buckets.get(section)!;
  const members = (folder: ProjectGroup) =>
    rows("Active").filter(
      ({ thread }) => !thread.group && folder.some((project) => project.id === thread.project),
    );
  const paged = (section: Section) =>
    rows(section).filter(
      ({ thread }, i) =>
        thread.id === current ||
        !collapsible(section) ||
        (isOpen(section) && (section !== "Settled" || i < limit)),
    );
  // Project folders hold the threads without a group.
  const layout = (section: Section) =>
    blocks(section, paged(section)).filter((block) => block.group || !grouped(section));
  const opened = (section: Section, { group, rows }: Block) =>
    !group || isOpen(groupKey(section, group))
      ? rows
      : rows.filter(({ thread }) => thread.id === current);
  const shown = (section: Section) => [
    ...layout(section).flatMap((block) => opened(section, block)),
    ...(grouped(section) ? listed : []).flatMap((folder) =>
      members(folder).filter(({ thread }) => thread.id === current || isOpen(groupId(folder))),
    ),
  ];
  const visible = [...drafts, ...sections.flatMap(shown).map((r) => r.thread)].map((t) => t.id);
  useLayoutEffect(() => {
    if (!order) return;
    order.current = sections
      .filter((section) => section !== "Snoozed" && section !== "Settled")
      .flatMap(shown)
      .map((r) => r.thread.id);
  });
  const buttons = () => Array.from(list.current?.querySelectorAll<HTMLButtonElement>(".tb-open") ?? []);
  const configure = (patch: Preferences) =>
    update((s) => ({ ...s, threadbar: { ...s.threadbar, ...patch } }));
  function sortBy(sort: Preferences["sort"]) {
    configure({ sort });
    const manual = threads.filter((t) => !t.pinned && t.order !== undefined);
    if (manual.length)
      edit(
        manual.map((t) => t.id),
        { order: undefined },
        "Sorted",
      );
  }
  function startThread(project?: string, group?: ThreadGroup) {
    search("");
    projects.newThread(project, group);
    if (empty)
      requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(".right .composer [contenteditable]")?.focus(),
      );
  }
  function toggle(key: string) {
    const value = { ...expanded, [key]: !isOpen(key) };
    if (searching) setSearchOpen(value);
    else configure({ expanded: value });
    mark([]);
  }
  function search(value: string) {
    filter(value);
    mark([]);
    setSearchOpen({});
    setLimit(initialLimit);
    if (list.current) list.current.scrollTop = 0;
  }
  function commit(edits: Map<string, Edit>, label?: string) {
    update((s) => ({
      ...s,
      threads: s.threads.map((t) => (edits.has(t.id) ? { ...t, ...edits.get(t.id) } : t)),
    }));
    announce(label ? { label, previous: inverse(state.threads, edits) } : undefined);
    mark([]);
  }
  function apply(edits: Map<string, Edit>, label: string) {
    // Capture exact targets before opening a dialog, including bulk and drag operations.
    const archive: string[] = [];
    const unpin: string[] = [];
    for (const [id, patch] of edits) {
      if (preferences.confirmArchive && patch.archivedAt) archive.push(id);
      if (preferences.confirmUnpin && patch.pinned === false && byId.get(id)?.pinned) unpin.push(id);
    }
    if (archive.length) confirm({ action: "Archive", edits, label, targets: archive });
    else if (unpin.length) {
      const settling = edits.get(unpin[0])?.settled;
      confirm({
        action: settling ? "Settle and unpin" : "Unpin",
        edits,
        label,
        targets: settling ? [...edits.keys()] : unpin,
      });
    } else commit(edits, label);
  }
  function edit(ids: string[], patch: Edit, label: string) {
    apply(new Map(ids.map((id) => [id, patch])), label);
  }
  function move(ids: string[], section: Shelf | "Wake") {
    if (section === "Wake") return edit(ids, { snoozedUntil: undefined }, "Woken");
    if ((section === "Settled" || section === "Archived") && ids.some((id) => status[id])) return;
    edit(ids, placement(section, Date.now()), verbs[section]);
  }
  async function removeAll(ids: string[]) {
    announce(undefined);
    mark([]);
    for (const id of ids) await remove(id);
  }
  function open(e: MouseEvent, { thread: t, hit }: Row) {
    const multi = e.ctrlKey || e.metaKey;
    if (openRelated && !hit && !e.shiftKey && t.agent === "delegate" && t.parent) {
      mark([]);
      openRelated(t.id, e.button === 1 || (navigator.platform.startsWith("Mac") ? e.metaKey : e.ctrlKey));
      return;
    }
    if (e.button === 1) return;
    if (multi || e.shiftKey) {
      const start = visible.indexOf(anchor.current ?? "");
      const end = visible.indexOf(t.id);
      if (e.shiftKey && start >= 0) {
        const range = visible
          .slice(Math.min(start, end), Math.max(start, end) + 1)
          .filter((id) => byId.has(id));
        mark([...new Set([...(multi ? selection : []), ...range])]);
      } else {
        mark(selection.includes(t.id) ? selection.filter((id) => id !== t.id) : [...selection, t.id]);
        anchor.current = t.id;
      }
    } else {
      mark([]);
      anchor.current = t.id;
      if (hit) openMatch(t.id, hit);
      else select(t.id);
    }
  }
  function pointOf(e: MouseEvent): Omit<MenuState, "items"> {
    const node = e.currentTarget as HTMLElement;
    const rect = node.getBoundingClientRect();
    return {
      anchor: node.querySelector<HTMLElement>(".tb-open") ?? node,
      x: e.clientX || rect.left + 12,
      y: e.clientY || rect.bottom,
    };
  }
  const snooze = (ids: string[], until: number) => edit(ids, { snoozedUntil: until }, "Snoozed");
  function snoozeMenu(point: Omit<MenuState, "items">, ids: string[]) {
    show({
      ...point,
      items: [
        ...[...snoozes(), ["Indefinitely", snoozeForever] as const].map(([label, until]) => ({
          label,
          run: () => snooze(ids, until),
        })),
        { label: "Custom…", divider: true, run: () => askSnooze(ids) },
      ],
    });
  }
  /** Empties the message box. A thread that was never sent is off the list then. */
  function discard({ id }: Thread) {
    const nothing = { draft: "", attachments: undefined };
    const links = byId.has(id) ? {} : { issues: undefined, pullRequests: undefined };
    edit([id], { ...nothing, ...links }, "Draft discarded");
  }
  function draftOptions(e: MouseEvent, t: Thread) {
    e.preventDefault();
    e.stopPropagation();
    show({
      ...pointOf(e),
      items: [
        ...copies(t).map((it) => ({
          label: "Copy " + it.label,
          icon: <CopyIcon />,
          run: () => copy(it),
        })),
        { label: "Project Settings", icon: <Settings />, run: () => projects.settings(t.project) },
        {
          label: "Discard Draft",
          icon: <Trash2 />,
          destructive: true,
          divider: true,
          run: () => discard(t),
        },
      ],
    });
  }
  function options(e: MouseEvent, t?: Thread, snooze = false, folder?: ProjectGroup) {
    e.preventDefault();
    e.stopPropagation();
    const point = pointOf(e);
    if (t) {
      const ids = targets(t.id);
      const single = ids.length === 1;
      const busy = ids.some((id) => status[id]);
      const presets = () => snoozeMenu(point, ids);
      if (snooze) {
        if (!busy) presets();
        return;
      }
      const place: MenuItem[] = [];
      const change: MenuItem[] = [];
      const go: MenuItem[] = [];
      const leave: MenuItem[] = [];
      place.push({
        label: t.pinned ? "Unpin" : "Pin",
        icon: t.pinned ? <PinOff /> : <Pin />,
        shortcut: single && t.id === current ? shownKey("pinThread") : undefined,
        run: () => move(ids, t.pinned ? "Active" : "Pinned"),
      });
      if (!busy) {
        if (!t.settled && (t.snoozedUntil ?? 0) > now)
          place.push({ label: "Wake Thread", icon: <Bell />, run: () => move(ids, "Wake") });
        else if (!t.settled) place.push({ label: "Snooze", icon: <Clock />, sub: true, run: presets });
        place.push({
          label: t.settled ? "Un-settle" : "Settle",
          icon: t.settled ? <History /> : <Check />,
          run: () => move(ids, t.settled ? "Active" : "Settled"),
        });
        if (!ids.includes(current ?? "") && ids.every((id) => byId.get(id)?.settled))
          leave.push({
            label: "Archive Thread",
            icon: <Archive />,
            run: () => move(ids, "Archived"),
          });
      }
      const read = t.unread ? "Mark as Read" : "Mark as Unread";
      place.push({
        label: read,
        icon: t.unread ? <MailOpen /> : <Mail />,
        run: () => edit(ids, { unread: !t.unread }, read),
      });
      if (single) {
        change.push({ label: "Rename Thread", icon: <Pencil />, run: () => rename(t.id) });
        if (firstMessage(t))
          change.push({
            label: titles.writing[t.id] ? "Regenerating Title…" : "Regenerate Title",
            icon: <RefreshCw />,
            disabled: titles.writing[t.id],
            run: () => titles.regenerate(t),
          });
        change.push({
          label: "Fork Thread with Context",
          icon: <GitFork />,
          run: () => {
            search("");
            fork(t);
          },
        });
        change.push({
          label: "Move to Project…",
          icon: <FolderInput />,
          disabled: !canMove(t),
          run: () => askMove(t),
        });
        if (canBecomeProject(t))
          change.push({
            label: "Turn into Project",
            icon: <FolderPlus />,
            run: () => void turnIntoProject(t).catch(report),
          });
        if (t.parent && byId.has(t.parent))
          go.push({
            label: "Go to Parent Thread",
            icon: <CornerLeftUp />,
            run: () => select(t.parent!),
          });
        const bringBack = returnPopout?.(t.id);
        if (bringBack)
          go.push({ label: "Return to Main Window", icon: <PictureInPicture2 />, run: bringBack });
        else if (canPopOut(t))
          go.push({
            label: "Pop Out into Window",
            icon: <PictureInPicture2 />,
            run: () => popOut(t.id),
          });
        const pr = linkedPull(t);
        if (pr)
          go.push({
            label: "Open Pull Request #" + pr.number,
            icon: <GitPullRequest />,
            run: () => openPullRequest(pr, t.id),
          });
      }
      if (preferences.autoSettleMerged || preferences.autoSettleInactive || t.neverAutoSettle)
        change.push({
          label: t.neverAutoSettle ? "Allow Auto-settle" : "Never Auto-settle",
          icon: t.neverAutoSettle ? <Timer /> : <TimerOff />,
          run: () =>
            edit(
              ids,
              { neverAutoSettle: !t.neverAutoSettle || undefined },
              t.neverAutoSettle ? "Auto-settle allowed" : "Kept from auto-settle",
            ),
        });
      const inGroup = ids.some((id) => byId.get(id)?.group);
      if (preferences.threadGroupsEnabled) change.push({
        label: inGroup ? "Move to Group…" : "Add to Group…",
        icon: <ListTree />,
        run: () => joinGroup({ ids, moving: inGroup }),
      });
      if (inGroup)
        change.push({
          label: "Remove from Group",
          icon: <Ungroup />,
          run: () => edit(ids, { group: undefined }, "Removed from group"),
        });
      if (single) {
        go.push({ label: "Copy Link", icon: <LinkIcon />, run: () => copyLink(t) });
        go.push({
          label: "Copy Other",
          icon: <CopyIcon />,
          sub: true,
          run: () =>
            show({
              ...point,
              items: copies(t).map((it) => ({ label: it.label, run: () => copy(it) })),
            }),
        });
      }
      leave.push({
        label: single ? "Delete Thread" : "Delete " + ids.length + " Threads",
        icon: <Trash2 />,
        destructive: true,
        disabled: busy,
        run: () =>
          preferences.confirmDelete
            ? askDelete({ ids, title: t.title })
            : void removeAll(ids).catch(report),
      });
      const items = [place, change, go, leave].flatMap((group, i) =>
        group.map((item, j) => ({ ...item, divider: i > 0 && j === 0 })),
      );
      return show({ ...point, items });
    }
    const [project, ...rest] = folder ?? [];
    /** Runs on the folder's project, or asks which one when it has several. */
    const each = (verb: string, icon: ReactNode, run: (id: string) => void): MenuItem => ({
      label: verb + " " + project!.name + (rest.length ? "…" : ""),
      icon,
      sub: rest.length > 0,
      run: () =>
        rest.length
          ? show({
              ...point,
              items: folder!.map((project) => ({
                label: rootOf(project),
                icon: <ProjectIcon project={project} />,
                run: () => run(project.id),
              })),
            })
          : run(project!.id),
    });
    const items: MenuItem[] = [
      project
        ? each("New Thread in", <SquarePen />, startThread)
        : { label: "New Thread", icon: <SquarePen />, run: () => startThread() },
      { label: "Add Project…", icon: <FolderPlus />, run: projects.add },
    ];
    if (folder && projectOrder === "manual") {
      const at = listed.findIndex((group) => groupId(group) === groupId(folder));
      const step = (label: string, icon: ReactNode, to: number): MenuItem => {
        const other = listed.at(to);
        const possible = to >= 0 && !!other && isPinnedGroup(other) === isPinnedGroup(folder);
        return {
          label,
          icon,
          disabled: !possible,
          run: () => arrange(groupId(folder), groupId(other!), to > at),
        };
      };
      items.push(step("Move Up", <ArrowUp />, at - 1), step("Move Down", <ArrowDown />, at + 1));
    }
    if (project) items.push(each("Remove", <FolderMinus />, projects.remove));
    items.push(
      {
        label: "Project Folders",
        divider: true,
        checked: !!prefs.folders,
        run: () => setFolders ? setFolders(!prefs.folders) : configure({ folders: !prefs.folders }),
      },
      {
        label: "Sort by Last Activity",
        divider: true,
        checked: prefs.sort === "updated_at",
        run: () => sortBy("updated_at"),
      },
      {
        label: "Sort by Creation Date",
        checked: prefs.sort === "created_at",
        run: () => sortBy("created_at"),
      },
    );
    show({ ...point, items });
  }
  function groupOptions(e: MouseEvent, section: Section, group: ThreadGroup) {
    e.preventDefault();
    e.stopPropagation();
    const point = pointOf(e);
    const held = rows(section).flatMap(({ thread }) => (thread.group?.id === group.id ? thread : []));
    const ids = held.map((t) => t.id);
    const everyone = state.threads.filter((t) => t.group?.id === group.id);
    const homes = projects.list.filter((project) => held.some((t) => t.project === project.id));
    const items: MenuItem[] = [];
    if (homes.length)
      items.push({
        label: "New Thread in Group",
        icon: <SquarePen />,
        sub: homes.length > 1,
        run: () =>
          homes.length === 1
            ? startThread(homes[0].id, group)
            : show({
                ...point,
                items: homes.map((project) => ({
                  label: "New Thread in " + project.name,
                  icon: <ProjectIcon project={project} />,
                  run: () => startThread(project.id, group),
                })),
              }),
      });
    items.push({ label: "Edit Group…", icon: <Pencil />, run: () => editGroup(group) });
    const place: MenuItem[] = [];
    if (section === "Active")
      place.push({ label: "Pin Group", icon: <Pin />, run: () => move(ids, "Pinned") });
    if (section === "Pinned")
      place.push({
        label: "Unpin Group",
        icon: <PinOff />,
        // Any member left pinned, listed or not, would keep the group here.
        run: () =>
          edit(
            everyone.filter((t) => t.pinned).map((t) => t.id),
            { pinned: false, order: undefined },
            "Unpinned",
          ),
      });
    if (section === "Snoozed")
      place.push({ label: "Wake Group", icon: <Bell />, run: () => move(ids, "Wake") });
    else if (section === "Settled")
      place.push({ label: "Reopen Group", icon: <History />, run: () => move(ids, "Active") });
    else if (!ids.some((id) => status[id])) {
      place.push({
        label: "Snooze Group",
        icon: <Clock />,
        sub: true,
        run: () => snoozeMenu(point, ids),
      });
      place.push({ label: "Settle Group", icon: <Check />, run: () => move(ids, "Settled") });
    }
    show({
      ...point,
      items: [
        ...items,
        ...place.map((item, i) => ({ ...item, divider: !i })),
        {
          label: "Ungroup Threads",
          icon: <Ungroup />,
          divider: true,
          run: () =>
            edit(
              everyone.map((t) => t.id),
              { group: undefined },
              "Ungrouped",
            ),
        },
      ],
    });
  }

  // Only live runs need a per-second clock. Wake sleeping threads even under a search filter.
  const nextWake = threads.reduce(
    (time, t) => (t.snoozedUntil && t.snoozedUntil > now ? Math.min(time, t.snoozedUntil) : time),
    Infinity,
  );
  const refreshMs = Object.values(status).some(Boolean) ? 1000 : 60000;
  useEffect(() => {
    const timer = setTimeout(() => tick((n) => n + 1), Math.min(nextWake - Date.now(), refreshMs));
    return () => clearTimeout(timer);
  });
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => announce(undefined), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [current]);
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        menu ||
        pending ||
        deleting ||
        renaming ||
        document.querySelector(".overlay, dialog[open], [aria-modal=true], :popover-open")
      )
        return;
      if (e.key === "Escape") {
        mark([]);
        endDrag();
        return;
      }
      const command = commandOf(e);
      const t = current === null ? undefined : byId.get(current);
      const jump = /^thread([1-9])$/.exec(command ?? "");
      if (t && command === "pinThread") {
        if (!e.repeat) move([t.id], t.pinned ? "Active" : "Pinned");
      } else if (command === "previousThread" || command === "nextThread") {
        const delta = command === "nextThread" ? 1 : -1;
        const index = visible.indexOf(current ?? "");
        const id =
          visible[
            index < 0
              ? delta === 1
                ? 0
                : visible.length - 1
              : (index + delta + visible.length) % visible.length
          ];
        if (id) select(id);
      } else if (jump) {
        const id = visible[Number(jump[1]) - 1];
        if (id) select(id);
      } else if (t && command === "settleThread") move([t.id], t.settled ? "Active" : "Settled");
      else if (command === "toggleRead") {
        const target = byId.get(focusedThread() ?? current ?? "");
        if (!target) return;
        edit([target.id], { unread: !target.unread }, target.unread ? "Mark as Read" : "Mark as Unread");
      } else if (notice && command === "undoThread") commit(notice.previous);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  });

  function endDrag() {
    drag([]);
    carry(false);
    highlight(undefined);
    dragFolder(undefined);
  }
  const withFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  /** Files over the row of a thread that takes them, or over anything else in the sidebar. */
  function overFiles(e: DragEvent, id?: string) {
    const t = id === undefined ? undefined : (byId.get(id) ?? drafts.find((draft) => draft.id === id));
    const takes = !!t && !t.settled && !t.movedTo;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = takes ? "copy" : "none";
    if (marker?.id !== (takes ? id : undefined))
      highlight(takes ? { id: t.id, side: "files" } : undefined);
  }
  function dropFiles(e: DragEvent, id?: string) {
    e.preventDefault();
    if (id !== undefined && marker?.id === id) attach(id, e.dataTransfer);
    endDrag();
  }
  function over(e: DragEvent, section: Section, id?: string) {
    if (withFiles(e)) return overFiles(e, id);
    if (
      !dragging.length ||
      !(section === "Active" || section === "Pinned" || section === "Settled") ||
      dragging.includes(id ?? "")
    )
      return;
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    highlight({
      id: id ?? section,
      side: id && e.clientY > rect.top + rect.height / 2 ? "after" : "before",
    });
  }
  /** `id` is the row under the pointer, or the heading of `heading`. */
  function drop(e: DragEvent, section: Section, id?: string, heading?: ThreadGroup) {
    if (withFiles(e)) return dropFiles(e, id);
    if (!dragging.length || marker?.id !== (id ?? section)) return;
    e.preventDefault();
    if (section === "Settled") move(dragging, section);
    else if (section === "Active" || section === "Pinned") {
      const all = blocks(
        section,
        projectRows(threads, names, status, prefs, "", now).get(section)!,
      ).flatMap((block) => block.rows);
      const remaining = all.filter((r) => !dragging.includes(r.thread.id));
      const isMember = (r: Row) => r.thread.group?.id === heading?.id;
      const index = heading
        ? carried
          ? remaining.findIndex(isMember)
          : remaining.findLastIndex(isMember) + 1
        : id
          ? remaining.findIndex((r) => r.thread.id === id) + Number(marker.side === "after")
          : 0;
      const edits: Map<string, Edit> = reorder(all, dragging, section, remaining[index]?.thread.id);
      // A thread belongs to the group it is dropped into. A dragged group stays one.
      const group = heading ?? (id === undefined ? undefined : byId.get(id)?.group);
      if (preferences.threadGroupsEnabled && !carried) for (const moved of dragging) edits.set(moved, { ...edits.get(moved), group });
      apply(edits, "Moved");
    }
    endDrag();
  }
  const projectOf = (t: Thread) =>
    projects.list.find((item) => item.id === t.project) ?? { id: t.project, name: "" };
  function variantOf({ thread, section, nested }: Row): RowVariant {
    if (nested) return "folder";
    if (thread.group) return "outline";
    if (grouped(section)) return preferences.twoLineFolderRows ? "folder-lines" : "folder";
    return section === "Snoozed" || section === "Settled" ? "slim" : "card";
  }
  const renderDraft = (t: Thread) => (
    <DraftRow
      key={t.id}
      thread={t}
      project={projectOf(t)}
      current={current === t.id}
      open={() => {
        mark([]);
        select(t.id);
      }}
      discard={() => discard(t)}
      options={(e) => draftOptions(e, t)}
      over={(e) => {
        if (withFiles(e)) overFiles(e, t.id);
      }}
      drop={(e) => {
        if (withFiles(e)) dropFiles(e, t.id);
      }}
      marker={marker?.id === t.id ? marker.side : undefined}
    />
  );
  function renderRow(row: Row) {
    const { thread: t, section } = row;
    return (
      <ThreadRow
        key={t.id}
        {...{ row, now }}
        project={projectOf(t)}
        current={current === t.id}
        parent={t.parent ? byId.get(t.parent)?.title : undefined}
        busy={!!status[t.id]}
        titling={titles.writing[t.id]}
        selected={selection.includes(t.id) || swept.includes(t.id)}
        sweep={sweep}
        variant={variantOf(row)}
        compact={simpleRows}
        layout={
          simpleRows ? singleProjectLayout : (preferences.sidebarRowLayout ?? defaults.sidebarRowLayout)
        }
        facts={rowFacts(t)}
        links={{
          openPull: (link) => openPullRequest(link, t.id),
          openIssue: (link) => openIssue(link, t.id),
        }}
        timeFormat={timeFormat}
        renaming={renaming === t.id}
        rename={(title) => {
          rename(undefined);
          if (title && title !== t.title) edit([t.id], { title }, "Renamed");
        }}
        open={(e) => open(e, row)}
        options={(e, snooze) => options(e, t, snooze)}
        action={(section) => move(targets(t.id), section)}
        confirmArchive={preferences.confirmArchive}
        archive={t.settled && t.id !== current && !selection.includes(t.id)
          ? () => commit(new Map([[t.id, placement("Archived", Date.now())]]), verbs.Archived)
          : undefined}
        discard={() => discard(t)}
        drag={(e) => {
          const ids = targets(t.id);
          if (ids.some((id) => status[id])) {
            e.preventDefault();
            return;
          }
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", t.title);
          const dragged = threads.filter(({ id }) => ids.includes(id));
          e.dataTransfer.setData(mentionType, dragged.map(threadMention).join(" "));
          drag(visible.filter((id) => ids.includes(id)));
        }}
        over={(e) => over(e, section, t.id)}
        drop={(e) => drop(e, section, t.id)}
        marker={marker?.id === t.id ? marker.side : undefined}
      />
    );
  }
  /** Puts the folder `id` before or after the folder `target`. Pinned ones stay above the others. */
  function arrange(id: string, target: string, after: boolean) {
    const at = (id: string) => projects.groups.findIndex((group) => groupId(group) === id);
    configure({ projects: placeGroup(projects.groups, at(id), at(target) + Number(after)) });
  }
  function renderFolder(held: ProjectGroup) {
    const all = members(held);
    if (searching && !all.length) return null;
    const [project] = held;
    const key = groupId(held);
    const label = isOpen(key) ? "" : groupLabel(all.filter(({ thread }) => thread.id !== current));
    const other = listed.find((group) => groupId(group) === folder);
    const accepts = !!other && other !== held && isPinnedGroup(other) === isPinnedGroup(held);
    const guest = dragging.length === 1 ? byId.get(dragging[0]) : undefined;
    const moves = !!guest && canMove(guest) && !held.some(({ id }) => id === guest.project);
    return (
      <div
        key={key}
        className="tb-section tb-group tb-folder"
        data-drop={marker?.id === key ? marker.side : undefined}
        onDragOver={(e) => {
          if (moves) {
            e.preventDefault();
            return highlight({ id: key, side: "into" });
          }
          if (!accepts) return;
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          highlight({ id: key, side: e.clientY > box.top + box.height / 2 ? "after" : "before" });
        }}
        onDrop={(e) => {
          if (moves) {
            e.preventDefault();
            endDrag();
            return askMove(guest, project.id);
          }
          if (!accepts) return;
          e.preventDefault();
          arrange(folder!, key, marker?.side === "after");
          endDrag();
        }}
      >
        <div className="row" onContextMenu={(e) => options(e, undefined, false, held)}>
          <button
            className="tb-toggle"
            aria-expanded={isOpen(key)}
            onClick={() => toggle(key)}
            data-tip={
              held.length > 1 ? "Folders of one repository:\n" + held.map(rootOf).join("\n") : undefined
            }
            draggable={projectOrder === "manual"}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", project.name);
              dragFolder(key);
            }}
          >
            <ProjectIcon project={project} />
            <span className="clip">{project.name}</span>
            {isPinnedGroup(held) && <Pin aria-label="Pinned" />}
            {label && <span className="tb-dot" data-status={label} role="img" aria-label={label} />}
            {!isOpen(key) && <span className="tb-total">{all.length}</span>}
            <ChevronRight />
          </button>
          <div className="tb-actions">
            <button
              data-tip
              aria-label="Project options"
              onClick={(e) => options(e, undefined, false, held)}
            >
              <Ellipsis />
            </button>
            <button
              data-tip
              aria-label={"New Thread in " + project.name}
              onClick={() => startThread(project.id)}
            >
              <Plus />
            </button>
          </div>
        </div>
        <div className="tb-members">
          {all.filter(({ thread }) => thread.id === current || isOpen(key)).map(renderRow)}
        </div>
      </div>
    );
  }
  function renderGroup(section: Section, group: ThreadGroup, held: Row[]) {
    const key = groupKey(section, group);
    const count = rows(section).filter(({ thread }) => thread.group?.id === group.id).length;
    const label = isOpen(key) ? "" : groupLabel(held);
    return (
      <div key={key} className="tb-section tb-group" data-color={preferences.sidebarThreadGroupTint && group.icon && "color" in group.icon ? group.icon.color : undefined}>
        <div className="row" onContextMenu={(e) => groupOptions(e, section, group)}>
          <button
            className="tb-toggle"
            aria-expanded={isOpen(key)}
            onClick={() => toggle(key)}
            draggable={!collapsible(section)}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", group.name);
              drag(held.map(({ thread }) => thread.id));
              carry(true);
            }}
            data-over={marker?.id === key}
            onDragOver={(e) => {
              if (!carried || !dragging.includes(held[0].thread.id)) over(e, section, key);
            }}
            onDrop={(e) => drop(e, section, key, group)}
          >
            <ChevronRight />
            <GroupIcon group={group} />
            <span className="clip">{group.name}</span>
            {label ? (
              <span className="tb-time" data-status={label}>
                {createElement(statuses[label], {
                  className: /Working|Setting up/.test(label) ? "tb-spin" : undefined,
                })}
                {label}
              </span>
            ) : (
              <span className="tb-total">{held.length + (count > held.length ? "+" : "")}</span>
            )}
          </button>
          <div className="tb-actions">
            <button
              data-tip
              aria-label={"Options for " + group.name}
              onClick={(e) => groupOptions(e, section, group)}
            >
              <Ellipsis />
            </button>
          </div>
        </div>
        <div className="tb-members">{opened(section, { group, rows: held }).map(renderRow)}</div>
      </div>
    );
  }
  function renderSection(section: Section) {
    const count = rows(section).length;
    const zone = dragging.length > 0 && (section === "Pinned" || section === "Active");
    const folders = grouped(section) && listed.length > 0;
    if (!count && !zone && !folders) return null;
    const more = Math.min(25, count - paged(section).length);
    return (
      <div key={section} className={folders ? undefined : "tb-section"}>
        {simpleRows &&
          !searching &&
          !folders &&
          !zone &&
          count > 0 &&
          (section === "Pinned" || section === "Active") && (
            <h3 className="tb-subheading">{section === "Pinned" ? "Pinned" : "Recent"}</h3>
          )}
        {zone && (
          <div
            className="tb-zone"
            data-over={marker?.id === section}
            onDragOver={(e) => over(e, section)}
            onDrop={(e) => drop(e, section)}
          >
            {section}
          </div>
        )}
        {collapsible(section) && (
          <div className="row">
            <button
              className="tb-toggle"
              aria-expanded={isOpen(section)}
              onClick={() => toggle(section)}
              data-over={marker?.id === section}
              onDragOver={(e) => over(e, section)}
              onDrop={(e) => drop(e, section)}
            >
              <span className="clip">{section}</span>
              <span className="tb-total">{count}</span>
              <ChevronRight />
            </button>
          </div>
        )}
        <div>
          {layout(section).map((block) =>
            block.group ? renderGroup(section, block.group, block.rows) : block.rows.map(renderRow),
          )}
        </div>
        {folders && listed.map(renderFolder)}
        <div>
          {isOpen(section) &&
            section === "Settled" &&
            (!count ? (
              <p className="muted">No settled threads</p>
            ) : (
              more > 0 && (
                <button className="tb-more" onClick={() => setLimit(limit + 25)}>
                  <ChevronRight />
                  Show {more} more
                </button>
              )
            ))}
        </div>
      </div>
    );
  }
  const pane = (
    <aside
      className="sidebar pane threadbar"
      aria-label="Threads"
      onContextMenu={(e) => {
        if (!(e.target instanceof HTMLInputElement)) options(e);
      }}
      onDragEnd={endDrag}
      onDragOver={(e) => {
        if (withFiles(e)) overFiles(e);
      }}
      onDragLeave={(e) => {
        if (withFiles(e) && !e.currentTarget.contains(e.relatedTarget as Node | null))
          highlight(undefined);
      }}
    >
      <div className="tb-header row">
        <Stage custom={!!customTheme} />
        <div className="tb-search row fill">
          <button
            data-tip
            aria-label="Find Thread"
            onClick={() => {
              input.current?.focus();
              input.current?.select();
            }}
          >
            <Search />
          </button>
          <input
            ref={input}
            type="search"
            placeholder="Search threads"
            aria-label="Filter projects and threads"
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                search("");
                if (query && e.currentTarget.closest("[data-overlay]")) {
                  e.preventDefault();
                  e.stopPropagation();
                } else e.currentTarget.blur();
              }
              if (e.key === "ArrowDown" || e.key === "Enter") {
                e.preventDefault();
                const first = buttons()[0];
                if (e.key === "Enter") first?.click();
                else first?.focus();
              }
            }}
          />
        </div>
        {projects.list.length > 0 && (
          <ProjectScopeMenu
            projects={projects}
            setScope={(ids) => {
              mark([]);
              projects.setScope(ids);
              if (list.current) list.current.scrollTop = 0;
            }}
          />
        )}
        <NewThreadButton
          projects={projects}
          commands={commands}
          environment={info.remote?.host ?? "Local"}
          current={state.threads.find((t) => t.id === current)?.project}
          shortcut={shownKey("newThread")}
          start={startThread}
        />
        {closeDrawer && (
          <button aria-label="Close threads" data-tip onClick={closeDrawer}>
            <X />
          </button>
        )}
      </div>
      <div
        ref={list}
        className="tb-list scroll fill"
        onKeyDown={(e) => listKeys(e, renaming, (id) => byId.has(id) && rename(id))}
      >
        {searching && !messages.searching && !drafts.length && !sections.some((s) => rows(s).length) && (
          <p className="muted tb-hint">No matching threads</p>
        )}
        {empty && !searching && (
          <>
            <p className="muted tb-hint">{listed.length ? "No threads yet." : "No projects yet."}</p>
            {listed.length > 0 && (
              <button className="tb-new" onClick={() => startThread()}>
                <SquarePen />
                <span>New Thread</span>
              </button>
            )}
            <button className="tb-new" onClick={projects.add}>
              <Plus />
              <span>Add Project</span>
            </button>
          </>
        )}
        {drafts.length > 0 && (
          <>
            <div>{drafts.map(renderDraft)}</div>
            <div className="tb-divider" />
          </>
        )}
        {sections.slice(0, 2).map(renderSection)}
        <div className="tb-space" />
        {notice && (
          <div className="tb-notice row" role="status">
            {notice.label}
            <button onClick={() => commit(notice.previous)}>Undo</button>
          </div>
        )}
        {sections.slice(2).map(renderSection)}
      </div>
      {preferences.showActivity !== false && <ActivityGraph threads={kept} now={now} />}
      {children}
      {menu && <Menu menu={menu} close={() => show(null)} />}
    </aside>
  );
  const bar = (
    <>
      {pane}
      {joining && (
        <AddToGroup
          groups={joinable(state.threads, joining.ids)}
          moving={joining.moving}
          join={(group) => edit(joining.ids, { group, order: undefined }, "Added to " + group.name)}
          close={() => joinGroup(undefined)}
        />
      )}
      {snoozing && (
        <SnoozeDialog
          snooze={(until) => snooze(snoozing, until)}
          editOptions={editSnoozes}
          close={() => askSnooze(undefined)}
        />
      )}
      {editing && (
        <EditGroup
          group={editing}
          save={(group) =>
            edit(
              state.threads.filter((t) => t.group?.id === group.id).map((t) => t.id),
              { group },
              "Group changed",
            )
          }
          close={() => editGroup(undefined)}
        />
      )}
    </>
  );
  if (deleting) {
    const count = deleting.ids.length;
    return (
      <>
        {bar}
        <ConfirmDialog
          close={() => askDelete(undefined)}
          dialog={{
            title: count === 1 ? "Delete thread?" : "Delete selected threads?",
            description:
              (count === 1
                ? `“${deleting.title}” and its turn history`
                : count + " threads and their turn history") +
              " will be removed. This cannot be undone.",
            confirmLabel: "Delete",
            destructive: true,
            onConfirm: () => removeAll(deleting.ids),
          }}
        />
      </>
    );
  }
  if (!pending) return bar;
  const target = byId.get(pending.targets[0]);
  return (
    <>
      {bar}
      <ConfirmDialog
        close={() => confirm(undefined)}
        dialog={{
          title: pending.action + (pending.targets.length === 1 ? " thread?" : " selected threads?"),
          description:
            pending.targets.length === 1 && target
              ? target.title
              : pending.targets.length + " threads selected",
          confirmLabel: pending.action,
          onConfirm: () => commit(pending.edits, pending.label),
        }}
      />
    </>
  );
}
