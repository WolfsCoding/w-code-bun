import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import {
  Bot,
  Check,
  ChevronRight,
  Clipboard,
  Eraser,
  FileCode,
  GitFork,
  LoaderCircle,
  PanelRightOpen,
  Pencil,
  Redo2,
  Rewind,
  RotateCcw,
  X,
} from "lucide-react";
import type { Message, Thread } from "../../../packages/protocol";
import { CONTINUE_PROMPT } from "../../../packages/protocol/transcript";
import type { ToolStep } from "../../../packages/agents";
import { pullReference } from "../../../packages/pulls/model";
import { usePreferences } from "../settings/context";
import { clock } from "../time";
import { isPending, shownWork, streamedMessage } from "./display";
import { sentHere } from "./rewind";
import { SubagentWork } from "./Subagents";
import {
  completedSections,
  groupSteps,
  needsToolGroup,
  orderedWork,
  type WorkItem,
  summarizeTools,
  toolKind,
  toolLabel,
} from "./toolGroups";
import {
  commandFailure,
  commandText,
  isPreparation,
  isUserStop,
  liveActivity,
  liveDuration,
  runningCommand,
  stepDetails,
  transcriptRows,
  workDuration,
} from "./work";

function Copy({ text, title = "Copy message" }: { text: string; title?: string }) {
  const [state, set] = useState("");
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => set(""), 1600);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      data-tip
      aria-label={state || title}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          set("Copied");
        } catch {
          set("Unable to copy");
        }
      }}
    >
      {state === "Copied" ? <Check /> : state ? <X /> : <Clipboard />}
    </button>
  );
}
function CodeBlock({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const { wordWrap } = usePreferences();
  const [wrap = wordWrap, toggle] = useState<boolean>();
  const [text, set] = useState("");
  useLayoutEffect(() => set(ref.current?.textContent ?? ""), [children]);
  return (
    <div className="chat-code">
      <div className="row">
        <small className="fill">
          {ref.current?.firstElementChild?.className.replace("language-", "")}
        </small>
        <button onClick={() => toggle(!wrap)}>{wrap ? "Disable line wrap" : "Wrap lines"}</button>
        <Copy text={text} title="Copy code" />
      </div>
      <pre ref={ref} style={{ whiteSpace: wrap ? "pre-wrap" : "pre" }}>
        {children}
      </pre>
    </div>
  );
}

export function projectPath(path: string, root: string) {
  let name = path.replaceAll("\\", "/");
  const prefix = root.replaceAll("\\", "/").replace(/\/$/, "") + "/";
  if (
    name.startsWith(prefix) ||
    (/^[a-z]:/i.test(prefix) && name.toLowerCase().startsWith(prefix.toLowerCase()))
  )
    name = name.slice(prefix.length);
  if (
    !name ||
    name.startsWith("/") ||
    name.startsWith("#") ||
    name.includes(":") ||
    name.split("/").includes("..")
  )
    return;
  return name.replace(/^\.\//, "");
}
type Actions = {
  open: (path: string, line?: number) => void;
  fork: (through?: number) => void;
  root: string;
  onReviewTurn?: (turnId: string) => void;
  rewind?: (index: number, edit: boolean) => void;
};
function WorkingTimer({ started }: { started?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(started)) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [started]);
  const elapsed = liveDuration(started, now);
  return <span role="timer">{elapsed ? "Working for " + elapsed : "Working"}</span>;
}

// wc-threads uses 16px activity icons and a smaller arrow on fold headings.
const workIcons = {
  mixed: "M14 4l6 6-3 3-6-6-3 1 1-4zM13 10 4 21l-2-2L12 9",
  edit: "m15 5 4 4M4 20l5-1L21 7l-4-4L5 15z",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6",
  bottom: "M12 4v16m7-7-7 7-7-7",
  command: "m4 6 6 6-6 6m9 0h7",
  failed: "M12 8v5m0 3v.1M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0",
  tool: "M14 6a5 5 0 0 0-5 7l-6 6 2 2 6-6a5 5 0 0 0 7-5l-3 3-4-4z",
  thinking:
    "M12 5a4 4 0 0 0-7 3 5 5 0 0 0-1 8 4 4 0 0 0 8 3V5a4 4 0 0 1 7 3 5 5 0 0 1 1 8 4 4 0 0 1-8 3M5 8l2 1m12-1-2 1M9 14l3-3 3 3",
};
function WorkIcon({ name, failed }: { name: keyof typeof workIcons; failed?: boolean }) {
  return (
    <svg
      className={failed ? "chat-work-icon failed" : "chat-work-icon"}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d={workIcons[name]} />
    </svg>
  );
}

type StepProps = { step: ToolStep; live?: boolean; grouped?: boolean };
function StepLabel({ step, live }: StepProps) {
  if (step.subagent)
    return (
      <>
        {step.status === "failed" ? <WorkIcon name="failed" /> : <Bot />}
        <span>{step.subagent.kind ?? "Subagent"}</span>
        <span className="clip fill">{step.subagent.title}</span>
      </>
    );
  const kind = isPreparation(step) ? "tool" : toolKind(step);
  const failed = step.status === "failed";
  if (kind === "command") {
    const display = commandText(step.detail ?? "");
    return (
      <>
        <WorkIcon name={failed ? "failed" : "command"} />
        {failed && <span className="chat-command-status">{commandFailure(step.exitCode)}</span>}
        <span className="clip fill">{live ? runningCommand(display) : display || step.name}</span>
      </>
    );
  }
  if (failed || !isPreparation(step)) {
    const { icon, verb, detail } = toolLabel(step, live);
    return (
      <>
        <WorkIcon name={icon} />
        <span>{verb}</span>
        <span className="clip fill">{detail}</span>
      </>
    );
  }
  return (
    <>
      {live ? <LoaderCircle className="spin" /> : <WorkIcon name="command" />}
      <span>{step.name}</span>
      {step.detail && <span className="clip fill">{step.detail}</span>}
      {step.status === "interrupted" && "Interrupted"}
    </>
  );
}

function Step(props: StepProps) {
  const { step, grouped } = props;
  const [showOutput, setShowOutput] = useState(false);
  const failed = step.status === "failed";
  const command = !isPreparation(step) && toolKind(step) === "command";
  const output =
    command && step.detail && (failed || step.status === "completed") ? step.output : undefined;
  // The path or query is already in the label. Only offer a disclosure for
  // additional data, retaining the original shell input for commands.
  const details = output
    ? step.detail
    : isPreparation(step) || command
      ? stepDetails(step)
      : step.output;
  const label = <StepLabel {...props} />;
  const rowClass = failed ? "chat-activity failed" : "chat-activity";
  const title = step.status === "interrupted" ? "Interrupted" : grouped ? step.status : undefined;
  if (step.subagent)
    return (
      <details className="chat-step" data-status={step.status}>
        <summary className={rowClass} data-tip={title}>
          {label}
        </summary>
        <SubagentWork work={step.subagent} />
      </details>
    );
  if (!details)
    return (
      <div className={"chat-step " + rowClass} data-status={step.status} data-tip={title ?? step.output}>
        {label}
      </div>
    );
  const outputLabel = showOutput ? "Hide command output" : "Show command output";
  return (
    <details
      className="chat-step"
      data-status={step.status}
      onToggle={(event) => {
        if (!event.currentTarget.open) setShowOutput(false);
      }}
    >
      <summary className={rowClass} data-tip={title}>
        {label}
      </summary>
      <pre>{details}</pre>
      {output && (
        <button
          type="button"
          className="chat-command-output"
          data-tip
          aria-label={outputLabel}
          aria-expanded={showOutput}
          onClick={() => setShowOutput(!showOutput)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && showOutput) {
              event.stopPropagation();
              setShowOutput(false);
            }
          }}
        >
          <WorkIcon name="command" />
        </button>
      )}
      {output && showOutput && <pre>{output}</pre>}
    </details>
  );
}

