import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Bot,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleSlash,
  ExternalLink,
  ListTree,
  LoaderCircle,
  ShieldAlert,
  Square,
} from "@w-code/icons";
import type { AgentRequest, ToolStep } from "@w-code/agents";
import type { SubagentWork as Work } from "@w-code/agents/activity";
import type { Thread } from "@w-code/contracts";
import { alternateClick } from "../threads/sideChats";
import { Request } from "./Controls";
import { delegateState, nativeSubagents, subagentSummary, type recordedSubagents } from "./delegates";
import { modelName } from "./models";
import { sentHere } from "./rewind";
import { toolLabel } from "./toolGroups";
import type { ReplyActions } from "./reply/ReplyMarkdown";
import type { RequestAnswer } from "./useChatRuns";
import { useLiveModels } from "./useModels";
import { liveDuration } from "./work";

type State = ToolStep["status"] | "waiting";
const icons = {
  running: LoaderCircle,
  waiting: ShieldAlert,
  completed: CircleCheck,
  failed: CircleAlert,
  interrupted: CircleSlash,
};
const words = {
  running: "Working",
  waiting: "Waiting for you",
  completed: "Done",
  failed: "Failed",
  interrupted: "Stopped",
};
export type DelegateActions = {
  /** The threads working on a task of this one. */
  threads: Thread[];
  requests: Record<string, AgentRequest[]>;
  open: (id: string, alternate?: boolean) => void;
  cancel: (id: string) => void;
  respond: (id: string, request: string, answer: RequestAnswer) => Promise<void>;
};

export function SubagentHeading({
  state,
  title,
  about,
  time,
}: {
  state: State;
  title: string;
  about?: string;
  time?: string;
}) {
  const Icon = icons[state];
  return (
    <>
      <Icon
        aria-label={words[state]}
        data-status={state}
        className={state === "running" ? "spin" : ""}
      />
      <span className="clip">{title}</span>
      <span className="fill clip chat-queue-note">{[about, time].filter(Boolean).join(" · ")}</span>
    </>
  );
}

/** The latest steps of an agent that Claude Code or Codex started, and what it answered. */
export function SubagentWork({ work, open }: { work: Work; open?: (alternate: boolean) => void }) {
  if (!open && !work.steps.length && !work.result)
    return <p className="muted">Its work is not reported.</p>;
  return (
    <>
      {open && (
        <button
          className="chat-subagent-open"
          onClick={(e) => open(alternateClick(e))}
          onAuxClick={(e) => {
            if (e.button === 1) open(true);
          }}
        >
          <ListTree aria-hidden />
          Open timeline
        </button>
      )}
      {work.steps.length > 0 && (
        <ul className="chat-subagent-steps">
          {work.steps.map((step) => {
            const { verb, detail } = toolLabel(step, step.status === "running");
            return (
              <li key={step.id} className="clip" data-status={step.status}>
                {verb} {detail}
              </li>
            );
          })}
        </ul>
      )}
      {work.result && <pre>{work.result}</pre>}
    </>
  );
}

/** The agents working for this thread: its delegated threads and those its own agent started. */
export function Subagents({
  panel,
  history,
  thread,
  status,
  delegates: { threads, requests, open, cancel, respond },
  openNative,
  actions,
}: {
  panel?: HTMLElement | null;
  history: ReturnType<typeof recordedSubagents>;
  thread: Thread;
  status: Record<string, string>;
  delegates: DelegateActions;
  /** Opens the timeline of an agent the thread's own agent started with this step. */
  openNative: (step: string, alternate?: boolean, turn?: string) => void;
  actions: ReplyActions;
}) {
  const [chosen, choose] = useState<boolean>();
  const live = useLiveModels();
  const reply = thread.messages.findLast((message) => message.role === "assistant");
  const recorded = !!reply && sentHere(thread, reply);
  const native =
    panel && history.length
      ? history
      : nativeSubagents(thread).map((step) => ({ ...step, turn: recorded ? reply.turnId : undefined }));
  const delegates = threads.map((child) => ({
    child,
    ...delegateState(child, !!status[child.id]),
    asks: requests[child.id]?.[0],
  }));
  const states: State[] = [
    ...delegates.map(({ state, asks }) => (asks ? "waiting" : state)),
    ...native.map((step) => step.status),
  ];
  const active = states.some((state) => state === "running" || state === "waiting");
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  if (!states.length) return null;
  const shown = chosen ?? active;
  const time = (started?: number, finished?: number) =>
    liveDuration(started, Math.max(finished ?? now, started ?? 0));
  const rows: ReactNode[] = [
    ...delegates.map(({ child, state, started, finished, asks }) => (
      <div key={child.id} className="row">
        <button
          className="row fill"
          data-tip="Open thread"
          onClick={(e) => open(child.id, alternateClick(e))}
          onAuxClick={(e) => {
            if (e.button === 1) open(child.id, true);
          }}
        >
          <SubagentHeading
            state={asks ? "waiting" : state}
            title={child.title}
            about={modelName(child, live)}
            time={time(started, finished)}
          />
          <ExternalLink aria-hidden />
        </button>
        {state === "running" && (
          <button data-tip aria-label={"Stop " + child.title} onClick={() => cancel(child.id)}>
            <Square />
          </button>
        )}
      </div>
    )),
    ...native.map(({ id, turn, status, subagent: work }) => (
      // The list folds when all are done, but not under someone who reads one.
      <details
        key={JSON.stringify([turn, id])}
        onToggle={(event) => event.currentTarget.open && choose(true)}
      >
        <summary className="row">
          <SubagentHeading
            state={status}
            title={work.title}
            about={work.kind}
            time={status === "running" || work.finished ? time(work.started, work.finished) : undefined}
          />
          <ChevronRight aria-hidden />
        </summary>
        <SubagentWork
          work={work}
          open={turn ? (alternate) => openNative(id, alternate, turn) : undefined}
        />
      </details>
    )),
  ];
  return (
    <>
      {delegates.map(
        ({ child, asks }) =>
          asks && (
            <section key={asks.id} className="chat-subagent-request" aria-label={"From " + child.title}>
              <p className="row muted">
                <Bot aria-hidden />
                <span className="clip">{child.title}</span>
              </p>
              <Request
                request={asks}
                respond={(request, reply) => respond(child.id, request, reply)}
                cancel={() => cancel(child.id)}
                actions={actions}
              />
            </section>
          ),
      )}
      {panel ? (
        createPortal(rows, panel)
      ) : (
        <section className="chat-banner chat-queue chat-subagents scroll" aria-label="Subagents">
          <button className="row" aria-expanded={shown} onClick={() => choose(!shown)}>
            <Bot aria-hidden />
            <strong>Subagents</strong>
            <span className="fill chat-queue-note">{subagentSummary(states)}</span>
            <ChevronRight aria-hidden />
          </button>
          {shown && rows}
        </section>
      )}
    </>
  );
}
