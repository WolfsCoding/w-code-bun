import { Context, Data, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect";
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
export function processOutput(
  { exited }: { exited: Promise<number> },
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
) {
  return Stream.fromReadableStream({
    evaluate: () => stream,
    onError: (cause) => new CliError({ operation: "read", cause }),
  }).pipe(
    Stream.interruptWhen(Effect.promise(() => exited).pipe(Effect.andThen(Effect.sleep(LAST_WORDS)))),
  );
}

export const outputOf = (...args: Parameters<typeof processOutput>) =>
  Stream.toAsyncIterable(processOutput(...args));

export class CliError extends Data.TaggedError("CliError")<{
  operation: "start" | "read" | "write";
  cause: unknown;
}> {
  override get message() {
    return this.cause instanceof Error ? this.cause.message : String(this.cause);
  }
}

type Options = {
  cwd: string;
  env?: Env;
  signal: AbortSignal;
  heard?: (text: string) => void;
  /** Shared processes must not retain diagnostics for unrelated callers. */
  discardStderr?: boolean;
};

function parse(text: string): object | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object") return value;
  } catch {
    // CLIs occasionally write diagnostics on stdout.
  }
}

/** A process scope can span multiple turns. Closing it also interrupts the stderr reader. */
const open = Effect.fn("AgentCli.open")(function* (
  command: string[],
  { cwd, env, signal, heard, discardStderr }: Options,
) {
  const child = yield* Effect.acquireRelease(
    Effect.try({
      try: () => {
        signal.throwIfAborted();
        return Bun.spawn(command, {
          cwd,
          env: withEnv(env),
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
        });
      },
      catch: (cause) => new CliError({ operation: "start", cause }),
    }),
    (child) => Effect.promise(() => stopProcess(child)),
  );
  const stop = () => stopProcess(child);
  signal.addEventListener("abort", stop, { once: true });
  yield* Effect.addFinalizer(() => Effect.sync(() => signal.removeEventListener("abort", stop)));
  const errors = yield* processOutput(child, child.stderr).pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (all, text) => {
        heard?.(text);
        return discardStderr ? "" : all + text;
      },
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  const frames = processOutput(child, child.stdout).pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.map(parse),
    Stream.filter((frame): frame is object => frame !== undefined),
  );
  const write = (line: string) =>
    Effect.tryPromise({
      try: async () => {
        await child.stdin.write(line);
        await child.stdin.flush();
      },
      catch: (cause) => new CliError({ operation: "write", cause }),
    }).pipe(
      Effect.catch((error) => {
        const { cause } = error;
        // A process that ended reports its error through its exit code.
        return cause instanceof Error && "code" in cause && cause.code === "EPIPE"
          ? Effect.void
          : Effect.fail(error);
      }),
    );
  return { child, stop, frames, write, stderr: Fiber.join(errors) };
});

/** Short-lived probes need both pipes drained concurrently, even on nonzero exit. */
export const captureCli = Effect.fn("AgentCli.capture")(function* (
  command: string[],
  options: { cwd?: string; env: Env; timeout: number },
) {
  const capture = Effect.gen(function* () {
    const child = yield* Effect.acquireRelease(
      Effect.try({
        try: () =>
          Bun.spawn(command, {
            cwd: options.cwd,
            env: options.env,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          }),
        catch: (cause) => new CliError({ operation: "start", cause }),
      }),
      (child) => Effect.promise(() => stopProcess(child)),
    );
    const text = (pipe: typeof child.stdout) =>
      processOutput(child, pipe).pipe(
        Stream.decodeText(),
        Stream.runFold(
          () => "",
          (all, part) => all + part,
        ),
      );
    return yield* Effect.all(
      {
        stdout: text(child.stdout),
        stderr: text(child.stderr),
        code: Effect.promise(() => child.exited),
      },
      { concurrency: "unbounded" },
    );
  });
  return yield* capture.pipe(Effect.timeout(options.timeout), Effect.scoped);
});

export class AgentCli extends Context.Service<
  AgentCli,
  { open: typeof open; capture: typeof captureCli }
>()("w-code/AgentCli") {}
export const agentCliLayer = Layer.succeed(AgentCli, { open, capture: captureCli });

/** Promise adapter for providers that hand the process from one turn to the next. */
export function startCli(command: string[], options: Options) {
  options.signal.throwIfAborted();
  const scope = Scope.makeUnsafe();
  const cli = Effect.runSync(Scope.provide(open(command, options), scope));
  const { child, frames, stop } = cli;
  const stderr = Effect.runPromise(cli.stderr);
  // A provider can close the process without needing diagnostics.
  void stderr.catch(() => {});
  return {
    child,
    stop,
    stderr,
    scope,
    frames,
    send: cli.write,
    write: (line: string) => Effect.runPromise(cli.write(line)),
    end: () => child.stdin.end(),
    read: (handle: (frame: object) => void) =>
      Effect.runPromise(Stream.runForEach(frames, (frame) => Effect.sync(() => handle(frame)))),
    async failure(name: string) {
      const code = await child.exited;
      if (code === 0) return;
      const detail = (await stderr).trim().split("\n").slice(-5).join("\n");
      return new Error(`${name} exited with code ${code}${detail ? `: ${detail}` : ""}`);
    },
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}
