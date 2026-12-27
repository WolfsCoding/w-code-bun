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
import { createPortal, flushSync } from "react-dom";
import {
  ArrowUp,
  Check,
  CircleAlert,
  Ellipsis,
  Eraser,
  FileCode,
  Folder,
  GitFork,
  KeyRound,
  ListPlus,
  Minimize2,
  LoaderCircle,
  Paperclip,
  Play,
  Redo2,
  Square,
} from "@w-code/icons";
import type { Info, Message, Thread, Attachment, Stashed, WireEvent } from "@w-code/contracts";
import { placement } from "@w-code/contracts/placement";
import { isTriage } from "@w-code/contracts/triage";
import type { AgentRequest } from "@w-code/agents";
import { accountId } from "@w-code/agents/accounts";
import { accountLabel, accountTrouble, useProjectAccounts } from "../agents/accounts";
import { call } from "../app/api";
import { useWorkspace, type ProjectActions } from "../app/workspace";
import { DraftHeading } from "../threadbar/ProjectMenus";
import { OpenInButton } from "../app/openIn";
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
import { BranchNotice } from "./BranchNotice";
import { EffortGlyph, Logo, Permissions, Queue, Request } from "./Controls";
import { GoalNotice } from "./GoalNotice";
import { ConnectionNotice } from "./ConnectionNotice";
import { LimitNotice } from "./LimitNotice";
import { ProviderNotice } from "./ProviderNotice";
import { SettledLine } from "./SettledLine";
import { Subagents, type DelegateActions } from "./Subagents";
import { SubagentView, useOpenSubagent } from "./SubagentView";
import { Tasks } from "./Tasks";
import { Watching } from "./Watching";
import { ModelPicker } from "./ModelPicker";
import {
  effortGlyph,
  effortLabel,
  effortsOf,
  modelName,
  stepEffort,
  threadEffort,
  threadModel,
} from "./models";
import { DraftAttachments } from "./AttachmentChips";
import { AttachmentViewer, type Viewed } from "./AttachmentViewer";
import { dropSend, holdSend, releaseSend, useHeld } from "./heldSends";
import { TraitIcons } from "./ModelTraits";
import { SnapShotChip } from "./SnapShotChip";
import { loadModels, useLiveModels } from "./useModels";
import { permissionModes } from "./permissions";
import {
  beginEdit,
  endEdit,
  enqueue,
  enterIntent,
  followUpAction,
  otherShortcut,
  sendLabel,
  sendsAfterEdit,
  steerBlock,
} from "./queue";
import { useSuggestions } from "./composer";
import { commandBlock, isClear, isCommand, skillText, type Suggestion } from "./commands";
import { SuggestionMenu } from "./SuggestionMenu";
import { useAgentCommands } from "./useAgentCommands";
import { isCompact, useStaleContext } from "./compaction";
import { contextOf } from "./context";
import { isUserStop } from "./work";
import { addAttachments, detectSecret, hasContent } from "./attachments";
import { recall, sentPrompts, type Recalled } from "./history";
import { StashMenu, stashLimit } from "./Stash";
import {
  attachFiles,
  checkAttachments,
  droppedFiles,
  inlineText,
  joinCopying,
  messageLimit,
  pastedName,
  pathNote,
  useCopying,
} from "./files";
import { PromptEditor, type PromptHandle } from "./PromptEditor";
import { mentionType, threadMention, tokenBefore } from "./mentions";
import { pastes, startsMessage } from "./typeToCompose";
import { linkedThread } from "../threads/copies";
import { useMentions } from "./useMentions";
import { lastChange } from "./reply/changed";
import { useWholeThread } from "./turnSteps";
import { SecretDialog, type SecretDraft } from "./SecretDialog";
import { ariaKey, commandOf } from "@w-code/preferences/keys";
import { allowsProvider } from "@w-code/policy";
import { notAllowed } from "../policy/Managed";
import { usePreferences } from "../settings/context";
import type { RequestAnswer, SendMode } from "./useChatRuns";
import { ThreadPlace } from "../worktrees/ThreadPlace";
import type { ModelPick } from "../threads/severalModels";
import { sideQuestion } from "../threads/sideChats";
import { ThreadDetails, useDetailsRoom, type ThreadDetail } from "../threads/ThreadDetails";
import type { NativeDetails } from "../threads/ThreadRelationships";
import { recordedSubagents } from "./delegates";
import { ProviderLimits } from "../usage/ProviderLimits";
import type { LimitsState } from "../usage/limits";
import { modelLimit } from "../usage/model";
import { stops, useCtrlHeld, useStop } from "./stopping";
import "./chat.css";