function GroupLabel({ steps, current }: { steps: ToolStep[]; current?: ToolStep }) {
  if (current?.status === "failed")
    return (
      <>
        <WorkIcon name="thinking" />
        Thinking
      </>
    );
  if (current) return <StepLabel step={current} live />;
  const { icon, text } = summarizeTools(steps);
  const failed = steps.at(-1)?.status === "failed";
  return (
    <>
      <WorkIcon name={icon} failed={failed} />
      <span className="clip" aria-label={failed ? "Failed. " + text : undefined}>
        {text}
      </span>
    </>
  );
}

function ToolGroup({
  steps,
  liveIds,
  expanded,
}: {
  steps: ToolStep[];
  liveIds: ReadonlySet<string>;
  expanded: Set<string>;
}) {
  const id = steps[0].id;
  const current = steps.findLast((step) => liveIds.has(step.id));
  return (
    <details
      className="chat-tool-group"
      open={expanded.has(id)}
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.currentTarget.open) expanded.add(id);
        else expanded.delete(id);
      }}
    >
      <summary className="chat-activity" data-live={!!current && current.status !== "failed"}>
        <GroupLabel steps={steps} current={current} />
        <ChevronRight />
      </summary>
      <div className="chat-operations">
        {steps.map((step) => (
          <Step key={step.id} step={step} grouped />
        ))}
      </div>
    </details>
  );
}

