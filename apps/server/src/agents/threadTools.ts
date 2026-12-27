// Tool behavior and wording follow T3 Code's thread and worktree toolkits. See NOTICE.md.
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import {
  attempt,
  io,
  originalError,
  refuse,
  turnOperation,
  type ThreadFailure,
  type TurnCallback,
} from "../threads/threadEffects";
import { threadTool, waitFor } from "./threadTool";
import type { AccountRef } from "@w-code/agents/accounts";
import { accountId } from "@w-code/agents/accounts";
import { EFFORT, type Model } from "@w-code/agents/catalog";
import { cliProviders, heldAccess, providerNames, type Found } from "@w-code/agents/providers";
import type { Provider } from "@w-code/agents";
import { modelPattern } from "@w-code/preferences";
import { snoozeForever } from "@w-code/preferences/snooze";
import { placement } from "@w-code/contracts/placement";
import { firstEmoji, monogramText, projectColors, type ProjectIcon } from "@w-code/contracts/project";
import type { Thread, ThreadGroup } from "@w-code/contracts";
import { completedText } from "@w-code/contracts/transcript";
import type { AgentTool, Caller } from "./agentServer";
import { notDelegate, reach, type Reach } from "./reach";

type Deps = Reach & {
  /** Delayed edits outlive their tool connection, but belong to the host. */
  scope?: Scope.Scope;
  groupsEnabled?: () => boolean;
  providers: () => Promise<Found>;
  models: (provider: Provider, account?: string) => Promise<Model[]>;
  cancel: (thread: string) => void;
  /** Creates a Git worktree on a new branch from the commit checked out in `root`. */
  createWorktree: (root: string, branch: string) => Promise<string>;
  /** Starts a turn in an idle thread. */
  start: TurnCallback<[thread: Thread, prompt: string, from: string], unknown>;
};

const threadField = { type: "string", description: "Default: this thread." } as const;
const actions = [
  "pin",
  "unpin",
  "settle",
  "unsettle",
  "snooze",
  "wake",
  "archive",
  "unarchive",
] as const;
const sections: { [A in (typeof actions)[number]]?: Parameters<typeof placement>[0] } = {
  pin: "Pinned",
  settle: "Settled",
  archive: "Archived",
};
const MAX_ANSWER = 20000;
/** How long the page may take to save the end of a turn. */
const TURN_SAVED = 60_000;
const NAME_LIMIT = 80;

