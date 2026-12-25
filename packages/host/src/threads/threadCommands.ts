// What these do and their wording follow T3 Code's `t3 thread` command. See NOTICE.md.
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
import type { Project, Thread } from "@w-code/protocol";
import { titleSeed } from "@w-code/protocol/transcript";
import type { agentThreads } from "../agents/agentThreads";
import { endingOf, type Outcome } from "../agents/delegatedTasks";
import { within } from "../projects/worktreeCleanup";
import { isAbsolute, resolve } from "node:path";

export type ThreadStatus = Outcome | "working" | "needs input" | "idle";
/** Who works on a thread. `provider` is the id of an account, which is the provider's name for its first one. */
export type ThreadModel = { provider: string; model: string; effort?: string };
export type ThreadStart = {
  /** Its id, its folder or a path inside it. */
  project: string;
  message: string;
  title?: string;
  access?: Access;
  /** The branch a new worktree starts from. Without one it works in the project's folder. */
  worktree?: string;
} & Partial<ThreadModel>;
export type ThreadRow = {
  id: string;
  project: string;
  title: string;
  status: ThreadStatus;
  updated: number;
};
export type ThreadView = ThreadRow &
  ThreadModel & {
    access: Access;
    worktree?: string;
    error?: string;
    messages: { role: "user" | "assistant" | "error"; text: string }[];
  };
export type ThreadReply = {
  thread: string;
  turn: string;
  status: Exclude<ThreadStatus, "idle">;
  reply?: string;
  error?: string;
};
export type ThreadMethods = {
  threadStart: (start: ThreadStart) => { thread: string; turn: string; title: string };
  /** `answered` when it answered the question the thread waits with. */
  threadSend: (id: string, message: string) => { thread: string; turn: string; answered: boolean };
  /** Waits until the turn ends, asks the user something, or a while has passed. */
  threadWait: (id: string, turn: string) => ThreadReply;
  /** `project` is given as in `ThreadStart`. The latest one comes first. */
  threadList: (project: string) => ThreadRow[];
  threadShow: (id: string, messages: number) => ThreadView;
  /** Saves what is given and returns how the thread is set up. */
  threadConfigure: (id: string, wanted: Partial<ThreadModel>) => ThreadModel;
};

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
  preferences: (project: Project) => Preferences;
  accounts: () => AccountEntry[];
  models: (account: AccountRef) => Promise<Model[]>;
  createWorktree: (root: string, branch: string, base: string) => Promise<string>;
  change: (thread: Thread, patch: Partial<Thread>) => void;
} & Pick<ReturnType<typeof agentThreads>, "start" | "steer">;

/** Whoever sends the commands: the name a message shows, and the most a thread of theirs may do. */
export type Sender = { name: string; most: Access };

const SLICE = 45_000;
const folded = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);

