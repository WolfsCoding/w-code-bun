import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useCallback,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { flushSync } from "react-dom";
import {
  ArchiveRestore,
  ArrowUp,
  CircleAlert,
  Ellipsis,
  Eraser,
  FileCode,
  Folder,
  GitFork,
  KeyRound,
  MessageSquare,
  ListPlus,
  Minimize2,
  Monitor,
  Paperclip,
  Redo2,
  Square,
  X,
} from "lucide-react";
import type { Info, Thread, Attachment, Stashed, WireEvent } from "../../../packages/protocol";
import type { AgentRequest } from "../../../packages/agents";
import { accountLabel, accountTrouble, useAccounts } from "../agents/accounts";
import { call } from "../app/api";
import { useWorkspace, type ProjectActions } from "../app/workspace";
import { DraftHeading } from "../threadbar/ProjectMenus";
import { ActionButtons } from "../projects/ActionButtons";
import { ProjectIcon } from "../projects/ProjectIcon";
import { Palette, type Action, type WorkbenchDialog } from "../ui/dialogs";
import { MovedThread } from "../connect/moveThread";
import { GuestBar } from "../connect/Guests";
import { isClosed } from "../app/state";
import {
  keptSession,
  pickerRows,
  restorablePaths,
  resumable,
  rewindCopy,
  rewindTarget,
  rewound,
} from "./rewind";
import { Timeline } from "./Timeline";
import { BackgroundCommands } from "./BackgroundCommands";
import { Banner } from "./Banner";
import { EffortGlyph, Logo, Permissions, Queue, Request } from "./Controls";
import { GoalNotice } from "./GoalNotice";
import { LimitNotice } from "./LimitNotice";
import { Subagents, type DelegateActions } from "./Subagents";
import { SubagentView, useOpenSubagent } from "./SubagentView";
import { Tasks } from "./Tasks";
import { Watching } from "./Watching";
import { ModelPicker } from "./ModelPicker";
import { effortGlyph, effortLabel, effortsOf, modelName, threadEffort, threadModel } from "./models";
import { SnapShotChip } from "./SnapShotChip";
import { TraitIcons } from "./ModelTraits";
import { loadModels, useLiveModels } from "./useModels";
import { permissionModes } from "./permissions";
import { enterIntent, followUpAction, otherShortcut, sendLabel, steerBlock } from "./queue";
import { useSuggestions } from "./composer";
import { commandBlock, isClear, isCommand, type Suggestion } from "./commands";
import { useAgentCommands } from "./useAgentCommands";
import { isCompact, useStaleContext } from "./compaction";
import { contextOf } from "./context";
import { waitingForCommand } from "./work";
import { addAttachments, detectSecret } from "./attachments";
import { recall, sentPrompts, type Recalled } from "./history";
import { StashMenu, stashLimit } from "./Stash";
import { attachFiles, checkAttachments, inlineText, pastedName, pathNote, useCopying } from "./files";
import { PromptEditor, type PromptHandle } from "./PromptEditor";
import { tokenBefore } from "./mentions";
import { useMentions } from "./useMentions";
import { SecretDialog, type SecretDraft } from "./SecretDialog";
import { ariaKey, commandOf } from "../../../packages/preferences/keys";
import { allowsProvider } from "../../../packages/policy";
import { notAllowed } from "../policy/Managed";
import { usePreferences } from "../settings/context";
import type { RequestAnswer, SendMode } from "./useChatRuns";
import { ThreadPlace } from "../worktrees/ThreadPlace";
import type { ModelPick } from "../threads/severalModels";
import { sideQuestion } from "../threads/sideChats";
import "./chat.css";

