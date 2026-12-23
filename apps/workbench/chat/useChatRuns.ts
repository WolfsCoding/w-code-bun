import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { AgentRequest, AgentReply } from "../../../packages/agents";
import type {
  Thread,
  State,
  FollowUp,
  Message,
  ActiveTurn,
  ProviderStatus,
} from "../../../packages/protocol";
import { appendReplyText, appendSteer } from "../../../packages/protocol/transcript";
import { threadBusy } from "../../../packages/tasks";
import { call, run } from "../api";
import { promptFor, titleSeed } from "../state";
import { attachedFolders, attachmentLabel, attachmentPrompt } from "./attachments";
import { completedText } from "./work";
import { enqueue, nextQueued, removeQueued } from "./queue";
import { threadEffort, threadModel } from "./models";
import { liveModels } from "./useModels";

type Patch = (changes: Partial<Thread> | ((t: Thread) => Partial<Thread>), id?: string) => void;
/**
 * What the composer asks for. While a turn runs, a plain send joins the queue and a steer
 * goes into that turn.
 */
export type SendMode = "send" | "steer";

/** The message as the provider reads it: the text and the attachments. */
function draftPrompt(draft: FollowUp) {
  return [draft.text, ...(draft.attachments ?? []).map(attachmentPrompt)].filter(Boolean).join("\n\n");
}
export function composePrompt(thread: Thread, draft: FollowUp) {
  return promptFor(thread, draftPrompt(draft));
}
const images = (draft: FollowUp) => draft.attachments?.flatMap((a) => (a.image ? [a.image] : []));

