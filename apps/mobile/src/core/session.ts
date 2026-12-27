import * as Clock from "effect/Clock";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as Fiber from "effect/Fiber";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { Gateway, gatewayLayer, NetworkError, readJson, timed } from "./gateway";
import type { AgentReply, AgentRequest } from "@w-code/agents";
import { optionsFor } from "@w-code/agents/modelOptions";
import { freshThreadDefaults, resolvePreferences, type Preferences } from "@w-code/preferences";
import type {
  ActiveTurn,
  ProviderLimits,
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
import { applyChanges } from "@w-code/contracts/sync";
import { turnsApart, withSteps } from "@w-code/contracts/transcript";
import type { TerminalState } from "@w-code/contracts/terminal";
import { threadEffort, threadModel, type Live } from "@w-code/web/chat/models";
import { enqueue, followUpAction, nextQueued, removeQueued, steerBlock } from "@w-code/web/chat/queue";
import { createThread, isClosed, promptFor } from "@w-code/web/app/state";
import type { Edit } from "@w-code/web/threadbar/model";
import { identify, type Computer } from "./computers";
import { FileUploads, imagesOf, makeUploads, messageOf, promptOf, withMore, type Picked } from "./files";
import type { Events, Net } from "./net";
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
class Refusal extends Data.TaggedError("Refusal")<{ status: number; message: string }> {}
class SessionError extends Data.TaggedError("SessionError")<{ message: string }> {}
const problem = (message: string) => Effect.fail(new SessionError({ message }));
type Turn = { id: string; thread: string; workspace: string; rejoin: Deferred.Deferred<void> };
type Update = (thread: Thread) => Partial<Thread>;
type Shells = TerminalState["sessions"];

const SLOWEST = 15_000;
const SAVE_RETRIES = [500, 1000, 2000];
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
export function openSession(
  computer: Computer,
  net: Net,
  deps: { ended: () => void; clock?: Clock.Clock },
) {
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
  let limits: ProviderLimits[] = [];
  const watchers = new Set<() => void>();
  const turns = new Map<string, Turn>();
  const uploads = Layer.effect(
    FileUploads,
    Effect.map(Gateway, (gateway) =>
      makeUploads((query, bytes) =>
        ask<string>("attach?" + query, bytes, 120_000).pipe(Effect.provideService(Gateway, gateway)),
      ),
    ),
  );
  const layer = uploads.pipe(Layer.provideMerge(gatewayLayer(net)));
  const runtime = ManagedRuntime.make(
    deps.clock ? Layer.merge(layer, Layer.succeed(Clock.Clock, deps.clock)) : layer,
  );
  const online = Latch.makeUnsafe();
  let disconnected = Deferred.makeUnsafe<never, NetworkError>();
  let connection: Fiber.Fiber<void> | undefined;
  let retry: Fiber.Fiber<void> | undefined;
  let wait = 1000;
  let away = false;
  let closed = false;
  /** Counts connections, so that an answer to an older one changes nothing. */
  let attempt = 0;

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
      policy: view.info?.policy,
    });
  };

  const end: Effect.Effect<void> = Effect.uninterruptible(
    Effect.suspend(() => {
      if (isOver()) return Effect.void;
      disconnect();
      turns.clear();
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
      // Disposing from this fiber lets it finish delivering the refusal to the caller.
      return runtime.disposeEffect.pipe(Effect.andThen(Effect.sync(deps.ended)));
    }),
  );
  // Change the connection only after the request has won its disconnect race.
  const handleRefusal = (error: Refusal) =>
    error.status === 401 ? end : error.status === 409 ? Effect.sync(reload) : Effect.void;

  const post = Effect.fn("Session.post")(function* (path: string, body: object) {
    const gateway = yield* Gateway;
    const isBytes = body instanceof Uint8Array;
    const answer = yield* gateway.request({
      path,
      headers: {
        authorization: "Bearer " + computer.token,
        "Content-Type": isBytes ? "application/octet-stream" : "application/json",
        "x-w-code-page": page,
      },
      body: isBytes ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body),
    });
    if (answer.status === 200) return answer;
    const reason = (yield* answer.text) || computer.label + " refused this.";
    return yield* Effect.fail(new Refusal({ status: answer.status, message: reason }));
  });
  const unpaired = () =>
    new SessionError({ message: "This phone is not paired with " + computer.label + " any more." });
  const run = <A, E>(
    work: Effect.Effect<A, E, Gateway | FileUploads>,
    signal?: AbortSignal,
  ): Promise<A> => (isOver() ? Promise.reject(unpaired()) : runtime.runPromise(work, { signal }));

  function ask<T>(name: string, args: object, patience = SLOW.has(name) ? 90_000 : 15_000) {
    return Effect.gen(function* () {
      const answer = yield* post("/api/" + name, args);
      return yield* readJson<T>(yield* answer.text);
    }).pipe(
      Effect.scoped,
      (work) => timed(work, patience),
      Effect.raceFirst(Deferred.await(disconnected)),
      Effect.tapErrorTag("Refusal", handleRefusal),
      Effect.mapError((error) =>
        error instanceof Refusal
          ? error
          : new NetworkError({
              message: "Could not reach " + computer.label + ".",
              cause: error,
            }),
      ),
    );
  }
  const call = <M extends Exclude<keyof Methods, keyof WorkspaceMethods>>(
    name: M,
    ...args: Parameters<Methods[M]>
  ) => ask<ReturnType<Methods[M]>>(name, args);

  // --- The connection

  function detachTurns() {
    for (const turn of turns.values()) Deferred.doneUnsafe(turn.rejoin, Effect.void);
  }
  function disconnect() {
    attempt++;
    online.closeUnsafe();
    Deferred.doneUnsafe(disconnected, Effect.fail(new NetworkError({ message: "Disconnected" })));
    disconnected = Deferred.makeUnsafe();
    retry?.interruptUnsafe();
    for (const pending of pendingSaves.values()) pending.interruptUnsafe();
    pendingSaves.clear();
    connection?.interruptUnsafe();
    connection = undefined;
  }
  function lost(message: string) {
    if (isOver()) return;
    disconnect();
    detachTurns();
    show({ phase: "offline", problem: message });
    if (away) return;
    retry = runtime.runFork(
      Effect.sleep(wait).pipe(
        Effect.map(() => {
          retry = undefined;
          connect();
        }),
      ),
    );
    wait = Math.min(wait * 2, SLOWEST);
  }
  /** The host no longer knows this page, so everything is read again. */
  function reload() {
    if (isOver()) return;
    detachTurns();
    turns.clear();
    shared = undefined;
    connect();
  }
  function connect() {
    if (isOver()) return;
    disconnect();
    const mine = attempt;
    if (view.phase !== "connecting") show({ phase: "connecting" });
    const live = Effect.gen(function* () {
      // The session only goes to the computer it is for.
      if ((yield* identify).id !== computer.id)
        return yield* problem("Another computer answers at this address. Nothing was sent to it.");
      yield* timed(Effect.scoped(post("/session", {}))).pipe(
        Effect.tapErrorTag("Refusal", handleRefusal),
      );
      if (shared) yield* pull();
      if (mine !== attempt) return;
      if (!shared) yield* load(mine);
      if (mine !== attempt) return;
      const gateway = yield* Gateway;
      yield* gateway.listen("/api/live?page=" + page, ["w-code", computer.token], {
        open() {
          if (mine !== attempt) return;
          wait = 1000;
          show({ phase: "ready", problem: saveProblem() });
          online.openUnsafe();
          runtime.runFork(pull());
          const projects = new Set([...dirty].flatMap((id) => find(id)?.project ?? []));
          for (const project of projects) {
            if ((saveConflicts.get(project) ?? 0) < 2) runtime.runFork(flush(project, 0));
          }
        },
        message() {
          if (mine === attempt) runtime.runFork(pull());
        },
        close(code) {
          if (mine !== attempt) return;
          if (code === 4001) {
            Effect.runFork(end);
            return;
          }
          if (code === 4002) return reload();
          lost("The connection to " + computer.label + " was lost.");
        },
      });
      return yield* Effect.never;
    });
    connection = runtime.runFork(
      live.pipe(
        Effect.scoped,
        Effect.catch((error) =>
          Effect.sync(() => {
            if (mine === attempt) lost(error.message);
          }),
        ),
      ),
    );
  }
  const load = Effect.fn("Session.load")(function* (mine: number) {
    const info = yield* ask<Info>("init", [], 60_000);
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
    limits = [];
    if (info.preferences?.device.fallbackModel)
      runtime.runFork(
        call("usageLimits").pipe(
          Effect.tap((list) =>
            Effect.sync(() => {
              if (mine === attempt) limits = list;
            }),
          ),
          Effect.ignore,
        ),
      );
    for (const turn of info.activeTurns ?? []) follow(turn);
    for (const { id, provider, enabled } of info.accounts ?? [])
      if (enabled)
        runtime.runFork(
          call("models", provider, id === provider ? undefined : id).pipe(
            Effect.tap((models) =>
              Effect.sync(() => {
                if (mine === attempt && models.length)
                  show({ models: { ...view.models, [id]: models } });
              }),
            ),
            Effect.ignore,
          ),
        );
  });

  // --- What others changed, and what this phone did
  //
  // The host remembers what this phone last had, and takes everything that differs in a save for
  // the phone's own change. So the two never overlap, and an answer that got lost, which the host
  // counts as delivered, means loading again. Otherwise a save could take back someone's work.

  const line = Semaphore.makeUnsafe(1);
  const inLine = line.withPermits(1);
  let asking = false;
  function pull(): Effect.Effect<void, never, Gateway> {
    if (asking) return inLine(Effect.void);
    asking = true;
    let queued = true;
    return inLine(
      Effect.gen(function* () {
        queued = false;
        asking = false;
        const mine = attempt;
        if (!shared) return;
        const baseline = shared;
        const changes = yield* call("sync").pipe(
          // Once a pull reached the host it might already have advanced the page.
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              if (shared === baseline) shared = undefined;
            }),
          ),
          Effect.catch((error) =>
            Effect.sync(() => {
              if (error instanceof Refusal) return;
              if (shared === baseline) shared = undefined;
              if (mine === attempt) lost("The connection to " + computer.label + " was lost.");
            }),
          ),
        );
        if (!changes || shared !== baseline) return;
        if (mine !== attempt) {
          shared = undefined;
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
      }),
    ).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          if (queued) asking = false;
        }),
      ),
    );
  }
  const dirty = new Set<string>();
  const edits = new Map<string, Update[]>();
  const pendingSaves = new Map<string, Fiber.Fiber<void>>();
  const saveFailures = new Map<string, string>();
  const saveConflicts = new Map<string, number>();
  const saveProblem = () => [...saveFailures.values()].join("\n");

  function scheduleSave(project: string, delay: number, tries: number) {
    pendingSaves.get(project)?.interruptUnsafe();
    pendingSaves.set(
      project,
      runtime.runFork(Effect.sleep(delay).pipe(Effect.andThen(flush(project, tries, true)))),
    );
  }
  function save(id: string) {
    dirty.add(id);
    const project = find(id)?.project;
    if (!project) return;
    saveConflicts.delete(project);
    if (view.phase === "ready") scheduleSave(project, 120, 0);
  }
  /** Changes a thread the way the user asked, again if the threads have to be loaded before it is saved. */
  function edit(id: string, update: Update) {
    edits.set(id, [...(edits.get(id) ?? []), update]);
    change(id, (thread) => ({ ...thread, ...update(thread) }));
    save(id);
  }
  /** Rebuild the payload under the sync lock on every attempt. Never hold the lock during backoff. */
  function flush(
    project: string,
    tries: number,
    scheduled = false,
  ): Effect.Effect<void, never, Gateway> {
    const mine = attempt;
    return inLine(
      Effect.gen(function* () {
        // A newer edit can supersede a queued save, but must never interrupt a write.
        if (scheduled) pendingSaves.delete(project);
        if (mine !== attempt || !shared || view.phase !== "ready") return;
        const threads = view.threads.filter(
          (thread) => thread.project === project && dirty.has(thread.id),
        );
        if (!threads.length) return;
        const sent = threads.map(({ id }) => [id, edits.get(id) ?? []] as const);
        for (const [id] of sent) {
          dirty.delete(id);
          edits.delete(id);
        }
        const result = yield* Effect.result(call("persist", { ...shared, threads }, [project], true));
        if (result._tag === "Success") {
          saveConflicts.delete(project);
          if (saveFailures.delete(project) && mine === attempt) show({ problem: saveProblem() });
          return;
        }
        for (const [id, before] of sent) {
          dirty.add(id);
          const all = [...before, ...(edits.get(id) ?? [])];
          if (all.length) edits.set(id, all);
        }
        const error = result.failure;
        if (isOver()) return;
        if (error instanceof Refusal && error.status === 409) {
          // A stale page has already triggered reload. Allow one replay, then wait for a new edit.
          const conflicts = (saveConflicts.get(project) ?? 0) + 1;
          saveConflicts.set(project, conflicts);
          if (conflicts < 2) return;
        } else if (mine !== attempt) return;
        const transient =
          error instanceof NetworkError ||
          error.status === 408 ||
          error.status === 429 ||
          error.status >= 500;
        if (transient && tries < SAVE_RETRIES.length) {
          if (!pendingSaves.has(project)) scheduleSave(project, SAVE_RETRIES[tries], tries + 1);
          return;
        }
        saveFailures.set(project, "Could not save changes on " + computer.label + ". " + error.message);
        if (view.phase === "ready") show({ problem: saveProblem() });
      }),
    );
  }

  // --- Turns

  function working(id: string, text: string) {
    const { [id]: before = "", ...rest } = view.busy;
    if (before !== text) show({ busy: text ? { ...rest, [id]: text } : rest });
  }

  /** A dropped subscription can only rejoin the journal. Only the initial request may start a job. */
  const stay = Effect.fn("Session.stay")(function* (turn: Turn, job?: Job, started?: () => void) {
    const { id, thread } = turn;
    const isMine = () => turns.get(thread) === turn && !isOver();
    let first = job;
    while (isMine()) {
      const seen: Seen = { statuses: [] };
      const subscribe = Effect.gen(function* () {
        const answer = first
          ? yield* post("/api/run", first)
          : yield* post("/api/follow", { workspace: turn.workspace, id: thread, turnId: id });
        if (!isMine()) return;
        started?.();
        if (!first) change(thread, (item) => restartTurn(item, id));
        show({ requests: { ...view.requests, [thread]: [] } });
        yield* answer.lines.pipe(
          Stream.mapEffect(readJson<WireEvent>),
          Stream.runForEachWhile((event) =>
            Effect.sync(() => {
              if (!isMine()) return false;
              if (event.type === "end" || event.type === "error") {
                finish(turn, event, seen);
                return false;
              }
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
                  requests: {
                    ...view.requests,
                    [thread]: asked.filter((item) => item.id !== event.value),
                  },
                });
              return true;
            }),
          ),
        );
      });
      // The subscription owns its request. Closing it never calls the host's cancel method.
      yield* subscribe.pipe(
        Effect.scoped,
        Effect.raceFirst(Deferred.await(turn.rejoin)),
        Effect.catchTag("NetworkError", () => Effect.void),
      );
      if (!isMine()) return;
      first = undefined;
      working(thread, "Reconnecting…");
      // The socket may not have noticed yet that the network is gone.
      if (view.phase === "ready") yield* Effect.sleep(500);
      yield* online.await;
      turn.rejoin = Deferred.makeUnsafe();
    }
  });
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
    if (next) runtime.runFork(launch(thread, next).pipe(Effect.ignore));
  }
  function follow({ id, thread, workspace, started }: ActiveTurn) {
    if (turns.has(thread) || !find(thread)) return;
    const turn: Turn = { id, thread, workspace, rejoin: Deferred.makeUnsafe() };
    turns.set(thread, turn);
    working(thread, "Working…");
    change(thread, (item) => restartTurn(item, id, started));
    runtime.runFork(
      stay(turn).pipe(
        Effect.tapError(handleRefusal),
        Effect.catch(() => Effect.sync(() => forget(turn))),
      ),
    );
  }
  /** The messages with the tool calls the computer keeps apart. */
  const wholeMessages = Effect.fn("Session.wholeMessages")(function* (messages: Message[]) {
    const turns = turnsApart(messages);
    if (!turns.length) return messages;
    const steps = yield* call("turnSteps", turns);
    return messages.map((message) => withSteps(message, (turn) => steps[turn]));
  });
  /** Resolves once the computer has the message, and rejects when it certainly does not. */
  const launch = Effect.fn("Session.launch")(function* (thread: Thread, message: FollowUp) {
    const { id, provider, account, access, fresh } = thread;
    const sessionId = fresh ? undefined : thread.sessionId;
    const workspace = rootOf(thread);
    if (!workspace)
      return yield* problem("The project of this thread is not open on " + computer.label + ".");
    if (turns.has(id)) return yield* problem("This thread is already working.");
    if (view.phase !== "ready")
      return yield* problem("Not connected to " + computer.label + ". Nothing was sent.");
    const { id: model, model: listed } = threadModel(thread, view.models);
    const turn: Turn = { id: message.id, thread: id, workspace, rejoin: Deferred.makeUnsafe() };
    turns.set(id, turn);
    const isNew = !find(id);
    if (isNew) show({ threads: [thread, ...view.threads] });
    change(id, (item) => beginTurn(item, message, Date.now()));
    working(id, "Starting…");
    // A session has the conversation. Without one it goes along, with what the commands printed.
    const messages =
      sessionId || fresh
        ? thread.messages
        : yield* wholeMessages(thread.messages).pipe(
            Effect.catch((error) =>
              error instanceof Refusal && (error.status === 401 || error.status === 409)
                ? Effect.fail(error)
                : Effect.succeed(thread.messages),
            ),
          );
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
    const acknowledged = yield* Deferred.make<void, Refusal | SessionError>();
    const missing = () =>
      new SessionError({ message: "The message did not reach " + computer.label + ". Send it again." });
    const watching = stay(turn, job, () => {
      if (!Deferred.doneUnsafe(acknowledged, Effect.void)) return;
      save(id);
      if (thread.title === "New thread") runtime.runFork(name(thread, workspace, message.text));
    });
    runtime.runFork(
      watching.pipe(
        Effect.matchEffect({
          // A reload can detach the watcher before the first answer. The new state tells us if it arrived.
          onSuccess: () =>
            Effect.gen(function* () {
              if (Deferred.isDoneUnsafe(acknowledged)) return;
              yield* online.await;
              if (find(id)?.messages.some((item) => item.turnId === message.id))
                yield* Deferred.succeed(acknowledged, undefined);
              else yield* Deferred.fail(acknowledged, missing());
            }),
          onFailure: (error) =>
            Effect.gen(function* () {
              forget(turn);
              if (Deferred.isDoneUnsafe(acknowledged)) return yield* handleRefusal(error);
              // A follow-up that starts a turn stays in the queue when it could not.
              show({
                threads: view.threads.flatMap((item) =>
                  item.id !== id ? [item] : isNew ? [] : [{ ...thread, updated: item.updated }],
                ),
              });
              const unknown =
                error.status !== 401 && error.status !== 409 && error.message === "Unknown turn";
              yield* Deferred.fail(acknowledged, unknown ? missing() : error);
            }),
        }),
      ),
    );
    // An unacknowledged send owns the refusal. Its watcher must not interrupt this waiter.
    yield* Deferred.await(acknowledged).pipe(Effect.tapErrorTag("Refusal", handleRefusal));
  });
  /** Lets a model write the title, as the workbench does, unless the user turned that off. */
  const name = Effect.fn("Session.name")(function* (thread: Thread, workspace: string, text: string) {
    if (!preferencesOf(thread.project).generateTitles) return;
    const before = find(thread.id)?.title;
    const { provider, account } = thread;
    const request = { thread: thread.id, provider, account, message: text };
    const title = yield* ask<string>("generateTitle", [workspace, request], 60_000).pipe(
      Effect.orElseSucceed(() => ""),
    );
    if (title) edit(thread.id, (item) => (item.title === before ? { title } : {}));
  });
  const queue = (id: string, message: FollowUp, first = false) =>
    edit(id, (thread) =>
      thread.queue?.some((item) => item.id === message.id) ||
      thread.messages.some((item) => item.turnId === message.id)
        ? {}
        : enqueue(thread, message, first),
    );

  const send = Effect.fn("Session.send")(function* (id: string, text: string, files: Attachment[] = []) {
    const thread = find(id);
    if (!thread || thread.settled || isClosed(thread))
      return yield* problem("This thread takes no messages.");
    const message = messageOf(text, files);
    if (!turns.has(id) && !thread.queue?.length) return yield* launch(thread, message);
    const preferred = preferencesOf(thread.project).followUpBehavior;
    const block = steerBlock(thread, message);
    if (turns.has(id) && followUpAction(preferred, false, block) === "steer") {
      const steer = {
        text: message.text,
        prompt: promptOf(message),
        images: imagesOf(message),
        attachments: message.attachments,
      };
      if (yield* call("steer", id, steer)) {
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
      if (!turns.has(id)) return yield* launch(find(id) ?? thread, message);
      return queue(id, message, true);
    }
    queue(id, message);
  });

  connect();
  return {
    computer,
    get: () => view,
    watch(watcher: () => void) {
      watchers.add(watcher);
      return () => void watchers.delete(watcher);
    },
    call: <M extends Exclude<keyof Methods, keyof WorkspaceMethods>>(
      name: M,
      ...args: Parameters<Methods[M]>
    ) => run(call(name, ...args)),
    callIn: <M extends keyof WorkspaceMethods>(
      root: string,
      name: M,
      ...args: Parameters<WorkspaceMethods[M]>
    ) => run(ask<ReturnType<WorkspaceMethods[M]>>(name, [root, ...args])),
    socket(path: string, events: Events) {
      if (isOver()) throw unpaired();
      const scope = Scope.forkUnsafe(runtime.scope);
      const close = () => {
        Effect.runFork(Scope.close(scope, Exit.void));
      };
      const socket = runtime.runSync(
        Gateway.use((gateway) =>
          gateway.listen(path, ["w-code", computer.token], {
            ...events,
            close(code, reason) {
              close();
              events.close(code, reason);
            },
          }),
        ).pipe(
          Scope.provide(scope),
          Effect.onError(() => Scope.close(scope, Exit.void)),
        ),
      );
      return { send: (text: string) => socket.send(text), close };
    },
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
        { limits, accounts: view.info?.accounts ?? [] },
      );
      return { project, provider, account, access, model, effort };
    },
    start({ text, files = [], ...choice }: Draft) {
      const thread = { ...createThread(choice.provider, choice), ...choice };
      return run(launch(thread, messageOf(text, files)).pipe(Effect.as(thread.id)));
    },
    send: (...args: Parameters<typeof send>) => run(send(...args)),
    wholeMessages: (messages: Message[]) => run(wholeMessages(messages)),
    unqueue: (id: string, message: string) => edit(id, (thread) => removeQueued(thread, message)),
    /** Starts the first waiting message. */
    resumeQueue(id: string) {
      const thread = find(id);
      const next = thread?.queue?.[0];
      return run(next ? launch({ ...thread, queueHeld: false }, next) : Effect.void);
    },
    stop(id: string) {
      return run(
        call("cancel", id).pipe(
          Effect.flatMap((ok) => (ok ? Effect.void : problem("This thread is not working any more."))),
        ),
      );
    },
    respond(id: string, request: string, reply: AgentReply) {
      return run(
        call("respond", id, request, reply).pipe(
          Effect.flatMap((ok) => (ok ? Effect.void : problem("This request is no longer active."))),
        ),
      );
    },
    /** Moves a thread in the list, or renames it. */
    place: (id: string, change: Edit) => edit(id, () => change),
    /** Copies a file to the computer in parts and returns the path of the copy. */
    upload: (file: Picked, part: number, progress: (sent: number) => void) =>
      run(FileUploads.use((uploads) => uploads.upload(file, part, progress))),
    runFiles: <A, E>(work: Effect.Effect<A, E, FileUploads>, signal?: AbortSignal) => run(work, signal),
    /** The app went to the background. The system cuts its connections there. */
    pause() {
      away = true;
      retry?.interruptUnsafe();
    },
    /** The app is back. Its connections may be dead without saying so. */
    resume() {
      away = false;
      if (isOver()) return;
      wait = 1000;
      detachTurns();
      connect();
    },
    close() {
      if (closed) return;
      closed = true;
      disconnect();
      turns.clear();
      watchers.clear();
      void runtime.dispose();
    },
  };
}
export type Session = ReturnType<typeof openSession>;
export type { Provider };
