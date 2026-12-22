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
import { appendReplyText } from "../../../packages/protocol/transcript";
import { call, run } from "../api";
import { promptFor, titleSeed, createThread } from "../state";
import { completedText } from "./work";

type Patch = (changes: Partial<Thread> | ((t: Thread) => Partial<Thread>), id?: string) => void;

export function composePrompt(thread: Thread, draft: FollowUp) {
  const files = (draft.attachments ?? [])
    .filter((file) => file.text !== undefined)
    .map((file) => "Attached file " + JSON.stringify(file.name) + ":\n" + file.text);
  const prompt = [
    draft.plan ? "Plan only. Do not edit files. Propose steps and verification." : "",
    draft.text,
    ...files,
  ]
    .filter(Boolean)
    .join("\n\n");
  return promptFor(thread, prompt);
}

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
  // Promotion is intentionally in memory. Persisted queues require explicit resume on reload.
  const advance = useRef(new Set<string>());
  // Subscribes to turns the host is still running. No prompt is sent again.
  function follow(turns: ActiveTurn[], threads: Thread[]) {
    for (const turn of turns) {
      const thread = threads.find((t) => t.id === turn.thread);
      if (thread) void launch(thread, { id: turn.id, text: turn.userText }, false, turn);
    }
  }
  useEffect(() => follow(running, state.threads), []);
  async function launch(
    thread: Thread,
    draft: FollowUp,
    queued = false,
    resume?: ActiveTurn,
    readOnly = false,
  ) {
    const { id, provider, model, effort } = thread;
    const workspace = resume?.workspace ?? rootOf(thread);
    if (!workspace || active.current.has(id) || (thread.settled && !resume)) return;
    const turnId = resume?.id ?? crypto.randomUUID();
    const access = resume?.access ?? (draft.plan || readOnly ? "read-only" : thread.access);
    const sessionId = access === thread.access ? thread.sessionId : undefined;
    const now = resume?.started ?? Date.now();
    const user: Message = {
      role: "user",
      text: draft.text,
      files: draft.attachments?.map((a) => a.name),
      plan: draft.plan,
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
        (t) => ({
          messages: t.messages.map((m) =>
            m.turnId === turnId && m.role === "assistant" ? assistant : m,
          ),
        }),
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
    let timing:
      | { startedAt?: number; finishedAt?: number; stoppedByUser?: boolean; messageRecorded?: boolean }
      | undefined;
    try {
      const terminal = await run(
        {
          id,
          workspace,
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
          images: draft.attachments?.flatMap((a) => (a.image ? [a.image] : [])),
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
      else if (!resume) advance.current.add(id);
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e);
    } finally {
      const finishedAt = timing?.finishedAt ?? Date.now();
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
      set((s) => ({
        ...s,
        threads: s.threads.map((t) => (t.id === id ? { ...t, unread: s.current !== id } : t)),
      }));
      alert(id, thread.title + (failure ? " failed" : " finished"));
      working("");
      refresh(workspace);
    }
  }
  useEffect(() => {
    for (const t of state.threads) {
      if (status[t.id] || !advance.current.delete(t.id)) continue;
      if (!t.queueHeld && t.queue?.length) void launch(t, t.queue[0], true);
    }
  }, [state.threads, status]);

  function send(t: Thread, compare = false, queued = false) {
    const current: FollowUp = {
      id: crypto.randomUUID(),
      text: t.draft,
      attachments: t.attachments,
      plan: t.plan,
    };
    const draft = queued ? t.queue?.[0] : current;
    if (!draft?.text.trim() || t.settled) return;
    if (active.current.has(t.id) || (!queued && t.queue?.length)) {
      if (!compare && !queued)
        patch((prev) => ({ queue: [...(prev.queue ?? []), draft], draft: "", attachments: [] }), t.id);
      return;
    }
    if (!compare) {
      void launch(t, draft, queued);
      return;
    }
    const other = createThread(t.provider === "codex" ? "claude" : "codex", t, t);
    other.model = "";
    other.title = "Compare · " + titleSeed(draft.text);
    set((s) => ({ ...s, threads: [other, ...s.threads] }));
    // Two agents share the checkout, so a comparison only reads.
    void launch(t, draft, false, undefined, true);
    void launch(other, draft, false, undefined, true);
  }
  async function respond(id: string, requestId: string, answer: AgentReply) {
    try {
      if (!(await call("respond", id, requestId, answer)))
        throw Error("This request is no longer active.");
    } catch (error) {
      report(error);
    }
  }
  return { status, requests, send, respond, follow };
}