export function useChatRuns(
  state: State,
  set: Dispatch<SetStateAction<State>>,
  patch: Patch,
  /** The root of a thread's workspace. Undefined once its project has left the list. */
  rootOf: (thread: Thread) => string | undefined,
  refresh: (root: string) => void,
  report: (error: unknown) => void,
  alert: (id: string, message: string) => void,
  /** Called with a thread that got its first title from the message that started it. */
  started: (thread: Thread, message: string) => void,
  running: ActiveTurn[] = [],
) {
  const [status, activity] = useState<Record<string, string>>({});
  const [requests, updateRequests] = useState<Record<string, AgentRequest[]>>({});
  const active = useRef(new Set<string>());
  // Threads whose turn completed while this window watched. A queue saved without one waits.
  const advance = useRef(new Set<string>());
  // Turns the host started in a thread that was still busy with its last one here.
  const next = useRef(new Map<string, ActiveTurn>());
  // Subscribes to turns the host is still running. No prompt is sent again.
  function follow(turns: ActiveTurn[], threads: Thread[]) {
    for (const turn of turns) {
      const thread = threads.find((t) => t.id === turn.thread);
      if (thread) void launch(thread, { id: turn.id, text: turn.userText }, false, turn);
    }
  }
  useEffect(() => follow(running, state.threads), []);
  async function launch(thread: Thread, draft: FollowUp, queued = false, resume?: ActiveTurn) {
    const { id, provider } = thread;
    // The run names what the composer shows, so the CLI's own configuration cannot pick another.
    const { id: model, model: listed } = threadModel(thread, liveModels());
    const effort = threadEffort(listed, thread.effort);
    const workspace = resume?.workspace ?? rootOf(thread);
    if (resume && active.current.has(id)) next.current.set(id, resume);
    if (!workspace || active.current.has(id) || (thread.settled && !resume)) return;
    const turnId = resume?.id ?? crypto.randomUUID();
    const access = resume?.access ?? thread.access;
    const sessionId = access === thread.access ? thread.sessionId : undefined;
    const attached = [...new Set([...(thread.folders ?? []), ...attachedFolders(draft)])];
    const folders = attached.length ? attached : undefined;
    const now = resume?.started ?? Date.now();
    const user: Message = {
      role: "user",
      text: draft.text,
      files: draft.attachments?.map(attachmentLabel),
      turnId,
      createdAt: now,
    };
    const assistant: Message = { role: "assistant", text: "", turnId, createdAt: now };
    let currentStatus = "";
    function working(text: string) {
      if (currentStatus === text) return;
      currentStatus = text;
      activity((prev) => ({ ...prev, [id]: text }));
    }
    active.current.add(id);
    working("Starting…");
    if (resume)
      patch(
        (t) =>
          t.messages.some((m) => m.turnId === turnId)
            ? {
                messages: t.messages.map((m) =>
                  m.turnId === turnId && m.role === "assistant" ? assistant : m,
                ),
              }
            : {
                // A scheduled task continued this thread.
                updated: now,
                settled: false,
                snoozedUntil: undefined,
                messages: [...t.messages, user, assistant],
              },
        id,
      );
    else {
      const title = titleSeed(user.text);
      if (thread.title === "New thread") started({ ...thread, title }, user.text);
      patch(
        (t) => ({
          ...(queued
            ? { queueHeld: false, queue: t.queue?.filter((item) => item.id !== draft.id) }
            : { draft: "", attachments: [] }),
          title: t.title === "New thread" ? title : t.title,
          updated: now,
          unread: false,
          snoozedUntil: undefined,
          messages: [...t.messages, user, assistant],
          folders,
          sessionId,
          // A rewind point belongs to the session it was recorded in.
          resumeSessionAt: sessionId ? t.resumeSessionAt : undefined,
        }),
        id,
      );
    }
    function reply(update: (message: Message) => Message) {
      patch(
        (t) => ({
          messages: t.messages.map((m) =>
            m.turnId === turnId && m.role === "assistant" ? update(m) : m,
          ),
        }),
        id,
      );
    }
    const providerStatuses: ProviderStatus[] = [];
    let failure = "";
    let refused = false;
    let timing:
      | { startedAt?: number; finishedAt?: number; stoppedByUser?: boolean; messageRecorded?: boolean }
      | undefined;
    try {
      const terminal = await run(
        {
          id,
          workspace,
          project: thread.project,
          turnId,
          provider,
          model,
          effort,
          access,
          sessionId,
          resumeSessionAt: sessionId ? thread.resumeSessionAt : undefined,
          prompt: composePrompt({ ...thread, sessionId }, draft),
          userText: draft.text,
          prepareWorkspace: !thread.messages.length && !sessionId,
          images: images(draft),
          folders,
        },
        (event) => {
          if (event.type === "status") {
            const status = event.value;
            if (status === "running" || status === "done" || status === "reasoning")
              providerStatuses.push(status);
            if (status !== "done") working(status === "reasoning" ? "Thinking" : "Working…");
          }
          if (
            event.type === "session" &&
            access === thread.access &&
            (!resume || resume.provider === thread.provider)
          )
            patch({ sessionId: event.value }, id);
          if (event.type === "text" && event.value) {
            working("Streaming…");
            reply((m) => ({ ...m, ...appendReplyText(m, event) }));
          }
          if (event.type === "steer") reply((m) => ({ ...m, ...appendSteer(m, event.value) }));
          if (event.type === "usage") reply((m) => ({ ...m, usage: event.value }));
          if (event.type === "tool") {
            working("Working…");
            const step = event.value;
            reply((m) => {
              const steps = m.steps ?? [];
              const exists = steps.some((item) => item.id === step.id);
              return {
                ...m,
                steps: exists
                  ? steps.map((item) => (item.id === step.id ? step : item))
                  : [...steps, step],
              };
            });
          }
          if (event.type === "approval" || event.type === "input") {
            working(event.type === "approval" ? "Needs approval" : "Waiting for input");
            updateRequests((prev) => ({ ...prev, [id]: [...(prev[id] ?? []), event.value] }));
            alert(
              id,
              thread.title + (event.type === "approval" ? " needs approval" : " is waiting for input"),
            );
          }
          if (event.type === "resolved") {
            updateRequests((prev) => ({
              ...prev,
              [id]: prev[id]?.filter((item) => item.id !== event.value) ?? [],
            }));
            working("Working…");
          }
        },
        !!resume,
      );
      timing = terminal;
      if (terminal.type === "error") failure = terminal.value || "Agent stopped";
      else advance.current.add(id);
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e);
      refused = !resume && failure === threadBusy;
    } finally {
      const finishedAt = timing?.finishedAt ?? Date.now();
      // A scheduled task took the thread first. The message waits for that turn as a follow-up.
      if (refused)
        patch(
          (t) => ({
            ...enqueue(t, draft, true),
            messages: t.messages.filter((m) => m.turnId !== turnId),
          }),
          id,
        );
      else
        patch(
          (t) => ({
            updated: finishedAt,
            // A session event only says the provider started. Its session ends at the
            // rewind point once it recorded a message of its own. Until then the cursor
            // is sent again, or a plain resume could load the removed turns.
            ...(timing?.messageRecorded ? { resumeSessionAt: undefined } : {}),
            messages: t.messages.flatMap<Message>((m) => {
              if (m.turnId !== turnId || m.role !== "assistant") return [m];
              const steps = m.steps?.map((step) =>
                step.status === "running" ? { ...step, status: "interrupted" as const } : step,
              );
              const done: Message = {
                ...m,
                steps,
                createdAt: timing?.startedAt ?? m.createdAt,
                finishedAt,
              };
              // Match journal recovery. Lifecycle flags carry no work item details.
              const statuses =
                !failure && !steps?.length
                  ? providerStatuses
                  : providerStatuses.filter((status) => status === "reasoning");
              if (statuses.length) done.providerStatuses = statuses;
              if (!failure) return [{ ...done, text: completedText(done) }];
              return [
                ...(m.text || steps?.length || m.workMessages?.length ? [done] : []),
                {
                  role: "error",
                  text: failure,
                  turnId,
                  createdAt: finishedAt,
                  stoppedByUser: !!timing?.stoppedByUser,
                },
              ];
            }),
          }),
          id,
        );
      active.current.delete(id);
      updateRequests((prev) => ({ ...prev, [id]: [] }));
      if (!refused) {
        set((s) => ({
          ...s,
          threads: s.threads.map((t) => (t.id === id ? { ...t, unread: s.current !== id } : t)),
        }));
        alert(id, thread.title + (failure ? " failed" : " finished"));
      }
      working("");
      refresh(workspace);
      const later = next.current.get(id);
      next.current.delete(id);
      if (later && later.id !== turnId) follow([later], [thread]);
    }
  }
  useEffect(() => {
    for (const t of state.threads) {
      if (status[t.id] || !advance.current.delete(t.id)) continue;
      const next = nextQueued(t);
      if (next) void launch(t, next, true);
    }
  }, [state.threads, status]);

  function send(t: Thread, how: SendMode = "send") {
    const draft: FollowUp = { id: crypto.randomUUID(), text: t.draft, attachments: t.attachments };
    if (!draft.text.trim() || t.settled) return;
    if (how === "steer" && active.current.has(t.id)) {
      patch({ draft: "", attachments: [] }, t.id);
      void steer(t.id, draft);
      return;
    }
    if (active.current.has(t.id) || t.queue?.length) {
      patch((prev) => ({ ...enqueue(prev, draft), draft: "", attachments: [] }), t.id);
      return;
    }
    void launch(t, draft);
  }
  // The journal records the message when the provider was sent it, and the stream shows it there.
  async function steer(id: string, draft: FollowUp) {
    let sent = false;
    try {
      sent = await call("steer", id, {
        text: draft.text,
        // The running turn already has the conversation.
        prompt: draftPrompt(draft),
        images: images(draft),
      });
    } catch (error) {
      report(error);
    }
    if (sent) return;
    // The turn ended first, so nothing was sent. The message is next in line instead, and
    // starts now when that turn is already over here too.
    if (!active.current.has(id)) advance.current.add(id);
    patch((prev) => enqueue(prev, draft, true), id);
  }
  /**
   * Sends a queued follow-up without waiting for a turn to complete: the first one, or `item`.
   * It goes into the running turn, or starts one.
   */
  function sendQueued(t: Thread, item?: string) {
    const draft = item ? t.queue?.find((queued) => queued.id === item) : t.queue?.[0];
    if (!draft?.text.trim() || t.settled) return;
    if (!active.current.has(t.id)) {
      void launch(t, draft, true);
      return;
    }
    patch((prev) => removeQueued(prev, draft.id), t.id);
    void steer(t.id, draft);
  }
  async function respond(id: string, requestId: string, answer: AgentReply) {
    try {
      if (!(await call("respond", id, requestId, answer)))
        throw Error("This request is no longer active.");
    } catch (error) {
      report(error);
    }
  }
  return { status, requests, send, sendQueued, respond, follow };
}
