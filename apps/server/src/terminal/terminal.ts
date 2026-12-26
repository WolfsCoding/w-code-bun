import { Context, Data, Effect, Exit, Layer, Schema, Scope } from "effect";
import { realpathSync } from "node:fs";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Terminal } from "@xterm/headless";
import type { ServerWebSocket, WebSocketHandler } from "bun";
import {
  terminalTaken,
  type TerminalLayout,
  type TerminalRequest,
  type TerminalScreen,
  type TerminalState,
} from "@w-code/contracts/terminal";
import { splitArgs, type CustomShell } from "@w-code/preferences/shells";
import { busyShells } from "./busy";
import { foundShells, type Shell } from "./shells";

const windows = process.platform === "win32";
/** A failure the page may show, unlike a request that breaks the rules. */
export class ShellError extends Data.TaggedError("ShellError")<{ message: string; cause?: unknown }> {}
export class TerminalRequestError extends Data.TaggedError("TerminalRequestError")<{ cause: unknown }> {}

type Open = Omit<Extract<TerminalRequest, { type: "open" }>, "token"> & { token?: unknown };
type Pty = Pick<Bun.Subprocess, "pid" | "kill" | "terminal" | "exited">;
export class PtyAdapter extends Context.Service<
  PtyAdapter,
  {
    shells: typeof foundShells;
    canonical: (cwd: string) => string;
    spawn: (
      argv: string[],
      options: {
        cwd: string;
        env: NodeJS.ProcessEnv;
        windowsVerbatimArguments: boolean;
        terminal: { cols: number; rows: number; data: (pty: Bun.Terminal, data: Uint8Array) => void };
      },
    ) => Pty;
  }
>()("w-code/PtyAdapter") {}

const nativePty: PtyAdapter["Service"] = {
  shells: foundShells,
  canonical: realpathSync,
  spawn: (argv, options) => Bun.spawn(argv, options),
};
export const PtyAdapterLive = Layer.succeed(PtyAdapter, nativePty);

const maxSockets = 64;
const maxShells = 32;
const maxLayout = 64 * 1024;
const backpressureLimit = 8 * 1024 * 1024;
/** How much output may wait for a page before it gets the screen instead, so Ctrl+C shows soon. */
const maxBehind = 256 * 1024;
const scrollback = 5000;

type Session = {
  id: string;
  thread: string;
  profile: string;
  cwd: string;
  process: Pty;
  scope: Scope.Closeable;
  /** Follows what the shell prints, so a page that attaches gets the screen instead of a log. */
  screen: Terminal;
  serializer: SerializeAddon;
  exit?: number;
  viewer?: Socket;
  /** The paired device that started it. */
  device?: string;
};
/**
 * `waiting` holds output that arrives while a screen is being made. `behind` leaves output out until
 * a slow page has read what was sent. `device` is set for a paired device, which the gateway signed
 * in before it opened the socket.
 */
type Client = {
  timer?: Timer;
  session?: Session;
  waiting?: Uint8Array[];
  behind?: boolean;
  device?: string;
};
type Socket = ServerWebSocket<Client>;

/** `argv` so that the shell runs one command and ends with its exit code. */
function runner(profile: string, argv: string[], line: string) {
  if (profile === "Shell") return [argv[0], "-ic", line];
  if (profile === "PowerShell")
    return [...argv, "-EncodedCommand", Buffer.from(line, "utf16le").toString("base64")];
  // With /s only the outer quotes go, so the command keeps its own.
  if (profile === "Command Prompt") return [...argv, "/s", "/c", `"${line}"`];
  throw Error("This shell runs no single commands");
}

const identifier = Schema.String.check(Schema.isPattern(/^[\w-]{1,100}$/));
const validId = Schema.is(identifier);
const size = {
  cols: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 1000 })),
  rows: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 })),
};
// Paired devices are already authenticated by the gateway. Other clients must present
// the host token, which is checked before any lookup or spawn.
const credentials = { id: identifier, token: Schema.optionalKey(Schema.Unknown) };
const opening = Schema.Struct({
  type: Schema.Literal("open"),
  ...credentials,
  ...size,
  thread: identifier,
  profile: Schema.String,
  cwd: Schema.String,
  run: Schema.optionalKey(Schema.String.check(Schema.isPattern(/\S/))),
});
const validOpen = Schema.is(opening);
const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Union([
      opening,
      Schema.Struct({ type: Schema.Literal("attach"), ...credentials }),
      Schema.Struct({ type: Schema.Literal("input"), data: Schema.String }),
      Schema.Struct({ type: Schema.Literal("resize"), ...size }),
      Schema.Struct({ type: Schema.Literals(["clear", "end"]) }),
    ]),
  ),
);