type ChatProps = {
  info: Pick<Info, "providers" | "desktop" | "scratch" | "remote" | "policy">;
  thread: Thread;
  /** Every thread a message can mention. */
  threads: Thread[];
  /** A predicted next message. */
  suggestion?: string;
  dismissSuggestion: () => void;
  stash: Stashed[];
  setStash: (entries: Stashed[]) => void;
  status: Record<string, string>;
  /** Whether a model is writing the thread's title. */
  titling?: boolean;
  patch: (change: Partial<Thread> | ((thread: Thread) => Partial<Thread>), id?: string) => void;
  /** Saves the models starred in the model picker. */
  setFavoriteModels: (keys: string[]) => void;
  send: (how?: SendMode) => void;
  /** Sends the message to each model in a thread of its own. Returns those that could not start. */
  sendToModels?: (picks: ModelPick[]) => Promise<ModelPick[]>;
  /** Starts a queued follow-up now: the first one, or the one with this id. */
  sendQueued: (item?: string) => void;
  /** Goes on with a turn that a usage limit cut short, or with what `prompt` says. */
  resume: (prompt?: string) => void;
  /** Shows what a finished turn changed in a file. */
  openDiff?: (turnId: string, step: string) => void;
  cancel: () => void;
  fork: (through?: number) => void;
  /** Absent while the thread is not on the list. It joins the list with its first change. */
  menu?: (event?: React.MouseEvent<HTMLButtonElement>) => void;
  menuOpen?: boolean;
  /** More buttons for the header. */
  tools?: ReactNode;
  /** Replaces the header. A side chat has its own. */
  head?: ReactNode;
  /** Opens a side chat, and asks the question there if there is one. */
  askAside?: (question?: string) => void;
  /** Absent where there is no terminal to run them in. */
  projectActions?: ComponentProps<typeof ActionButtons>;
  openParent: () => void;
  /** Shown above the message box. */
  notice?: React.ReactNode;
  editorText?: string;
  branch: string;
  /** The branch the folder has checked out, for a blank thread too. Absent without worktrees. */
  checkedOut?: string;
  /** Whether the thread's worktree is being made. The message is sent after that. */
  preparing?: boolean;
  open: (path: string, line?: number) => void;
  projects: ProjectActions;
  /** Moves the unsent message to another project, or to one that is added first. */
  moveTo: (project?: string) => void;
  requests: AgentRequest[];
  respond: (id: string, answer: RequestAnswer) => Promise<void>;
  delegates: DelegateActions;
  /** Shows what the turn changed, or one of its tool calls. */
  onReviewTurn?: (turnId: string, step?: string) => void;
  /** Whether a workspace file has unsaved editor changes. */
  unsaved?: (path: string) => boolean;
  /** Called after a rewind wrote files, with the paths it removed. */
  onFilesRestored?: (removed: string[]) => void;
  ref?: Ref<ChatHandle>;
};
export type ChatHandle = {
  /** Opens the picker of W Code's Rewind, Fork or Start a Side Chat command. */
  forks: () => void;
};
// Labels of wc-threads forks.ts.
const forkActions = {
  edit: "Edit from Here",
  rewind: "Rewind Conversation",
  fork: "Fork from Response",
};
type Picker = "model" | "attach" | "permissions";

