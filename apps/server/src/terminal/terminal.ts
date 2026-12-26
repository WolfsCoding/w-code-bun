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
class ShellError extends Error {}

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
  process: Bun.Subprocess;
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

function validSize(cols: number, rows: number) {
  return (
    Number.isInteger(cols) &&
    cols >= 2 &&
    cols <= 1000 &&
    Number.isInteger(rows) &&
    rows >= 1 &&
    rows <= 500
  );
}
const validId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{1,100}$/.test(id);

/**
 * Shells belong to the host. A socket shows one and sends it input, and a page that reloads
 * attaches to it again. They end when a page asks, their project closes or the host does. A page
 * only names a shell. What it runs comes from this computer or from `custom`, the user's settings.
 * `open` returns the variables for shells in a workspace root, or nothing when it is not open.
 */
export function terminalServer(
  open: (root: string) => Record<string, string> | undefined,
  token: string,
  custom: () => CustomShell[],
) {
  let found: Shell[] | undefined;
  const shells = () => (found ??= foundShells());
  function command(profile: string): Shell {
    const known = shells().find((shell) => shell.name === profile);
    if (known) return known;
    const own = custom().find((shell) => shell.name === profile);
    if (!own) throw new ShellError("This shell is no longer in Settings");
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
  function end(session: Session, code = 1001, reason = "Terminal closed") {
    if (sessions.get(session.id) === session) sessions.delete(session.id);
    const { viewer, process: child } = session;
    if (viewer) {
      detach(viewer);
      viewer.close(code, reason);
    }
    if (session.exit === undefined) {
      child.kill();
      child.terminal?.close();
    }
    session.screen.dispose();
  }
  function start(msg: Extract<TerminalRequest, { type: "open" }>, device?: string) {
    const { id, thread, profile, cwd, cols, rows, run } = msg;
    if (!validId(id) || !validId(thread) || !validSize(cols, rows)) throw Error();
    if (run !== undefined && (typeof run !== "string" || !run.trim())) throw Error();
    const shell = command(profile);
    const argv =
      run === undefined
        ? [...shell.argv, ...(shell.interactive ?? [])]
        : runner(profile, shell.argv, run);
    const env = typeof cwd === "string" && open(cwd);
    if (!env || realpathSync(cwd) !== cwd) throw Error("Workspace root changed");
    const previous = sessions.get(id);
    if (previous && previous.exit === undefined) throw Error("Terminal is running");
    if ([...sessions.values()].filter((other) => other.exit === undefined).length >= maxShells)
      throw Error("Too many terminals");
    const screen = new Terminal({
      cols,
      rows,
      scrollback,
      allowProposedApi: true,
      windowsPty: windows ? { backend: "conpty" } : undefined,
    });
    const serializer = new SerializeAddon();
    screen.loadAddon(serializer);
    const spawn = () =>
      Bun.spawn(argv, {
        cwd,
        env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", ...env },
        windowsVerbatimArguments: run !== undefined && profile === "Command Prompt",
        terminal: {
          cols,
          rows,
          data(_, data) {
            if (sessions.get(id) !== session) return;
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
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn();
    } catch {
      screen.dispose();
      throw new ShellError("This shell could not start. Check its path in Settings");
    }
    const session: Session = { id, thread, profile, cwd, process: child, screen, serializer, device };
    if (previous) end(previous);
    sessions.set(id, session);
    void child.exited.then((code) => {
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
    return session;
  }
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
        const msg = JSON.parse(raw) as TerminalRequest;
        const { session } = ws.data;
        if (session) {
          const pty = session.process.terminal;
          if (msg.type === "input" && typeof msg.data === "string") pty?.write(msg.data);
          else if (msg.type === "resize" && validSize(msg.cols, msg.rows)) {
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
        if (msg.type === "open") show(ws, start(msg, device));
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
      for (const session of sessions.values()) if (session.device === device) end(session);
    },
    /** Ends every shell, or only the shells started in the given workspace roots. */
    close(roots?: string[]) {
      for (const session of sessions.values())
        if (!roots || roots.includes(session.cwd)) end(session, 1001, "Project closed");
      if (!roots) for (const ws of clients) ws.close(1001, "Project closed");
    },
  };
}
