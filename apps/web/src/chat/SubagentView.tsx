import { useEffect, useMemo, useState, type ComponentProps } from "react";
import { ArrowLeft } from "@w-code/icons";
import type { ToolStep } from "@w-code/agents";
import type { Thread } from "@w-code/contracts";
import * as Effect from "effect/Effect";
import { runtime } from "../app/api";
import { followTurnEffect } from "../app/turns";
import { useWorkspace } from "../app/workspace";
import { sideTarget } from "../threads/sideChats";
import { usePreferences } from "../settings/context";
import { sentHere } from "./rewind";
import { SubagentHeading } from "./Subagents";
import { isSubagentEvent, subagentMessages, type SubagentEvent } from "./subagentTimeline";
import { Timeline } from "./Timeline";

/** The events about the subagents of a turn, as they come. */
function useSubagentEvents(id: string, turnId?: string) {
  const { root } = useWorkspace();
  const [events, setEvents] = useState<SubagentEvent[]>([]);
  const [failure, fail] = useState("");
  useEffect(() => {
    if (!turnId) return;
    let frame = 0;
    const all: SubagentEvent[] = [];
    const show = () => {
      frame = 0;
      setEvents(all.slice());
    };
    const stop = runtime.runCallback(
      followTurnEffect({ workspace: root, id, turnId }, (event) => {
        if (!isSubagentEvent(event)) return;
        all.push(event);
        frame ||= requestAnimationFrame(show);
      }).pipe(Effect.catch((error) => Effect.sync(() => fail(error.message)))),
    );
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [root, id, turnId]);
  return { events, failure };
}

/** Which subagent of the thread is open: the calls that lead to it. The next message closes it. */
export function useOpenSubagent({ messages }: Thread) {
  const prompts = messages.filter((message) => message.role === "user").length;
  const { sideThreadOpenTarget } = usePreferences();
  const [open, setOpen] = useState<{ path: string[]; prompts: number; panel: boolean; turn?: string }>();
  return {
    path: open?.prompts === prompts ? open.path : [],
    panel: open?.panel,
    turnId: open?.turn,
    show: (path: string[], alternate?: boolean, turn?: string) =>
      setOpen({
        path,
        prompts,
        // Descending into a nested call and going back both stay in the selected turn.
        turn: path.length > 1 || alternate === undefined ? open?.turn : turn,
        panel:
          alternate === undefined && open
            ? open.panel
            : sideTarget(sideThreadOpenTarget, alternate) === "panel",
      }),
  };
}

/** Everything an agent that the thread's agent started was asked and did. Nobody can answer it. */
export function SubagentView({
  thread,
  turnId,
  path,
  show,
  actions,
  reuse,
  openDiff,
}: {
  thread: Thread;
  turnId?: string;
  path: string[];
  show: (path: string[], alternate?: boolean) => void;
  actions: ComponentProps<typeof Timeline>["actions"];
  reuse: (text: string) => void;
  openDiff?: (turnId: string, step: string) => void;
}) {
  const turn = thread.messages.findLast(
    (message) =>
      (!turnId || message.turnId === turnId) &&
      sentHere(thread, message) &&
      message.steps?.some((step) => step.id === path[0]),
  );
  const { events, failure } = useSubagentEvents(thread.id, turn?.turnId);
  const view = useMemo(() => {
    let call: ToolStep | undefined;
    let { steps, createdAt } = turn ?? {};
    let messages: Thread["messages"] = [];
    for (const [depth, id] of path.entries()) {
      call = steps?.find((step) => step.id === id);
      if (!call?.subagent) return;
      // Only the thread's own agents are recorded with their times.
      if (!depth) createdAt = call.subagent.started;
      else call = { ...call, subagent: { ...call.subagent, finished: undefined } };
      messages = subagentMessages(events, call, { turnId: turn!.turnId, createdAt });
      steps = messages[1].steps;
    }
    return call && { call, thread: { ...thread, messages } };
  }, [turn, events, path, thread]);
  if (!view) return null;
  const { call } = view;
  return (
    <section className="chat-subagent-view" aria-label={"Subagent: " + call.subagent!.title}>
      <div className="row">
        <button autoFocus data-tip aria-label="Back" onClick={() => show(path.slice(0, -1))}>
          <ArrowLeft />
        </button>
        <SubagentHeading state={call.status} title={call.subagent!.title} about={call.subagent!.kind} />
      </div>
      {failure && <p className="muted">Its timeline could not be loaded. {failure}</p>}
      <Timeline
        key={path.join()}
        readOnly
        thread={view.thread}
        busy={call.status === "running" ? "Working…" : ""}
        actions={actions}
        reuse={(text) => reuse(text || view.thread.messages[0].text)}
        openSubagent={(step, alternate) => show([...path, step], alternate)}
        openDiff={turn?.finishedAt ? openDiff : undefined}
      />
    </section>
  );
}
