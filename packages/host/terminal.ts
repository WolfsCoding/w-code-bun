import { realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Terminal } from "@xterm/headless";
import type { ServerWebSocket, WebSocketHandler } from "bun";
import {
  terminalTaken,
  type TerminalLayout,
  type TerminalProfile,
  type TerminalRequest,
  type TerminalScreen,
  type TerminalState,
} from "../protocol/terminal";

const windows = process.platform === "win32";
export const profiles: TerminalProfile[] = windows ? ["PowerShell", "Command Prompt"] : ["Shell"];

function command(profile: TerminalProfile) {
  if (!profiles.includes(profile)) throw Error("Unknown shell");
  const shell = process.env.SHELL;
  if (!windows) return [shell && isAbsolute(shell) ? shell : "/bin/sh", "-i"];
  // Never search the project directory for a shell or load a project-supplied profile.
  const system = join(process.env.SystemRoot || "C:\\Windows", "System32");
  return profile === "PowerShell"
    ? [join(system, "WindowsPowerShell", "v1.0", "powershell.exe"), "-NoLogo", "-NoProfile"]
    : [join(system, "cmd.exe"), "/d"];
}

const maxSockets = 64;
const maxShells = 32;
const maxLayout = 64 * 1024;
const backpressureLimit = 8 * 1024 * 1024;
const scrollback = 5000;

type Session = {
  id: string;
  thread: string;
  profile: TerminalProfile;
  cwd: string;
  process: Bun.Subprocess;
  /** Follows what the shell prints, so a page that attaches gets the screen instead of a log. */
  screen: Terminal;
  serializer: SerializeAddon;
  exit?: number;
  viewer?: Socket;
};
/** `waiting` holds output that arrives while the page's first screen is being made. */
type Client = { timer?: Timer; session?: Session; waiting?: Uint8Array[] };
type Socket = ServerWebSocket<Client>;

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
 * attaches to it again. They end when a page asks, their project closes or the host does.
 */
export function terminalServer(open: (root: string) => boolean, token: string) {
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
  function start(msg: Extract<TerminalRequest, { type: "open" }>) {
    const { id, thread, profile, cwd, cols, rows } = msg;
    if (!validId(id) || !validId(thread) || !validSize(cols, rows)) throw Error();
    const argv = command(profile);
    if (typeof cwd !== "string" || !open(cwd) || realpathSync(cwd) !== cwd)
      throw Error("Workspace root changed");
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
    const child = Bun.spawn(argv, {
      cwd,
      env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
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
          if (viewer?.data.waiting) viewer.data.waiting.push(data);
          else if (viewer?.readyState === 1) viewer.sendBinary(data);
        },
      },
    });
    const session: Session = { id, thread, profile, cwd, process: child, screen, serializer };
    if (previous) end(previous);
    sessions.set(id, session);
    void child.exited.then((code) => {
      if (sessions.get(id) !== session) return;
      session.exit = code;
      child.terminal?.close();
      const viewer = session.viewer;
      // While its screen is being made, `show` closes the socket after sending it.
      if (viewer && !viewer.data.waiting) {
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
  function restore(ws: Socket, session: Session) {
    show(ws, session);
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
      ws.send(JSON.stringify({ screen, cols, rows } satisfies TerminalScreen));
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
        if ((msg.type !== "open" && msg.type !== "attach") || msg.token !== token) throw Error();
        if (msg.type === "open") show(ws, start(msg));
        else {
          const running = sessions.get(msg.id);
          if (!running) throw Error();
          restore(ws, running);
        }
        clearTimeout(ws.data.timer);
      } catch {
        detach(ws);
        ws.close(1008, "Terminal request failed");
      }
    },
    close: detach,
  };
  return {
    websocket,
    state(): TerminalState {
      return {
        sessions: [...sessions.values()].map(({ id, thread, profile, cwd }) => ({
          id,
          thread,
          profile,
          cwd,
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
    /** Ends every shell, or only the shells started in the given workspace roots. */
    close(roots?: string[]) {
      for (const session of sessions.values())
        if (!roots || roots.includes(session.cwd)) end(session, 1001, "Project closed");
      if (!roots) for (const ws of clients) ws.close(1001, "Project closed");
    },
  };
}
