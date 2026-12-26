import type { AgentReply, AgentRequest } from "@w-code/agents";
import { optionsFor } from "@w-code/agents/modelOptions";
import { freshThreadDefaults, resolvePreferences, type Preferences } from "@w-code/preferences";
import type {
  ActiveTurn,
  FollowUp,
  Info,
  Job,
  Message,
  Methods,
  Project,
  Attachment,
  Provider,
  ProviderStatus,
  State,
  Thread,
  WireEvent,
  WorkspaceMethods,
} from "@w-code/contracts";
import { applyChanges, type SyncChanges } from "@w-code/contracts/sync";
import { turnsApart, withSteps } from "@w-code/contracts/transcript";
import type { TerminalState } from "@w-code/contracts/terminal";
import { threadEffort, threadModel, type Live } from "@w-code/web/chat/models";
import { enqueue, followUpAction, nextQueued, removeQueued, steerBlock } from "@w-code/web/chat/queue";
import { createThread, isClosed, promptFor } from "@w-code/web/app/state";
import type { Edit } from "@w-code/web/threadbar/model";
import { whoIs, within, type Computer } from "./computers";
import { imagesOf, messageOf, promptOf, withMore, type Picked } from "./files";
import type { Answer, Events, Net } from "./net";
import {
  activityOf,
  applyEvent,
  beginTurn,
  finishTurn,
  foldersOf,
  restartTurn,
  type Seen,
} from "./turns";

/** `ended` is final: the computer took this phone's access away, or it signed out. */
export type Phase = "connecting" | "ready" | "offline" | "ended";
export type View = {
  phase: Phase;
  problem: string;
  /** Absent until the computer answered the first time. */
  info?: Omit<Info, "state">;
  projects: Project[];
  threads: Thread[];
  /** What each working thread does, in a word. */
  busy: Record<string, string>;
  requests: Record<string, AgentRequest[]>;
  models: Live;
};
export type Draft = Pick<
  Thread,
  "project" | "provider" | "account" | "model" | "effort" | "access" | "pullRequests" | "issues"
> & {
  text: string;
  files?: Attachment[];
};

/** The computer answered, and said no. */
class Refusal extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
type Turn = { id: string; thread: string; workspace: string; stop: AbortController };
type Update = (thread: Thread) => Partial<Thread>;
type Shells = TerminalState["sessions"];

const SLOWEST = 15_000;
/** The computer asks a service or a CLI for these, and a write must not look lost too early. */
const SLOW = new Set<string>([
  "pullAction",
  "issueAction",
  "createIssue",
  "usageLimits",
  "sourceLimits",
  "redeemReset",
  "loggedUsage",
] satisfies (keyof Methods)[]);

