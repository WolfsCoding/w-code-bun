import {
  Fragment,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  ArrowDown,
  Bot,
  Brain,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleStop,
  Eraser,
  Eye,
  FileCode,
  FileSymlink,
  GitFork,
  Globe,
  Hammer,
  Link,
  LoaderCircle,
  MessagesSquare,
  PanelRightOpen,
  Pencil,
  Redo2,
  Rewind,
  RotateCcw,
  Search,
  SquarePen,
  Terminal,
  Wrench,
} from "@w-code/icons";
import type { Message, Thread } from "@w-code/contracts";
import { CONTINUE_PROMPT } from "@w-code/contracts/transcript";
import type { ToolStep } from "@w-code/agents";
import { usePreferences } from "../settings/context";
import { promptLink } from "../threads/promptLinks";
import { upcoming } from "../usage/LimitsTab";
import { ChangeCounts } from "./ChangeCounts";
import { CommandOutput, TurnContext } from "./CommandOutput";
import { DiffRow } from "./Diffs";
import { limitReset } from "./limitStop";
import { Handoff } from "./Handoff";
import { SentAttachments, type View } from "./AttachmentChips";
import { Minimap } from "./Minimap";
import { inset } from "./turns";
import {
  initialCount,
  keepPlace,
  placeIn,
  placeOf,
  scrollTopFor,
  timelinePage,
  type Place,
} from "./readingPlace";
import { isClosed } from "../app/state";
import { clock } from "../app/time";
import { useWorkspace } from "../app/workspace";
import { Answered } from "./Answered";
import { isPending, openText, shownWork, streamedMessage } from "./display";
import { Copy } from "./reply/Copy";
import { Find } from "./reply/FindBar";
import { Visuals } from "./reply/Frame";
import { onGrown } from "./reply/grown";
import { Highlighted } from "./reply/Highlighted";
import { projectPath } from "./reply/paths";
import { QuoteSelection } from "./reply/QuoteSelection";
import { useQuoteSources } from "./reply/quotes";
import { ReplyMarkdown, type ReplyActions } from "./reply/ReplyMarkdown";
import { sentHere } from "./rewind";
import { SubagentWork } from "./Subagents";
import { handoffs } from "./switches";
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
  commandText,
  isPreparation,
  isUserStop,
  liveActivity,
  liveCommand,
  liveDuration,
  stepDetails,
  transcriptRows,
  workDuration,
} from "./work";

type Actions = ReplyActions & {
  fork: (through?: number) => void;
  /** Opens the thread whose agent sent a message. Undefined when it is gone. */
  openSender?: (id: string) => (() => void) | undefined;
  view: View;
  /** Called when the reply a quote is from is not in this conversation. */
  quoteMissing: () => void;
  onReviewTurn?: (turnId: string, step?: string) => void;
  /** Saves whether edits start with their diff open. */
  setChatDiffs: (show: boolean) => void;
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
  mixed: Hammer,
  edit: SquarePen,
  read: Eye,
  search: Search,
  web: Globe,
  bottom: ArrowDown,
  command: Terminal,
  failed: CircleAlert,
  stopped: CircleStop,
  subagent: Bot,
  tool: Wrench,
  thinking: Brain,
};
function WorkIcon({ name, failed }: { name: keyof typeof workIcons | "app"; failed?: boolean }) {
  const look = {
    className: "chat-work-icon",
    ...(failed && { "data-failed": true, role: "img", "aria-label": "Tool call failed" }),
  };
  if (name === "app") return <span {...look} data-app />;
  const Icon = workIcons[name];
  return <Icon {...look} />;
}

/** A long path loses the end of its folders, not the name of the file. */
function FileName({ path, verb, className = "" }: { path: string; verb?: string; className?: string }) {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
  return (
    <span className={"chat-path fill " + className}>
      <span className="clip">
        {verb && verb + " "}
        {path.slice(0, at)}
      </span>
      <span className="clip">{path.slice(at)}</span>
    </span>
  );
}

