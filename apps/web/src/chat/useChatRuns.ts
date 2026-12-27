import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { AgentRequest, AgentReply, ToolStep } from "@w-code/agents";
import { accountId } from "@w-code/agents/accounts";
import { optionsFor } from "@w-code/agents/modelOptions";
import type {
  Thread,
  State,
  FollowUp,
  Message,
  ActiveTurn,
  Project,
  ProviderStatus,
} from "@w-code/contracts";
import {
  appendReplyText,
  appendSteer,
  attachedNames,
  CONTINUE_PROMPT,
} from "@w-code/contracts/transcript";
import { plainMentions } from "@w-code/contracts/mentions";
import { placement } from "@w-code/contracts/placement";
import { wouldEndCommands } from "@w-code/contracts/background";
import { threadBusy } from "@w-code/tasks";
import type { ThreadNews } from "../ui/Notices";
import { call, run } from "../app/api";
import { isClosed, promptFor, titleSeed } from "../app/state";
import { sidePrompt, sideRun } from "../threads/sideChats";
import { attachedFolders, attachmentPrompt, hasContent } from "./attachments";
import { expandMentions } from "./mentions";
import { completedText, waitingForCommand } from "./work";
import { afterLimit, resumeTime, type LimitRules } from "./limitStop";
import { enqueue, nextQueued, removeQueued } from "./queue";
import { threadEffort, threadModel } from "./models";
import { liveModels } from "./useModels";
import { wholeMessages } from "./turnSteps";
import { updateSteps } from "./toolGroups";

type Patch = (changes: Partial<Thread> | ((t: Thread) => Partial<Thread>), id?: string) => void;
/**
 * What the composer asks for. While a turn runs, a plain send joins the queue and a steer
 * goes into that turn. "compact" shortens the agent's session first, and the message follows.
 */
export type SendMode = "send" | "steer" | "compact";
/** What the user answers a request with. Secrets go to the host alone, by name. */
export type RequestAnswer = AgentReply | { secrets: Record<string, string> };

/** T3 Code's text for a message that holds only files. */
const filesOnly =
  "[User attached one or more files without additional text. Respond using the conversation context and the attached files.]";
const images = (draft: FollowUp) =>
  draft.attachments?.flatMap((a) => (a.image ? [a.file ?? a.image] : []));
const unsettled = (t: Thread) => (t.settled ? placement("Active", Date.now()) : {});

