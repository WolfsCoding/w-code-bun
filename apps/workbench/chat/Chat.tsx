import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useMemo,
  useCallback,
  type CSSProperties,
  type Ref,
} from "react";
import { flushSync } from "react-dom";
import {
  ArchiveRestore,
  ArrowUp,
  ChevronDown,
  Ellipsis,
  FileCode,
  Folder,
  GitBranch,
  GitCompareArrows,
  GitFork,
  ListPlus,
  LockKeyhole,
  Monitor,
  Paperclip,
  ShieldAlert,
  Square,
  X,
} from "lucide-react";
import type { Info, Thread, Attachment, WireEvent } from "../../../packages/protocol";
import type { AgentRequest, AgentReply } from "../../../packages/agents";
import { call } from "../api";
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
import { display, Logo, ModelPicker, names, Permissions, Queue, Request } from "./Controls";
import {
  type Suggestion,
  shouldSend,
  checkAttachments,
  readAttachment,
  shrinkImage,
  useSuggestions,
} from "./composer";
import { usePreferences } from "../settings/context";
import "./chat.css";

type ChatProps = {
  info: Info;
  thread: Thread;
  status: Record<string, string>;
  patch: (change: Partial<Thread>) => void;
  send: (compare?: boolean, queued?: boolean) => void;
  cancel: () => void;
  fork: (through?: number) => void;
  menu: (event?: React.MouseEvent<HTMLButtonElement>) => void;
  menuOpen?: boolean;
  openParent: () => void;
  editorText?: string;
  branch: string;
  open: (path: string, line?: number) => void;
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
type Picker = "model" | "attach" | "permissions" | "confirm" | "resume";

export function Chat(props: ChatProps) {
  const { thread: t, info, patch, send, status, menu, cancel, requests, respond, editorText } = props;
  const preferences = usePreferences();
  const [picker, pick] = useState<Picker>();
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
      const rows = pickerRows(thread, await call("turns", thread.id), action, !!status[thread.id]);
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
      const { thread, openParent } = latest.current;
      const actions = (["edit", "rewind", "fork"] as const).filter(
        (action) => action === "fork" || !thread.settled,
      );
      show({
        title: thread.title,
        items: [
          ...actions.map((action): Action => [forkActions[action], () => void pickMessage(action)]),
          ...(thread.parent ? [["Open Parent", openParent] as Action] : []),
        ],
      });
    },
  }));
  async function rewind(index: number, edit: boolean) {
    try {
      working();
      const { thread, info } = latest.current;
      const target = rewindTarget(thread, index, await call("turns", thread.id));
      if (!target) throw Error("Only messages sent from this thread can be rewound.");
      const changes = await Promise.all(target.turns.map((id) => call("turnChanges", thread.id, id)));
      const files = restorablePaths(changes.flat());
      const kept: WireEvent[] = [];
      for (let after = 0; keptSession(thread) && target.kept?.status === "completed";) {
        const page = await call("turnEvents", thread.id, target.kept.id, after);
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
        const result = await call("rewindThread", thread.id, target.turn, restoreFiles, {
          turns: target.turns,
          sessionId: keptSession(now.thread),
        }).catch((error) => {
          // A restore can fail after later turns were already put back.
          if (restoreFiles) now.onFilesRestored?.([]);
          throw error;
        });
        now.patch(rewound(now.thread, target, result, edit, resumes));
        if (restoreFiles) now.onFilesRestored?.(result.removed);
        warn("");
      };
      const copy = rewindCopy(thread, target, edit, files.length, info.name, resumes);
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
      root: info.root,
      open: (path: string, line?: number) => latest.current.open(path, line),
      fork: (through?: number) => latest.current.fork(through),
      onReviewTurn: props.onReviewTurn ? (id: string) => latest.current.onReviewTurn?.(id) : undefined,
      rewind: t.settled ? undefined : (index: number, edit: boolean) => void rewind(index, edit),
    }),
    [info.root, !!props.onReviewTurn, t.settled],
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
  const showContext = draft || preferences.composerContext;
  const queued = !!busy || !!t.queue?.length;
  const valid = !!t.draft.trim() && info.providers[t.provider] && !reading;
  const attachments = t.attachments ?? [];
  function close() {
    pick(undefined);
    suggest("");
    input.current?.focus();
  }
  function submit(resume = false) {
    if (pending || (resume ? busy || !t.queue?.length : !valid)) return;
    if (
      t.access === "workspace-write" &&
      (resume || !queued) &&
      !(resume ? t.queue?.[0]?.plan : t.plan)
    ) {
      pick(resume ? "resume" : "confirm");
      return;
    }
    close();
    warn("");
    send(false, resume);
  }
  function add(files: Attachment[]) {
    const attachments = checkAttachments([...(latest.current.thread.attachments ?? []), ...files]);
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
        case "plan":
          patch({ plan: !t.plan });
          break;
        case "model":
        case "permissions":
          if (!queued) pick(item.name);
          else warn("Finish queued turns before changing providers or access.");
          break;
        case "actions":
          menu();
          break;
        case "fork":
          props.fork();
          break;
        case "attach":
          pick("attach");
          break;
      }
    } else if (item.path) {
      load(true);
      try {
        const text =
          item.path === t.active && editorText !== undefined
            ? editorText
            : (await call("read", item.path)).text;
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
      if (pending) return;
      if (e.key === "Escape" && (picker || token)) {
        e.preventDefault();
        close();
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        e.key.toLowerCase() === "m" &&
        !queued &&
        !t.settled
      ) {
        e.preventDefault();
        pick("model");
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
      <div className="row chat-head">
        <span className="badge">{(info.name[0] + info.name.slice(-1)).toUpperCase()}</span>
        <span className="clip project">{info.name}</span>
        <span className="slash">/</span>
        <strong className="clip fill">{t.title}</strong>
        {pending && (
          <button data-tip aria-label="Stop agent" onClick={cancel}>
            <Square fill="currentColor" />
          </button>
        )}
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
      </div>
      {t.parent && (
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
              <h1>What should we build in {info.name}?</h1>
              <button
                onClick={() => {
                  patch({ plan: !t.plan });
                  input.current?.focus();
                }}
              >
                {t.plan ? "Return to default mode" : "or start with a plan"}
              </button>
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
            resume={() => submit(true)}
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
                    {file.image ? <img src={file.image} alt="" /> : <FileCode />}
                    <span className="clip">{file.name}</span>
                    <X />
                  </button>
                ))}
                {reading && <small>Attaching…</small>}
              </div>
            )}
            <textarea
              ref={input}
              rows={2}
              placeholder="Ask anything. @ files, $ skills, / commands"
              aria-label="Message agent"
              value={t.draft}
              aria-autocomplete="list"
              onPaste={(e) => {
                if (e.clipboardData.files.length) {
                  e.preventDefault();
                  void upload([...e.clipboardData.files]);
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
                if (
                  e.key === "Enter" &&
                  !e.shiftKey &&
                  shouldSend(preferences.sendShortcut, t.draft, e.ctrlKey || e.metaKey)
                ) {
                  e.preventDefault();
                  if (!e.repeat && !picker) submit();
                }
              }}
            />
            <div className="row compose-tools">
              <button
                data-tip
                aria-label="Attach files"
                disabled={reading}
                onClick={() => pick("attach")}
              >
                <Paperclip />
              </button>
              {draft && (
                <span className="row chat-local">
                  <Monitor />
                  Local
                </span>
              )}
              {t.plan && (
                <button
                  className="plan-chip"
                  data-tip="Exit plan mode"
                  onClick={() => patch({ plan: false })}
                >
                  Plan
                  <X />
                </button>
              )}
              <span className="fill" />
              <button
                data-tip="Select agent and model"
                aria-expanded={picker === "model"}
                className="model"
                disabled={queued}
                onClick={() => pick("model")}
              >
                <Logo id={t.provider} />
                <span className="clip">{display(t)}</span>
                {t.effort &&
                  (preferences.effortDisplay === "bars" ? (
                    <span
                      className="chat-bars"
                      role="img"
                      aria-label={t.effort + " effort"}
                      data-level={t.effort}
                    >
                      <i />
                      <i />
                      <i />
                    </span>
                  ) : (
                    <span className="chat-effort">{t.effort}</span>
                  ))}
              </button>
              {!busy && (
                <button
                  data-tip
                  aria-label="Ask both agents in parallel (read-only)"
                  disabled={!valid || queued || !info.providers.claude || !info.providers.codex}
                  onClick={() => send(true)}
                >
                  <GitCompareArrows />
                </button>
              )}
              {(!busy || !!t.draft.trim()) && (
                <button
                  className="submit"
                  data-tip
                  aria-label={queued ? "Queue message" : "Send message"}
                  disabled={!valid}
                  onClick={() => submit()}
                >
                  {queued ? <ListPlus /> : <ArrowUp />}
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
                  <ModelPicker t={t} patch={patch} close={close} info={info} />
                ) : picker === "permissions" ? (
                  <Permissions t={t} patch={patch} close={close} />
                ) : picker === "attach" ? (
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
                    <label>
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
                  </div>
                ) : (
                  <div
                    role="alertdialog"
                    aria-label="Confirm workspace write"
                    className="popup chat-confirmation"
                  >
                    <strong>Allow changes in {info.name}?</strong>
                    <p>
                      {names[t.provider]} can edit files during this turn.{" "}
                      {t.provider === "codex"
                        ? "Commands may run in the workspace sandbox."
                        : "Claude will request approval for edits."}
                    </p>
                    <div className="row">
                      <button onClick={close} autoFocus>
                        Cancel
                      </button>
                      <button
                        className="chat-confirm"
                        onClick={() => {
                          close();
                          send(false, picker === "resume");
                        }}
                      >
                        Allow once
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
          <div className="row chat-context" hidden={pending}>
            {showContext && (
              <span className="row chat-local">
                <Folder />
                Current checkout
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
              data-tip="Permissions"
              aria-expanded={picker === "permissions"}
              disabled={queued}
              onClick={() => pick("permissions")}
            >
              {t.plan || t.access === "read-only" ? (
                <>
                  <LockKeyhole />
                  Read only
                </>
              ) : (
                <>
                  <ShieldAlert />
                  Workspace write
                </>
              )}
              <ChevronDown />
            </button>
          </div>
        </div>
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
