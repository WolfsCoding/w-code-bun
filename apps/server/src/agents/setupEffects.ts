import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { CliError, processOutput, stopProcess, type Env } from "@w-code/agents/process";

/** Existing Settings callbacks return Promises. Effect callers compose the operation directly. */
export function setupMethod<Args extends unknown[], A, E>(
  effect: (...args: Args) => Effect.Effect<A, E>,
  options?: { signal?: AbortSignal; error?: (failure: E) => unknown },
) {
  return Object.assign(
    (...args: Args) => {
      const work = effect(...args);
      return Effect.runPromise(options?.error ? Effect.mapError(work, options.error) : work, {
        signal: options?.signal,
      });
    },
    { effect },
  );
}

/** Installers, archive tools and interactive commands all need both pipes drained until exit. */
export const runSetupProcess = Effect.fn("AgentSetup.runProcess")(function* (
  argv: string[],
  options: {
    cwd: string;
    env: Env;
    output: (text: string, pipe: "stdout" | "stderr") => void;
    input?: (write: (text: string) => void) => void;
  },
) {
  const child = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        Bun.spawn(argv, {
          cwd: options.cwd,
          env: options.env,
          stdin: options.input ? "pipe" : "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      catch: (cause) => new CliError({ operation: "start", cause }),
    }),
    (child) => Effect.promise(() => stopProcess(child)),
  );
  options.input?.((text) => {
    child.stdin?.write(text + "\n");
    void child.stdin?.flush();
  });
  const follow = (pipe: "stdout" | "stderr") =>
    processOutput(child, child[pipe]).pipe(
      Stream.decodeText(),
      Stream.runForEach((text) =>
        Effect.try({
          try: () => options.output(text, pipe),
          catch: (cause) => new CliError({ operation: "read", cause }),
        }),
      ),
    );
  const [, , code] = yield* Effect.all(
    [
      follow("stdout"),
      follow("stderr"),
      Effect.tryPromise({
        try: () => child.exited,
        catch: (cause) => new CliError({ operation: "read", cause }),
      }),
    ],
    { concurrency: "unbounded" },
  );
  return code;
}, Effect.scoped);