type StepProps = { step: ToolStep; live?: boolean; grouped?: boolean };
function StepLabel({ step, live }: StepProps) {
  const { root } = useWorkspace();
  const failed = step.status === "failed";
  if (step.subagent)
    return (
      <>
        <WorkIcon name="subagent" failed={failed} />
        <span className="chat-label clip fill">
          {step.subagent.kind ?? "Subagent"} {step.subagent.title}
        </span>
      </>
    );
  const kind = isPreparation(step) ? "tool" : toolKind(step);
  const running = step.status === "running";
  if (kind === "command") {
    const display = commandText(step.detail ?? "");
    const state = running ? "Running · " : failed ? "Failed · " : "";
    return (
      <>
        <WorkIcon name="command" failed={failed} />
        <span className="chat-label clip fill">
          {step.about ? state + step.about : live ? liveCommand(display, running) : display || step.name}
        </span>
      </>
    );
  }
  if (failed || !isPreparation(step)) {
    const { icon, verb, detail } = toolLabel(step, live && running);
    const files = icon === "edit" && step.changes?.length ? step.changes : [{ path: detail }];
    return (
      <>
        <WorkIcon name={icon} failed={failed} />
        {icon === "read" || icon === "edit" ? (
          <FileName
            className="chat-label"
            verb={verb}
            path={files.map(({ path }) => projectPath(path, root) ?? path).join(", ")}
          />
        ) : (
          <span className="chat-label clip fill">
            {verb} {detail}
          </span>
        )}
        {step.changes && <ChangeCounts changes={step.changes} />}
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

/** T3 Code's ShellCommandBlock: the original shell input with what it printed below. */
function Shell({ step }: { step: ToolStep }) {
  return (
    <div className="chat-shell">
      <div className="chat-shell-command">
        <span aria-hidden>$</span>
        <pre className="scroll">
          <Highlighted text={step.detail!} path="command.sh" />
        </pre>
        {!!step.exitCode && <span className="chat-exit">exit {step.exitCode}</span>}
      </div>
      <CommandOutput step={step} />
    </div>
  );
}

function Step(props: StepProps) {
  const { step, grouped } = props;
  const [opened, setOpened] = useState(false);
  const turn = useContext(TurnContext);
  const command = !isPreparation(step) && toolKind(step) === "command";
  // The path or query is already in the label. Only offer a disclosure for additional data.
  const details = isPreparation(step) || command ? stepDetails(step) : step.output;
  const label = <StepLabel {...props} />;
  const rowClass = "chat-activity";
  const title = step.status === "interrupted" ? "Interrupted" : grouped ? step.status : undefined;
  if (step.subagent)
    return (
      <details className="chat-step" data-status={step.status}>
        <summary className={rowClass} data-tip={title}>
          {label}
          <ChevronRight />
        </summary>
        <SubagentWork work={step.subagent} open={turn && ((alternate) => turn.openSubagent(step.id, alternate))} />
      </details>
    );
  const [changed] = (step.status === "completed" && step.changes) || [];
  if (turn && changed) {
    const run = turn.diffOf(changed.path, step.id);
    return (
      <DiffRow
        of={{ step: step.id }}
        className="chat-step"
        rowClass={rowClass}
        action={run && { label: "Open diff", icon: <PanelRightOpen />, run }}
      >
        {label}
        <ChevronRight />
      </DiffRow>
    );
  }
  if (!details)
    return (
      <div className={"chat-step " + rowClass} data-status={step.status} data-tip={title ?? step.output}>
        {label}
      </div>
    );
  return (
    <details
      className="chat-step"
      data-status={step.status}
      onToggle={(event) => setOpened(event.currentTarget.open)}
    >
      <summary
        className={rowClass}
        data-tip={title}
        // The click comes before the step opens, so what it shows is there in the same frame.
        onClick={() => setOpened(true)}
      >
        {label}
        <ChevronRight />
      </summary>
      {opened && (command && step.detail ? <Shell step={step} /> : <pre>{details}</pre>)}
    </details>
  );
}

const thinkingLabel = (
  <>
    <WorkIcon name="thinking" />
    <span className="chat-label">Thinking</span>
  </>
);

type GroupProps = { steps: ToolStep[]; current?: ToolStep; busy?: string };
function GroupLabel({ steps, current, busy }: GroupProps) {
  // The agent reads the result of a tool that worked before it says that it thinks.
  const { status } = current ?? {};
  if (status === "failed" || (status === "completed" && busy !== "Working…")) return thinkingLabel;
  if (current) return <StepLabel step={current} live />;
  const { icon, text } = summarizeTools(steps);
  const failed = steps.some((step) => step.status === "failed");
  return (
    <>
      <WorkIcon name={icon} />
      <span className="clip" aria-label={failed ? text + ", tool call failed" : undefined}>
        {text}
      </span>
    </>
  );
}

/** The steps of a group in a box of their own, which stays at the end while the agent adds some. */
function Operations({ steps, live }: { steps: ToolStep[]; live: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    if (live && following.current) box.current!.scrollTop = box.current!.scrollHeight;
  }, [live, steps.length]);
  return (
    <div
      className="chat-operations"
      ref={box}
      onScroll={({ currentTarget: at }) => {
        following.current = at.scrollHeight - at.clientHeight - at.scrollTop < 8;
      }}
    >
      {steps.map((step) => (
        <Step key={step.id} step={step} grouped />
      ))}
    </div>
  );
}

function ToolGroup({
  steps,
  busy,
  liveIds,
  expanded,
}: {
  steps: ToolStep[];
  busy?: string;
  liveIds: ReadonlySet<string>;
  expanded: Set<string>;
}) {
  const id = steps[0].id;
  const current = steps.findLast((step) => liveIds.has(step.id));
  // A long thread has thousands of steps, and nearly all of their groups stay closed.
  const [opened, setOpened] = useState(expanded.has(id));
  return (
    <details
      className="chat-tool-group"
      open={expanded.has(id)}
      onToggle={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.currentTarget.open) {
          expanded.add(id);
          setOpened(true);
        } else expanded.delete(id);
      }}
    >
      <summary
        className="chat-activity"
        data-live={!!current}
        // The click comes before the group opens, so its steps are there in the same frame.
        onClick={() => setOpened(true)}
      >
        <GroupLabel {...{ steps, current, busy }} />
      </summary>
      {opened && <Operations steps={steps} live={!!current} />}
    </details>
  );
}