type ChatProps = {
  inPanel?: boolean;
  /** Where a native subagent opens when the click targets the other pane. */
  oppositePane?: HTMLElement | null;
  info: Pick<Info, "providers" | "desktop" | "copyFiles" | "scratch" | "remote" | "policy">;
  thread: Thread;
  /** Every thread a message can mention. */
  threads: Thread[];
  /** A predicted next message. */
  suggestion?: string;
  dismissSuggestion: () => void;
  stash: Stashed[];
  setStash: (entries: Stashed[]) => void;
  status: Record<string, string>;
  limits: LimitsState;
  /** Whether a model is writing the thread's title. */
  titling?: boolean;
  patch: (change: Partial<Thread> | ((thread: Thread) => Partial<Thread>), id?: string) => void;
  /** Saves the models starred in the model picker. */
  setFavoriteModels: (keys: string[]) => void;
  send: (how?: SendMode) => void;
  /**
   * Plans where to go once this message is sent. Sending can move the thread in the list, so
   * the plan is made before it. Absent where there is no list to go through.
   */
  moveOn?: () => () => void;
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
  menu?: (event?: React.MouseEvent<HTMLButtonElement>, room?: boolean, native?: NativeDetails) => void;
  menuOpen?: boolean;
  /** Shown beside the conversation or as a popover on smaller screens. */
  details?: (native: NativeDetails) => ThreadDetail[][];
  detailsHidden?: boolean;
  toggleDetails?: () => void;
  toggleAgents?: () => void;
  saveDetails?: (layout: import("@w-code/preferences").DetailLayout) => void;

  /** More buttons for the header. */
  tools?: ReactNode;
  /** Replaces the header. A side chat has its own. */
  head?: ReactNode;
  /** Opens a side chat, and asks the question there if there is one. */
  askAside?: (question?: string) => void;
  /** Absent where there is no terminal to run them in. */
  projectActions?: ComponentProps<typeof ActionButtons>;
  openParent: () => void;
  /** Opens the thread an agent sent a message from. Undefined when it is gone. */
  openSender?: (id: string) => (() => void) | undefined;
  /** Shown above the message box. */
  notice?: React.ReactNode;
  /** A `Banner` on the message box. */
  banner?: React.ReactNode;
  /** Opens the providers in Settings. */
  openProviders?: () => void;
  editorText?: string;
  /** What the thread's folder has checked out. Empty without Git. */
  branch: string;
  /** The same where a worktree can be made: empty when not known yet, absent without worktrees. */
  checkedOut?: string;
  /** Absent where the branch cannot be changed. */
  branchTools?: ComponentProps<typeof ThreadPlace>["tools"];
  /** The thread's pull request and issue, for the row below the message box. */
  links?: ReactNode;
  /** Whether the thread's worktree is being made. The message is sent after that. */
  preparing?: boolean;
  open: (path: string, line?: number) => void;
  projects: ProjectActions;
  /** Moves the unsent message to another project, or to one that is added first. */
  moveTo: (project?: string) => void;
  requests: AgentRequest[];
  respond: (id: string, answer: RequestAnswer) => Promise<void>;
  delegates: DelegateActions;
  subagentPanel?: HTMLElement | null;
  /** Shows what the turn changed, from one of its tool calls or files on. */
  onReviewTurn?: (turnId: string, step?: string, file?: string) => void;
  /** Runs a command from a reply. Absent where there is no terminal to run it in. */
  runCommand?: (command: string, language: string) => void;
  /** Whether a workspace file has unsaved editor changes. */
  unsaved?: (path: string) => boolean;
  /** Called after a rewind wrote files, with the paths it removed. */
  onFilesRestored?: (removed: string[]) => void;
  ref?: Ref<ChatHandle>;
};
export type ChatHandle = {
  /** Opens the picker of W Code's Rewind, Fork or Start a Side Chat command. */
  forks: () => void;
  focus: () => void;
  attach: (files: File[]) => void;
};
// Labels of wc-threads forks.ts.
const forkActions = {
  edit: "Edit from Here",
  rewind: "Rewind Conversation",
  fork: "Fork from Response",
};
type Picker = "model" | "effort" | "attach" | "permissions" | "limits";