function MessageBody({ text, actions, work }: { text: string; actions: Actions; work?: boolean }) {
  const { root, open } = actions;
  const { openPullsInApp } = usePreferences();
  return (
    <div className={work ? "chat-markdown" : "answer chat-markdown"}>
      <Markdown
        skipHtml
        components={{
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ children, href }) => {
            if (href && /^https?:\/\//i.test(href)) {
              const pull = openPullsInApp && pullReference(href);
              return (
                <a
                  target="_blank"
                  rel="noopener noreferrer"
                  href={href}
                  onClick={(e) => {
                    if (!pull || e.ctrlKey || e.metaKey || e.shiftKey) return;
                    e.preventDefault();
                    window.dispatchEvent(new CustomEvent("wcb:open-pulls", { detail: pull }));
                  }}
                >
                  {children}
                </a>
              );
            }
            let raw = href ?? "";
            try {
              raw = decodeURIComponent(raw);
            } catch {
              return <span>{children}</span>;
            }
            const suffix = raw.match(/:(\d+)(?::\d+)?$/);
            const path = projectPath(suffix ? raw.slice(0, -suffix[0].length) : raw, root);
            return path ? (
              <button
                className="chat-link"
                onClick={() => open(path, suffix ? Number(suffix[1]) : undefined)}
              >
                {children}
              </button>
            ) : (
              <span>{children}</span>
            );
          },
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}

function Work({
  actions,
  items,
  message,
  busy,
  liveIds,
  fold,
  stop,
}: {
  actions: Actions;
  items: WorkItem[];
  message: Message;
  busy?: string;
  liveIds: ReadonlySet<string>;
  fold: boolean;
  stop?: ReactNode;
}) {
  // Provider markers belong to turn history. A user stop is itself a work item.
  const { answerStepIndex } = message;
  const { toolCalls } = usePreferences();
  // Keep the user's choice when a live batch moves under the completed work fold.
  const expanded = useRef(new Set<string>());
  function workList(all: WorkItem[], notice?: ReactNode, key?: string) {
    const items = shownWork(all, toolCalls);
    return items.length || notice ? (
      <div key={key} className="chat-work-list">
        {groupSteps(items, !busy && !fold).map((batch, i) =>
          !Array.isArray(batch) && batch.steer ? (
            <div className="chat-steer" key={"message-" + i}>
              <div className="chat-bubble">
                <small className="row" data-tip="Steered the running turn">
                  <Redo2 />
                  Steer
                </small>
                <div>{batch.text}</div>
              </div>
            </div>
          ) : !Array.isArray(batch) ? (
            <div className="chat-work-message" data-commentary={batch.commentary} key={"message-" + i}>
              <MessageBody actions={actions} text={batch.text} work />
            </div>
          ) : needsToolGroup(batch, liveIds) ? (
            <ToolGroup key={batch[0].id} steps={batch} liveIds={liveIds} expanded={expanded.current} />
          ) : (
            <Step key={batch[0].id} step={batch[0]} live={liveIds.has(batch[0].id)} />
          ),
        )}
        {notice}
      </div>
    ) : null;
  }
  if (isPending(busy)) return workList(items);
  if (busy)
    return (
      <>
        <div className="chat-working">
          <WorkingTimer key={message.createdAt} started={message.createdAt} />
        </div>
        {workList(items)}
      </>
    );
  if (!fold) return workList(items, stop);
  const sections = completedSections(items, answerStepIndex);
  if (stop && !sections.at(-1)?.fold) sections.push({ items: [], fold: true });
  const duration = workDuration(message);
  return sections.map((section, i) => {
    const key = "section-" + i;
    if (!section.fold) return workList(section.items, undefined, key);
    const notice = i === sections.length - 1 ? stop : null;
    if (!notice && !shownWork(section.items, toolCalls).length) return null;
    return (
      <details key={key} className="chat-work">
        <summary>
          {duration ? "Worked for " + duration : "Worked"}
          <ChevronRight />
        </summary>
        {workList(section.items, notice)}
      </details>
    );
  });
}
const Row = memo(function Row({
  m: message,
  index,
  busy,
  fold,
  terminal,
  rewindable,
  actions,
  reuse,
}: {
  m: Message;
  index: number;
  busy?: string;
  fold: boolean;
  terminal?: Message;
  rewindable: boolean;
  actions: Actions;
  reuse: (text: string, before?: number) => void;
}) {
  const { root, open, onReviewTurn } = actions;
  const preferences = usePreferences();
  const { toolCalls } = preferences;
  const m = streamedMessage(message, busy, preferences);
  const [expand, toggle] = useState(false);
  const changes = new Map(
    m.steps
      ?.filter((s) => s.status === "completed")
      .flatMap((s) => s.changes ?? [])
      .map((c) => [c.path, c.kind]),
  );
  const review = m.turnId && m.finishedAt && onReviewTurn ? () => onReviewTurn(m.turnId!) : undefined;
  function errorRow(message: Message, at: number) {
    const stopped = isUserStop(message);
    return (
      <div className={"chat-error chat-activity " + (stopped ? "chat-stopped" : "failed")}>
        <WorkIcon name={stopped ? "tool" : "failed"} />
        <span>{stopped ? "Stopped" : "Failed"}</span>
        <span className="fill">{stopped ? "Stopped by user" : message.text}</span>
        <button onClick={() => reuse("", at)} data-tip aria-label="Restore prompt">
          <RotateCcw />
        </button>
      </div>
    );
  }
  if (m.role === "error") return errorRow(m, index);
  const stopped = terminal && isUserStop(terminal);
  const notice = terminal && errorRow(terminal, index + 1);
  const user = m.role === "user";
  const pending = isPending(busy);
  const inlineAnswer =
    !!m.text &&
    toolCalls !== "zen" &&
    (!!busy || !fold) &&
    m.answerStepIndex !== undefined &&
    (m.answerStepIndex < (m.steps?.length ?? 0) || m.answerWorkIndex !== undefined);
  const items = orderedWork(m, inlineAnswer);
  const activity = liveActivity(items, busy, !!m.text && !inlineAnswer);
  const { liveIds } = activity;
  const thinking =
    activity.thinking || (liveIds.size > 0 && (toolCalls === "hideAll" || toolCalls === "zen"));
  const stepsOnly = (!busy || pending) && !m.text && items.length && !changes.size;
  const long = user && (m.text.length > 750 || m.text.split("\n").length > 8);
  return (
    <article className={user ? "chat-user" : stepsOnly ? "chat-agent chat-steps-only" : "chat-agent"}>
      {!user && (
        <Work
          actions={actions}
          items={items}
          message={m}
          busy={busy}
          liveIds={liveIds}
          fold={fold}
          stop={stopped && notice}
        />
      )}
      {!stopped && notice}
      {user ? (
        <div className="chat-bubble">
          {m.from !== undefined && (
            <div className="row">
              <Bot />
              From {m.from}
            </div>
          )}
          {m.files?.map((file, i) => (
            <div className="row" key={i}>
              <FileCode />
              {file}
            </div>
          ))}
          <div className={long && !expand ? "folded" : ""}>{m.text}</div>
          {long && (
            <button onClick={() => toggle(!expand)}>{expand ? "Show less" : "Show full message"}</button>
          )}
        </div>
      ) : (
        m.text && !inlineAnswer && <MessageBody actions={actions} text={m.text} />
      )}
      {changes.size > 0 && toolCalls !== "zen" && (
        <details className="chat-changes" open>
          <summary>
            {changes.size} file{changes.size !== 1 ? "s" : ""} changed
            <ChevronRight />
          </summary>
          {Array.from(changes, ([path, kind]) => {
            const relative = projectPath(path, root);
            return (
              <button
                key={path}
                disabled={(!relative || kind === "delete") && !review}
                onClick={() => (relative && kind !== "delete" ? open(relative) : review?.())}
              >
                <span className="clip">{relative || path}</span>
                <small>{kind}</small>
              </button>
            );
          })}
        </details>
      )}
      {thinking && (
        <div className="chat-status chat-thinking">
          <WorkIcon name="thinking" />
          Thinking
        </div>
      )}
      {!busy && (
        <div className="chat-meta">
          {m.createdAt && <time>{clock(m.createdAt, preferences.timeFormat)}</time>}
          {m.usage && (
            <span data-tip={m.usage.input + " input · " + m.usage.output + " output"}>
              {(m.usage.input + m.usage.output).toLocaleString()} tokens
            </span>
          )}
          {m.text && <Copy text={m.text} />}
          {user ? (
            <>
              <button data-tip aria-label="Use in draft" onClick={() => reuse(m.text)}>
                <RotateCcw />
              </button>
              {rewindable && actions.rewind && (
                <>
                  {m.text.trim() && (
                    <button
                      data-tip
                      aria-label="Edit from Here"
                      onClick={() => actions.rewind!(index, true)}
                    >
                      <Pencil />
                    </button>
                  )}
                  <button
                    data-tip
                    aria-label="Rewind Conversation"
                    onClick={() => actions.rewind!(index, false)}
                  >
                    <Rewind />
                  </button>
                </>
              )}
            </>
          ) : (
            <button data-tip aria-label="Fork from here" onClick={() => actions.fork(index)}>
              <GitFork />
            </button>
          )}
          {review && (
            <button data-tip aria-label="Review turn" onClick={review}>
              <PanelRightOpen />
            </button>
          )}
        </div>
      )}
    </article>
  );
});

export function Timeline({
  thread,
  busy,
  actions,
  reuse,
}: {
  thread: Thread;
  busy: string;
  actions: Actions;
  reuse: (text: string, before?: number) => void;
}) {
  const { openAtLastMessage } = usePreferences();
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [away, setAway] = useState(false);
  const [count, show] = useState(80);
  const start = Math.max(0, thread.messages.length - count);
  useLayoutEffect(() => {
    const el = log.current!;
    const sent = openAtLastMessage && Array.from(el.querySelectorAll(".chat-user")).at(-1);
    if (!sent) return;
    el.scrollTop += sent.getBoundingClientRect().top - el.getBoundingClientRect().top;
    updatePosition(el);
  }, []);
  const prompts = thread.messages.filter((m) => m.role === "user").length;
  const sent = useRef(prompts);
  useLayoutEffect(() => {
    if (prompts > sent.current) bottom();
    sent.current = prompts;
  }, [prompts]);
  const visible = transcriptRows(thread.messages, start);
  function updatePosition(el: HTMLDivElement) {
    pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop < 36;
    setAway(!pinned.current);
  }
  function bottom() {
    const el = log.current;
    if (el) el.scrollTop = el.scrollHeight;
    pinned.current = true;
    setAway(false);
  }
  useLayoutEffect(() => {
    if (pinned.current) bottom();
  }, [thread.messages, busy]);
  useEffect(() => {
    const el = log.current!;
    const observer = new ResizeObserver(() => {
      // A transcript that fits is already at the bottom. Follow when the next
      // answer or error row first makes the conversation taller than the panel.
      if (pinned.current || el.scrollHeight - el.clientHeight < 36) bottom();
    });
    observer.observe(el);
    const toggled = () => updatePosition(el);
    el.addEventListener("toggle", toggled, true);
    return () => {
      observer.disconnect();
      el.removeEventListener("toggle", toggled, true);
    };
  }, []);
  return (
    <div className="chat-stream fill">
      <div
        className="chat-log scroll"
        ref={log}
        role="log"
        aria-live="off"
        aria-label="Conversation"
        onScroll={(e) => updatePosition(e.currentTarget)}
      >
        {start > 0 && (
          <button
            className="earlier"
            onClick={() => {
              const el = log.current!;
              const before = el.scrollHeight;
              show(count + 80);
              requestAnimationFrame(() => {
                el.scrollTop += el.scrollHeight - before;
              });
            }}
          >
            Load earlier messages
          </button>
        )}
        {visible.map((row) => (
          <Fragment key={row.index}>
            {row.m.fresh && (
              <div className="chat-divider" role="separator">
                <Eraser />
                New session
              </div>
            )}
            {row.m.role === "user" && row.m.text === CONTINUE_PROMPT ? (
              <div className="chat-divider" role="separator">
                <Redo2 />
                Continued where it left off
              </div>
            ) : (
              <Row
                {...row}
                busy={row.index === thread.messages.length - 1 ? busy : undefined}
                rewindable={sentHere(thread, row.m)}
                actions={actions}
                reuse={reuse}
              />
            )}
          </Fragment>
        ))}
      </div>
      {away && (
        <button className="chat-bottom" data-tip aria-label="Scroll to bottom" onClick={bottom}>
          <WorkIcon name="bottom" />
        </button>
      )}
    </div>
  );
}
