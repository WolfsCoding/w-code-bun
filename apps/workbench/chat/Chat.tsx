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
  Ellipsis,
  FileCode,
  Folder,
  GitBranch,
  GitFork,
  KeyRound,
  ListPlus,
  Monitor,
  Paperclip,
  Redo2,
  Square,
  X,
} from "lucide-react";
import type { Info, Thread, Attachment, WireEvent } from "../../../packages/protocol";
import type { AgentRequest, AgentReply } from "../../../packages/agents";
import { call } from "../api";
import { useWorkspace, type ProjectActions } from "../workspace";
import { DraftHeading } from "../threadbar/ProjectMenus";
import { ActionButtons } from "../projects/ActionButtons";
import { ProjectIcon } from "../projects/ProjectIcon";
import { Palette, type Action, type WorkbenchDialog } from "../dialogs";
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
import { EffortGlyph, Logo, Permissions, Queue, Request } from "./Controls";
import { ModelPicker } from "./ModelPicker";
import {
  effortGlyph,
  effortLabel,
  effortsOf,
  modelName,
  names,
  threadEffort,
  threadModel,
} from "./models";
import { loadModels, useLiveModels } from "./useModels";
import { permissionModes } from "./permissions";
import { enterIntent, followUpAction, otherShortcut, sendLabel, steerBlock } from "./queue";
import {
  type Suggestion,
  checkAttachments,
  readAttachment,
  shrinkImage,
  useSuggestions,
} from "./composer";
import { addAttachments, detectSecret } from "./attachments";
import { SecretDialog, type SecretDraft } from "./SecretDialog";
import { ariaKey, commandOf } from "../../../packages/preferences/keys";
import { usePreferences } from "../settings/context";
import type { SendMode } from "./useChatRuns";
import type { ModelPick } from "../threads/severalModels";
import { sideQuestion } from "../threads/sideChats";
import "./chat.css";

