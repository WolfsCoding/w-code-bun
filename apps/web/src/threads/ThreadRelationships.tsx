// Adapted from T3 Code's ThreadRelationshipsControl and ThreadDetailsSection.
import { useEffect, useRef, useState } from "react";
import { Bot, ChevronDown, ChevronRight, GitFork, PanelRight, Plus, Square } from "@w-code/icons";
import type { Thread } from "@w-code/contracts";
import type { ToolStep } from "@w-code/agents";
import { delegateState, type recordedSubagents } from "../chat/delegates";
import { liveDuration } from "../chat/work";
import { alternateClick } from "./sideChats";
import type { ThreadDetail } from "./ThreadDetails";

export type NativeDetails = {
  history: ReturnType<typeof recordedSubagents>;
  open: (id: string, alternate: boolean, turn: string) => void;
};

export type Relationship = {
  key: string;
  state: ToolStep["status"] | "waiting" | "idle";
  agent?: boolean;
  started?: number;
  finished?: number;
  stop?: () => void;
};

export function relationshipSections({
  thread,
  threads,
  delegates,
  sides,
  status,
  waiting,
  select,
  open,
  cancel,
  native,
}: {
  thread: Thread;
  threads: Thread[];
  delegates: Thread[];
  sides: Thread[];
  status: Record<string, string>;
  waiting: (id: string) => boolean;
  select: (id: string) => void;
  open: (id: string, alternate?: boolean) => void;
  cancel: (id: string) => void;
  native?: NativeDetails;
}): ThreadDetail[][] {
  const related = threads.filter(
    (t) =>
      !t.archivedAt &&
      !t.side &&
      (t.id === thread.parent || (t.parent === thread.id && t.agent !== "delegate")),
  );
  function row(t: Thread, kind: "fork" | "agent" | "side"): ThreadDetail {
    const agent = kind === "agent";
    const busy = !!status[t.id];
    const timing = agent ? delegateState(t, busy) : undefined;
    return {
      id: kind === "side" ? "sideChats" : "lineage",
      label: t.title,
      icon:
        kind === "fork" ? (
          <GitFork />
        ) : (
          <img alt="" className="provider" src={"/" + t.provider + ".svg"} />
        ),
      run: () => (kind === "fork" ? select(t.id) : open(t.id)),
      alternate: kind === "fork" ? undefined : () => open(t.id, true),
      relationship: {
        ...timing,
        key: t.id,
        agent,
        state: waiting(t.id) ? "waiting" : (timing?.state ?? (busy ? "running" : "idle")),
        stop: agent && busy ? () => cancel(t.id) : undefined,
      },
    };
  }
  const lineage = [...related.map((t) => row(t, "fork")), ...delegates.map((t) => row(t, "agent"))];
  if (native)
    for (const { id, turn, status, subagent } of native.history) {
      lineage.push({
        id: "lineage",
        label: subagent.title,
        icon: <img alt="" className="provider" src={"/" + thread.provider + ".svg"} />,
        run: () => native.open(id, false, turn),
        alternate: () => native.open(id, true, turn),
        relationship: {
          key: JSON.stringify([turn, id]),
          agent: true,
          state: status,
          started: subagent.started,
          finished: subagent.finished,
        },
      });
    }
  return [lineage, sides.map((t) => row(t, "side"))];
}

const labels = {
  running: "Running",
  waiting: "Waiting",
  completed: "Done",
  interrupted: "Stopped",
  failed: "Failed",
  idle: "Idle",
};

function RelationshipList({ rows, close }: { rows: ThreadDetail[]; close?: () => void }) {
  const [limit, setLimit] = useState(6);
  const list = useRef<HTMLUListElement>(null);
  const [now, tick] = useState(Date.now);
  const live = rows.some(
    (row) => row.relationship?.state === "running" && row.relationship.started !== undefined,
  );
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);
  if (!rows.length) return null;
  return (
    <>
      <ul className="th-relations scroll" tabIndex={-1} aria-label="Related threads" ref={list}>
        {rows.slice(0, limit).map(({ label, icon, relationship, run, alternate }) => {
          const { key, state, started, finished, stop } = relationship!;
          const time =
            state === "running" || (state === "completed" && finished)
              ? liveDuration(started, finished ?? now)
              : undefined;
          const visit = (action: () => void) => {
            close?.();
            action();
          };
          return (
            <li className="th-detail" data-status={state} key={key}>
              <button
                data-tip={label + " · " + labels[state]}
                onClick={(e) => visit(alternate && alternateClick(e) ? alternate : run)}
                onAuxClick={(e) => {
                  if (e.button === 1 && alternate) visit(alternate);
                }}
              >
                <span className="th-relation-icon">{icon}</span>
                <span className="clip" dir="auto">
                  {label}
                </span>
                <span className="th-detail-hint" aria-label={labels[state]}>
                  {time ?? labels[state]}
                </span>
              </button>
              {stop && (
                <button
                  className="th-stop"
                  data-tip="Stop subagent"
                  aria-label={"Stop " + label}
                  onClick={stop}
                >
                  <Square />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > limit && (
        <div className="th-detail">
          <button
            onClick={() => {
              if (rows.length <= limit + 12) list.current?.focus({ preventScroll: true });
              setLimit(limit + 12);
            }}
          >
            <Plus />
            Show {Math.min(12, rows.length - limit)} more
          </button>
        </div>
      )}
    </>
  );
}

export function ThreadRelationships({
  rows,
  panel,
  toggle,
  close,
}: {
  rows: ThreadDetail[];
  panel: boolean;
  toggle?: () => void;
  close?: () => void;
}) {
  const [expanded, expand] = useState(false);
  const side = rows[0].id === "sideChats";
  const active: ThreadDetail[] = [];
  const previous: ThreadDetail[] = [];
  for (const row of rows) {
    const { state, agent } = row.relationship!;
    if (agent && state !== "running" && state !== "waiting") previous.push(row);
    else active.push(row);
  }
  const running = active.filter((row) => row.relationship?.state === "running").length;
  const failed = previous.filter((row) => row.relationship?.state === "failed").length;
  const title = side ? "Side chats" : "Lineage";
  return (
    <section aria-label={title}>
      <div className="th-detail-heading">
        <h3>
          {title}
          {running > 0 && " · " + running + " running"}
        </h3>
        {toggle && rows.some((row) => row.relationship?.agent) && (
          <button
            data-tip
            aria-label={panel ? "Close subagents panel" : "Open subagents in panel"}
            aria-expanded={panel}
            onClick={() => {
              close?.();
              toggle();
            }}
          >
            <PanelRight />
          </button>
        )}
      </div>
      <RelationshipList rows={active} close={close} />
      {previous.length > 0 && (
        <>
          <div className="th-detail">
            <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
              <Bot />
              <span className="clip fill">Previous agents</span>
              {!!failed && <span className="th-failed">{failed} failed</span>}
              {!expanded && <span className="th-detail-hint">{previous.length}</span>}
              {expanded ? <ChevronDown /> : <ChevronRight />}
            </button>
          </div>
          {expanded && <RelationshipList rows={previous} close={close} />}
        </>
      )}
    </section>
  );
}
