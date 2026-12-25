// Tool behavior and wording follow T3 Code's thread and worktree toolkits. See NOTICE.md.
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
import type { TurnEnd } from "../threads/threadEdits";
import { agentTool, type AgentTool, type Caller } from "./agentServer";
import { notDelegate, reach, type Reach } from "./reach";

type Deps = Reach & {
  providers: () => Promise<Found>;
  models: (provider: Provider, account?: string) => Promise<Model[]>;
  cancel: (thread: string) => void;
  /** Creates a Git worktree on a new branch from the commit checked out in `root`. */
  createWorktree: (root: string, branch: string) => Promise<string>;
  /** Starts a turn in an idle thread. */
  start: (thread: Thread, prompt: string, from: string) => Promise<unknown>;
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
  const elsewhere = async (id: string | undefined, caller: Caller) =>
    id !== undefined && id !== caller.thread && deps.rootOf(await at.find(id)) !== caller.root;

  /**
   * Runs `change` once the caller's own turn completed and a page saved its end. The user's
   * queued message goes first: `patient` changes wait for it too, and the others are given up.
   */
  async function afterTurn(caller: Caller, patient: boolean, change: () => Promise<unknown>) {
    const { thread: id } = caller;
    for (;;) {
      const { turn, outcome } = await edits.end(id);
      if (turn === caller.turn && outcome !== "completed") return;
      const isSaved = (thread: Thread) =>
        thread.messages.some(
          (message) =>
            message.turnId === turn && (message.role === "error" || message.finishedAt !== undefined),
        );
      const thread = await edits.saved(id, isSaved, TURN_SAVED);
      if (!thread) return;
      const busy = running(id) || (!!thread.queue?.length && !thread.queueHeld);
      if (!busy) return change();
      if (!patient) return;
    }
  }
  const later = (caller: Caller, patient: boolean, change: () => Promise<unknown>) =>
    void afterTurn(caller, patient, change).catch((error) =>
      console.error("Could not finish what an agent asked for at the end of its turn.", error),
    );
  /** What each thread is to become at the end of its turn. The last call counts. */
  const endings = new Map<string, "Settled" | "Archived">();

  async function movable(id: string | undefined, caller: Caller) {
    const thread = await at.thread(id, caller);
    if (thread.worktree) throw Error("That thread already works in a worktree: " + thread.worktree);
    if (thread.archivedAt) throw Error("That thread is archived.");
    if (thread.id !== caller.thread && running(thread.id))
      throw Error("That thread is working. Try again when it is done.");
    return thread;
  }

  function iconOf(text: string, color: (typeof projectColors)[number]): ProjectIcon {
    const emoji = firstEmoji(text);
    if (emoji) return { kind: "emoji", emoji };
    const letters = monogramText(text);
    if (!letters) throw Error("Give an emoji, or one or two letters.");
    return { kind: "monogram", text: letters, color };
  }

  return [
    agentTool({
      name: "rename_thread",
      description: "Rename a thread in W Code.",
      effect: "app",
      fields: { title: { type: "string", maxLength: 100 }, thread: threadField },
      required: ["title"],
      offered: notDelegate,
      check: ({ thread }, caller) => at.thread(thread, caller),
      async run({ title, thread }, caller) {
        const { id } = await at.thread(thread, caller);
        await edits.edit(id, () => ({ title: title.trim() }));
        return { thread: id, title: title.trim() };
      },
    }),
    agentTool({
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
      async check({ action, thread, until }, caller) {
        const { id } = await at.thread(thread, caller);
        if ((action === "settle" || action === "archive") && id !== caller.thread && running(id))
          throw Error("That thread is working. Try again when it is done, or stop it first.");
        if (until === undefined) return;
        if (action !== "snooze") throw Error("Only snooze takes `until`.");
        if (!/T.*(?:Z|[+-]\d\d:?\d\d)$/.test(until) || !(Date.parse(until) > Date.now()))
          throw Error("Give `until` as an ISO time with a time zone, in the future.");
      },
      async run({ action, thread, until }, caller) {
        const { id } = await at.thread(thread, caller);
        endings.delete(id);
        if (action === "snooze" || action === "wake") {
          const time = until === undefined ? snoozeForever : Date.parse(until);
          await edits.edit(id, () => ({ snoozedUntil: action === "snooze" ? time : undefined }));
          return { thread: id, done: action };
        }
        const section = sections[action];
        if (id === caller.thread && (section === "Settled" || section === "Archived")) {
          endings.set(id, section);
          later(caller, false, async () => {
            if (endings.get(id) !== section) return;
            endings.delete(id);
            await edits.edit(id, () => placement(section, Date.now()));
          });
          return { thread: id, whenTurnEnds: action };
        }
        await edits.edit(id, () => placement(section ?? "Active", Date.now()));
        return { thread: id, done: action };
      },
    }),
    agentTool({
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
      offered: notDelegate,
      async check({ threads, icon, color = "blue" }, caller) {
        for (const id of threads ?? [caller.thread]) await at.thread(id, caller);
        if (icon !== undefined) iconOf(icon, color);
      },
      async run({ threads, group: name, icon, color = "blue" }, caller) {
        const ids = [...new Set(threads?.length ? threads : [caller.thread])];
        for (const id of ids) await at.thread(id, caller);
        let group: ThreadGroup | undefined;
        if (name?.trim()) {
          const wanted = name.trim();
          group = (await deps.read()).find(
            (thread) => !thread.archivedAt && thread.group?.name.toLowerCase() === wanted.toLowerCase(),
          )?.group ?? {
            id: crypto.randomUUID(),
            name: wanted,
            ...(icon === undefined ? {} : { icon: iconOf(icon, color) }),
          };
        }
        for (const id of ids) await edits.edit(id, () => ({ group }));
        return { threads: ids, group: group?.name ?? null };
      },
    }),
    agentTool({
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
      async check({ thread: id, provider, model, effort }, caller) {
        const thread = await at.thread(id, caller);
        if (provider === undefined && model === undefined && effort === undefined)
          throw Error("Give a provider, a model or an effort.");
        const next = provider ?? thread.provider;
        if (next !== thread.provider && !(await deps.providers())[next])
          throw Error(providerNames[next] + " is not installed.");
        if (model && !modelPattern.test(model)) throw Error("Give a model ID from list_models.");
        if (effort && !EFFORT.test(effort)) throw Error("Give a reasoning level from list_models.");
      },
      async run({ thread: id, ...wanted }, caller) {
        const { id: target, provider: before, account } = await at.thread(id, caller);
        const provider = wanted.provider ?? before;
        const models = await deps.models(provider, provider === before ? account : undefined);
        const changed = await edits.edit(target, (thread) => {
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
        });
        const { model, effort } = changed;
        return { thread: target, provider, ...(model && { model }), ...(effort && { effort }) };
      },
    }),
    agentTool({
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
      async run({ thread: id, minutes = 30 }, caller, signal) {
        if (id === caller.thread) throw Error("That is your own thread.");
        await at.find(id);
        const limit = Promise.withResolvers<"later">();
        const timer = setTimeout(() => limit.resolve("later"), minutes * 60000);
        signal.addEventListener("abort", () => limit.resolve("later"), { once: true });
        let end: TurnEnd | "later" | undefined;
        if (running(id)) end = await Promise.race([edits.end(id), limit.promise]);
        clearTimeout(timer);
        signal.throwIfAborted();
        const thread = await at.find(id);
        const last = thread.messages.at(-1);
        if (end === "later") return { thread: id, title: thread.title, state: "working" };
        const text = last ? completedText(last) : "";
        return {
          thread: id,
          title: thread.title,
          state: "idle",
          ...(end ? { turn: end.outcome } : last?.role === "error" ? { turn: "failed" } : {}),
          answer:
            text.length > MAX_ANSWER ? text.slice(0, MAX_ANSWER) + "\n… The rest was cut off." : text,
        };
      },
    }),
    agentTool({
      name: "stop_thread",
      description: "Stop the turn that runs in another thread. Only when the user asked for it.",
      effect: async ({ thread }, caller) => ((await elsewhere(thread, caller)) ? "outside" : "app"),
      fields: { thread: { type: "string" } },
      required: ["thread"],
      offered: notDelegate,
      async check({ thread: id }, caller) {
        if (id === caller.thread) throw Error("That is your own thread. End your turn instead.");
        const thread = await at.thread(id, caller);
        if (thread.agent === "delegate" && thread.parent === caller.thread)
          throw Error("You delegated this task. Stop it with cancel_task.");
        if (!running(id)) throw Error("That thread is not working.");
      },
      async run({ thread: id }) {
        const ended = edits.end(id);
        deps.cancel(id);
        return { thread: id, turn: (await ended).outcome };
      },
    }),
    agentTool({
      name: "move_thread_to_worktree",
      description:
        "Move a thread out of the project folder into a new Git worktree on a new branch. The worktree starts from the last commit, so commit first. This thread moves when your turn ends, and then goes on with `next` if you give it.",
      effect: async ({ thread }, caller) => ((await elsewhere(thread, caller)) ? "outside" : "app"),
      fields: {
        branch: { type: "string", maxLength: 200, description: "The name of the new branch." },
        thread: threadField,
        next: { type: "string", description: "The message the thread continues with there." },
      },
      required: ["branch"],
      offered: notDelegate,
      check: ({ thread }, caller) => movable(thread, caller),
      async run({ branch, thread: id, next }, caller) {
        const thread = await movable(id, caller);
        const from = deps.rootOf(thread);
        if (!from) throw Error("The thread's project is no longer open.");
        const worktree = await deps.createWorktree(from, branch);
        async function move() {
          const chats = (await deps.read()).filter(
            (item) => item.side && item.parent === thread.id && !item.worktree && !running(item.id),
          );
          // The provider session and the recorded file changes belong to the folder it leaves.
          const [moved] = await Promise.all(
            [thread, ...chats].map((item) =>
              edits.edit(item.id, (before) => ({
                worktree,
                sessionId: undefined,
                forkSession: undefined,
                resumeSessionAt: undefined,
                moved: {
                  at: Date.now(),
                  from: [...new Set([...(before.moved?.from ?? []), from!])],
                },
              })),
            ),
          );
          if (next?.trim()) await deps.start(moved, next, moved.title);
        }
        if (thread.id === caller.thread) {
          later(caller, true, move);
          return { worktree, branch, moves: "when your turn ends" };
        }
        await move();
        return { worktree, branch, thread: thread.id, moves: "now" };
      },
    }),
  ];
}