/** Starts, messages, reads and sets up threads for someone outside the app. */
export function threadCommands(deps: Deps, { name, most }: Sender) {
  function projectAt(place: string) {
    const wanted = isAbsolute(place) ? resolve(place) : place;
    const open = deps.projects().filter((project) => !project.archived);
    const found =
      open.find((project) => project.id === wanted) ??
      open
        .filter(({ root }) => folded(root) === folded(wanted) || within(folded(root))(folded(wanted)))
        .sort((a, b) => b.root.length - a.root.length)[0];
    if (!found) throw Error(`No project in W Code holds ${wanted}. Add it with: w-code open <folder>`);
    return found;
  }
  function accountOf(id: string) {
    const entries = deps.accounts().filter((entry) => entry.enabled && entry.installed);
    const entry = entries.find((item) => item.id === id);
    const all = entries.map((item) => `${item.id} (${accountName(item)})`).join(", ");
    if (!entry) throw Error(`There is no provider ${id} to use. Choose one of: ${all}`);
    return refOf(entry);
  }
  /** Nothing holds an agent the user added to a mode, so it takes the right to do everything. */
  function allowed({ provider, access }: Pick<Thread, "provider" | "access">) {
    if (!mayDo(providerInfo[provider].custom ? "full-access" : access, most))
      throw Error(`With ${most} access you cannot use this thread, which may do more.`);
  }
  async function find(id: string) {
    const thread = (await deps.read()).find((item) => item.id === id);
    if (!thread) throw Error("There is no thread " + id + " in the open projects.");
    return thread;
  }
  async function usable(id: string) {
    const thread = await find(id);
    allowed(thread);
    if (thread.movedTo) throw Error("This thread moved to another machine.");
    if (thread.archivedAt) throw Error("This thread is archived.");
    return thread;
  }
  /** The reasoning level a run gets. One a model does not have is refused, or left out if no one asked for it. */
  async function levelFor(
    { provider, account, model }: Pick<Thread, "provider" | "account" | "model">,
    wanted: string | undefined,
    kept: string | undefined,
  ) {
    const level = wanted ?? kept;
    if (!level) return;
    const models = await deps.models({ provider, account });
    const levels = (model ? models.find((item) => item.id === model) : models[0])?.efforts;
    if (!levels || levels.some((item) => item.id === level)) return level;
    if (wanted !== undefined)
      throw Error(
        `This model has no reasoning level ${wanted}. Choose one of: ${levels.map((item) => item.id).join(", ") || "none"}`,
      );
  }
  function modelOf(model: string) {
    if (!modelPattern.test(model)) throw Error("This is no model: " + model);
    return model;
  }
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
    async threadStart({ project: place, message, title, worktree, ...wanted }: ThreadStart) {
      const project = projectAt(place);
      const prefs = deps.preferences(project);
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
      const latest = (await deps.read()).sort((a, b) => b.updated - a.updated)[0];
      const thread = { ...blank, ...freshThreadDefaults(latest ?? blank, prefs), tabs: [], active: "" };
      if (wanted.provider !== undefined) {
        const { provider, account } = accountOf(wanted.provider);
        Object.assign(thread, { provider, account, model: defaultModel(prefs, provider) });
      }
      if (wanted.model !== undefined) thread.model = modelOf(wanted.model);
      thread.effort = await levelFor(thread, wanted.effort, thread.effort);
      const access = wanted.access ?? prefs.defaultAccess;
      thread.access = heldAccess(
        thread.provider,
        wanted.access === undefined && !mayDo(access, most) ? most : access,
      );
      allowed(thread);
      if (worktree !== undefined)
        thread.worktree = await deps.createWorktree(
          project.root,
          `${prefs.branchPrefix || "w-code/"}${thread.id.slice(0, 8)}`,
          worktree,
        );
      const turn = await deps.start(thread, message, name, { created: true });
      return { thread: thread.id, turn, title: thread.title };
    },
    async threadSend(id: string, message: string) {
      const thread = await usable(id);
      const [asked, ...more] = deps.asks(id);
      const running = deps.turnOf(thread);
      if (asked) {
        if (!asked.questions)
          throw Error("This thread waits for an approval or a secret. Answer it in W Code.");
        if (more.length || asked.questions.length > 1)
          throw Error("This thread waits with several questions. Answer them in W Code.");
        const answers = { [asked.questions[0].question]: message.trim() };
        if (!running || !deps.respond(id, asked.id, { allow: true, answers }))
          throw Error("The question was answered already.");
        return { thread: id, turn: running, answered: true };
      }
      if (deps.activity(id) === "idle")
        return { thread: id, turn: await deps.start(thread, message, name), answered: false };
      if (!running || !(await deps.steer(id, message)))
        throw Error("This thread works and takes no message now. Try again when it is done.");
      return { thread: id, turn: running, answered: false };
    },
    async threadWait(id: string, wanted?: string, signal?: AbortSignal): Promise<ThreadReply> {
      const before = await find(id);
      const turn = wanted ?? deps.turnOf(before) ?? lastTurn(before);
      if (!turn) throw Error("This thread has no turn to wait for.");
      const events = deps.follow(before, turn).getReader();
      const stop = () => void events.cancel().catch(() => {});
      const timer = setTimeout(stop, SLICE);
      signal?.addEventListener("abort", stop, { once: true });
      try {
        while (!(await events.read()).done)
          if (deps.asks(id).length && deps.turnOf(before) === turn)
            return { thread: id, turn, status: "needs input" };
      } finally {
        clearTimeout(timer);
        stop();
      }
      if (deps.turnOf(before) === turn) return { thread: id, turn, status: "working" };
      const { outcome, text, error } = endingOf(await find(id), turn, Infinity);
      return { thread: id, turn, status: outcome, reply: text, ...(error && { error }) };
    },
    async threadList(place?: string) {
      const project = place === undefined ? undefined : projectAt(place);
      return (await deps.read())
        .filter(
          (thread) =>
            (!project || thread.project === project.id) &&
            !thread.archivedAt &&
            thread.agent !== "delegate" &&
            (thread.messages.length > 0 || deps.activity(thread.id) !== "idle"),
        )
        .sort((a, b) => b.updated - a.updated)
        .map(row);
    },
    async threadShow(id: string, count: number): Promise<ThreadView> {
      const thread = await find(id);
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
          .map(({ role, text }) => ({ role, text })),
      };
    },
    async threadStop(id: string) {
      await usable(id);
      const works = deps.activity(id) !== "idle";
      if (works) deps.cancel(id);
      return { thread: id, stopped: works };
    },
    async threadConfigure(id: string, { provider, model, effort }: Partial<ThreadModel>) {
      const thread = await usable(id);
      if (provider === undefined && model === undefined && effort === undefined) return setup(thread);
      const moves = provider !== undefined && provider !== accountId(thread);
      if (moves && deps.activity(id) !== "idle")
        throw Error("This thread works. Its provider can change once it is done.");
      const next = { ...thread };
      if (moves) {
        const project = projectAt(thread.project);
        Object.assign(next, { account: undefined }, accountOf(provider));
        // A session belongs to the account that started it.
        next.sessionId = undefined;
        next.model = defaultModel(deps.preferences(project), next.provider);
        next.access = heldAccess(next.provider, thread.access);
        allowed(next);
      }
      if (model !== undefined) next.model = modelOf(model);
      next.effort = await levelFor(next, effort, thread.effort);
      const { account, sessionId, access } = next;
      deps.change(thread, {
        ...{ provider: next.provider, account, sessionId, access },
        ...{ model: next.model, effort: next.effort },
      });
      return setup(next);
    },
  };
}
