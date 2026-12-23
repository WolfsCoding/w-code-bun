import { realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { ServerWebSocket, WebSocketHandler } from "bun";
import type { TerminalProfile, TerminalRequest } from "../protocol/terminal";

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
/** The shell for one command. It ends with the command's exit code. */
function runner(profile: TerminalProfile, line: string) {
  const shell = command(profile);
  if (profile === "Shell") return [shell[0], "-ic", line];
  return profile === "PowerShell"
    ? [...shell, "-EncodedCommand", Buffer.from(line, "utf16le").toString("base64")]
    : // With /s only the outer quotes go, so the command keeps its own.
      [...shell, "/s", "/c", `"${line}"`];
}

/** `device` is set for a paired device, which the gateway signed in before it opened the socket. */
type Session = { timer?: Timer; process?: Bun.Subprocess; cwd?: string; device?: string };
type Socket = ServerWebSocket<Session>;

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

/**
 * One socket owns exactly one PTY. It starts in a workspace root the host has open, for which
 * `open` returns the variables its shells get.
 */
export function terminalServer(
  open: (root: string) => Record<string, string> | undefined,
  token: string,
) {
  const clients = new Set<Socket>();
  function dispose(ws: Socket) {
    if (!clients.delete(ws)) return;
    clearTimeout(ws.data.timer);
    const child = ws.data.process;
    if (!child) return;
    if (child.exitCode === null) child.kill();
    child.terminal?.close();
  }
  const websocket: WebSocketHandler<Session> = {
    maxPayloadLength: 1024 * 1024,
    backpressureLimit: 8 * 1024 * 1024,
    closeOnBackpressureLimit: true,
    idleTimeout: 0,
    open(ws) {
      if (clients.size >= 32) return ws.close(1013, "Too many terminals");
      clients.add(ws);
      ws.data.timer = setTimeout(() => ws.close(1008, "Sign in timed out"), 5000);
    },
    message(ws, raw) {
      if (!clients.has(ws) || ws.readyState !== 1) return;
      try {
        if (typeof raw !== "string") throw Error();
        const msg = JSON.parse(raw) as TerminalRequest;
        const pty = ws.data.process?.terminal;
        if (pty) {
          if (msg.type === "input" && typeof msg.data === "string") pty.write(msg.data);
          else if (msg.type === "resize" && validSize(msg.cols, msg.rows))
            pty.resize(msg.cols, msg.rows);
          else throw Error();
          return;
        }
        // Authenticate before spawning. Keep the token out of socket URLs and shell arguments.
        const signedIn = ws.data.device !== undefined || (msg.type === "open" && msg.token === token);
        if (msg.type !== "open" || !signedIn || !validSize(msg.cols, msg.rows)) throw Error();
        const { run } = msg;
        if (run !== undefined && (typeof run !== "string" || !run.trim())) throw Error();
        const argv = run === undefined ? command(msg.profile) : runner(msg.profile, run);
        const root = msg.cwd;
        const env = typeof root === "string" && open(root);
        if (!env || realpathSync(root) !== root) throw Error("Workspace root changed");
        ws.data.cwd = root;
        clearTimeout(ws.data.timer);
        const child = Bun.spawn(argv, {
          cwd: root,
          env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", ...env },
          windowsVerbatimArguments: run !== undefined && msg.profile === "Command Prompt",
          terminal: {
            cols: msg.cols,
            rows: msg.rows,
            data(_, data) {
              if (clients.has(ws) && ws.readyState === 1) ws.sendBinary(data);
            },
          },
        });
        ws.data.process = child;
        void child.exited.then((code) => {
          if (!clients.has(ws)) return;
          ws.close(1000, String(code));
          dispose(ws);
        });
      } catch {
        ws.close(1008, "Terminal request failed");
        dispose(ws);
      }
    },
    close: dispose,
  };
  return {
    websocket,
    /** The workspace roots with an open shell. */
    folders: () => [...clients].flatMap((ws) => ws.data.cwd ?? []),
    /** Ends every shell, or only the shells started in the given workspace roots. */
    close(roots?: string[]) {
      for (const ws of clients) {
        if (roots && !roots.includes(ws.data.cwd ?? "")) continue;
        dispose(ws);
        ws.close(1001, "Project closed");
      }
    },
  };
}
