import { useEffect, useEffectEvent, useState } from "react";
import type { Thread } from "@w-code/contracts";
import type { Workspace } from "../app/workspace";
import { delegatesOf, nativeSubagents } from "./delegates";
import { sentHere } from "./rewind";

type Input = {
  enabled: boolean;
  thread?: Thread;
  workspace?: Workspace;
  threads: Thread[];
  status: Record<string, string>;
  blocked: boolean;
  review: (turn: string) => void;
};

/** Only the visible conversation may offer a panel. A manual choice during
 * the turn also cancels a checkpoint lookup that hasn't returned yet. */
export function useProactivePanels({
  enabled,
  thread,
  workspace,
  threads,
  status,
  blocked,
  review,
}: Input) {
  const [agentHost, setAgentHost] = useState<HTMLElement | null>(null);
  const [manual, showAgents] = useState(false);
  const [dismissed, dismiss] = useState<{ key: string; agents?: string[] }>();
  const last = thread?.messages.at(-1);
  const id = thread?.id;
  const turn = last?.turnId;
  const key = JSON.stringify([id, turn]);
  const active = thread?.active;
  const [place, setPlace] = useState({ id, active });
  if (place.id !== id || place.active !== active) {
    showAgents(false);
    setPlace({ id, active });
    dismiss(place.id === id ? { key } : undefined);
  }
  if (manual && blocked) showAgents(false);
  const visible = enabled && thread && !blocked;
  const agents = visible
    ? [
        ...nativeSubagents(thread)
          .filter((step) => step.status === "running")
          .map((step) => step.id),
        ...delegatesOf(threads, thread.id)
          .filter((child) => status[child.id])
          .map((child) => child.id),
      ]
    : [];
  // An agent finishing should not undo a dismissal. A new agent can reopen the panel.
  const previous = dismissed?.key === key ? dismissed.agents : undefined;
  if (previous && agents.some((id) => !previous.includes(id))) dismiss(undefined);
  const available = visible && dismissed?.key !== key;
  const panel = manual
    ? "agents"
    : !available
      ? undefined
      : agents.length
        ? "agents"
        : thread.pullRequests?.length
          ? "pulls"
          : undefined;
  const completed =
    available &&
    !panel &&
    !status[thread.id] &&
    last?.role === "assistant" &&
    last.finishedAt &&
    sentHere(thread, last)
      ? turn
      : undefined;
  const open = useEffectEvent((owner: string, turnId: string) => {
    if (owner === id && turnId === completed) review(turnId);
  });
  useEffect(() => {
    if (enabled && blocked) dismiss({ key });
    if (!enabled) dismiss(undefined);
  }, [enabled, blocked, key]);
  useEffect(() => {
    if (!workspace || !id || !completed) return;
    let current = true;
    void workspace.call("largeTurnDiff", id, completed).then(
      (large) => {
        if (current && large) open(id, completed);
      },
      () => {
        // Automatic review is optional. The user can still open the turn manually.
      },
    );
    return () => {
      current = false;
    };
  }, [workspace, id, completed]);
  return {
    panel,
    agentHost,
    setAgentHost,
    openAgents: () => showAgents(true),
    close: () => {
      showAgents(false);
      dismiss({ key, agents });
    },
  };
}
