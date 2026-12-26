import { EFFORT } from "./catalog";
import { SPEED } from "./modelOptions";
import type { RunInput } from "./provider";

export type Env = Record<string, string | undefined>;
/** The environment of the app with changes. An undefined value takes a variable away. */
export function withEnv(changes: Env = {}, base: Env = process.env): Env {
  const env = { ...base };
  if (process.platform === "win32") {
    // Windows ignores case in names, and would pass on both `Path` and `PATH`.
    const changed = new Set(Object.keys(changes).map((name) => name.toUpperCase()));
    for (const name of Object.keys(env)) if (changed.has(name.toUpperCase())) delete env[name];
  }
  return { ...env, ...changes };
}

export function commandFor(binary: string, args: string[]): string[] {
  // Windows cannot exec .cmd/.bat shims directly; args are validated plain tokens.
  if (!isShim(binary)) return [binary, ...args];
  // Without `call`, cmd.exe would drop the quotes around a path with a space.
  const call = /\s/.test(binary) ? ["call", binary] : [binary];
  return ["cmd.exe", "/d", "/s", "/c", ...call, ...args];
}
const SAFE_TOKEN = /^[\w][\w.:@/\[\]-]*$/;
/** Refuses values that a CLI or cmd.exe would read as something else. */
export function checkTokens(input: Partial<RunInput>) {
  const { model, sessionId, resumeSessionAt, effort, speed } = input;
  for (const value of [model, sessionId, resumeSessionAt])
    if (value !== undefined && !SAFE_TOKEN.test(value)) throw new Error(`Unsafe argument: ${value}`);
  if (effort && !EFFORT.test(effort)) throw Error("Invalid effort");
  if (speed && !SPEED.test(speed)) throw Error("Invalid speed");
}
export const isShim = (binary: string) => /\.(cmd|bat)$/i.test(binary);

let leaving = false;
/** From now on a process has ended once `stopProcess` returns. What an app that exits started last would not. */
export const stopAtOnce = () => void (leaving = true);

type Child = { pid: number; exitCode: number | null; kill: () => void };
const stopping = new Map<Child, Promise<void>>();
/** Settles once the processes that were told to stop are gone, and let go of their folders. */
export const allStopped = async () => void (await Promise.all(stopping.values()));
/** Ends a process with all that it started. Settles once that is done. */
export async function stopProcess(child: Child): Promise<void> {
  if (child.exitCode !== null) return;
  if (process.platform !== "win32") return child.kill();
  const command = ["taskkill.exe", "/PID", String(child.pid), "/T", "/F"];
  const options = { stdout: "ignore", stderr: "ignore", windowsHide: true } as const;
  if (leaving) {
    if (Bun.spawnSync(command, { ...options, timeout: 2000 }).exitCode !== 0) child.kill();
    return;
  }
  const known = stopping.get(child);
  if (known) return known;
  // It can take seconds on a busy computer, and everything else in the app would wait for it.
  const stop = Promise.try(() => Bun.spawn(command, { ...options, timeout: 5000 }).exited)
    .catch(() => undefined)
    .then((code) => {
      stopping.delete(child);
      if (code !== 0 && child.exitCode === null) child.kill();
    });
  stopping.set(child, stop);
  return stop;
}

/** How long after its end a process is still read. */
const LAST_WORDS = 1000;
/**
 * What a process writes, until it ends. A command it left behind can hold the pipe open for as long
 * as it runs, so the pipe alone does not tell.
 */
export async function* outputOf(
  { exited }: { exited: Promise<number> },
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
) {
  const reader = stream.getReader();
  let timer: Timer | undefined;
  let done = false;
  void exited.then(() => {
    if (!done) timer = setTimeout(() => void reader.cancel().catch(() => {}), LAST_WORDS);
  });
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) yield next.value;
  } finally {
    done = true;
    clearTimeout(timer);
  }
}

/** Starts a CLI that speaks JSON lines, and stops it with the signal. */
export function startCli(
  command: string[],
  {
    cwd,
    env,
    signal,
    heard = () => {},
  }: {
    cwd: string;
    env?: Env;
    signal: AbortSignal;
    /** Gets what it writes to stderr, as it comes. */
    heard?: (text: string) => void;
  },
) {
  signal.throwIfAborted();
  const child = Bun.spawn(command, {
    cwd,
    env: withEnv(env),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stop = () => stopProcess(child);
  signal.addEventListener("abort", stop, { once: true });
  async function listen() {
    const decoder = new TextDecoder();
    let all = "";
    for await (const chunk of outputOf(child, child.stderr)) {
      const text = decoder.decode(chunk, { stream: true });
      all += text;
      heard(text);
    }
    return all;
  }
  const stderr = listen();
  return {
    child,
    stop,
    stderr,
    async write(line: string) {
      try {
        await child.stdin.write(line);
        await child.stdin.flush();
      } catch (error) {
        // A process that ended says why with its exit code. An answer to it has nowhere to go.
        if (!(error instanceof Error && "code" in error && error.code === "EPIPE")) throw error;
      }
    },
    end: () => child.stdin.end(),
    /** Hands over every line that is a JSON object, until the process ends or closes its output. */
    async read(handle: (frame: object) => void) {
      const line = (text: string) => {
        if (!text.trim()) return;
        let frame: unknown;
        try {
          frame = JSON.parse(text);
        } catch {
          return; // CLIs print occasional non-JSON noise on stdout.
        }
        if (frame && typeof frame === "object") handle(frame);
      };
      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of outputOf(child, child.stdout)) {
        buffer += decoder.decode(chunk, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          line(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
        }
      }
      line(buffer + decoder.decode());
    },
    /** What the process left behind when it ended in an error. */
    async failure(name: string) {
      const code = await child.exited;
      if (code === 0) return;
      const detail = (await stderr).trim().split("\n").slice(-5).join("\n");
      return new Error(`${name} exited with code ${code}${detail ? `: ${detail}` : ""}`);
    },
    close() {
      signal.removeEventListener("abort", stop);
      // Killed on its own, it would leave behind what `stopProcess` is about to end.
      if (child.exitCode === null && !stopping.has(child)) child.kill();
    },
  };
}