export function useChatRuns(
  state: State,
  set: Dispatch<SetStateAction<State>>,
  patch: Patch,
  /** The root of a thread's workspace. Undefined once its project has left the list. */
  rootOf: (thread: Thread) => string | undefined,
  /** Called with a thread whose turn ended, to read what it changed in its workspace. */
  refresh: (root: string, id: string) => void,
  report: (error: unknown) => void,
  /** The outcome goes on where the title ends. */
  alert: (id: string, title: string, outcome: string, news: ThreadNews) => void,
  /** Called with a thread that got its first title from the message that started it. */
  started: (thread: Thread, message: string) => void,
  /** Whether a usage limit that stops a thread snoozes it, and whether it goes on by itself then. */
  limitRules: (thread: Thread) => LimitRules,
  running: ActiveTurn[] = [],
  /** The threads whose turn the last close of the app cut short, and which go on now. */
  cutShort: string[] = [],
  projects: Project[] = [],
  /** Called with a thread whose turn completed and left nothing queued. */
  completed?: (thread: Thread) => void,
) {
  /** The message as the provider reads it: the text, what it mentions and the attachments. */
  const draftPrompt = (draft: FollowUp) =>
    [
      expandMentions(draft.text, state.threads, projects) ||
        (draft.attachments?.every(({ comment }) => comment === undefined) && filesOnly),
      ...(draft.attachments ?? []).map(attachmentPrompt),
    ]
      .filter(Boolean)
      .join("\n\n");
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
      if (thread) void launch(thread, { id: turn.id, text: turn.userText }, "draft", turn);
    }
  }
  /**
   * Goes on with a turn that ended early, or with what `prompt` says. The composer and the queue
   * keep what they hold.
   */
  function resume(thread: Thread, prompt = CONTINUE_PROMPT) {
    void launch(thread, { id: crypto.randomUUID(), text: prompt }, "app");
  }
  useEffect(() => {
    follow(running, state.threads);
    for (const thread of state.threads) if (cutShort.includes(thread.id)) resume(thread);
  }, []);
  async function launch(
    thread: Thread,
    draft: FollowUp,
    from: "draft" | "queue" | "app" = "draft",
    resume?: ActiveTurn,
  ) {
    const { id, provider, account } = thread;
    // The run names what the composer shows, so the CLI's own configuration cannot pick another.
    const { id: model, model: listed } = threadModel(thread, liveModels());
    const effort = threadEffort(listed, thread.effort);
    const workspace = resume?.workspace ?? rootOf(thread);
    if (resume && active.current.has(id)) next.current.set(id, resume);
    if (!workspace || active.current.has(id) || (isClosed(thread) && !resume)) return;
    // Two pages can both send the next queued message. With its id the second joins the first.
    const turnId = resume?.id ?? (from === "queue" ? draft.id : crypto.randomUUID());
    const access = resume?.access ?? thread.access;
    const own = { ...thread, sessionId: thread.fresh ? undefined : thread.sessionId };
    const { sessionId, forkSession, resumeSessionAt, messages } =
      thread.side && !thread.fresh
        ? sideRun(
            own,
            state.threads.find((t) => t.id === thread.parent),
          )
        : own;
    // A side chat without a session sends its parent's messages first.
    const source = (thread.side && thread.parent) || id;
    const text = draftPrompt(draft);
    const attached = [...new Set([...(thread.folders ?? []), ...attachedFolders(draft)])];
    const folders = attached.length ? attached : undefined;
    const now = resume?.started ?? Date.now();
    const user: Message = {
      role: "user",
      text: draft.text,
      ...(draft.attachments?.length ? { attachments: draft.attachments } : {}),
      ...(thread.fresh || resume?.fresh ? { fresh: true } : {}),
      ran: { provider, account, model },
      turnId,
      createdAt: now,
    };
    const shownText = draft.text || attachedNames(draft.attachments);
    const assistant: Message = { role: "assistant", text: "", turnId, createdAt: now };
    // Match the first card in the composer even when parallel work keeps sending progress.
    const asking = new Map<string, string>();
    let currentStatus = "";
    function working(progress = "Working…") {
      const text = asking.values().next().value ?? progress;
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
      const title = titleSeed(shownText);
      if (thread.title === "New thread") started({ ...thread, title }, plainMentions(shownText));
      patch(
        (t) => ({
          ...unsettled(t),
          ...(from === "queue"
            ? { queueHeld: false, queue: t.queue?.filter((item) => item.id !== draft.id) }
            : from === "draft"
              ? { draft: "", attachments: [] }
              : {}),
          resumeAtReset: undefined,
          title: t.title === "New thread" ? title : t.title,
          updated: now,
          unread: false,
          snoozedUntil: undefined,
          messages: [...t.messages.filter((m) => m.turnId !== turnId), user, assistant],
          folders,
          fresh: undefined,
          left: undefined,
          sessionId,
          forkSession: sessionId ? forkSession : undefined,
          // A rewind point belongs to the session it was recorded in.
          resumeSessionAt: sessionId ? resumeSessionAt : undefined,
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
    // A replay can deliver hundreds of tool events in the same task. Patch
    // the thread once, flushing before text/steers anchor to a step count.
    let tools = new Map<string, ToolStep>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function flushTools() {
      if (!tools.size) return;
      clearTimeout(timer);
      const batch = tools;
      tools = new Map();
      reply((m) => ({ ...m, steps: updateSteps(m.steps, batch) }));
    }
    const providerStatuses: ProviderStatus[] = [];
    const told = new Set<string>();
    let failure = "";
    let refused = false;
    let limit: Message["limit"];
    let timing:
      | { startedAt?: number; finishedAt?: number; stoppedByUser?: boolean; messageRecorded?: boolean }
      | undefined;
    try {
      // A session has the conversation. Without one it goes along, with what the commands printed.
      const whole = sessionId || thread.fresh || resume ? messages : await wholeMessages(messages);
      const prompt = promptFor({ ...thread, id: source, sessionId, messages: whole }, text);
      const terminal = await run(
        {
          id,
          workspace,
          project: thread.project,
          turnId,
          provider,
          account,
          model,
          effort,
          agentOptions: thread.agentOptions,
          ...optionsFor(listed, thread),
          access,
          fresh: thread.fresh,
          sessionId,
          forkSession: sessionId ? forkSession : undefined,
          resumeSessionAt: sessionId ? resumeSessionAt : undefined,
          prompt: thread.side ? sidePrompt(prompt, { sessionId, forkSession }) : prompt,
          userText: shownText,
          prepareWorkspace: !thread.messages.length && !sessionId,
          images: images(draft),
          folders,
        },
        (event) => {
          if (event.type !== "tool") flushTools();
          if (event.type === "status") {
            const status = event.value;
            if (status === "running" || status === "done" || status === "reasoning")
              providerStatuses.push(status);
            if (status === "queued") working("Queued");
            else if (status !== "done")
              working(
                status === "reasoning"
                  ? "Thinking"
                  : status === "compacting" || status === "contextCompaction"
                    ? "Compacting context…"
                    : status === "waiting"
                      ? waitingForCommand
                      : "Working…",
              );
          }
          if (event.type === "context")
            reply((m) => ({ ...m, context: { ...m.context, ...event.value } }));
          if (event.type === "limit") limit = event.value;
          if (event.type === "session" && (!resume || accountId(resume) === accountId(thread)))
            patch(
              (t) => ({
                sessionId: event.value,
                forkSession: t.sessionId === event.value ? t.forkSession : undefined,
              }),
              id,
            );
          if (event.type === "text" && event.value) {
            working("Streaming…");
            reply((m) => ({ ...m, ...appendReplyText(m, event) }));
          }
          if (event.type === "steer")
            reply((m) => ({ ...m, ...appendSteer(m, event.value, undefined, event.attachments) }));
          if (event.type === "usage") reply((m) => ({ ...m, usage: event.value }));
          if (event.type === "goal") reply((m) => ({ ...m, goal: event.value }));
          if (event.type === "tasks") reply((m) => ({ ...m, tasks: event.value }));
          // A subagent's steps stay in the journal and out of the thread's own work.
          if (event.type === "tool" && !event.value.agent) {
            working("Working…");
            if (!tools.size) timer = setTimeout(flushTools, 0);
            tools.set(event.value.id, event.value);
          }
          if (event.type === "approval" || event.type === "input") {
            updateRequests((prev) => ({ ...prev, [id]: [...(prev[id] ?? []), event.value] }));
            const request = event.value.id;
            const wants = event.type === "approval" ? " needs approval" : " is waiting for input";
            asking.set(request, event.type === "approval" ? "Needs approval" : "Waiting for input");
            working();
            // A replayed turn brings its answered requests again, each with its answer behind it.
            setTimeout(() => {
              if (!asking.has(request) || told.has(request)) return;
              told.add(request);
              alert(id, thread.title, wants, "asks");
            }, 250);
          }
          if (event.type === "resolved") {
            asking.delete(event.value);
            updateRequests((prev) => ({
              ...prev,
              [id]: prev[id]?.filter((item) => item.id !== event.value) ?? [],
            }));
            working();
          }
        },
        !!resume,
        // The connection dropped, and the whole turn comes again.
        () => {
          clearTimeout(timer);
          tools.clear();
          reply(() => assistant);
          asking.clear();
          updateRequests((prev) => ({ ...prev, [id]: [] }));
          providerStatuses.length = 0;
          limit = undefined;
          working("Starting…");
        },
      );
      timing = terminal;
      if (terminal.type === "error") failure = terminal.value || "Agent stopped";
      else advance.current.add(id);
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e);
      refused = !resume && [threadBusy, wouldEndCommands].includes(failure);
    } finally {
      flushTools();
      const finishedAt = timing?.finishedAt ?? Date.now();
      if (failure === wouldEndCommands) {
        report(failure);
        // Everything is as it was before the message, which is back in the composer or the queue.
        const { fresh, sessionId, forkSession, resumeSessionAt, folders } = thread;
        patch(
          (t) => ({
            ...{ fresh, sessionId, forkSession, resumeSessionAt, folders },
            ...(from === "draft" && !t.draft
              ? { draft: draft.text, attachments: draft.attachments ?? [] }
              : from === "app"
                ? {}
                : { ...enqueue(t, draft, true), queueHeld: true }),
            messages: t.messages.filter((m) => m.turnId !== turnId),
          }),
          id,
        );
      }
      // A scheduled task took the thread first. The message waits for that turn as a follow-up.
      else if (refused)
        patch(
          (t) => ({
            ...(from === "app" ? {} : enqueue(t, draft, true)),
            messages: t.messages.filter((m) => m.turnId !== turnId),
          }),
          id,
        );
      else
        patch(
          (t) => ({
            updated: finishedAt,
            // Someone who stops the agent does not want the next change to start it again.
            ...(timing?.stoppedByUser ? { watching: undefined } : {}),
            // A session event only says the provider started. Its session ends at the
            // rewind point once it recorded a message of its own. Until then the cursor
            // is sent again, or a plain resume could load the removed turns.
            ...(timing?.messageRecorded ? { resumeSessionAt: undefined } : {}),
            ...(failure && limit ? afterLimit(limit, limitRules(thread), finishedAt) : {}),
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
                  ...(limit ? { limit } : {}),
                },
              ];
            }),
          }),
          id,
        );
      active.current.delete(id);
      asking.clear();
      updateRequests((prev) => ({ ...prev, [id]: [] }));
      if (!refused) {
        set((s) => ({
          ...s,
          threads: s.threads.map((t) => (t.id === id ? { ...t, unread: s.current !== id } : t)),
        }));
        const outcome = !failure ? " finished" : limit ? " reached its usage limit" : " failed";
        if (!timing?.stoppedByUser) alert(id, thread.title, outcome, failure ? "failed" : "done");
      }
      working("");
      refresh(workspace, id);
      const later = next.current.get(id);
      next.current.delete(id);
      if (later && later.id !== turnId) follow([later], [thread]);
    }
  }
  useEffect(() => {
    for (const t of state.threads) {
      if (status[t.id] || !advance.current.delete(t.id)) continue;
      const next = nextQueued(t);
      if (!next) completed?.(t);
      // Only the user's own message brings a settled thread back.
      else if (!t.settled) void launch(t, next, "queue");
    }
  }, [state.threads, status]);
  const [checked, check] = useState(0);
  useEffect(() => {
    const waiting = state.threads.flatMap((thread) => {
      const time = status[thread.id] || !rootOf(thread) ? undefined : resumeTime(thread);
      return time ? [{ thread, time }] : [];
    });
    if (!waiting.length) return;
    const wait = Math.min(...waiting.map((item) => item.time)) - Date.now();
    // At most a minute, because a timer stands still while the computer sleeps.
    const timer = setTimeout(
      () => {
        for (const { thread, time } of waiting) if (time <= Date.now()) resume(thread);
        check(Date.now());
      },
      Math.min(60_000, Math.max(0, wait)),
    );
    return () => clearTimeout(timer);
  }, [state.threads, status, checked]);

  function send(t: Thread, how: SendMode = "send") {
    const draft: FollowUp = { id: crypto.randomUUID(), text: t.draft, attachments: t.attachments };
    if (!hasContent(draft.text, draft.attachments) || isClosed(t)) return;
    if (how === "steer" && active.current.has(t.id)) {
      patch({ draft: "", attachments: [] }, t.id);
      void steer(t.id, draft);
      return;
    }
    const idle = !active.current.has(t.id) && !t.queue?.length;
    if (!idle || how === "compact") {
      patch(
        (prev) => ({ ...unsettled(prev), ...enqueue(prev, draft), draft: "", attachments: [] }),
        t.id,
      );
      if (idle) void launch(t, { id: crypto.randomUUID(), text: "/compact" }, "app");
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
        attachments: draft.attachments,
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
    if (!draft || !hasContent(draft.text, draft.attachments) || isClosed(t)) return;
    if (!active.current.has(t.id)) {
      void launch(t, draft, "queue");
      return;
    }
    patch((prev) => removeQueued(prev, draft.id), t.id);
    void steer(t.id, draft);
  }
  /** Starts a turn that the user did not type. It leaves their draft alone. */
  function wake(id: string, text: string, change: (t: Thread) => Partial<Thread>) {
    advance.current.add(id);
    patch((t) => ({ ...change(t), ...enqueue(t, { id: crypto.randomUUID(), text }) }), id);
  }
  async function respond(id: string, requestId: string, answer: RequestAnswer) {
    try {
      const taken =
        "secrets" in answer
          ? call("respondSecret", id, requestId, answer.secrets)
          : call("respond", id, requestId, answer);
      if (!(await taken)) throw Error("This request is no longer active.");
    } catch (error) {
      // The card shows it beside what was typed.
      if ("secrets" in answer) throw error;
      report(error);
    }
  }
  return { status, requests, send, sendQueued, wake, respond, follow, resume };
}