function Work({
  actions,
  arriving,
  items,
  message,
  busy,
  liveIds,
  fold,
  stop,
}: {
  actions: Actions;
  arriving: boolean;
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
              <small className="chat-steer-mark" data-tip="Steered the running turn">
                <Redo2 />
                Steer
              </small>
              {batch.attachments && <SentAttachments items={batch.attachments} view={actions.view} />}
              <div className="chat-bubble">
                <ReplyMarkdown written text={batch.text} actions={actions} />
              </div>
            </div>
          ) : !Array.isArray(batch) ? (
            <div className="chat-work-message" data-commentary={batch.commentary} key={"message-" + i}>
              <ReplyMarkdown text={batch.text} actions={actions} arriving={arriving && !!busy} />
            </div>
          ) : batch[0].asked ? (
            <Answered key={batch[0].id} asked={batch[0].asked} actions={actions} />
          ) : needsToolGroup(batch, liveIds) ? (
            <ToolGroup
              key={batch[0].id}
              steps={batch}
              expanded={expanded.current}
              {...{ busy, liveIds }}
            />
          ) : (
            <Step key={batch[0].id} step={batch[0]} live={liveIds.has(batch[0].id)} />
          ),
        )}
        {notice}
      </div>
    ) : null;
  }
  if (busy === "Queued") return <div className="chat-status">Queued</div>;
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
/** Whether a reply got no more text for as long as T3 Code waits before it shows an open paragraph. */
function usePause(message: Message, streaming: boolean) {
  const [paused, pause] = useState<Message>();
  useEffect(() => {
    if (!streaming) return;
    const timer = setTimeout(() => pause(message), 800);
    return () => clearTimeout(timer);
  }, [message, streaming]);
  return streaming && paused === message;
}