/** The live state of one computer, for as long as the app shows it. */
export function openSession(computer: Computer, net: Net, deps: { ended: () => void }) {
  const page = crypto.randomUUID();
  let view: View = {
    phase: "connecting",
    problem: "",
    projects: [],
    threads: [],
    busy: {},
    requests: {},
    models: {},
  };
  let shared: Omit<State, "threads"> | undefined;
  const watchers = new Set<() => void>();
  const turns = new Map<string, Turn>();
  let connection = new AbortController();
  let socket: { close: () => void } | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let saver: ReturnType<typeof setTimeout> | undefined;
  let wait = 1000;
  let away = false;
  let closed = false;
  /** Counts connections, so that an answer to an older one changes nothing. */
  let attempt = 0;
  let online: (() => void)[] = [];

  function show(change: Partial<View>) {
    view = { ...view, ...change };
    for (const watcher of [...watchers]) watcher();
  }
  const find = (id: string) => view.threads.find((thread) => thread.id === id);
  const change = (id: string, update: (thread: Thread) => Thread) =>
    show({ threads: view.threads.map((thread) => (thread.id === id ? update(thread) : thread)) });
  const isOver = () => closed || view.phase === "ended";
  const rootOf = ({ worktree, project }: Pick<Thread, "worktree" | "project">) =>
    worktree ?? view.projects.find((item) => item.id === project)?.root;
  const preferencesOf = (project: string): Preferences => {
    const stored = view.info?.preferences;
    return resolvePreferences({
      device: stored?.device ?? {},
      project: stored?.projects[project] ?? {},
    });
  };

  function end() {
    if (isOver()) return;
    disconnect();
    for (const { stop } of turns.values()) stop.abort();
    turns.clear();
    clearTimeout(saver);
    // Nothing of the computer stays on screen once it took the access away.
    show({
      phase: "ended",
      problem: "",
      threads: [],
      projects: [],
      busy: {},
      requests: {},
      info: undefined,
    });
    deps.ended();
  }
  async function post(
    path: string,
    body: object | Uint8Array<ArrayBuffer>,
    signal: AbortSignal,
  ): Promise<Answer> {
    const isBytes = body instanceof Uint8Array;
    const answer = await net.request({
      path,
      signal,
      headers: {
        authorization: "Bearer " + computer.token,
        "Content-Type": isBytes ? "application/octet-stream" : "application/json",
        "x-w-code-page": page,
      },
      body: isBytes ? body : JSON.stringify(body),
    });
    if (answer.status === 200) return answer;
    const reason = (await answer.text()) || computer.label + " refused this.";
    if (answer.status === 401) end();
    if (answer.status === 409) reload();
    throw new Refusal(answer.status, reason);
  }
  async function ask<T>(
    name: string,
    args: object,
    patience = SLOW.has(name) ? 90_000 : undefined,
  ): Promise<T> {
    if (isOver()) throw Error("This phone is not paired with " + computer.label + " any more.");
    try {
      return await within(
        async (signal) => {
          const answer = await post("/api/" + name, args, signal);
          return JSON.parse(await answer.text());
        },
        patience,
        connection.signal,
      );
    } catch (error) {
      throw error instanceof Refusal ? error : Error("Could not reach " + computer.label + ".");
    }
  }
  const call = <M extends Exclude<keyof Methods, keyof WorkspaceMethods>>(
    name: M,
    ...args: Parameters<Methods[M]>
  ) => ask<ReturnType<Methods[M]>>(name, args);
  const callIn = <M extends keyof WorkspaceMethods>(
    root: string,
    name: M,
    ...args: Parameters<WorkspaceMethods[M]>
  ) => ask<ReturnType<WorkspaceMethods[M]>>(name, [root, ...args]);

  // --- The connection

  function disconnect() {
    attempt++;
    connection.abort();
    connection = new AbortController();
    clearTimeout(retry);
    socket?.close();
    socket = undefined;
  }
  function lost(problem: string) {
    if (isOver()) return;
    disconnect();
    show({ phase: "offline", problem });
    if (away) return;
    retry = setTimeout(connect, wait);
    wait = Math.min(wait * 2, SLOWEST);
  }
  /** The host no longer knows this page, so everything is read again. */
  function reload() {
    for (const { stop } of turns.values()) stop.abort();
    turns.clear();
    shared = undefined;
    void connect();
  }
  async function connect() {
    if (isOver()) return;
    disconnect();
    const mine = attempt;
    if (view.phase !== "connecting") show({ phase: "connecting" });
    try {
      // The session only goes to the computer it is for.
      if ((await whoIs(net)).id !== computer.id)
        throw Error("Another computer answers at this address. Nothing was sent to it.");
      if (mine !== attempt) return;
      await within((signal) => post("/session", {}, signal));
      if (mine !== attempt) return;
      // Tells right away whether the host still knows this page.
      if (shared) await pull();
      if (mine !== attempt) return;
      if (!shared) await load(mine);
    } catch (error) {
      if (mine !== attempt) return;
      return lost(error instanceof Error ? error.message : "Could not reach " + computer.label + ".");
    }
    if (mine !== attempt) return;
    socket = net.listen("/api/live?page=" + page, ["w-code", computer.token], {
      open() {
        wait = 1000;
        show({ phase: "ready", problem: "" });
        for (const go of online.splice(0)) go();
        void pull();
        void flush();
      },
      message: () => void pull(),
      close(code) {
        if (code === 4001) return end();
        if (code === 4002) return reload();
        lost("The connection to " + computer.label + " was lost.");
      },
    });
  }
  async function load(mine: number) {
    const info = await ask<Info>("init", [], 60_000);
    if (mine !== attempt) return;
    const { state, ...rest } = info;
    const { threads, ...others } = state;
    const known = new Set(threads.map((thread) => thread.id));
    // What the user did and the computer has not heard of is done again. The journal has the turns.
    const redone = threads.map((thread) =>
      (edits.get(thread.id) ?? []).reduce((item, update) => ({ ...item, ...update(item) }), thread),
    );
    for (const id of [...dirty]) if (known.has(id) && !edits.has(id)) dirty.delete(id);
    const unsent = view.threads.filter((thread) => dirty.has(thread.id) && !known.has(thread.id));
    shared = others;
    show({
      info: rest,
      projects: info.projects,
      threads: [...unsent, ...redone],
      busy: {},
      requests: {},
    });
    for (const turn of info.activeTurns ?? []) follow(turn);
    for (const { id, provider, enabled } of info.accounts ?? [])
      if (enabled)
        call("models", provider, id === provider ? undefined : id).then(
          (models) => models.length && show({ models: { ...view.models, [id]: models } }),
          () => {},
        );
  }

  // --- What others changed, and what this phone did
  //
  // The host remembers what this phone last had, and takes everything that differs in a save for
  // the phone's own change. So the two never overlap, and an answer that got lost, which the host
  // counts as delivered, means loading again. Otherwise a save could take back someone's work.

  let line: Promise<void> = Promise.resolve();
  const inLine = (work: () => Promise<void>) => (line = line.then(work).catch(() => {}));
  let asking = false;
  function pull() {
    if (asking) return line;
    asking = true;
    return inLine(async () => {
      asking = false;
      const mine = attempt;
      if (!shared) return;
      let changes: SyncChanges;
      try {
        changes = await call("sync");
      } catch (error) {
        if (error instanceof Refusal) return;
        shared = undefined;
        if (mine === attempt) lost("The connection to " + computer.label + " was lost.");
        return;
      }
      // A thread this phone only has from the computer's journal is added once its page saved it.
      const saved = new Set(
        changes.added.flatMap(({ id }) => (dirty.has(id) || turns.has(id) ? [] : [id])),
      );
      const known = view.threads.filter(({ id }) => !saved.has(id));
      const { threads, ...rest } = applyChanges({ ...shared, threads: known }, changes);
      shared = rest;
      show({ threads, projects: changes.projects ?? view.projects });
      for (const turn of changes.activeTurns) follow(turn);
    });
  }
  const dirty = new Set<string>();
  const edits = new Map<string, Update[]>();
  function save(id: string) {
    dirty.add(id);
    clearTimeout(saver);
    saver = setTimeout(() => void flush(), 120);
  }
  /** Changes a thread the way the user asked, again if the threads have to be loaded before it is saved. */
  function edit(id: string, update: Update) {
    edits.set(id, [...(edits.get(id) ?? []), update]);
    change(id, (thread) => ({ ...thread, ...update(thread) }));
    save(id);
  }
  function flush() {
    return inLine(async () => {
      const mine = attempt;
      const projects = new Set([...dirty].flatMap((id) => find(id)?.project ?? []));
      for (const project of projects) {
        if (mine !== attempt || !shared || view.phase !== "ready") return;
        const threads = view.threads.filter(
          (thread) => thread.project === project && dirty.has(thread.id),
        );
        const sent = threads.map(({ id }) => [id, edits.get(id) ?? []] as const);
        for (const [id] of sent) {
          dirty.delete(id);
          edits.delete(id);
        }
        try {
          await call("persist", { ...shared, threads }, [project], true);
        } catch {
          for (const [id, before] of sent) {
            dirty.add(id);
            const all = [...before, ...(edits.get(id) ?? [])];
            if (all.length) edits.set(id, all);
          }
        }
      }
    });
  }

  // --- Turns

  function working(id: string, text: string) {
    const { [id]: before = "", ...rest } = view.busy;
    if (before !== text) show({ busy: text ? { ...rest, [id]: text } : rest });
  }
  const connected = () =>
    view.phase === "ready" ? Promise.resolve() : new Promise<void>((resolve) => online.push(resolve));

  /**
   * Stays with a turn until it ends, over as many connections as that takes. A lost connection is
   * no failure: the computer goes on, and the journal tells the turn again from its beginning.
   */
  async function stay(turn: Turn, job?: Job, started?: () => void) {
    const { id, thread } = turn;
    const isMine = () => turns.get(thread) === turn && !isOver();
    let first = job;
    for (;;) {
      const seen: Seen = { statuses: [] };
      try {
        const answer = first
          ? await post("/api/run", first, turn.stop.signal)
          : await post(
              "/api/follow",
              { workspace: turn.workspace, id: thread, turnId: id },
              turn.stop.signal,
            );
        if (!isMine()) return;
        started?.();
        if (!first) change(thread, (item) => restartTurn(item, id));
        show({ requests: { ...view.requests, [thread]: [] } });
        for await (const line of answer.lines()) {
          if (!isMine()) return;
          const event = JSON.parse(line) as WireEvent;
          if (event.type === "end" || event.type === "error") return finish(turn, event, seen);
          if (event.type === "status" && /^(running|done|reasoning)$/.test(event.value))
            seen.statuses.push(event.value as ProviderStatus);
          if (event.type === "limit") seen.limit = event.value;
          const now = activityOf(event);
          if (now) working(thread, now);
          change(thread, (item) => applyEvent(item, id, event));
          const asked = view.requests[thread] ?? [];
          if (event.type === "approval" || event.type === "input")
            show({ requests: { ...view.requests, [thread]: [...asked, event.value] } });
          if (event.type === "resolved")
            show({
              requests: { ...view.requests, [thread]: asked.filter((item) => item.id !== event.value) },
            });
        }
        // The stream closed without an end, as it does when the connection breaks.
      } catch (error) {
        if (!isMine()) return;
        if (error instanceof Refusal) throw error;
      }
      if (!isMine()) return;
      first = undefined;
      turn.stop = new AbortController();
      working(thread, "Reconnecting…");
      // The socket may not have noticed yet that the network is gone.
      if (view.phase === "ready") await new Promise((resolve) => setTimeout(resolve, 500));
      await connected();
      if (!isMine()) return;
    }
  }
  function forget(turn: Turn) {
    if (turns.get(turn.thread) !== turn) return;
    turns.delete(turn.thread);
    show({ requests: { ...view.requests, [turn.thread]: [] } });
    working(turn.thread, "");
  }
  function finish(turn: Turn, end: Extract<WireEvent, { type: "end" | "error" }>, seen: Seen) {
    change(turn.thread, (thread) =>
      finishTurn(thread, turn.id, end, { ...seen, rules: preferencesOf(thread.project) }),
    );
    forget(turn);
    save(turn.thread);
    const thread = find(turn.thread);
    const next = end.type === "end" && thread && nextQueued(thread);
    // Every page that watched starts it. With one id for the turn, they all join the first.
    if (next) void launch(thread, next).catch(() => {});
  }
  function follow({ id, thread, workspace, started }: ActiveTurn) {
    if (turns.has(thread) || !find(thread)) return;
    const turn: Turn = { id, thread, workspace, stop: new AbortController() };
    turns.set(thread, turn);
    working(thread, "Working…");
    change(thread, (item) => restartTurn(item, id, started));
    void stay(turn).catch(() => forget(turn));
  }
  /** The messages with the tool calls the computer keeps apart. */
  async function wholeMessages(messages: Message[]) {
    const turns = turnsApart(messages);
    if (!turns.length) return messages;
    const steps = await call("turnSteps", turns);
    return messages.map((message) => withSteps(message, (turn) => steps[turn]));
  }
  /** Resolves once the computer has the message, and rejects when it certainly does not. */
  async function launch(thread: Thread, message: FollowUp) {
    const { id, provider, account, access, fresh } = thread;
    const sessionId = fresh ? undefined : thread.sessionId;
    const workspace = rootOf(thread);
    if (!workspace) throw Error("The project of this thread is not open on " + computer.label + ".");
    if (turns.has(id)) throw Error("This thread is already working.");
    if (view.phase !== "ready")
      throw Error("Not connected to " + computer.label + ". Nothing was sent.");
    const { id: model, model: listed } = threadModel(thread, view.models);
    const turn: Turn = { id: message.id, thread: id, workspace, stop: new AbortController() };
    turns.set(id, turn);
    const isNew = !find(id);
    if (isNew) show({ threads: [thread, ...view.threads] });
    change(id, (item) => beginTurn(item, message, Date.now()));
    working(id, "Starting…");
    // A session has the conversation. Without one it goes along, with what the commands printed.
    const messages =
      sessionId || fresh
        ? thread.messages
        : await wholeMessages(thread.messages).catch(() => thread.messages);
    const job: Job = {
      id,
      workspace,
      project: thread.project,
      turnId: message.id,
      provider,
      account,
      model,
      effort: threadEffort(listed, thread.effort),
      ...optionsFor(listed, thread),
      access,
      fresh,
      sessionId,
      resumeSessionAt: sessionId ? thread.resumeSessionAt : undefined,
      prompt: promptFor({ ...thread, sessionId, messages }, promptOf(message)),
      images: imagesOf(message),
      userText: message.text,
      prepareWorkspace: !thread.messages.length && !sessionId,
      folders: foldersOf(thread, message),
    };
    let isThere = false;
    await new Promise<void>((resolve, reject) => {
      stay(turn, job, () => {
        if (isThere) return;
        isThere = true;
        save(id);
        if (thread.title === "New thread") void name(thread, workspace, message.text);
        resolve();
      }).then(
        // It ended for another reason, such as a reload. The state then says whether the turn is there.
        async () => {
          if (!isThere) await connected();
          if (isThere || find(id)?.messages.some((item) => item.turnId === message.id)) resolve();
          else reject(Error("The message did not reach " + computer.label + ". Send it again."));
        },
        (error) => {
          forget(turn);
          if (isThere) return;
          // A follow-up that starts a turn stays in the queue when it could not.
          show({
            threads: view.threads.flatMap((item) =>
              item.id !== id ? [item] : isNew ? [] : [{ ...thread, updated: item.updated }],
            ),
          });
          reject(
            error instanceof Refusal && error.message === "Unknown turn"
              ? Error("The message did not reach " + computer.label + ". Send it again.")
              : error,
          );
        },
      );
    });
  }
  /** Lets a model write the title, as the workbench does, unless the user turned that off. */
  async function name(thread: Thread, workspace: string, text: string) {
    if (!preferencesOf(thread.project).generateTitles) return;
    const before = find(thread.id)?.title;
    const { provider, account } = thread;
    const request = { thread: thread.id, provider, account, message: text };
    const title = await ask<string>("generateTitle", [workspace, request], 60_000).catch(() => "");
    if (title) edit(thread.id, (item) => (item.title === before ? { title } : {}));
  }
  const queue = (id: string, message: FollowUp, first = false) =>
    edit(id, (thread) =>
      thread.queue?.some((item) => item.id === message.id) ||
      thread.messages.some((item) => item.turnId === message.id)
        ? {}
        : enqueue(thread, message, first),
    );

  void connect();
  return {
    computer,
    get: () => view,
    watch(watcher: () => void) {
      watchers.add(watcher);
      return () => void watchers.delete(watcher);
    },
    call,
    callIn,
    socket: (path: string, events: Events) => net.listen(path, ["w-code", computer.token], events),
    /** Keeps the list of running shells right until the computer sends it again. */
    noteShells(change: (shells: Shells) => Shells) {
      const { info } = view;
      if (!info) return;
      const { sessions = [], layouts = {} } = info.terminals ?? {};
      show({ info: { ...info, terminals: { sessions: change(sessions), layouts } } });
    },
    /** Reads everything again, with the threads that scheduled runs made and no page has saved. */
    reload,
    rootOf,
    preferencesOf,
    /** What a thread started now would run with, like the last one in its project. */
    fresh(project: string) {
      const last = view.threads
        .filter((thread) => thread.project === project)
        .sort((a, b) => b.updated - a.updated)[0];
      const thread = createThread(last?.provider ?? "codex", { project });
      const { provider, account, access, model, effort } = freshThreadDefaults(
        last ?? thread,
        preferencesOf(project),
      );
      return { project, provider, account, access, model, effort };
    },
    async start({ text, files = [], ...choice }: Draft) {
      const thread = { ...createThread(choice.provider, choice), ...choice };
      await launch(thread, messageOf(text, files));
      return thread.id;
    },
    /** Sends a message. While the thread works it goes into that turn or waits for its end. */
    async send(id: string, text: string, files: Attachment[] = []) {
      const thread = find(id);
      if (!thread || thread.settled || isClosed(thread)) throw Error("This thread takes no messages.");
      const message = messageOf(text, files);
      if (!turns.has(id) && !thread.queue?.length) return launch(thread, message);
      const preferred = preferencesOf(thread.project).followUpBehavior;
      const block = steerBlock(thread, message);
      if (turns.has(id) && followUpAction(preferred, false, block) === "steer") {
        const steer = {
          text: message.text,
          prompt: promptOf(message),
          images: imagesOf(message),
          attachments: message.attachments,
        };
        if (await call("steer", id, steer)) {
          // The journal has the text only, so the turn's message names the files.
          if (files.length)
            edit(id, ({ messages }) => {
              const last = messages.findLastIndex(({ role }) => role === "user");
              return {
                messages: messages.map((item, i) => (i === last ? withMore(item, files) : item)),
              };
            });
          return;
        }
        // The turn ended first. The message is next in line then.
        if (!turns.has(id)) return launch(find(id) ?? thread, message);
        return queue(id, message, true);
      }
      queue(id, message);
    },
    wholeMessages,
    unqueue: (id: string, message: string) => edit(id, (thread) => removeQueued(thread, message)),
    /** Starts the first waiting message. */
    async resumeQueue(id: string) {
      const thread = find(id);
      const next = thread?.queue?.[0];
      if (next) await launch({ ...thread, queueHeld: false }, next);
    },
    async stop(id: string) {
      if (!(await call("cancel", id))) throw Error("This thread is not working any more.");
    },
    async respond(id: string, request: string, reply: AgentReply) {
      if (!(await call("respond", id, request, reply))) throw Error("This request is no longer active.");
    },
    /** Moves a thread in the list, or renames it. */
    place: (id: string, change: Edit) => edit(id, () => change),
    /** Copies a file to the computer in parts and returns the path of the copy. */
    async upload({ name, size, read }: Picked, part: number, progress: (sent: number) => void) {
      const upload = crypto.randomUUID();
      let path = "";
      let offset = 0;
      do {
        const bytes = await read(offset, part);
        const place = `upload=${upload}&name=${encodeURIComponent(name)}&offset=${offset}`;
        path = await ask<string>("attach?" + place, bytes, 120_000);
        offset += bytes.length;
        progress(offset);
        if (!bytes.length && offset < size) throw Error("This file could not be read.");
      } while (offset < size);
      return path;
    },
    /** The app went to the background. The system cuts its connections there. */
    pause() {
      away = true;
      clearTimeout(retry);
    },
    /** The app is back. Its connections may be dead without saying so. */
    resume() {
      away = false;
      if (isOver()) return;
      wait = 1000;
      for (const { stop } of turns.values()) stop.abort();
      void connect();
    },
    close() {
      disconnect();
      closed = true;
      for (const { stop } of turns.values()) stop.abort();
      turns.clear();
      clearTimeout(saver);
      watchers.clear();
    },
  };
}
export type Session = ReturnType<typeof openSession>;
export type { Provider };