export function Chat(props: ChatProps) {
  const ws = useWorkspace();
  const { thread: t, info, patch, send, status, menu, cancel, requests, respond, editorText } = props;
  const preferences = usePreferences();
  const [picker, pick] = useState<Picker>();
  const [lane, setLane] = useState<HTMLElement | null>(null);
  const room = useDetailsRoom(lane);
  const [several, setSeveral] = useState<ModelPick[]>([]);
  const [starting, setStarting] = useState(false);
  const [secret, askSecret] = useState<SecretDraft>();
  /** Whether the last key was Ctrl+Shift+V, which pastes a long text into the message. */
  const asText = useRef(false);
  const [loading, load] = useState(false);
  const copying = useCopying(t.id);
  const copyingSize = copying?.files.reduce((sum, file) => sum + file.size, 0) ?? 0;
  const reading = loading || !!copying;
  const held = useHeld(t.id);
  const [error, warn] = useState("");
  const [token, suggest] = useState("");
  const [typing, type] = useState(false);
  const [index, focus] = useState(0);
  const [drag, dragging] = useState(false);
  const input = useRef<PromptHandle>(null);
  // Where the cursor was when `token` was read.
  const cursor = useRef(0);
  const latest = useRef(props);
  latest.current = props;
  const whole = useWholeThread(t);
  const latestWhole = useRef(t);
  latestWhole.current = whole ?? t;
  const [dialog, show] = useState<WorkbenchDialog>();
  const [viewed, setViewed] = useState<Viewed>();
  const working = () => {
    const { status, requests, thread } = latest.current;
    if (status[thread.id] || requests.length)
      throw Error("Finish or stop pending turns before rewinding.");
    if (thread.editing) throw Error("Save or cancel the queued message first.");
  };
  function finishEdit(save: boolean) {
    const { thread, patch, status } = latest.current;
    const sends = sendsAfterEdit(thread, !!status[thread.id]);
    warn("");
    flushSync(() => patch((thread) => endEdit(thread, save)));
    if (sends) latest.current.sendQueued();
    input.current?.focus();
  }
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
    focus: () => input.current?.focus(),
    attach: (files) => void upload(files),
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
      openTabs: t.tabs,
      open: (path: string, line?: number) => latest.current.open(path, line),
      fork: (through?: number) => latest.current.fork(through),
      openSender: (id: string) => latest.current.openSender?.(id),
      view: (items: Attachment[], index: number) => setViewed({ items, index }),
      quoteMissing: () => warn("The quoted reply is not in this thread."),
      onReviewTurn: props.onReviewTurn
        ? (id: string, step?: string) => latest.current.onReviewTurn?.(id, step)
        : undefined,
      openChange(path: string) {
        const { onReviewTurn } = latest.current;
        const turn = onReviewTurn && lastChange(latestWhole.current, path, ws.root);
        return turn ? () => onReviewTurn(turn, undefined, path) : undefined;
      },
      desktop: info.desktop,
      copyFiles: info.copyFiles,
      paired: !!info.remote?.device,
      report,
      runCommand: props.runCommand
        ? (command: string, language: string) => latest.current.runCommand?.(command, language)
        : undefined,
      rewind: isClosed(t) ? undefined : (index: number, edit: boolean) => void rewind(index, edit),
    }),
    [ws.root, t.tabs, !!props.onReviewTurn, !!props.runCommand, isClosed(t)],
  );
  const reuse = useCallback((text: string, before?: number) => {
    const { thread, patch } = latest.current;
    const sent: Partial<Message> | undefined = text
      ? { text }
      : thread.messages.slice(0, before).findLast((message) => message.role === "user");
    patch({
      draft: [thread.draft.trimEnd(), sent?.text].filter(Boolean).join("\n\n"),
      attachments: addAttachments(thread.attachments ?? [], sent?.attachments ?? []),
    });
    input.current?.focus();
  }, []);
  const agentCommands = useAgentCommands(token[0] === "/" || token[0] === "$", t);
  const commands = useSuggestions(token, t.tabs, agentCommands, {
    atStart: !t.draft.slice(0, cursor.current - token.length).trim(),
    skillsWithCommands: preferences.skillsInSlashMenu,
    sideChats: !!props.askAside,
    rich: preferences.richComposer,
  });
  const mentions = useMentions(token, t, props.threads, props.projects.list, info);
  const suggestions = [...mentions.items, ...commands.items];
  const busy = status[t.id];
  // A request takes the place of the message box, so it waits for a pause in the typing.
  const request = typing ? undefined : requests[0];
  const pending = !!request;
  useEffect(() => {
    if (!typing) return;
    const pause = setTimeout(() => type(false), 1500);
    return () => clearTimeout(pause);
  }, [typing, t.draft]);
  const subagent = useOpenSubagent(t);
  const openNative = (step: string, alternate = false, turn?: string) => {
    if (props.subagentPanel) props.toggleAgents?.();
    subagent.show([step], alternate, turn);
  };
  const history = useMemo(
    () => recordedSubagents(whole ?? t),
    [whole?.messages, t.messages, t.id, t.parent, t.createdAt, t.moved],
  );
  const native = { history, open: openNative };
  const nativeHost = subagent.panel !== !!props.inPanel ? props.oppositePane : null;
  const nativeView = whole && subagent.path.length > 0 && (
    <SubagentView
      key={subagent.turnId}
      {...{ thread: whole, ...subagent, actions, reuse }}
      openDiff={props.openDiff}
    />
  );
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
  const queued = !!busy || !!t.queue?.length;
  // Worktree setup can queue the first message before the thread has any history.
  const draft = t.messages.length === 0 && !isClosed(t) && !queued && !t.editing;
  const inlineDetails = room && !draft;
  const details = props.details;
  const showContext =
    !t.side && t.project !== props.projects.scratch && (draft || preferences.composerContext);
  const accounts = useProjectAccounts();
  const allowed = allowsProvider(info.policy, t.provider);
  const trouble = allowed
    ? accountTrouble(accounts, t)
    : accountLabel(accounts, t) + ": " + notAllowed(info.policy!);
  const attachments = t.attachments ?? [];
  // A message can be sent while its files are attached, and goes out with them.
  const waits = !!copying && !t.editing && !several.length && !isCommand(t.draft);
  const written = hasContent(t.draft, attachments) || !!copying;
  const empty = !written && !t.editing;
  const excess = t.draft.length - messageLimit;
  const valid =
    (hasContent(t.draft, attachments) || !!copying) &&
    excess <= 0 &&
    !trouble &&
    !starting &&
    !props.preparing &&
    (!reading || waits);
  const note = pathNote(attachments, t.provider);
  const permission = permissionModes[t.access];
  const permissionButton = (
    <button
      className="chat-permission"
      data-access={t.access}
      data-tip={queued ? "Can change once the agent is done" : "Permissions"}
      aria-keyshortcuts={ariaKey("permissions")}
      aria-label={"Permissions: " + permission.label}
      aria-haspopup="menu"
      aria-expanded={picker === "permissions"}
      disabled={queued}
      onClick={() => pick("permissions")}
    >
      <permission.icon aria-hidden="true" />
      <span>{permission.label}</span>
    </button>
  );
  /** The message is ready, and something else is not yet. */
  const waiting = held || starting || !!props.preparing;
  const context = contextOf(t);
  const stale = useStaleContext(t, preferences.compactIdleThreads && !queued && !pending);
  const live = useLiveModels();
  useEffect(() => {
    if (!trouble) loadModels(t);
  }, [t.provider, t.account, trouble]);
  const { id: modelId, model } = threadModel(t, live);
  const spent = props.limits.limits?.list.find((item) => accountId(item) === accountId(t));
  const limit =
    spent && "windows" in spent && !several.length
      ? modelLimit(spent.windows, [modelId, model?.name ?? ""])
      : undefined;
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
    if (t.editing) return warn("Save or cancel the queued message first.");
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
  const followUp = (other: boolean) =>
    busy ? followUpAction(preferences.followUpBehavior, other, steerBlocked) : undefined;
  const [stopPhase, stop] = useStop(!!busy, cancel);
  const last = t.messages.at(-1);
  const stopped = !busy && !t.fresh && last?.role === "error" && isUserStop(last);
  const canResume = empty && !busy && !trouble && (stopped || !!t.queue?.length);
  function goOn() {
    if (!stopped) return startQueued();
    warn("");
    // Its end starts what waits in the queue.
    if (t.queueHeld) patch({ queueHeld: false });
    props.resume();
  }
  const inverted = useCtrlHeld(!!busy && !empty && !t.editing && !steerBlocked);
  const steers = !t.editing && followUp(inverted) === "steer";
  const moves = props.moveOn && !queued && !t.editing ? (draft ? "background" : "next") : undefined;
  const compacting = stale && !t.keepHistory && !isCompact(t.draft);
  const label = sendLabel(followUp(inverted), steerBlocked, queued, moves);
  const sending: { name: string; tip?: string } = t.editing
    ? { name: "Save queued message" }
    : canResume
      ? { name: "Resume thread" }
      : held
        ? { ...label, tip: "Sending when ready" }
        : inverted
          ? { name: label.name }
          : compacting
            ? { ...label, tip: `Summarize ${stale} tokens of history, then send` }
            : label;
  function submit(other = false) {
    type(false);
    if (typing && requests.length) return;
    if (empty && !pending) {
      if (other && t.queue?.length) return sendFirstQueued();
      if (canResume) return goOn();
    }
    if (pending || !valid || held) return;
    close();
    if (t.editing) return finishEdit(true);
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
    const how = compacting ? "compact" : followUp(other) === "steer" ? "steer" : "send";
    const leave = other && moves ? props.moveOn!() : undefined;
    if (copying) holdSend(t.id, how);
    else send(how);
    leave?.();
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
  async function redirect(text: string) {
    for (const { id, questions, secret } of requests)
      if (!questions && !secret) await respond(id, { allow: false });
    const item = { id: crypto.randomUUID(), text };
    flushSync(() => patch((thread) => enqueue(thread, item, true)));
    latest.current.sendQueued(item.id);
  }
  function sendFirstQueued() {
    const [first] = t.queue ?? [];
    if (!first || t.editing || trouble) return;
    const block = busy && steerBlock(t, first);
    if (block) warn(block + ".");
    else startQueued();
  }
  function editQueued(id: string) {
    patch(beginEdit(t, id, !!busy));
    input.current?.focus();
  }
  function addMention(text: string) {
    if (starting || props.preparing || text === threadMention(t)) return;
    const { text: before, replace } = input.current!;
    const gap = !before || /\s$/.test(before) ? "" : " ";
    replace(before.length, before.length, gap + text + " ");
    input.current!.focus();
  }
  function add(files: Attachment[]) {
    const attachments = checkAttachments(addAttachments(latest.current.thread.attachments ?? [], files));
    patch({ attachments });
    warn("");
    close();
  }
  /** Changes an attachment in the unsent message and where it is open. */
  function replaceViewed(item: Attachment, next: Attachment) {
    const swap = (items: Attachment[] = []) =>
      items.map((other) => (other.file === item.file && other.image === item.image ? next : other));
    latest.current.patch((thread) => ({ attachments: swap(thread.attachments) }), t.id);
    setViewed((open) => open && { ...open, items: swap(open.items) });
  }
  /** Copying a large file takes a while, so the thread is named and another one may be open then. */
  async function upload(picked: File[]) {
    if (!picked.length) return;
    try {
      const attachments = latest.current.thread.attachments ?? [];
      const coming = [...(copying?.files ?? []), ...picked];
      checkAttachments([...attachments, ...coming.map(({ name }) => ({ name }))]);
      close();
      if (joinCopying(t.id, picked)) return;
      // This puts a new thread into the list, where the files find it.
      patch({ attachments });
      const { added, failed } = await attachFiles(t.id, picked, attachments, preferences.resizeImages);
      flushSync(() =>
        latest.current.patch(
          (thread) => ({ attachments: addAttachments(thread.attachments ?? [], added) }),
          t.id,
        ),
      );
      if (failed.length) dropSend(t.id);
      else releaseSend(t.id);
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
  function chooseFolder(dropped?: string) {
    if (info.desktop) {
      void attachFolder();
      if (dropped) warn(`A dropped folder does not say where it is. Choose “${dropped}” again.`);
      return;
    }
    close();
    show({
      title: dropped ? `Where is “${dropped}”?` : "Attach folder",
      placeholder: dropped ? `Full path of “${dropped}”` : "Full path of a folder on this computer",
      items: [],
      submit: (path) => void attachFolder(path),
    });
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
  /** Puts the text of a skill into the message, where it can be changed before it is sent. */
  async function insertSkill({ name, path }: Suggestion, start: number, end: number) {
    const before = input.current!.text;
    close();
    load(true);
    try {
      const text = path
        ? skillText((await ws.call("read", path)).text)
        : (await call("readSkill", name)).body.trim();
      if (!text) throw Error(`The skill “${name}” has no text.`);
      if (input.current?.text === before) input.current.replace(start, end, text);
    } catch (e) {
      report(e);
    }
    load(false);
  }
  async function complete(item: Suggestion) {
    const end = cursor.current;
    const start = end - token.length;
    if (token[0] === ":") return insertSkill(item, start, end);
    if (token[0] === "`") {
      const { text, replace } = input.current!;
      replace(start, text[end] === "\n" ? end + 1 : end, "```" + item.name + "\n");
      return close();
    }
    // A project skill picked from the / list goes in the way $ would add it. The agent's own
    // skill runs as a command where it can.
    const leads = !t.draft.slice(0, start).trim();
    const kind = item.agent && leads ? "/" : (item.sign ?? token[0]);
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
          menu?.(undefined, false, native);
          break;
        case "fork":
          props.fork();
          break;
        case "attach":
          pick("attach");
          break;
        case "secret":
          askSecret({ name: "", value: "" });
          break;
        case "side":
        case "btw":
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
      if (pending || !!document.activeElement?.closest(".side-chat") !== !!props.inPanel) return;
      if (e.key === "Escape" && !picker) dropSend(t.id);
      const command = commandOf(e);
      if (e.key === "Escape" && (picker || token || stashIndex !== undefined)) {
        e.preventDefault();
        close();
        openStash(undefined);
      } else if (command === "stopThread" && stops(e)) {
        e.preventDefault();
        if (busy) stop();
        else cancel();
      }
      if (command === "sendQueued" && t.queue?.length && !e.defaultPrevented) {
        e.preventDefault();
        if (!e.repeat) sendFirstQueued();
      }
      const newest = t.queue?.at(-1);
      if (command === "editQueued" && newest && !t.editing && !reading && input.current?.cursor === 0) {
        e.preventDefault();
        editQueued(newest.id);
      }
      if (command === "stash") {
        e.preventDefault();
        if (!e.repeat && !picker) stashDraft();
      }
      if ((command === "model" || command === "permissions") && !queued && !isClosed(t)) {
        e.preventDefault();
        pick(command);
      }
      if (command === "chooseEffort" && !queued && !isClosed(t)) {
        e.preventDefault();
        pick("effort");
      }
      if ((command === "effortUp" || command === "effortDown") && !queued && !isClosed(t)) {
        e.preventDefault();
        const next = stepEffort(model, effort, command === "effortUp" ? 1 : -1);
        if (next) patch({ effort: next });
      }
      // The key then types or pastes into the message box, which has the focus by that time.
      if (!picker && startsMessage(e)) {
        asText.current = pastes(e) && e.shiftKey;
        input.current?.focus();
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
          {(request?.secret || !!request?.questions?.length) && (
            <button className="chat-stop-turn" data-tip aria-label="Stop agent" onClick={cancel}>
              <Square />
            </button>
          )}
          {(!inlineDetails || props.detailsHidden || !details) && (
            <span className="th-quick-tools">
              {props.projectActions && <ActionButtons {...props.projectActions} />}
              <OpenInButton opened={() => ({ ws, path: "" })} />
            </span>
          )}
          {menu && (
            <>
              <button
                data-tip
                aria-label="Thread actions"
                onClick={(e) => menu(e, inlineDetails, native)}
                aria-haspopup="menu"
                aria-expanded={!!props.menuOpen}
              >
                <Ellipsis />
              </button>
              {!draft && (
                <button data-tip aria-label="Fork thread with context" onClick={() => props.fork()}>
                  <GitFork />
                </button>
              )}
            </>
          )}
          {props.tools}
          {details && props.toggleDetails && (
            <ThreadDetails
              sections={() => details(native)}
              lane={inlineDetails ? lane : null}
              hidden={props.detailsHidden}
              toggleInline={props.toggleDetails}
              save={props.saveDetails}
              agentsOpen={!!props.subagentPanel}
              toggleAgents={t.movedTo ? undefined : props.toggleAgents}
            />
          )}
        </div>
      )}
      <div className="th-details-lane" ref={setLane} />
      {t.parent && !t.side && (
        <button className="parent" onClick={props.openParent}>
          <GitFork />
          Go to parent thread
        </button>
      )}
      {!draft && !whole && <div className="chat-stream fill" />}
      {!draft && whole && (
        <Timeline
          {...{ thread: whole, busy: shownStatus, actions, reuse }}
          openSubagent={openNative}
          openDiff={props.openDiff}
          end={
            <>
              {t.settled ? (
                <SettledLine at={t.settledAt} reopen={() => patch(placement("Active", Date.now()))} />
              ) : (
                !t.movedTo && <BackgroundCommands thread={t.id} report={report} />
              )}
              {!t.movedTo && (!!t.queue?.length || t.editing) && (
                <Queue
                  t={t}
                  patch={patch}
                  busy={!!busy}
                  disabled={!!trouble || pending}
                  sendNow={startQueued}
                  edit={reading ? undefined : editQueued}
                  cancelEdit={() => finishEdit(false)}
                  view={actions.view}
                />
              )}
            </>
          }
        >
          {!nativeHost && nativeView}
        </Timeline>
      )}
      {nativeView && nativeHost && createPortal(<div className="agent-chat">{nativeView}</div>, nativeHost)}
      {info.remote && !info.remote.device && (
        <GuestBar
          thread={t}
          use={
            isClosed(t) || reading
              ? undefined
              : (text, files) => {
                  patch({ draft: [t.draft, text].filter(Boolean).join("\n\n") });
                  void upload(files);
                }
          }
        />
      )}
      {props.notice}
      {t.movedTo ? (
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
              ) : isTriage(t.draft) ? (
                <>
                  <h1>What went wrong?</h1>
                  <p>
                    The agent reads W Code's logs and source here. It asks before it changes or posts
                    anything.
                  </p>
                </>
              ) : (
                <DraftHeading
                  projects={props.projects}
                  current={t.project}
                  moveTo={(project) =>
                    reading
                      ? warn("Wait for the files to finish attaching before moving this message.")
                      : props.moveTo(project)
                  }
                />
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
          {!t.side && <ConnectionNotice name={info.remote?.device && info.remote.host} />}
          <ProviderNotice
            {...{ thread: t, trouble, allowed }}
            openSettings={props.openProviders}
            pickAgent={() => pick("model")}
          />
          {error && (
            <Banner tone="error" icon={<CircleAlert />} title={error} dismiss={() => warn("")} />
          )}
          {!busy && (
            <BranchNotice
              {...{ thread: t, branch: props.branch, unsaved: props.unsaved }}
              restored={props.onFilesRestored}
            />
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
          {props.banner}
          <GoalNotice thread={t} busy={!!busy} send={props.resume} />
          <Tasks thread={t} busy={!!busy} />
          <Subagents
            panel={props.subagentPanel}
            history={history}
            {...{ thread: whole ?? t, status, delegates: props.delegates, actions }}
            openNative={openNative}
          />
          <Watching t={t} stop={() => patch({ watching: undefined })} />
          {held && (
            <Banner
              icon={<LoaderCircle className="spin" />}
              title={
                copying && copying.files.length > 1
                  ? `Sending once ${copying.files.length} files are ready`
                  : "Sending once the file is ready"
              }
              detail="Edit or press Esc to cancel"
            >
              <button onClick={() => dropSend(t.id)}>Cancel</button>
            </Banner>
          )}
          {request && (
            <Request
              key={request.id}
              request={request}
              respond={respond}
              redirect={redirect}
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
              // Threads and files of the project can only be moved, not copied.
              if (e.dataTransfer.effectAllowed === "move") e.dataTransfer.dropEffect = "move";
            }}
            onDragLeave={() => dragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              dragging(false);
              const mention = e.dataTransfer.getData(mentionType);
              if (mention) return addMention(mention);
              const { files, folder } = droppedFiles(e.dataTransfer);
              void upload(files);
              // The page is not told where a dropped folder is.
              if (folder) chooseFolder(folder);
            }}
          >
            {token && !picker && (
              <SuggestionMenu
                trigger={token[0]}
                items={suggestions}
                index={index}
                loading={commands.loading}
                note={mentions.note}
                pick={(item) => void complete(item)}
              />
            )}
            {(attachments.length > 0 || reading) && (
              <DraftAttachments
                items={attachments}
                disabled={reading}
                view={(items, index) => setViewed({ items, index, unsent: true })}
                remove={(i) => patch({ attachments: attachments.filter((_, idx) => idx !== i) })}
              >
                {reading && (
                  <small role="status">
                    Attaching…
                    {copyingSize > 32 * 1024 * 1024
                      ? ` ${Math.floor((copying!.copied / copyingSize) * 100)}%`
                      : ""}
                  </small>
                )}
              </DraftAttachments>
            )}
            {note && <p className="chat-file-note">{note}</p>}
            {excess > 0 && (
              <p className="chat-file-note too-long" role="alert">
                {`This message is ${excess.toLocaleString("en-US")} characters over the limit of ${messageLimit.toLocaleString("en-US")}. Shorten it or attach the text as a file.`}
              </p>
            )}
            {(starting || props.preparing) && (
              <p className="chat-starting" role="status">
                {starting ? `Starting ${several.length} threads…` : "Creating a worktree…"}
              </p>
            )}
            <PromptEditor
              ref={input}
              label={t.side ? "Message side chat" : "Message agent"}
              placeholder="Ask or request a change…"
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
                const linked = !asText.current && linkedThread(text.trim());
                const other = linked && props.threads.find(({ id }) => id === linked);
                if (other) {
                  input.current!.insert(threadMention(other) + " ");
                  return true;
                }
                const fits =
                  new Blob([text]).size < inlineText && t.draft.length + text.length <= messageLimit;
                if (asText.current || fits) return false;
                const name = pastedName([...attachments, ...(copying?.files ?? [])]);
                void upload([new File([text], name, { type: "text/plain" })]);
                return true;
              }}
              onChange={(text, at) => {
                dropSend(t.id);
                patch({ draft: text });
                type(true);
                warn("");
                openStash(undefined);
                cursor.current = at;
                focus(0);
                suggest(tokenBefore(text, at));
              }}
              onBlur={() => {
                type(false);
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
              {limit && (
                <button
                  className="chat-limit-ring"
                  data-tip={limit.label}
                  aria-label={"Limits: " + limit.label}
                  aria-haspopup="dialog"
                  aria-expanded={picker === "limits"}
                  onClick={() => pick("limits")}
                >
                  <span
                    style={{
                      backgroundImage: `conic-gradient(currentColor ${limit.percent}%,var(--track) 0)`,
                    }}
                  />
                </button>
              )}
              <button
                aria-description={context?.tip}
                data-tip={queued ? "Can change once the agent is done" : "Select agent and model"}
                aria-expanded={picker === "model" || picker === "effort"}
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
                <span className="clip" data-tip={context?.tip}>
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
              {(!busy || written) && (
                <button
                  className="submit"
                  data-tip={sending.tip ?? true}
                  aria-label={sending.name}
                  aria-keyshortcuts={
                    !canResume && !inverted && (moves || (busy && !steerBlocked))
                      ? otherShortcut(preferences.sendShortcut, t.draft, navigator.platform.startsWith("Mac"))
                      : undefined
                  }
                  aria-busy={waiting || undefined}
                  disabled={!(valid || canResume) || held || stopPhase === "stopped"}
                  onClick={(e) => submit(e.ctrlKey || e.metaKey)}
                >
                  {waiting ? (
                    <LoaderCircle className="spin" />
                  ) : t.editing ? (
                    <Check />
                  ) : canResume ? (
                    <Play />
                  ) : steers ? (
                    <Redo2 />
                  ) : queued ? (
                    <ListPlus />
                  ) : (
                    <ArrowUp />
                  )}
                </button>
              )}
              {busy && !pending && !written && (
                <button
                  className="submit chat-stop"
                  data-tip={stopPhase === "stopping" ? "Stopping…" : true}
                  aria-label="Stop agent"
                  aria-keyshortcuts={stopPhase === "stopping" ? undefined : ariaKey("stopThread")}
                  aria-busy={stopPhase === "stopping" || undefined}
                  disabled={stopPhase === "stopping"}
                  onClick={stop}
                >
                  <Square />
                </button>
              )}
            </div>
            {picker && (
              <>
                <div className="scrim" onClick={close} />
                {picker === "model" || picker === "effort" ? (
                  <ModelPicker
                    key={picker}
                    atEffort={picker === "effort"}
                    addProvider={props.openProviders}
                    t={t}
                    patch={patch}
                    close={close}
                    favorites={preferences.favoriteModels}
                    order={preferences.modelOrder}
                    setFavorites={props.setFavoriteModels}
                    several={several}
                    setSeveral={draft && props.sendToModels ? setSeveral : undefined}
                  />
                ) : picker === "permissions" ? (
                  <Permissions t={t} patch={patch} close={close} />
                ) : picker === "limits" ? (
                  <ProviderLimits provider={t.provider} {...props.limits} />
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
                    <button className="item" onClick={() => chooseFolder()}>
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
          {(showContext || draft) && (
            <div className="row chat-context" hidden={pending}>
              {showContext && (
                <ThreadPlace
                  {...{ thread: t, patch }}
                  threads={props.threads}
                  home={props.projects.list.find((project) => project.id === t.project)?.root}
                  branch={props.branch}
                  head={props.checkedOut}
                  several={several.length > 0}
                  busy={starting || !!props.preparing}
                  tools={props.branchTools}
                  links={props.links}
                />
              )}
              {draft && permissionButton}
            </div>
          )}
        </div>
      )}
      {secret && (
        <SecretDialog secret={secret} save={saveSecret} asText={pasteAsText} close={closeSecret} />
      )}
      {viewed && (
        <AttachmentViewer
          items={viewed.items}
          index={viewed.index}
          desktop={info.desktop}
          replace={viewed.unsent ? replaceViewed : undefined}
          close={() => setViewed(undefined)}
        />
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