const Row = memo(function Row({
  m: message,
  thread,
  index,
  busy,
  fold,
  terminal,
  rewindable,
  readOnly,
  openSubagent,
  openDiff,
  actions,
  reuse,
}: {
  m: Message;
  thread: string;
  index: number;
  busy?: string;
  fold: boolean;
  terminal?: Message;
  rewindable: boolean;
  readOnly?: boolean;
  openSubagent: (step: string, alternate?: boolean) => void;
  openDiff?: (turnId: string, step: string) => void;
  actions: Actions;
  reuse: (text: string, before?: number) => void;
}) {
  const { root, open, onReviewTurn } = actions;
  const preferences = usePreferences();
  const { toolCalls } = preferences;
  const shown = useRef("");
  const paused = usePause(message, busy === "Streaming…");
  const m = streamedMessage(message, paused ? "Working…" : busy, preferences, shown.current);
  shown.current = openText(m);
  // What is there when the thread opens does not fade in, even when more follows.
  const [opened] = useState(message);
  const arriving = message !== opened;
  const [expand, toggle] = useState(false);
  // The list would move down with every step of a running turn.
  const changes = Map.groupBy(
    (!busy && m.steps?.flatMap((s) => (s.status === "completed" && s.changes) || [])) || [],
    (change) => change.path,
  );
  const { turnId } = message;
  const reviewable = !!openDiff && !!message.finishedAt;
  const ws = useWorkspace();
  const finished = !!message.finishedAt;
  const recorded = useMemo(() => {
    if (!rewindable || !turnId) return;
    /** The rows of a finished turn share one answer. */
    const shared = <T,>(ask: () => Promise<T>) => {
      let answer: Promise<T> | undefined;
      return () => (finished ? (answer ??= ask()) : ask());
    };
    return {
      id: thread,
      turnId,
      openSubagent,
      diffOf: (path: string, step: string) =>
        reviewable && projectPath(path, root) ? () => openDiff(turnId, step) : undefined,
      patches: shared(() => ws.call("turnPatches", thread, turnId)),
      changes: shared(() => ws.call("turnChanges", thread, turnId)),
    };
  }, [rewindable, thread, turnId, finished, reviewable, root, ws, openSubagent, openDiff]);
  // The files of a turn sent elsewhere are recorded with the other thread or folder.
  const openSender = m.fromThread ? actions.openSender?.(m.fromThread) : undefined;
  const review =
    rewindable && !readOnly && m.turnId && m.finishedAt && onReviewTurn
      ? () => onReviewTurn(m.turnId!)
      : undefined;
  function errorRow(message: Message, at: number) {
    const stopped = isUserStop(message);
    const { limit } = message;
    const resetsAt = limitReset(message);
    return (
      <div
        className={
          "chat-error chat-activity " +
          (stopped ? "chat-stopped" : limit ? "failed chat-limited" : "failed")
        }
      >
        <WorkIcon name={stopped ? "stopped" : "failed"} />
        {limit ? (
          <span className="fill">
            Usage limit reached.
            {resetsAt && ` Retry after ${upcoming(resetsAt, Date.now(), preferences.timeFormat)}.`}
          </span>
        ) : (
          <>
            <span>{stopped ? "Stopped" : "Failed"}</span>
            <span className="fill">{stopped ? "Stopped by user" : message.text}</span>
          </>
        )}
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
  const link = user && promptLink(m.text);
  const pending = isPending(busy);
  const followed =
    m.answerStepIndex !== undefined &&
    (m.answerStepIndex < (m.steps?.length ?? 0) || m.answerWorkIndex !== undefined);
  const inlineAnswer = !!m.text && toolCalls !== "zen" && (!!busy || !fold) && followed;
  const items = orderedWork(m, inlineAnswer);
  // Text that is held back has not arrived yet for the reader.
  const held = busy === "Streaming…" && (toolCalls === "zen" || !shown.current);
  const activity = held ? "Working…" : busy;
  const { liveIds, ...live } = liveActivity(items, activity, !!m.text && !inlineAnswer);
  const visible = shownWork(items, toolCalls);
  const thinking =
    live.thinking ||
    (liveIds.size > 0 && !visible.some((item) => "status" in item && liveIds.has(item.id)));
  const stepsOnly = (!busy || pending) && !m.text && items.length && !changes.size;
  const long = user && (m.text.length > 750 || m.text.split("\n").length > 8);
  const at = m.finishedAt ?? m.createdAt;
  const { usage } = m;
  const time = at && (
    <time
      data-tip={
        usage &&
        `${(usage.input + usage.output).toLocaleString()} tokens · ${usage.input.toLocaleString()} input · ${usage.output.toLocaleString()} output`
      }
    >
      {clock(at, preferences.timeFormat)}
    </time>
  );
  return (
    <article
      className={user ? "chat-user" : stepsOnly ? "chat-agent chat-steps-only" : "chat-agent"}
      data-message={index}
    >
      {!user && (
        <TurnContext value={recorded}>
          <Work
            actions={actions}
            arriving={arriving}
            items={items}
            message={m}
            busy={activity}
            liveIds={liveIds}
            fold={fold}
            stop={stopped && notice}
          />
        </TurnContext>
      )}
      <Visuals steps={message.steps} addToDraft={reuse} />
      {!stopped && notice}
      {user && m.attachments && <SentAttachments items={m.attachments} view={actions.view} />}
      {user ? (
        <div className="chat-bubble" hidden={!m.text && !m.files?.length && m.from === undefined}>
          {m.files?.map((file, i) => (
            <div className="row" key={i}>
              <FileCode />
              {file}
            </div>
          ))}
          {m.from !== undefined ? (
            <details className="chat-from">
              <summary>
                <MessagesSquare />
                <span className="chat-from-sender">
                  From{" "}
                  {openSender ? (
                    <button className="chat-link clip" onClick={openSender}>
                      {m.from}
                    </button>
                  ) : (
                    <span className="clip">{m.from}</span>
                  )}
                </span>
                <span className="chat-from-text clip fill">{m.text.trim().split("\n", 1)[0]}</span>
                <ChevronDown />
              </summary>
              <ReplyMarkdown written className="scroll" text={m.text} actions={actions} />
            </details>
          ) : (
            <div className={long && !expand ? "folded" : ""}>
              <ReplyMarkdown written text={m.text} actions={actions} />
            </div>
          )}
          {long && m.from === undefined && (
            <button onClick={() => toggle(!expand)}>{expand ? "Show less" : "Show full message"}</button>
          )}
        </div>
      ) : (
        m.text &&
        !inlineAnswer && (
          // An answer other work followed was on screen in between it.
          <ReplyMarkdown
            className="answer"
            text={m.text}
            actions={actions}
            arriving={arriving && !followed}
          />
        )
      )}
      {changes.size > 0 && toolCalls !== "zen" && (
        <TurnContext value={recorded}>
          <details className="chat-changes" open>
            <summary>
              {changes.size} file{changes.size !== 1 ? "s" : ""} changed
              <ChevronRight />
            </summary>
            <button
              type="button"
              className="chat-changes-toggle"
              onClick={() => actions.setChatDiffs(!preferences.chatDiffs)}
            >
              {preferences.chatDiffs ? "Hide diffs" : "Show diffs"}
            </button>
            {Array.from(changes, ([path, list]) => {
              const relative = projectPath(path, root);
              const deleted = list.at(-1)!.kind === "delete";
              const added = !deleted && list.some(({ kind }) => kind === "add");
              return (
                <DiffRow
                  key={path}
                  of={{ path }}
                  className="chat-changed-file"
                  action={
                    relative && !deleted
                      ? { label: "Open file", icon: <FileSymlink />, run: () => open(relative) }
                      : review && { label: "Review turn", icon: <PanelRightOpen />, run: review }
                  }
                >
                  <ChevronRight />
                  <FileName path={relative ?? path} />
                  {(added || deleted) && <small>{added ? "New" : "Deleted"}</small>}
                  <ChangeCounts changes={list} />
                </DiffRow>
              );
            })}
          </details>
        </TurnContext>
      )}
      {thinking && <div className="chat-status chat-thinking">{thinkingLabel}</div>}
      {!busy && (
        <div className="chat-meta">
          {user && time}
          {m.text && <Copy text={m.text} />}
          {link && <Copy text={link} title="Copy prompt link" icon={<Link />} />}
          {user ? (
            <>
              <button data-tip aria-label="Use in draft" onClick={() => reuse("", index + 1)}>
                <RotateCcw />
              </button>
              {rewindable && !readOnly && actions.rewind && (
                <>
                  {(m.text.trim() || !!m.attachments?.length) && (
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
            !readOnly && (
              <button data-tip aria-label="Fork from here" onClick={() => actions.fork(index)}>
                <GitFork />
              </button>
            )
          )}
          {review && (
            <button data-tip aria-label="Review turn" onClick={review}>
              <PanelRightOpen />
            </button>
          )}
          {!user && time}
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
  openSubagent,
  openDiff,
  readOnly,
  end,
  children,
}: {
  thread: Thread;
  busy: string;
  actions: Actions;
  reuse: (text: string, before?: number) => void;
  openSubagent: (step: string, alternate?: boolean) => void;
  openDiff?: (turnId: string, step: string) => void;
  /** Set for a subagent's timeline, which has no turns of its own to go back to. */
  readOnly?: boolean;
  /** Goes below the last message. */
  end?: ReactNode;
  /** Lies over the conversation, which keeps its place meanwhile. */
  children?: ReactNode;
}) {
  const { openAtLastMessage } = usePreferences();
  const latest = useRef({ openSubagent, openDiff });
  latest.current = { openSubagent, openDiff };
  // A row draws again when one of its functions changes, so they stay the same ones.
  const [opens] = useState(() => ({
    subagent: (step: string, alternate?: boolean) => latest.current.openSubagent(step, alternate),
    diff: (turnId: string, step: string) => latest.current.openDiff?.(turnId, step),
  }));
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const top = useRef(0);
  const [away, setAway] = useState(false);
  /** Where the thread opened, until something else scrolls. What loads late can grow above it. */
  const opened = useRef<Place>(undefined);
  const [count, show] = useState(() =>
    readOnly ? timelinePage : initialCount(thread.id, thread.messages.length),
  );
  const start = Math.max(0, thread.messages.length - count);
  const load = (from: number) => show(thread.messages.length - from);
  const { messages } = thread;
  useQuoteSources({ log, messages, start, load, missing: actions.quoteMissing });
  useLayoutEffect(() => {
    const el = log.current!;
    const last = Array.from(el.querySelectorAll<HTMLElement>(".chat-user")).at(-1);
    opened.current =
      (readOnly ? undefined : placeOf(thread.id)) ??
      (openAtLastMessage && last ? { index: Number(last.dataset.message), offset: 0 } : undefined);
    reopen(el);
    if (readOnly) return;
    return () => keepPlace(thread.id, pinned.current ? undefined : placeIn(el));
  }, []);
  function reopen(el: HTMLDivElement) {
    const target = opened.current && scrollTopFor(el, opened.current);
    if (target === undefined) return;
    el.scrollTop = target;
    updatePosition(el);
  }
  function jump(index: number) {
    const el = log.current!;
    const hidden = index < start;
    if (hidden) flushSync(() => show(thread.messages.length - index));
    const target = scrollTopFor(el, { index, offset: -inset });
    if (target === undefined) return;
    // A reply that streams in would stop a smooth scroll halfway.
    const smooth = !hidden && !busy && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ top: target, behavior: smooth ? "smooth" : "instant" });
    if (!smooth) updatePosition(el);
  }
  const prompts = thread.messages.filter((m) => m.role === "user").length;
  const sent = useRef(prompts);
  useLayoutEffect(() => {
    if (prompts > sent.current) bottom();
    sent.current = prompts;
  }, [prompts]);
  const visible = transcriptRows(thread.messages, start);
  const { at: handedOver, pending } = handoffs(thread);
  function updatePosition(el: HTMLDivElement) {
    top.current = el.scrollTop;
    pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop < 36;
    setAway(!pinned.current);
  }
  function bottom() {
    const el = log.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      top.current = el.scrollTop;
    }
    pinned.current = true;
    setAway(false);
  }
  function scrolled(el: HTMLDivElement) {
    if (el.scrollTop !== top.current) opened.current = undefined;
    // The event of our own scroll can come after more text. Only going up leaves the end, even by
    // a little: the next text would pull a slow scroll back.
    const up = el.scrollTop < top.current;
    if (!pinned.current || up) updatePosition(el);
    if (up) pinned.current = el.scrollHeight - el.clientHeight - el.scrollTop < 2;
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
    const ignore = onGrown(el, () => (pinned.current ? bottom() : reopen(el)));
    return () => {
      ignore();
      observer.disconnect();
      el.removeEventListener("toggle", toggled, true);
    };
  }, []);
  return (
    <div className="chat-stream fill">
      <div
        className="chat-log scroll"
        ref={log}
        inert={!!children}
        role="log"
        aria-live="off"
        aria-label="Conversation"
        onScroll={(e) => scrolled(e.currentTarget)}
      >
        {start > 0 && (
          <button
            className="earlier"
            onClick={() => {
              const el = log.current!;
              const before = el.scrollHeight;
              show(count + timelinePage);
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
              <div className="chat-status chat-divider" role="separator">
                <Eraser />
                New session
              </div>
            )}
            {handedOver.has(row.index) && <Handoff from={handedOver.get(row.index)!} to={row.m.ran!} />}
            {row.m.role === "user" && row.m.text === CONTINUE_PROMPT ? (
              <div className="chat-status chat-divider" role="separator">
                <Redo2 />
                Continued where it left off
              </div>
            ) : (
              <Row
                {...row}
                thread={thread.id}
                busy={row.index === thread.messages.length - 1 ? busy : undefined}
                rewindable={sentHere(thread, row.m)}
                readOnly={readOnly}
                openSubagent={opens.subagent}
                openDiff={openDiff && opens.diff}
                actions={actions}
                reuse={reuse}
              />
            )}
          </Fragment>
        ))}
        {pending && <Handoff from={pending} to={thread} pending />}
        {end}
      </div>
      {!children && !readOnly && <Minimap {...{ log, start, jump, messages }} />}
      {!children && (
        <Find
          thread={thread.id}
          log={log}
          messages={thread.messages}
          busy={busy}
          start={start}
          load={(from) => show(thread.messages.length - from)}
        />
      )}
      {!isClosed(thread) && <QuoteSelection log={log} quote={reuse} />}
      {away && !children && (
        <button className="chat-bottom" data-tip aria-label="Scroll to bottom" onClick={bottom}>
          <WorkIcon name="bottom" />
        </button>
      )}
      {children}
    </div>
  );
}
