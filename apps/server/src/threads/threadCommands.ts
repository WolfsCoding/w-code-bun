// What these do and their wording follow T3 Code's `t3 thread` command. See NOTICE.md.
import * as Effect from "effect/Effect";
import {
  attempt,
  disconnected,
  io,
  refuse,
  threadMethod,
  turnOperation,
  type ThreadFailure,
  type TurnCallback,
} from "./threadEffects";
import {
  accountId,
  accountName,
  refOf,
  type AccountEntry,
  type AccountRef,
} from "@w-code/agents/accounts";
import { within as mayDo } from "../agents/agentServer";
import type { Access } from "@w-code/agents/access";
import type { AgentReply, AgentRequest } from "@w-code/agents";
import type { Model } from "@w-code/agents/catalog";
import { heldAccess, providerInfo } from "@w-code/agents/providers";
import { defaultModel, freshThreadDefaults, modelPattern, type Preferences } from "@w-code/preferences";
import type { Project, Thread } from "@w-code/contracts";
import type {
  ThreadModel,
  ThreadReply,
  ThreadRow,
  ThreadStart,
  ThreadStatus,
  ThreadView,
} from "@w-code/contracts/threadCommands";
import { placement } from "@w-code/contracts/placement";
import { titleSeed } from "@w-code/contracts/transcript";
import type { agentThreads } from "../agents/agentThreads";
import { endingOf } from "../agents/delegatedTasks";
import { within } from "../projects/worktreeCleanup";
import { isAbsolute, resolve } from "node:path";

type Turns = ReturnType<typeof agentThreads>;
type Deps = {
  projects: () => Project[];
  /** The threads of the open projects, with what their running turns did so far. */
  read: () => Promise<Thread[]>;
  activity: (thread: string) => "working" | "waiting for the user" | "idle";
  /** What the thread's agent asked and waits for. */
  asks: (thread: string) => AgentRequest[];
  cancel: (thread: string) => void;
  respond: (thread: string, request: string, reply: AgentReply) => boolean;
  /** The id of the running turn, and the events of any turn until it ends. */
  turnOf: (thread: Thread) => string | undefined;
  follow: (thread: Thread, turn: string) => ReadableStream<Uint8Array>;
  /** Who started a turn, when that was not the user. */
  senderOf: (turn?: string) => string | undefined;
  preferences: (project: Project) => Preferences;
  accounts: () => AccountEntry[];
  limits?: () => Promise<import("@w-code/contracts").ProviderLimits[]>;
  models: (account: AccountRef) => Promise<Model[]>;
  createWorktree: (root: string, branch: string, base: string) => Promise<string>;
  change: (thread: Thread, patch: Partial<Thread>) => void;
  start: TurnCallback<Parameters<Turns["start"]>, string>;
  steer: TurnCallback<Parameters<Turns["steer"]>, boolean>;
};

/** Whoever sends the commands: the name a message shows, and the most a thread of theirs may do. */
export type Sender = { name: string; most: Access };

const SLICE = 45_000;
const folded = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);