/**
 * Shells belong to the host. A socket shows one and sends it input, and a page that reloads
 * attaches to it again. They end when a page asks, their project closes or the host does. A page
 * only names a shell. What it runs comes from this computer or from `custom`, the user's settings.
 * `open` returns the variables for shells in a workspace root, or nothing when it is not open.
 */
function makeManager(
  adapter: PtyAdapter["Service"],
  open: (root: string) => Record<string, string> | undefined,
  token: string,
  custom: () => CustomShell[],
) {
  let found: Shell[] | undefined;
  const shells = () => (found ??= adapter.shells());
  function command(profile: string): Shell {
    const known = shells().find((shell) => shell.name === profile);
    if (known) return known;
    const own = custom().find((shell) => shell.name === profile);
    if (!own) throw new ShellError({ message: "This shell is no longer in Settings" });
    return { name: profile, argv: [own.path, ...(splitArgs(own.args) ?? [])] };
  }
  const clients = new Set<Socket>();
  const sessions = new Map<string, Session>();
  const layouts = new Map<string, TerminalLayout>();

  function detach(ws: Socket) {
    clearTimeout(ws.data.timer);
    clients.delete(ws);
    if (ws.data.session?.viewer === ws) ws.data.session.viewer = undefined;
    ws.data.session = undefined;
  }
  const terminate = (session: Session, code = 1001, reason = "Terminal closed") =>
    Effect.sync(() => {
      if (sessions.get(session.id) === session) sessions.delete(session.id);
      if (session.viewer) {
        const viewer = session.viewer;
        detach(viewer);
        viewer.close(code, reason);
      }
    }).pipe(Effect.ensuring(Scope.close(session.scope, Exit.void)));
  function end(session: Session) {
    Effect.runSync(terminate(session));
  }
  // A bad kill must not strand later shells or unauthenticated viewers. Preserve creation
  // order, then report the first failure once all cleanup has run.
  const shutdown = (include: (session: Session) => boolean, all: boolean, reason: string) =>
    Effect.gen(function* () {
      const results = yield* Effect.forEach([...sessions.values()].filter(include), (session) =>
        Effect.exit(terminate(session, 1001, reason)),
      );
      if (all)
        for (const ws of [...clients]) {
          results.push(
            yield* Effect.exit(
              Effect.sync(() => {
                detach(ws);
                ws.close(1001, reason);
              }),
            ),
          );
        }
      const failed = results.find(Exit.isFailure);
      if (failed) return yield* Effect.failCause(failed.cause);
    });
  function prepare(msg: Open) {
    if (!validOpen(msg)) throw Error();
    const { id, profile, cwd, run } = msg;
    const shell = command(profile);
    const argv =
      run === undefined
        ? [...shell.argv, ...(shell.interactive ?? [])]
        : runner(profile, shell.argv, run);
    const env = open(cwd);
    if (!env || adapter.canonical(cwd) !== cwd) throw Error("Workspace root changed");
    const previous = sessions.get(id);
    if (previous && previous.exit === undefined) throw Error("Terminal is running");
    if ([...sessions.values()].filter((other) => other.exit === undefined).length >= maxShells)
      throw Error("Too many terminals");
    return { previous, argv, env };
  }
  const start = Effect.fn("TerminalManager.start")(function* (msg: Open, device?: string) {
    const { id, thread, profile, cwd, cols, rows, run } = msg;
    const { previous, argv, env } = yield* Effect.try({
      try: () => prepare(msg),
      catch: (cause) => (cause instanceof ShellError ? cause : new TerminalRequestError({ cause })),
    });
    // The screen survives a natural exit so a later viewer can still restore it.
    const scope = yield* Scope.make();
    const screen = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new Terminal({
            cols,
            rows,
            scrollback,
            allowProposedApi: true,
            windowsPty: windows ? { backend: "conpty" } : undefined,
          }),
      ),
      (screen) => Effect.sync(() => screen.dispose()),
    ).pipe(Scope.provide(scope));
    const serializer = new SerializeAddon();
    let session: Session | undefined;
    const spawn = () => {
      screen.loadAddon(serializer);
      return adapter.spawn(argv, {
        cwd,
        env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", ...env },
        windowsVerbatimArguments: run !== undefined && profile === "Command Prompt",
        terminal: {
          cols,
          rows,
          data(_, data) {
            if (!session || sessions.get(id) !== session) return;
            try {
              screen.write(data);
            } catch {
              // xterm refuses output it cannot keep up with. Only a later screen misses it.
            }
            const viewer = session.viewer;
            if (!viewer || viewer.data.behind) return;
            if (viewer.data.waiting) viewer.data.waiting.push(data);
            else if (viewer.getBufferedAmount() > maxBehind) viewer.data.behind = true;
            else if (viewer.readyState === 1) viewer.sendBinary(data);
          },
        },
      });
    };
    const child = yield* Effect.try({
      try: spawn,
      catch: (cause) =>
        new ShellError({
          message: "This shell could not start. Check its path in Settings",
          cause,
        }),
    }).pipe(Effect.onError(() => Scope.close(scope, Exit.void)));
    session = { id, thread, profile, cwd, process: child, screen, serializer, device, scope };
    const current = session;
    yield* Scope.addFinalizer(
      scope,
      Effect.gen(function* () {
        if (current.exit !== undefined) return;
        yield* Effect.sync(() => child.kill()).pipe(
          Effect.ensuring(Effect.sync(() => child.terminal?.close())),
        );
      }),
    );
    if (previous) yield* terminate(previous).pipe(Effect.onError(() => Scope.close(scope, Exit.void)));
    sessions.set(id, session);
    const observe = Effect.gen(function* () {
      const code = yield* Effect.promise(() => child.exited);
      const session = current;
      if (sessions.get(id) !== session) return;
      session.exit = code;
      child.terminal?.close();
      const viewer = session.viewer;
      // A page that waits for its screen is closed by `restore`, after sending it.
      if (viewer && !viewer.data.waiting && !viewer.data.behind) {
        detach(viewer);
        viewer.close(1000, String(code));
      }
    });
    yield* Effect.forkIn(observe, scope, { startImmediately: true });
    return session;
  });
  function show(ws: Socket, session: Session) {
    const previous = session.viewer;
    if (previous) {
      detach(previous);
      previous.close(terminalTaken, "Terminal opened in another window");
    }
    session.viewer = ws;
    ws.data.session = session;
  }
  /** Sends the screen as it is now. `before` goes ahead of it. */
  function restore(ws: Socket, session: Session, before = "") {
    const waiting: Uint8Array[] = [];
    ws.data.waiting = waiting;
    // Runs once everything printed so far is on the screen, and before anything printed later.
    session.screen.write("", () => {
      ws.data.waiting = undefined;
      if (session.viewer !== ws || ws.readyState !== 1) return;
      let screen = "";
      for (const lines of [scrollback, 500, 0]) {
        screen = session.serializer.serialize({ scrollback: lines });
        if (screen.length < backpressureLimit / 4) break;
      }
      const { cols, rows } = session.screen;
      ws.send(JSON.stringify({ screen: before + screen, cols, rows } satisfies TerminalScreen));
      for (const data of waiting) ws.sendBinary(data);
      if (session.exit === undefined) return;
      detach(ws);
      ws.close(1000, String(session.exit));
    });
  }

  const websocket: WebSocketHandler<Client> = {
    maxPayloadLength: 1024 * 1024,
    backpressureLimit,
    closeOnBackpressureLimit: true,
    idleTimeout: 0,
    open(ws) {
      if (clients.size >= maxSockets) return ws.close(1013, "Too many terminals");
      clients.add(ws);
      ws.data.timer = setTimeout(() => ws.close(1008, "Sign in timed out"), 5000);
    },
    message(ws, raw) {
      if (!clients.has(ws) || ws.readyState !== 1) return;
      try {
        if (typeof raw !== "string") throw Error();
        const msg = decodeRequest(raw);
        const { session } = ws.data;
        if (session) {
          const pty = session.process.terminal;
          if (msg.type === "input") pty?.write(msg.data);
          else if (msg.type === "resize") {
            if (msg.cols === session.screen.cols && msg.rows === session.screen.rows) return;
            pty?.resize(msg.cols, msg.rows);
            session.screen.resize(msg.cols, msg.rows);
          } else if (msg.type === "clear") session.screen.clear();
          else if (msg.type === "end") end(session);
          else throw Error();
          return;
        }
        // Sign in before touching a shell. Keep the token out of socket URLs and shell arguments.
        const { device } = ws.data;
        if (msg.type !== "open" && msg.type !== "attach") throw Error();
        if (device === undefined && msg.token !== token) throw Error();
        if (msg.type === "open") show(ws, Effect.runSync(start(msg, device)));
        else {
          const running = sessions.get(msg.id);
          if (!running) throw Error();
          show(ws, running);
          restore(ws, running);
        }
        clearTimeout(ws.data.timer);
      } catch (error) {
        detach(ws);
        ws.close(1008, error instanceof ShellError ? error.message : "Terminal request failed");
      }
    },
    drain(ws) {
      const { session, behind } = ws.data;
      if (!session || !behind || ws.getBufferedAmount()) return;
      ws.data.behind = false;
      // The page still shows the output from before the gap, so its terminal starts over.
      restore(ws, session, "\x1bc");
    },
    close: detach,
  };
  return {
    start,
    websocket,
    /** The names of the shells of this computer, the default first. */
    profiles: () => shells().map((shell) => shell.name),
    state(): TerminalState {
      return {
        sessions: [...sessions.values()].map(({ id, thread, profile, cwd, viewer }) => ({
          id,
          thread,
          profile,
          cwd,
          viewed: !!viewer,
        })),
        layouts: Object.fromEntries(layouts),
      };
    },
    /** Keeps how a thread's panel is arranged for the next page. The page checks what it reads. */
    arrange(thread: string, layout: TerminalLayout | null) {
      if (!validId(thread)) throw Error("Unknown thread");
      if (!layout) layouts.delete(thread);
      else if (JSON.stringify(layout).length > maxLayout) throw Error("Too many terminals");
      else layouts.set(thread, layout);
      return true;
    },
    end(id: string) {
      const session = sessions.get(id);
      if (session) end(session);
      return !!session;
    },
    /** The workspace roots with a running shell. */
    folders: () => [...sessions.values()].flatMap(({ cwd, exit }) => (exit === undefined ? [cwd] : [])),
    /** How many terminals run a program, unlike a shell that waits for a command. */
    busy: () =>
      busyShells(
        [...sessions.values()].flatMap(({ process, exit }) => (exit === undefined ? [process.pid] : [])),
        shells().find((shell) => shell.name === "Git Bash")?.argv[0],
      ),
    /** Ends the shells a paired device started, once it lost its access. */
    closeDevice(device: string) {
      Effect.runSync(shutdown((session) => session.device === device, false, "Terminal closed"));
    },
    /** Ends every shell, or only the shells started in the given workspace roots. */
    close(roots?: string[]) {
      Effect.runSync(
        shutdown((session) => !roots || roots.includes(session.cwd), !roots, "Project closed"),
      );
    },
  };
}

type Manager = ReturnType<typeof makeManager>;
type Options = [
  open: (root: string) => Record<string, string> | undefined,
  token: string,
  custom: () => CustomShell[],
];

export class TerminalManager extends Context.Service<TerminalManager, Manager>()(
  "w-code/TerminalManager",
) {}

export const terminalLayer = (...options: Options) =>
  Layer.effect(
    TerminalManager,
    Effect.gen(function* () {
      const manager = makeManager(yield* PtyAdapter, ...options);
      yield* Effect.addFinalizer(() => Effect.sync(() => manager.close()));
      return manager;
    }),
  );

export function terminalServer(...options: Options) {
  const { start: _, ...server } = makeManager(nativePty, ...options);
  return server;
}