export function Chat(props: ChatProps) {
  const ws = useWorkspace();
  const { thread: t, info, patch, send, status, menu, cancel, requests, respond, editorText } = props;
  const preferences = usePreferences();
  const [picker, pick] = useState<Picker>();
  const [several, setSeveral] = useState<ModelPick[]>([]);
  const [starting, setStarting] = useState(false);
  const [secret, askSecret] = useState<SecretDraft>();
  /** Whether the last key was Ctrl+Shift+V, which pastes a long text into the message. */
  const asText = useRef(false);
  const [loading, load] = useState(false);
  const copying = useCopying(t.id);
  const reading = loading || !!copying;
  const [error, warn] = useState("");
  const [token, suggest] = useState("");
  const [index, focus] = useState(0);
  const [drag, dragging] = useState(false);
  const input = useRef<PromptHandle>(null);
  // Where the cursor was when `token` was read.
  const cursor = useRef(0);
  const latest = useRef(props);
  latest.current = props;
  const [dialog, show] = useState<WorkbenchDialog>();
  const working = () => {
    const { status, requests, thread } = latest.current;
    if (status[thread.id] || requests.length)
      throw Error("Finish or stop pending turns before rewinding.");
  };
  const report = (e: unknown) => warn(e instanceof Error ? e.message : String(e));
  // The second picker of wc-threads forks.ts.
  async function pickMessage(action: "edit" | "rewind" | "fork") {
    try {
      if (action !== "fork") working();
      const { thread, status } = latest.current;
      const rows = pickerRows(thread, await ws.call("turns", thread.id), action, !!status[thread.id]);
      if (!rows.length)
        throw Error(
          action === "fork"
            ? "No completed responses are available."
            : "No sent message can be rewound.",
        );
      show({
        title: forkActions[action],
        placeholder:
          action === "fork"
            ? "Fork at the end of the selected response’s turn"
            : "Rewind to before a sent message",
        items: rows.map(([label, index, hint]) => [
          label,
          () => (action === "fork" ? latest.current.fork(index) : void rewind(index, action === "edit")),
          hint,
        ]),
      });
    } catch (e) {
      report(e);
    }
  }
  useImperativeHandle(props.ref, () => ({
    forks() {
      const { thread, openParent, askAside } = latest.current;
      const actions = (["edit", "rewind", "fork"] as const).filter(
        (action) => action === "fork" || !isClosed(thread),
      );
      show({
        title: thread.title,
        items: [
          ...actions.map((action): Action => [forkActions[action], () => void pickMessage(action)]),
          ...(askAside ? [["Ask in a Side Chat", () => askAside()] as Action] : []),
          ...(thread.parent ? [["Open Parent", openParent] as Action] : []),
        ],
      });
    },
  }));
  async function rewind(index: number, edit: boolean) {
    try {
      working();
      const { thread, info } = latest.current;
      const target = rewindTarget(thread, index, await ws.call("turns", thread.id));
      if (!target) throw Error("Only messages sent from this thread can be rewound.");
      const changes = await Promise.all(target.turns.map((id) => ws.call("turnChanges", thread.id, id)));
      const files = restorablePaths(changes.flat());
      const kept: WireEvent[] = [];
      for (let after = 0; keptSession(thread) && target.kept;) {
        const page = await ws.call("turnEvents", thread.id, target.kept.id, after);
        for (const { event } of page)
          if (["session", "end", "error"].includes(event.type)) kept.push(event);
        if (page.length < 500) break;
        after = page.at(-1)!.sequence;
      }
      const resumes = resumable(thread, target.kept, kept);
      const apply = async (restoreFiles: boolean) => {
        working();
        const now = latest.current;
        if (now.thread.messages[target.index] !== target.message)
          throw Error("The conversation changed. Select the message again.");
        const open = restoreFiles && files.find((path) => now.unsaved?.(path));
        if (open) throw Error("Save or discard unsaved changes in " + open + " first.");
        const result = await ws
          .call("rewindThread", thread.id, target.turn, restoreFiles, {
            turns: target.turns,
            sessionId: keptSession(now.thread),
          })
          .catch((error) => {
            // A restore can fail after later turns were already put back.
            if (restoreFiles) now.onFilesRestored?.([]);
            throw error;
          });
        now.patch(rewound(now.thread, target, result, edit, resumes));
        if (restoreFiles) now.onFilesRestored?.(result.removed);
        warn("");
      };
      const copy = rewindCopy(thread, target, edit, files.length, ws.name, resumes);
      show({
        title: copy.title,
        description: copy.description,
        confirmLabel: copy.keep,
        onConfirm: () => apply(false),
        secondary: files.length ? [copy.restore, () => apply(true)] : undefined,
      });
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
    }
  }
  const actions = useMemo(
    () => ({
      root: ws.root,
      open: (path: string, line?: number) => latest.current.open(path, line),
      fork: (through?: number) => latest.current.fork(through),
      onReviewTurn: props.onReviewTurn
        ? (id: string, step?: string) => latest.current.onReviewTurn?.(id, step)
        : undefined,
      rewind: isClosed(t) ? undefined : (index: number, edit: boolean) => void rewind(index, edit),
    }),
    [ws.root, !!props.onReviewTurn, isClosed(t)],
  );
  const reuse = useCallback((text: string, before?: number) => {
    const { thread, patch } = latest.current;
    const content = text || thread.messages.slice(0, before).findLast((m) => m.role === "user")?.text;
    patch({ draft: [thread.draft.trimEnd(), content].filter(Boolean).join("\n\n") });
    input.current?.focus();
  }, []);
  const agentCommands = useAgentCommands(token[0] === "/" || token[0] === "$", t);
  const commands = useSuggestions(token, t.tabs, agentCommands ?? [], {
    atStart: !t.draft.slice(0, cursor.current - token.length).trim(),
    skillsWithCommands: preferences.skillsInSlashMenu,
    disabledSkills: preferences.disabledSkills,
  });
  const mentions = useMentions(token, t, props.threads, props.projects.list, info);
  const suggestions = [...commands, ...mentions.items];
  const busy = status[t.id];
  const request = requests[0];
  const pending = !!request;
  const subagent = useOpenSubagent(t);
  const wasPending = useRef(false);
  useLayoutEffect(() => {
    if (pending) {
      pick(undefined);
      suggest("");
    } else if (wasPending.current && document.activeElement === document.body) {
      input.current?.focus();
    }
    wasPending.current = pending;
  }, [pending]);
  const shownStatus = request
    ? request.questions?.length
      ? "Waiting for input"
      : "Needs approval"
    : busy;
  const draft = t.messages.length === 0 && !isClosed(t);
  const showContext =
    !t.side && t.project !== props.projects.scratch && (draft || preferences.composerContext);
  const queued = !!busy || !!t.queue?.length;
  const accounts = useAccounts();
  const trouble = allowsProvider(info.policy, t.provider)
    ? accountTrouble(accounts, t)
    : accountLabel(accounts, t) + ": " + notAllowed(info.policy!);
  const valid = !!t.draft.trim() && !trouble && !reading && !starting && !props.preparing;
  const attachments = t.attachments ?? [];
  const note = pathNote(attachments, t.provider);
  const permission = permissionModes[t.access];
  const context = contextOf(t);
  const stale = useStaleContext(t, preferences.compactIdleThreads && !queued && !pending);
  const live = useLiveModels();
  useEffect(() => {
    if (!trouble) loadModels(t);
  }, [t.provider, t.account, trouble]);
  const { id: modelId, model } = threadModel(t, live);
  const effort = threadEffort(model, t.effort);
  const effortBars =
    effort && preferences.effortDisplay === "bars" ? effortGlyph(effortsOf(model), effort) : null;
  function close() {
    pick(undefined);
    suggest("");
    input.current?.focus();
  }
  const offered = busy || t.draft || attachments.length ? undefined : props.suggestion;
  const { stash } = props;
  /** The entry the keys act on while the stash is open. Typing closes it. */
  const [stashIndex, openStash] = useState<number>();
  function toggleStash() {
    const next = stashIndex === undefined ? 0 : undefined;
    close();
    openStash(next);
  }
  function removeStashed(entry: Stashed) {
    const left = stash.filter((item) => item !== entry);
    props.setStash(left);
    openStash(left.length ? Math.min(stashIndex ?? 0, left.length - 1) : undefined);
  }
  /** Joins what is in the message box, so neither is lost. */
  function restoreStashed(entry: Stashed) {
    try {
      const files = checkAttachments(addAttachments(attachments, entry.attachments ?? []));
      const text = [t.draft.trimEnd(), entry.text].filter(Boolean).join("\n\n");
      props.setStash(stash.filter((item) => item !== entry));
      patch({ draft: text, attachments: files });
      warn("");
      openStash(undefined);
      input.current?.focus();
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
    }
  }
  function stashDraft() {
    if (reading) return warn("Wait for the files to finish attaching before stashing this prompt.");
    if (!t.draft.trim() && !attachments.length) {
      if (stash.length === 1 && stashIndex === undefined) restoreStashed(stash[0]);
      else toggleStash();
      return;
    }
    if (stash.length >= stashLimit)
      return warn(`The stash holds ${stashLimit} prompts. Restore or delete one to make room.`);
    const entry = { id: crypto.randomUUID(), text: t.draft, attachments, at: Date.now() };
    props.setStash([entry, ...stash]);
    patch({ draft: "", attachments: [] });
    warn("");
    close();
    openStash(undefined);
  }
  const recalled = useRef<Recalled>(undefined);
  function stepHistory(by: -1 | 1) {
    if (attachments.length || !input.current!.atEdge(by < 0 ? "start" : "end")) return false;
    const next = recall(sentPrompts(t.messages), by, input.current!.text, recalled.current);
    if (!next) return false;
    recalled.current = next;
    input.current!.replace(0, input.current!.text.length, next.text);
    suggest("");
    return true;
  }
  const steerBlocked = steerBlock(t, { attachments: t.attachments, text: t.draft });
  // An agent that only waits for a command reads a message at once.
  const preferred = busy === waitingForCommand ? "steer" : preferences.followUpBehavior;
  const followUp = (other: boolean) =>
    busy ? followUpAction(preferred, other, steerBlocked) : undefined;
  const steers = followUp(false) === "steer";
  const sending = sendLabel(followUp(false), steerBlocked, queued);
  function submit(other = false) {
    if (pending || !valid) return;
    close();
    warn("");
    if (isClear(t.draft) && !attachments.length) {
      patch({ draft: "" });
      return clear();
    }
    const question = props.askAside && sideQuestion(t.draft);
    if (question !== undefined) {
      patch({ draft: "" });
      props.askAside!(question);
      return;
    }
    const blocked = isCommand(t.draft) && !queued && commandBlock(t);
    if (blocked) return warn(blocked);
    if (several.length) return void startSeveral();
    if (stale && !t.keepHistory && !isCompact(t.draft)) return send("compact");
    send(followUp(other) === "steer" ? "steer" : "send");
  }
  /** The next message then starts a new session. */
  function clear() {
    if (queued) warn("Finish queued turns before starting a fresh session.");
    else if (t.messages.length) patch({ fresh: true });
  }
  // The message stays until every model took it, and then for the ones that did not.
  async function startSeveral() {
    setStarting(true);
    const failed = await props.sendToModels!(several);
    setSeveral(failed);
    if (!failed.length) patch({ draft: "", attachments: [] });
    setStarting(false);
  }
  function startQueued(item?: string) {
    if (pending) return;
    close();
    warn("");
    props.sendQueued(item);
  }
  function add(files: Attachment[]) {
    const attachments = checkAttachments(addAttachments(latest.current.thread.attachments ?? [], files));
    patch({ attachments });
    warn("");
    close();
  }
  /** Copying a large file takes a while, so the thread is named and another one may be open then. */
  async function upload(picked: File[]) {
    if (reading || !picked.length) return;
    try {
      checkAttachments([...attachments, ...picked.map(({ name }) => ({ name }))]);
      close();
      // This puts a new thread into the list, where the files find it.
      patch({ attachments });
      const { added, failed } = await attachFiles(t.id, picked, attachments, preferences.resizeImages);
      latest.current.patch(
        (thread) => ({ attachments: addAttachments(thread.attachments ?? [], added) }),
        t.id,
      );
      warn(failed.join("\n"));
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e));
    }
  }
  /** Text of the editor or a project file. A long one is copied, like a file from elsewhere. */
  const attachText = (name: string, text: string) =>
    text.length > inlineText ? upload([new File([text], name)]) : add([{ name, text }]);
  async function attachFolder(path?: string) {
    close();
    try {
      const folder = await ws.call("attachFolder", path);
      if (folder) add([{ name: folder, folder: true }]);
    } catch (e) {
      report(e);
    }
  }
  function closeSecret() {
    // The page behind a modal dialog takes no focus, so it has to be gone first.
    flushSync(() => askSecret(undefined));
    input.current?.focus();
  }
  async function saveSecret(name: string, value: string) {
    add([{ name, secret: await call("saveSecret", value) }]);
    closeSecret();
  }
  function pasteAsText(text: string) {
    input.current!.insert(text);
    closeSecret();
  }
  async function complete(item: Suggestion) {
    const end = cursor.current;
    const start = end - token.length;
    // A project skill picked from the / list goes in the way $ would add it. The agent's own
    // skill runs as a command where it can.
    const leads = !t.draft.slice(0, start).trim();
    const kind = item.agent && leads ? "/" : token[0] === "/" && item.path ? "$" : token[0];
    const typed = kind === "/" && !item.agent ? "" : kind + item.name + (item.directory ? "" : " ");
    // Picking a folder leaves "@folder/" before the cursor, which lists what is in it.
    input.current!.replace(start, end, item.mention ? item.mention + " " : typed);
    if (item.directory) return input.current!.focus();
    close();
    focus(0);
    if (item.mention || item.agent) return;
    if (kind === "/") {
      switch (item.name) {
        case "clear":
          clear();
          break;
        case "model":
        case "permissions":
          if (!queued) pick(item.name);
          else warn("Finish queued turns before changing providers or permissions.");
          break;
        case "actions":
          menu?.();
          break;
        case "fork":
          props.fork();
          break;
        case "attach":
          pick("attach");
          break;
        case "side":
          props.askAside?.();
          break;
      }
    } else if (item.path) {
      load(true);
      try {
        const text =
          item.path === t.active && editorText !== undefined
            ? editorText
            : (await ws.call("read", item.path)).text;
        load(false);
        await attachText(item.path, text);
      } catch (e) {
        load(false);
        warn(String(e));
      }
    }
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      // With a side chat open there are two composers. The keys are for the one in use.
      if (pending || !!document.activeElement?.closest(".side-chat") !== !!t.side) return;
      if (e.key === "Escape" && (picker || token || stashIndex !== undefined)) {
        e.preventDefault();
        close();
        openStash(undefined);
      }
      const command = commandOf(e);
      if (command === "stash") {
        e.preventDefault();
        if (!e.repeat && !picker) stashDraft();
      }
      if ((command === "model" || command === "permissions") && !queued && !isClosed(t)) {
        e.preventDefault();
        pick(command);
      }
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });
  return (
    <div
      className={"agent-chat" + (draft ? " draft" : "")}
      style={{ "--chat-size": preferences.chatFontSize + "px" } as CSSProperties}
    >
      {props.head ?? (
        <div className="row chat-head">
          <ProjectIcon project={{ id: ws.project, name: ws.name, icon: ws.icon }} />
          <span className="clip project">{ws.name}</span>
          <span className="slash">/</span>
          <strong className={"clip fill" + (props.titling ? " titling" : "")} aria-busy={props.titling}>
            {t.title}
          </strong>
          {pending && (
            <button data-tip aria-label="Stop agent" onClick={cancel}>
              <Square fill="currentColor" />
            </button>
          )}
          {props.projectActions && <ActionButtons {...props.projectActions} />}
          {menu && (
            <>
              <button
                data-tip
                aria-label="Thread actions"
                onClick={menu}
                aria-haspopup="menu"
                aria-expanded={!!props.menuOpen}
              >
                <Ellipsis />
              </button>
              <button data-tip aria-label="Fork thread with context" onClick={() => props.fork()}>
                <GitFork />
              </button>
            </>
          )}
          {props.tools}
        </div>
      )}
      {t.parent && !t.side && (
        <button className="parent" onClick={props.openParent}>
          <GitFork />
          Go to parent thread
        </button>
      )}
      {!draft && (
        <Timeline
          {...{ thread: t, busy: shownStatus, actions, reuse }}
          openSubagent={(step) => subagent.show([step])}
          openDiff={props.openDiff}
        >
          {subagent.path.length > 0 && (
            <SubagentView {...{ thread: t, ...subagent, actions, reuse }} openDiff={props.openDiff} />
          )}
        </Timeline>
      )}
      {info.remote && !info.remote.device && (
        <GuestBar
          thread={t}
          use={
            isClosed(t)
              ? undefined
              : (text) => patch({ draft: [t.draft, text].filter(Boolean).join("\n\n") })
          }
        />
      )}
      {props.notice}
      {t.settled ? (
        <button className="restore" onClick={() => patch({ settled: false })}>
          <ArchiveRestore />
          Restore thread
        </button>
      ) : t.movedTo ? (
        <MovedThread thread={t} resume={() => patch({ movedTo: undefined })} />
      ) : (
        <div className="chat-compose">
          {draft && (
            <div className="chat-intro">
              {t.side ? (
                <p className="th-side-note">
                  This chat knows the thread so far. The thread goes on and does not see what you ask
                  here.
                </p>
              ) : (
                <DraftHeading projects={props.projects} current={t.project} moveTo={props.moveTo} />
              )}
              {t.group && <p className="th-side-note">In group {t.group.name}</p>}
            </div>
          )}
          {!pending && (
            <StashMenu
              entries={stash}
              open={stashIndex !== undefined}
              index={stashIndex ?? 0}
              highlight={openStash}
              toggle={() => {
                toggleStash();
                input.current?.focus();
              }}
              restore={restoreStashed}
              remove={removeStashed}
            />
          )}
          {trouble && <Banner tone="error" icon={<CircleAlert />} title={trouble} />}
          {error && (
            <Banner tone="error" icon={<CircleAlert />} title={error} dismiss={() => warn("")} />
          )}
          {t.fresh && (
            <Banner
              className="chat-fresh"
              icon={<Eraser />}
              title="Your next message starts a fresh session."
              detail="The agent won’t see earlier messages in this thread."
              dismissLabel="Keep the current session"
              dismiss={() => {
                patch({ fresh: undefined });
                input.current?.focus();
              }}
            />
          )}
          {!busy && !trouble && <LimitNotice thread={t} patch={patch} resume={() => props.resume()} />}
          <GoalNotice thread={t} busy={!!busy} send={props.resume} />
          <Tasks thread={t} busy={!!busy} />
          <Subagents
            {...{ thread: t, status, delegates: props.delegates, actions }}
            openNative={(step) => subagent.show([step])}
          />
          <BackgroundCommands thread={t.id} report={report} />
          <Watching t={t} stop={() => patch({ watching: undefined })} />
          <Queue t={t} patch={patch} busy={!!busy} disabled={!!trouble} sendNow={startQueued} />
          {request && (
            <Request
              key={request.id}
              request={request}
              respond={respond}
              cancel={cancel}
              actions={actions}
            />
          )}
          <div
            className={"composer" + (drag ? " drop" : "")}
            hidden={pending}
            onDragOver={(e) => {
              e.preventDefault();
              dragging(true);
            }}
            onDragLeave={() => dragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              dragging(false);
              if ([...e.dataTransfer.items].some((item) => item.webkitGetAsEntry()?.isDirectory))
                return warn("A dropped folder does not say where it is. Use Attach folder… instead.");
              void upload([...e.dataTransfer.files]);
            }}
          >
            {token && !picker && (
              <div className="chat-suggestions scroll" role="listbox" aria-label="Suggestions">
                {(mentions.note || !suggestions.length) && (
                  <p>
                    {mentions.note ??
                      (agentCommands || !"$/".includes(token[0]) ? "No matching " : "Loading ") +
                        {
                          $: "skills",
                          "@": "files, threads, projects or models",
                          "#": "pull requests or issues",
                          "/": "commands",
                        }[token[0]]}
                  </p>
                )}
                {suggestions.map((item, i) => [
                  item.group && item.group !== suggestions[i - 1]?.group && (
                    <div className="group" key={item.group} role="presentation">
                      {item.group}
                    </div>
                  ),
                  <button
                    className="item"
                    role="option"
                    aria-selected={i === index}
                    ref={(node) => {
                      if (i === index) node?.scrollIntoView({ block: "nearest" });
                    }}
                    key={item.mention || item.path || item.name}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => complete(item)}
                  >
                    <span className="clip">
                      {item.mention ? "" : token[0] === "/" && item.path ? "$" : token[0]}
                      {item.name}
                    </span>
                    <small className="clip">{item.hint}</small>
                  </button>,
                ])}
              </div>
            )}
            {(attachments.length > 0 || reading) && (
              <div className="chat-files scroll">
                {attachments.map((file, i) => {
                  const remove = () => patch({ attachments: attachments.filter((_, idx) => idx !== i) });
                  if (file.source)
                    return (
                      <SnapShotChip
                        key={i}
                        {...{ file, remove }}
                        source={file.source}
                        disabled={reading}
                      />
                    );
                  return (
                    <button
                      data-tip={
                        file.comment === undefined
                          ? "Remove attachment · " + file.name
                          : "Remove comment · " + file.comment
                      }
                      key={i}
                      disabled={reading}
                      onClick={remove}
                    >
                      {file.image ? (
                        <img src={file.image} alt="" />
                      ) : file.folder ? (
                        <Folder />
                      ) : file.comment !== undefined ? (
                        <MessageSquare />
                      ) : file.secret ? (
                        <KeyRound />
                      ) : (
                        <FileCode />
                      )}
                      <span className="clip">{file.name}</span>
                      <X />
                    </button>
                  );
                })}
                {reading && (
                  <small role="status">
                    Attaching…
                    {copying && copying.total > 32 * 1024 * 1024
                      ? ` ${Math.floor((copying.copied / copying.total) * 100)}%`
                      : ""}
                  </small>
                )}
              </div>
            )}
            {note && <p className="chat-file-note">{note}</p>}
            {(starting || props.preparing) && (
              <p className="chat-starting" role="status">
                {starting ? `Starting ${several.length} threads…` : "Creating a worktree…"}
              </p>
            )}
            <PromptEditor
              ref={input}
              label={t.side ? "Message side chat" : "Message agent"}
              placeholder="Ask anything. @ mention, # pull request, $ skill, / command"
              suggestion={offered}
              rich={preferences.richComposer}
              value={t.draft}
              readOnly={starting || !!props.preparing}
              onPaste={(e) => {
                const { files } = e.clipboardData!;
                if (files.length) {
                  void upload([...files]);
                  return true;
                }
                const text = e.clipboardData!.getData("text/plain").replace(/\r\n?/g, "\n");
                const key = detectSecret(text);
                if (key) askSecret({ ...key, text });
                if (key) return true;
                if (asText.current || new Blob([text]).size < inlineText) return false;
                void upload([new File([text], pastedName(attachments), { type: "text/plain" })]);
                return true;
              }}
              onChange={(text, at) => {
                patch({ draft: text });
                warn("");
                openStash(undefined);
                cursor.current = at;
                focus(0);
                suggest(tokenBefore(text, at));
              }}
              onBlur={() => {
                suggest("");
                openStash(undefined);
              }}
              onSelect={(at) => {
                if (at !== cursor.current) suggest("");
              }}
              onKeyDown={(e) => {
                asText.current = (e.ctrlKey || e.metaKey) && e.shiftKey && e.code === "KeyV";
                const plain = !(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey);
                const by = plain && (e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" && 1);
                const entry = stashIndex === undefined ? undefined : stash[stashIndex];
                if (entry) {
                  if (by) {
                    openStash((stash.indexOf(entry) + by + stash.length) % stash.length);
                    return true;
                  }
                  if (e.key === "Enter" && plain) {
                    if (!e.repeat) restoreStashed(entry);
                    return true;
                  }
                  if (e.key === "Backspace" && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
                    if (!e.repeat) removeStashed(entry);
                    return true;
                  }
                }
                if (token && suggestions.length) {
                  if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                    focus(
                      (index + (e.key === "ArrowUp" ? -1 : 1) + suggestions.length) % suggestions.length,
                    );
                    return true;
                  }
                  const picked = suggestions[index] ?? suggestions[0];
                  // Nothing is left to complete, so Enter sends it.
                  const whole = picked.agent && t.draft.trim() === "/" + picked.name;
                  if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !whole)) {
                    void complete(picked);
                    return true;
                  }
                }
                if (offered && !token && !entry && plain) {
                  if (e.key === "Tab" || e.key === "ArrowRight") {
                    input.current!.replace(0, 0, offered);
                    return true;
                  }
                  if (e.key === "Escape") {
                    props.dismissSuggestion();
                    return true;
                  }
                }
                if (by && !token && !picker && stepHistory(by)) return true;
                if (e.key === "Enter" && plain && input.current!.takesEnter()) return false;
                const intent =
                  e.key === "Enter" &&
                  enterIntent(preferences.sendShortcut, t.draft, e.ctrlKey || e.metaKey, e.shiftKey);
                if (!intent) return false;
                if (!e.repeat && !picker) submit(intent === "other");
                return true;
              }}
            />
            <div className="row compose-tools">
              <button
                data-tip
                aria-label="Attach files, folders or secrets"
                disabled={reading}
                onClick={() => pick("attach")}
              >
                <Paperclip />
              </button>
              {draft && !t.side && (
                <span className="row chat-local">
                  <Monitor />
                  Local
                </span>
              )}
              <span className="fill" />
              {stale && (
                <button
                  className="chat-compact"
                  aria-pressed={!t.keepHistory}
                  aria-label={`Compact ${stale} tokens of history before sending`}
                  data-tip={
                    t.keepHistory
                      ? `Next send keeps all ${stale} tokens. Click to compact first`
                      : `Next send compacts ${stale} tokens first. Click to keep full history`
                  }
                  onClick={() => patch({ keepHistory: !t.keepHistory })}
                >
                  <Minimize2 />
                  <span>{t.keepHistory ? "Keep" : "Compact"}</span>
                  <small>{stale}</small>
                </button>
              )}
              <button
                data-tip="Select agent and model"
                aria-expanded={picker === "model"}
                className="model"
                disabled={queued || starting || props.preparing}
                onClick={() => pick("model")}
              >
                {[...new Set(several.length ? several.map((p) => p.provider) : [t.provider])].map(
                  (id) => (
                    <Logo key={id} id={id} />
                  ),
                )}
                {!several.length && t.account !== undefined && (
                  <span className="clip chat-account">{accountLabel(accounts, t)}</span>
                )}
                <span className="clip">
                  {several.length > 1 ? several.length + " models" : modelName(several[0] ?? t, live)}
                </span>
                {effort &&
                  !several.length &&
                  (effortBars ? (
                    <EffortGlyph {...effortBars} label={effortLabel(effort) + " effort"} />
                  ) : (
                    <span className="chat-effort">{effortLabel(effort)}</span>
                  ))}
                {!several.length && <TraitIcons t={t} model={model} id={modelId} />}
              </button>
              {(!busy || !!t.draft.trim()) && (
                <button
                  className="submit"
                  data-tip={sending.tip ?? true}
                  aria-label={sending.name}
                  aria-keyshortcuts={
                    busy && !steerBlocked ? otherShortcut(preferences.sendShortcut) : undefined
                  }
                  disabled={!valid}
                  onClick={(e) => submit(e.ctrlKey || e.metaKey)}
                >
                  {steers ? <Redo2 /> : queued ? <ListPlus /> : <ArrowUp />}
                </button>
              )}
              {busy && !pending && (
                <button className="submit" data-tip aria-label="Stop agent" onClick={cancel}>
                  <Square fill="currentColor" />
                </button>
              )}
            </div>
            {picker && (
              <>
                <div className="scrim" onClick={close} />
                {picker === "model" ? (
                  <ModelPicker
                    t={t}
                    patch={patch}
                    close={close}
                    favorites={preferences.favoriteModels}
                    setFavorites={props.setFavoriteModels}
                    several={several}
                    setSeveral={draft && props.sendToModels ? setSeveral : undefined}
                  />
                ) : picker === "permissions" ? (
                  <Permissions t={t} patch={patch} close={close} />
                ) : (
                  <div className="popup chat-attach">
                    <button
                      className="item"
                      data-tip="Attach active editor contents"
                      disabled={editorText === undefined}
                      onClick={() => {
                        try {
                          void attachText(t.active, editorText!);
                          close();
                        } catch (e) {
                          warn(String(e));
                          close();
                        }
                      }}
                    >
                      <FileCode />
                      Attach active editor
                    </button>
                    <label className="item">
                      <Paperclip />
                      Choose files…
                      <input
                        aria-label="Choose files"
                        type="file"
                        multiple
                        onChange={(e) => {
                          void upload(Array.from(e.target.files ?? []));
                          close();
                        }}
                      />
                    </label>
                    <button
                      className="item"
                      onClick={() => {
                        if (info.desktop) return void attachFolder();
                        close();
                        show({
                          title: "Attach folder",
                          placeholder: "Full path of a folder on this computer",
                          items: [],
                          submit: (path) => void attachFolder(path),
                        });
                      }}
                    >
                      <Folder />
                      Attach folder…
                    </button>
                    <button
                      className="item"
                      onClick={() => {
                        pick(undefined);
                        askSecret({ name: "", value: "" });
                      }}
                    >
                      <KeyRound />
                      Attach secret…
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
          <div className="row chat-context" hidden={pending}>
            {showContext && (
              <ThreadPlace
                {...{ thread: t, patch }}
                threads={props.threads}
                branch={props.branch}
                head={props.checkedOut}
                several={several.length > 0}
                busy={starting || !!props.preparing}
              />
            )}
            <span className="fill" />
            {context && (
              <span
                className="row chat-window"
                role="meter"
                aria-label="Context window"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={context.percent ?? 0}
                aria-valuetext={context.tip}
                data-tip={context.tip}
                data-level={context.level}
              >
                {context.percent !== undefined && (
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <circle cx="8" cy="8" r="6" />
                    <circle
                      cx="8"
                      cy="8"
                      r="6"
                      pathLength="100"
                      strokeDasharray={`${context.percent} 100`}
                    />
                  </svg>
                )}
                {context.label}
              </span>
            )}
            <button
              className="chat-permission"
              data-tip="Permissions"
              aria-keyshortcuts={ariaKey("permissions")}
              aria-label={"Permissions: " + permission.label}
              aria-haspopup="menu"
              aria-expanded={picker === "permissions"}
              disabled={queued}
              onClick={() => pick("permissions")}
            >
              <permission.icon aria-hidden="true" />
              {permission.label}
            </button>
          </div>
        </div>
      )}
      {secret && (
        <SecretDialog secret={secret} save={saveSecret} asText={pasteAsText} close={closeSecret} />
      )}
      {dialog && (
        <Palette
          dialog={dialog}
          close={() => {
            flushSync(() => show((current) => (current === dialog ? undefined : current)));
            // A rewind removes the message action that focus would return to.
            if (document.activeElement === document.body) input.current?.focus();
          }}
        />
      )}
    </div>
  );
}