/** Starts, messages, reads and sets up threads for someone outside the app. */
export function threadCommands(deps: Deps, { name, most }: Sender) {
  const read = io("read threads", () => deps.read());
  const start = turnOperation("start a turn", deps.start);
  const steer = turnOperation("steer a turn", deps.steer);
  const change = (thread: Thread, patch: Partial<Thread>) =>
    attempt("save thread changes", () => deps.change(thread, patch));
  const preferences = (project: Project) => attempt("read preferences", () => deps.preferences(project));
  const projectAt = Effect.fn("ThreadCommands.projectAt")(function* (place: string) {
    const wanted = isAbsolute(place) ? resolve(place) : place;
    const open = (yield* attempt("list projects", () => deps.projects())).filter(
      (project) => !project.archived,
    );
    const found =
      open.find((project) => project.id === wanted) ??
      open
        .filter(({ root }) => folded(root) === folded(wanted) || within(folded(root))(folded(wanted)))
        .sort((a, b) => b.root.length - a.root.length)[0];
    if (!found)
      return yield* refuse(`No project in W Code holds ${wanted}. Add it with: w-code open <folder>`);
    return found;
  });
  const accountOf = Effect.fn("ThreadCommands.accountOf")(function* (id: string) {
    const entries = (yield* attempt("list accounts", () => deps.accounts())).filter(
      (entry) => entry.enabled && entry.installed,
    );
    const entry = entries.find((item) => item.id === id);
    const all = entries.map((item) => `${item.id} (${accountName(item)})`).join(", ");
    if (!entry) return yield* refuse(`There is no provider ${id} to use. Choose one of: ${all}`);
    return refOf(entry);
  });
  /** Nothing holds an agent the user added to a mode, so it takes the right to do everything. */
  const allowed = Effect.fn("ThreadCommands.allowed")(function* ({
    provider,
    access,
  }: Pick<Thread, "provider" | "access">) {
    if (!mayDo(providerInfo[provider].custom ? "full-access" : access, most))
      return yield* refuse(`With ${most} access you cannot use this thread, which may do more.`);
  });
  const find = Effect.fn("ThreadCommands.find")(function* (id: string) {
    const thread = (yield* read).find((item) => item.id === id);
    if (!thread) return yield* refuse("There is no thread " + id + " in the open projects.");
    return thread;
  });
  const usable = Effect.fn("ThreadCommands.usable")(function* (id: string) {
    const thread = yield* find(id);
    yield* allowed(thread);
    if (thread.movedTo) return yield* refuse("This thread moved to another machine.");
    if (thread.archivedAt) return yield* refuse("This thread is archived.");
    return thread;
  });
  /** The reasoning level a run gets. One a model does not have is refused, or left out if no one asked for it. */
  const levelFor = Effect.fn("ThreadCommands.levelFor")(function* (
    { provider, account, model }: Pick<Thread, "provider" | "account" | "model">,
    wanted: string | undefined,
    kept: string | undefined,
  ) {
    const level = wanted ?? kept;
    if (!level) return;
    const models = yield* io("list models", () => deps.models({ provider, account }));
    const levels = (model ? models.find((item) => item.id === model) : models[0])?.efforts;
    if (!levels || levels.some((item) => item.id === level)) return level;
    if (wanted !== undefined)
      return yield* refuse(
        `This model has no reasoning level ${wanted}. Choose one of: ${levels.map((item) => item.id).join(", ") || "none"}`,
      );
  });
  const modelOf = Effect.fn("ThreadCommands.modelOf")(function* (model: string) {
    if (!modelPattern.test(model)) return yield* refuse("This is no model: " + model);
    return model;
  });
  const lastTurn = (thread: Thread) => thread.messages.findLast((item) => item.turnId)?.turnId;
  function statusOf(thread: Thread): ThreadStatus {
    const now = deps.activity(thread.id);
    if (now !== "idle") return now === "working" ? now : "needs input";
    const turn = lastTurn(thread);
    return turn ? endingOf(thread, turn).outcome : "idle";
  }
  const row = (thread: Thread): ThreadRow => ({
    id: thread.id,
    project: thread.project,
    title: thread.title,
    status: statusOf(thread),
    updated: thread.updated,
  });
  const setup = (thread: Thread): ThreadModel => ({
    provider: accountId(thread),
    model: thread.model,
    ...(thread.effort ? { effort: thread.effort } : {}),
  });

  return {
    threadStart: threadMethod(
      Effect.fn("ThreadCommands.threadStart")(function* ({
        project: place,
        message,
        title,
        worktree,
        ...wanted
      }: ThreadStart) {
        const project = yield* projectAt(place);
        const prefs = yield* preferences(project);
        const now = Date.now();
        const blank: Thread = {
          id: crypto.randomUUID(),
          project: project.id,
          title: titleSeed(title ?? message),
          provider: "codex",
          model: "",
          access: most,
          messages: [],
          tabs: [],
          active: "",
          pinned: false,
          settled: false,
          unread: true,
          updated: now,
          createdAt: now,
          draft: "",
        };
        const latest = (yield* read).sort((a, b) => b.updated - a.updated)[0];
        const limits =
          prefs.fallbackModel && !wanted.provider && !wanted.model && deps.limits
            ? yield* io("read usage limits", () => deps.limits!().catch(() => []))
            : [];
        const availability = { limits, accounts: deps.accounts() };
        const thread = {
          ...blank,
          ...freshThreadDefaults(latest ?? blank, prefs, availability),
          tabs: [],
          active: "",
        };
        if (wanted.provider !== undefined) {
          const { provider, account } = yield* accountOf(wanted.provider);
          Object.assign(thread, { provider, account, model: defaultModel(prefs, provider) });
        }
        if (wanted.model !== undefined) thread.model = yield* modelOf(wanted.model);
        thread.effort = yield* levelFor(thread, wanted.effort, thread.effort);
        const access = wanted.access ?? prefs.defaultAccess;
        thread.access = heldAccess(
          thread.provider,
          wanted.access === undefined && !mayDo(access, most) ? most : access,
        );
        yield* allowed(thread);
        if (worktree !== undefined)
          thread.worktree = yield* io("create a worktree", () =>
            deps.createWorktree(
              project.root,
              `${prefs.branchPrefix || "w-code/"}${thread.id.slice(0, 8)}`,
              worktree,
            ),
          );
        const turn = yield* start(thread, message, name, { created: true });
        return { thread: thread.id, turn, title: thread.title };
      }),
    ),
    threadSend: threadMethod(
      Effect.fn("ThreadCommands.threadSend")(function* (id: string, message: string) {
        const thread = yield* usable(id);
        const [asked, ...more] = deps.asks(id);
        const running = deps.turnOf(thread);
        if (asked) {
          if (!asked.questions)
            return yield* refuse("This thread waits for an approval or a secret. Answer it in W Code.");
          if (more.length || asked.questions.length > 1)
            return yield* refuse("This thread waits with several questions. Answer them in W Code.");
          const answers = { [asked.questions[0].question]: message.trim() };
          if (
            !running ||
            !(yield* attempt("answer the question", () =>
              deps.respond(id, asked.id, { allow: true, answers }),
            ))
          )
            return yield* refuse("The question was answered already.");
          return { thread: id, turn: running, answered: true };
        }
        if (deps.activity(id) === "idle") {
          const turn = yield* start(thread, message, name);
          if (thread.settled) yield* change(thread, placement("Active", Date.now()));
          return { thread: id, turn, answered: false };
        }
        if (!running || !(yield* steer(id, message)))
          return yield* refuse("This thread works and takes no message now. Try again when it is done.");
        return { thread: id, turn: running, answered: false };
      }),
    ),
    threadWait: threadMethod(
      Effect.fn("ThreadCommands.threadWait")(function* (
        id: string,
        wanted?: string,
        signal?: AbortSignal,
      ): Effect.fn.Return<ThreadReply, ThreadFailure> {
        const before = yield* find(id);
        const turn = wanted ?? deps.turnOf(before) ?? lastTurn(before);
        if (!turn) return yield* refuse("This thread has no turn to wait for.");
        const needsInput = yield* Effect.acquireUseRelease(
          attempt("follow the turn", () => deps.follow(before, turn).getReader()),
          (events) => {
            const untilInput = Effect.gen(function* () {
              while (!(yield* io("read turn events", () => events.read())).done)
                if (deps.asks(id).length && deps.turnOf(before) === turn) return true;
              return false;
            });
            const wait = signal ? Effect.raceFirst(untilInput, disconnected(signal)) : untilInput;
            return Effect.timeoutOrElse(wait, { duration: SLICE, orElse: () => Effect.succeed(false) });
          },
          (events) =>
            Effect.sync(() => {
              void events.cancel().catch(() => {});
              events.releaseLock();
            }),
        );
        if (needsInput) return { thread: id, turn, status: "needs input" };
        if (deps.turnOf(before) === turn) return { thread: id, turn, status: "working" };
        const { outcome, text, error } = endingOf(yield* find(id), turn, Infinity);
        return { thread: id, turn, status: outcome, reply: text, ...(error && { error }) };
      }),
    ),
    threadList: threadMethod(
      Effect.fn("ThreadCommands.threadList")(function* (place?: string) {
        const project = place === undefined ? undefined : yield* projectAt(place);
        return (yield* read)
          .filter(
            (thread) =>
              (!project || thread.project === project.id) &&
              !thread.archivedAt &&
              thread.agent !== "delegate" &&
              (thread.messages.length > 0 || deps.activity(thread.id) !== "idle"),
          )
          .sort((a, b) => b.updated - a.updated)
          .map(row);
      }),
    ),
    threadShow: threadMethod(
      Effect.fn("ThreadCommands.threadShow")(function* (
        id: string,
        count: number,
      ): Effect.fn.Return<ThreadView, ThreadFailure> {
        const thread = yield* find(id);
        const turn = lastTurn(thread);
        const error = turn && deps.activity(id) === "idle" ? endingOf(thread, turn).error : undefined;
        return {
          ...row(thread),
          ...setup(thread),
          access: thread.access,
          ...(thread.worktree ? { worktree: thread.worktree } : {}),
          ...(error ? { error } : {}),
          messages: thread.messages
            .filter((message) => message.role !== "error" && message.text)
            .slice(count ? -count : Infinity)
            .map(({ role, text, from, turnId }) => {
              // A window writes the sender down with the message. Until one did, the turn knows it.
              const sender = role === "user" ? (from ?? deps.senderOf(turnId)) : undefined;
              return { role, text, ...(sender && { from: sender }) };
            }),
        };
      }),
    ),
    threadStop: threadMethod(
      Effect.fn("ThreadCommands.threadStop")(function* (id: string) {
        yield* usable(id);
        const works = deps.activity(id) !== "idle";
        if (works) yield* attempt("stop a turn", () => deps.cancel(id));
        return { thread: id, stopped: works };
      }),
    ),
    threadSettle: threadMethod(
      Effect.fn("ThreadCommands.threadSettle")(function* (id: string, settled: boolean) {
        const thread = yield* usable(id);
        if (settled && deps.activity(id) !== "idle")
          return yield* refuse("This thread works. Settle it once it is done.");
        if (thread.settled !== settled)
          yield* change(thread, placement(settled ? "Settled" : "Active", Date.now()));
        return { thread: id, settled };
      }),
    ),
    threadConfigure: threadMethod(
      Effect.fn("ThreadCommands.threadConfigure")(function* (
        id: string,
        { provider, model, effort }: Partial<ThreadModel>,
      ) {
        const thread = yield* usable(id);
        if (provider === undefined && model === undefined && effort === undefined) return setup(thread);
        const moves = provider !== undefined && provider !== accountId(thread);
        if (moves && deps.activity(id) !== "idle")
          return yield* refuse("This thread works. Its provider can change once it is done.");
        const next = { ...thread };
        if (moves) {
          const project = yield* projectAt(thread.project);
          Object.assign(next, { account: undefined }, yield* accountOf(provider));
          // A session belongs to the account that started it.
          next.sessionId = undefined;
          next.model = defaultModel(yield* preferences(project), next.provider);
          next.access = heldAccess(next.provider, thread.access);
          yield* allowed(next);
        }
        if (model !== undefined) next.model = yield* modelOf(model);
        next.effort = yield* levelFor(next, effort, thread.effort);
        const { account, sessionId, access } = next;
        yield* change(thread, {
          ...{ provider: next.provider, account, sessionId, access },
          ...{ model: next.model, effort: next.effort },
        });
        return setup(next);
      }),
    ),
  };
}