type ChatProps = {
  info: Pick<Info, "providers" | "desktop">;
  thread: Thread;
  status: Record<string, string>;
  /** Whether a model is writing the thread's title. */
  titling?: boolean;
  patch: (change: Partial<Thread>) => void;
  /** Saves the models starred in the model picker. */
  setFavoriteModels: (keys: string[]) => void;
  send: (how?: SendMode) => void;
  /** Sends the message to each model in a thread of its own. Returns those that could not start. */
  sendToModels?: (picks: ModelPick[]) => Promise<ModelPick[]>;
  /** Starts a queued follow-up now: the first one, or the one with this id. */
  sendQueued: (item?: string) => void;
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
  editorText?: string;
  branch: string;
  open: (path: string, line?: number) => void;
  projects: ProjectActions;
  /** Moves the unsent message to another project, or to one that is added first. */
  moveTo: (project?: string) => void;
  requests: AgentRequest[];
  respond: (id: string, answer: AgentReply) => Promise<void>;
  onReviewTurn?: (turnId: string) => void;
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
  const [reading, load] = useState(false);
  const [error, warn] = useState("");
  const [token, suggest] = useState("");
  const [index, focus] = useState(0);
  const [drag, dragging] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const cursor = useRef(0);
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caret.current === null) return;
    input.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });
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
        (action) => action === "fork" || !thread.settled,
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
      for (let after = 0; keptSession(thread) && target.kept?.status === "completed";) {
        const page = await ws.call("turnEvents", thread.id, target.kept.id, after);
        for (const { event } of page)
          if (event.type === "session" || event.type === "end") kept.push(event);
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
      onReviewTurn: props.onReviewTurn ? (id: string) => latest.current.onReviewTurn?.(id) : undefined,
      rewind: t.settled ? undefined : (index: number, edit: boolean) => void rewind(index, edit),
    }),
    [ws.root, !!props.onReviewTurn, t.settled],
  );
  const reuse = useCallback((text: string, before?: number) => {
    const { thread, patch } = latest.current;
    const content = text || thread.messages.slice(0, before).findLast((m) => m.role === "user")?.text;
    patch({ draft: [thread.draft, content].filter(Boolean).join("\n\n") });
    input.current?.focus();
  }, []);
  const suggestions = useSuggestions(token, t.tabs, preferences.skillsInSlashMenu);
  const busy = status[t.id];
  const request = requests[0];
  const pending = !!request;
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
  const draft = t.messages.length === 0 && !t.settled;
  const showContext =
    !t.side && t.project !== props.projects.scratch && (draft || preferences.composerContext);
  const queued = !!busy || !!t.queue?.length;
  const valid = !!t.draft.trim() && info.providers[t.provider] && !reading && !starting;
  const attachments = t.attachments ?? [];
  const permission = permissionModes[t.access];
  const live = useLiveModels();
  const installed = info.providers[t.provider];
  useEffect(() => {
    if (installed) loadModels(t.provider);
  }, [t.provider, installed]);
  const model = threadModel(t, live).model;
  const effort = threadEffort(model, t.effort);
  const effortBars =
    effort && preferences.effortDisplay === "bars" ? effortGlyph(effortsOf(model), effort) : null;
  function close() {
    pick(undefined);
    suggest("");
    input.current?.focus();
  }
  const steerBlocked = steerBlock(t, t);
  const followUp = (other: boolean) =>
    busy ? followUpAction(preferences.followUpBehavior, other, steerBlocked) : undefined;
  const steers = followUp(false) === "steer";
  const sending = sendLabel(followUp(false), steerBlocked, queued);
  function submit(other = false) {
    if (pending || !valid) return;
    close();
    warn("");
    const question = props.askAside && sideQuestion(t.draft);
    if (question !== undefined) {
      patch({ draft: "" });
      props.askAside!(question);
      return;
    }
    if (several.length) return void startSeveral();
    send(followUp(other) === "steer" ? "steer" : "send");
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
  async function upload(picked: File[]) {
    if (reading || !picked.length) return;
    load(true);
    try {
      const files =
        preferences.resizeImages && picked.length <= 12
          ? await Promise.all(picked.map(shrinkImage))
          : picked;
      if (files.length > 12 || files.reduce((sum, f) => sum + f.size, 0) > 6000000)
        throw Error("Choose up to 12 files and 6 MB.");
      add(await Promise.all(files.map(readAttachment)));
    } catch (e) {
      warn(String(e));
    } finally {
      load(false);
    }
  }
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
    const { selectionStart: start, selectionEnd: end } = input.current!;
    patch({ draft: t.draft.slice(0, start) + text + t.draft.slice(end) });
    caret.current = cursor.current = start + text.length;
    closeSecret();
  }
  async function complete(item: Suggestion) {
    // A skill picked from the / list goes in the way $ would add it.
    const kind = token[0] === "/" && item.path ? "$" : token[0];
    const before = t.draft.slice(0, cursor.current - token.length);
    const after = t.draft.slice(cursor.current);
    const prefix = before + (kind === "/" ? "" : kind + item.name + (item.directory ? "" : " "));
    cursor.current = prefix.length;
    patch({ draft: prefix + after });
    close();
    focus(0);
    caret.current = prefix.length;
    if (item.directory) {
      suggest("@" + item.name);
      return;
    }
    if (kind === "/") {
      switch (item.name) {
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
        add([{ name: item.path, text }]);
      } catch (e) {
        warn(String(e));
      } finally {
        load(false);
      }
    }
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      // With a side chat open there are two composers. The keys are for the one in use.
      if (pending || !!document.activeElement?.closest(".side-chat") !== !!t.side) return;
      if (e.key === "Escape" && (picker || token)) {
        e.preventDefault();
        close();
      }
      const command = commandOf(e);
      if ((command === "model" || command === "permissions") && !queued && !t.settled) {
        e.preventDefault();
        pick(command);
      }
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [picker, token, queued, t.settled, pending]);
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
      {!draft && <Timeline thread={t} busy={shownStatus} actions={actions} reuse={reuse} />}
      {t.settled ? (
        <button className="restore" onClick={() => patch({ settled: false })}>
          <ArchiveRestore />
          Restore thread
        </button>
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
          {!info.providers[t.provider] && (
            <p className="warning">
              {names[t.provider]} CLI not found. Install it or select another provider.
            </p>
          )}
          {error && (
            <div role="alert" className="row warning">
              <span className="fill">{error}</span>
              <button onClick={() => warn("")}>
                <X />
              </button>
            </div>
          )}
          <Queue
            t={t}
            patch={patch}
            busy={!!busy}
            disabled={!info.providers[t.provider]}
            sendNow={startQueued}
          />
          {request && <Request key={request.id} request={request} respond={respond} />}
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
                {!suggestions.length && (
                  <p>
                    No matching{" "}
                    {token[0] === "$" ? "project skills" : token[0] === "@" ? "files" : "commands"}
                  </p>
                )}
                {suggestions.map((item, i) => (
                  <button
                    className="item"
                    role="option"
                    aria-selected={i === index}
                    ref={(node) => {
                      if (i === index) node?.scrollIntoView({ block: "nearest" });
                    }}
                    key={item.path || item.name}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => complete(item)}
                  >
                    <span className="clip">
                      {token[0] === "/" && item.path ? "$" : token[0]}
                      {item.name}
                    </span>
                    <small className="clip">{item.hint}</small>
                  </button>
                ))}
              </div>
            )}
            {(attachments.length > 0 || reading) && (
              <div className="chat-files scroll">
                {attachments.map((file, i) => (
                  <button
                    data-tip={"Remove attachment · " + file.name}
                    key={i}
                    disabled={reading}
                    onClick={() => patch({ attachments: attachments.filter((_, idx) => idx !== i) })}
                  >
                    {file.image ? (
                      <img src={file.image} alt="" />
                    ) : file.folder ? (
                      <Folder />
                    ) : file.secret ? (
                      <KeyRound />
                    ) : (
                      <FileCode />
                    )}
                    <span className="clip">{file.name}</span>
                    <X />
                  </button>
                ))}
                {reading && <small>Attaching…</small>}
              </div>
            )}
            {starting && (
              <p className="chat-starting" role="status">
                Starting {several.length} threads…
              </p>
            )}
            <textarea
              ref={input}
              rows={2}
              placeholder="Ask anything. @ files, $ skills, / commands"
              aria-label={t.side ? "Message side chat" : "Message agent"}
              value={t.draft}
              readOnly={starting}
              aria-autocomplete="list"
              onPaste={(e) => {
                if (e.clipboardData.files.length) {
                  e.preventDefault();
                  void upload([...e.clipboardData.files]);
                  return;
                }
                const text = e.clipboardData.getData("text/plain");
                const key = detectSecret(text);
                if (key) {
                  e.preventDefault();
                  askSecret({ ...key, text });
                }
              }}
              onChange={(e) => {
                const text = e.target.value;
                patch({ draft: text });
                warn("");
                cursor.current = e.target.selectionStart;
                focus(0);
                const match = text.slice(0, cursor.current).match(/(?:^|\s)([@$/][^\s]*)$/);
                suggest(match?.[1] ?? "");
              }}
              onBlur={() => suggest("")}
              onSelect={(e) => {
                if (e.currentTarget.selectionStart !== cursor.current) suggest("");
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (token && suggestions.length) {
                  if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                    e.preventDefault();
                    focus(
                      (index + (e.key === "ArrowUp" ? -1 : 1) + suggestions.length) % suggestions.length,
                    );
                    return;
                  }
                  if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                    e.preventDefault();
                    void complete(suggestions[index] ?? suggestions[0]);
                    return;
                  }
                }
                const intent =
                  e.key === "Enter" &&
                  enterIntent(preferences.sendShortcut, t.draft, e.ctrlKey || e.metaKey, e.shiftKey);
                if (intent) {
                  e.preventDefault();
                  if (!e.repeat && !picker) submit(intent === "other");
                }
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
              <button
                data-tip="Select agent and model"
                aria-expanded={picker === "model"}
                className="model"
                disabled={queued || starting}
                onClick={() => pick("model")}
              >
                {[...new Set(several.length ? several.map((p) => p.provider) : [t.provider])].map(
                  (id) => (
                    <Logo key={id} id={id} />
                  ),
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
                    info={info}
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
                          add([{ name: t.active, text: editorText }]);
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
              <span className="row chat-local">
                <Folder />
                {t.worktree?.split(/[\\/]/).pop() ?? "Current checkout"}
              </span>
            )}
            {showContext && props.branch && (
              <span className="row clip">
                <GitBranch />
                {props.branch}
              </span>
            )}
            <span className="fill" />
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