export function threadTools(deps: Deps): AgentTool[] {
  const { edits, running } = deps;
  const at = reach(deps);
  const find = (id: string) => io("find a thread", () => at.find(id));
  const resolveThread = (id: string | undefined, caller: Caller) =>
    io("check thread access", () => at.thread(id, caller));
  const edit = turnOperation("edit a thread", edits.edit);
  const end = turnOperation("wait for a turn", edits.end);
  const saved = turnOperation("wait for the saved turn", edits.saved);
  function* reachOf(
    { thread }: { thread?: string },
    caller: Caller,
  ): Effect.fn.Return<"outside" | "app", ThreadFailure> {
    return thread !== undefined &&
      thread !== caller.thread &&
      deps.rootOf(yield* find(thread)) !== caller.root
      ? "outside"
      : "app";
  }

  /**
   * Runs `change` once the caller's own turn completed and a page saved its end. The user's
   * queued message goes first: `patient` changes wait for it too, and the others are given up.
   */
  const afterTurn = Effect.fn("ThreadTools.afterTurn")(function* (
    caller: Caller,
    patient: boolean,
    change: Effect.Effect<unknown, ThreadFailure>,
  ) {
    const { thread: id } = caller;
    for (;;) {
      const { turn, outcome } = yield* end(id);
      if (turn === caller.turn && outcome !== "completed") return;
      const isSaved = (thread: Thread) =>
        thread.messages.some(
          (message) =>
            message.turnId === turn && (message.role === "error" || message.finishedAt !== undefined),
        );
      const thread = yield* saved(id, isSaved, TURN_SAVED);
      if (!thread) return;
      const busy = running(id) || (!!thread.queue?.length && !thread.queueHeld);
      if (!busy) return yield* change;
      if (!patient) return;
    }
  });
  const later = (caller: Caller, patient: boolean, change: Effect.Effect<unknown, ThreadFailure>) => {
    const work = afterTurn(caller, patient, change).pipe(
      Effect.catch((error) =>
        Effect.sync(() =>
          console.error(
            "Could not finish what an agent asked for at the end of its turn.",
            originalError(error),
          ),
        ),
      ),
    );
    // Subscribe before returning the tool result, even if the caller ends immediately.
    return deps.scope
      ? Effect.forkIn(work, deps.scope, { startImmediately: true })
      : Effect.forkDetach(work, { startImmediately: true });
  };
  /** What each thread is to become at the end of its turn. The last call counts. */
  const endings = new Map<string, "Settled" | "Archived">();

  const movable = Effect.fn("ThreadTools.movable")(function* (id: string | undefined, caller: Caller) {
    const thread = yield* resolveThread(id, caller);
    if (thread.worktree)
      return yield* refuse("That thread already works in a worktree: " + thread.worktree);
    if (thread.archivedAt) return yield* refuse("That thread is archived.");
    if (thread.id !== caller.thread && running(thread.id))
      return yield* refuse("That thread is working. Try again when it is done.");
    return thread;
  });

  function iconOf(text: string, color: (typeof projectColors)[number]): ProjectIcon {
    const emoji = firstEmoji(text);
    if (emoji) return { kind: "emoji", emoji };
    const letters = monogramText(text);
    if (!letters) throw Error("Give an emoji, or one or two letters.");
    return { kind: "monogram", text: letters, color };
  }

  return [
    threadTool({
      name: "rename_thread",
      description: "Rename a thread in W Code.",
      effect: "app",
      fields: { title: { type: "string", maxLength: 100 }, thread: threadField },
      required: ["title"],
      offered: notDelegate,
      *check({ thread }, caller) {
        return yield* resolveThread(thread, caller);
      },
      *run({ title, thread }, caller, signal) {
        const { id } = yield* resolveThread(thread, caller);
        yield* edit(id, () => ({ title: title.trim() }), signal);
        return { thread: id, title: title.trim() };
      },
    }),
    threadTool({
      name: "organize_thread",
      description:
        "Pin, settle (put away as done), snooze or archive a thread, or undo that. Settling or archiving this thread applies when your turn ends. A failed turn or a waiting message of the user leaves it active.",
      effect: "app",
      fields: {
        action: { type: "string", enum: actions },
        thread: threadField,
        until: {
          type: "string",
          description: "For snooze: an ISO time with a time zone. Without it, until someone wakes it.",
        },
      },
      required: ["action"],
      offered: notDelegate,
      *check({ action, thread, until }, caller) {
        const { id } = yield* resolveThread(thread, caller);
        if ((action === "settle" || action === "archive") && id !== caller.thread && running(id))
          return yield* refuse("That thread is working. Try again when it is done, or stop it first.");
        if (until === undefined) return;
        if (action !== "snooze") return yield* refuse("Only snooze takes `until`.");
        if (!/T.*(?:Z|[+-]\d\d:?\d\d)$/.test(until) || !(Date.parse(until) > Date.now()))
          return yield* refuse("Give `until` as an ISO time with a time zone, in the future.");
      },
      *run({ action, thread, until }, caller, signal) {
        const { id } = yield* resolveThread(thread, caller);
        endings.delete(id);
        if (action === "snooze" || action === "wake") {
          const time = until === undefined ? snoozeForever : Date.parse(until);
          yield* edit(id, () => ({ snoozedUntil: action === "snooze" ? time : undefined }), signal);
          return { thread: id, done: action };
        }
        const section = sections[action];
        if (id === caller.thread && (section === "Settled" || section === "Archived")) {
          endings.set(id, section);
          yield* later(
            caller,
            false,
            Effect.gen(function* () {
              if (endings.get(id) !== section) return;
              endings.delete(id);
              yield* edit(id, () => placement(section, Date.now()));
            }),
          );
          return { thread: id, whenTurnEnds: action };
        }
        yield* edit(id, () => placement(section ?? "Active", Date.now()), signal);
        return { thread: id, done: action };
      },
    }),
    threadTool({
      name: "group_threads",
      description:
        "Put threads that share a goal in a group of the sidebar, or take them out of theirs. list_threads shows the groups.",
      effect: "app",
      fields: {
        threads: {
          type: "array",
          items: { type: "string" },
          maxItems: 50,
          description: "Default: this thread.",
        },
        group: {
          type: "string",
          maxLength: NAME_LIMIT,
          description: "The name of a group. A new one is made when none has it. Leave out to ungroup.",
        },
        icon: { type: "string", description: "For a new group: an emoji, or one or two letters." },
        color: { type: "string", enum: projectColors, description: "The color of the letters." },
      },
      offered: (caller) => notDelegate(caller) && (deps.groupsEnabled?.() ?? true),
      *check({ threads, icon, color = "blue" }, caller) {
        for (const id of threads ?? [caller.thread]) yield* resolveThread(id, caller);
        if (icon !== undefined) yield* attempt("validate the group icon", () => iconOf(icon, color));
      },
      *run({ threads, group: name, icon, color = "blue" }, caller, signal) {
        const ids = [...new Set(threads?.length ? threads : [caller.thread])];
        for (const id of ids) yield* resolveThread(id, caller);
        let group: ThreadGroup | undefined;
        if (name?.trim()) {
          const wanted = name.trim();
          group = (yield* io("read threads", () => deps.read())).find(
            (thread) => !thread.archivedAt && thread.group?.name.toLowerCase() === wanted.toLowerCase(),
          )?.group ?? {
            id: crypto.randomUUID(),
            name: wanted,
            ...(icon === undefined
              ? {}
              : { icon: yield* attempt("choose a group icon", () => iconOf(icon, color)) }),
          };
        }
        for (const id of ids) yield* edit(id, () => ({ group }), signal);
        return { threads: ids, group: group?.name ?? null };
      },
    }),
    threadTool({
      name: "set_thread_model",
      description:
        "Change the agent, model or reasoning level of a thread, from its next message on. Its permission mode stays.",
      effect: "app",
      fields: {
        thread: threadField,
        provider: { type: "string", enum: cliProviders },
        model: { type: "string", maxLength: 200, description: "A model ID from list_models." },
        effort: { type: "string", maxLength: 20, description: "A reasoning level the model lists." },
      },
      offered: notDelegate,
      *check({ thread: id, provider, model, effort }, caller) {
        const thread = yield* resolveThread(id, caller);
        if (provider === undefined && model === undefined && effort === undefined)
          return yield* refuse("Give a provider, a model or an effort.");
        const next = provider ?? thread.provider;
        if (next !== thread.provider && !(yield* io("find providers", () => deps.providers()))[next])
          return yield* refuse(providerNames[next] + " is not installed.");
        if (model && !modelPattern.test(model))
          return yield* refuse("Give a model ID from list_models.");
        if (effort && !EFFORT.test(effort))
          return yield* refuse("Give a reasoning level from list_models.");
      },
      *run({ thread: id, ...wanted }, caller, signal) {
        const { id: target, provider: before, account } = yield* resolveThread(id, caller);
        const provider = wanted.provider ?? before;
        const models = yield* io("list models", () =>
          deps.models(provider, provider === before ? account : undefined),
        );
        const changed = yield* edit(
          target,
          (thread) => {
            const same = provider === thread.provider;
            const next: AccountRef = { provider, account: same ? thread.account : undefined };
            const model = wanted.model ?? (same ? thread.model : "");
            const access = heldAccess(provider, thread.access);
            const levels = models.find((item) => item.id === model)?.efforts;
            const effort = wanted.effort ?? thread.effort;
            const known = !levels || levels.some((level) => level.id === effort);
            if (wanted.effort && !known)
              throw Error(
                `${model} has no level ${wanted.effort}. It has: ${levels.map((level) => level.id).join(", ")}.`,
              );
            return {
              ...next,
              model,
              access,
              effort: known && (same || wanted.effort) ? effort : undefined,
              // A session belongs to the account that started it, with the permissions it started with.
              ...((accountId(next) !== accountId(thread) || access !== thread.access) && {
                sessionId: undefined,
              }),
            };
          },
          signal,
        );
        const { model, effort } = changed;
        return { thread: target, provider, ...(model && { model }), ...(effort && { effort }) };
      },
    }),
    threadTool({
      name: "wait_for_thread",
      description:
        "Wait until another thread is done and get its last answer. When the time is up it returns the state so far, and you can call it again. For tasks you delegated, use wait_for_tasks.",
      effect: "read",
      fields: {
        thread: { type: "string" },
        minutes: { type: "integer", minimum: 1, maximum: 120, description: "Default: 30." },
      },
      required: ["thread"],
      offered: notDelegate,
      *run({ thread: id, minutes = 30 }, caller, signal) {
        if (id === caller.thread) return yield* refuse("That is your own thread.");
        yield* find(id);
        const ended = running(id) ? yield* waitFor(end(id), minutes, signal) : undefined;
        yield* attempt("wait for a thread", () => signal.throwIfAborted());
        const thread = yield* find(id);
        const last = thread.messages.at(-1);
        if (ended && Option.isNone(ended)) return { thread: id, title: thread.title, state: "working" };
        const text = last ? completedText(last) : "";
        return {
          thread: id,
          title: thread.title,
          state: "idle",
          ...(ended ? { turn: ended.value.outcome } : last?.role === "error" ? { turn: "failed" } : {}),
          answer:
            text.length > MAX_ANSWER ? text.slice(0, MAX_ANSWER) + "\n… The rest was cut off." : text,
        };
      },
    }),
    threadTool({
      name: "stop_thread",
      description: "Stop the turn that runs in another thread. Only when the user asked for it.",
      effect: reachOf,
      fields: { thread: { type: "string" } },
      required: ["thread"],
      offered: notDelegate,
      *check({ thread: id }, caller) {
        if (id === caller.thread)
          return yield* refuse("That is your own thread. End your turn instead.");
        const thread = yield* resolveThread(id, caller);
        if (thread.agent === "delegate" && thread.parent === caller.thread)
          return yield* refuse("You delegated this task. Stop it with cancel_task.");
        if (!running(id)) return yield* refuse("That thread is not working.");
      },
      *run({ thread: id }) {
        // Cancellation can synchronously publish the end, so register first.
        const ended = yield* Effect.forkChild(end(id), { startImmediately: true });
        yield* attempt("stop the turn", () => deps.cancel(id));
        return { thread: id, turn: (yield* Fiber.join(ended)).outcome };
      },
    }),
    threadTool({
      name: "move_thread_to_worktree",
      description:
        "Move a thread out of the project folder into a new Git worktree on a new branch. The worktree starts from the last commit, so commit first. This thread moves when your turn ends, and then goes on with `next` if you give it.",
      effect: reachOf,
      fields: {
        branch: { type: "string", maxLength: 200, description: "The name of the new branch." },
        thread: threadField,
        next: { type: "string", description: "The message the thread continues with there." },
      },
      required: ["branch"],
      offered: notDelegate,
      *check({ thread }, caller) {
        return yield* movable(thread, caller);
      },
      *run({ branch, thread: id, next }, caller, signal) {
        const thread = yield* movable(id, caller);
        const from = yield* attempt("locate the thread", () => deps.rootOf(thread));
        if (!from) return yield* refuse("The thread's project is no longer open.");
        const worktree = yield* io("create a worktree", () => deps.createWorktree(from, branch));
        // An accepted move of the caller outlives the turn and its tool connection.
        const deferred = thread.id === caller.thread;
        const move = Effect.gen(function* () {
          const chats = (yield* io("read threads", () => deps.read())).filter(
            (item) => item.side && item.parent === thread.id && !item.worktree && !running(item.id),
          );
          // The provider session and the recorded file changes belong to the folder it leaves.
          const [moved] = yield* Effect.forEach(
            [thread, ...chats],
            (item) =>
              edit(
                item.id,
                (before) => ({
                  worktree,
                  sessionId: undefined,
                  forkSession: undefined,
                  resumeSessionAt: undefined,
                  moved: {
                    at: Date.now(),
                    from: [...new Set([...(before.moved?.from ?? []), from])],
                  },
                }),
                deferred ? undefined : signal,
              ),
            { concurrency: "unbounded" },
          );
          if (next?.trim())
            yield* turnOperation("start a follow-up", deps.start)(moved, next, moved.title);
        });
        if (deferred) {
          yield* later(caller, true, move);
          return { worktree, branch, moves: "when your turn ends" };
        }
        yield* move;
        return { worktree, branch, thread: thread.id, moves: "now" };
      },
    }),
  ];
}
