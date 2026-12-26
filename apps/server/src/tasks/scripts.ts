import { Effect } from "effect";
import { taskError, taskIO } from "./runtime";
import { stopProcess, withEnv, type Env } from "@w-code/agents/process";

type Options = { cwd: string; env?: Env; timeout: number; signal: AbortSignal };

/** What runs one command line and ends with its exit code. Project actions use the same shells. */
function shellFor(command: string, cwd: string) {
  if (process.platform !== "win32") return ["/bin/sh", "-c", command];
  // Command Prompt cannot start in a network folder.
  if (cwd.startsWith("\\\\")) {
    const encoded = Buffer.from(command, "utf16le").toString("base64");
    return ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded];
  }
  // With /s only the outer quotes go, so the command keeps its own.
  return ["cmd.exe", "/d", "/s", "/c", `"${command}"`];
}

/**
 * Runs a command the user wrote, without a window. Resolves with its exit code, or with why it has
 * none. What it started ends with it.
 */
export const script = Effect.fn("tasks.script")(function* (
  command: string,
  { cwd, env, timeout, signal }: Options,
) {
  if (signal.aborted) return "stopped" as const;
  const child = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        Bun.spawn(shellFor(command, cwd), {
          cwd,
          env: withEnv(env),
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          windowsHide: true,
          windowsVerbatimArguments: true,
        }),
      catch: (cause) => taskError("spawn", cause),
    }),
    (child) => Effect.promise(() => stopProcess(child)),
  );
  const stopped = Effect.callback<"stopped">((resume) => {
    const stop = () => resume(Effect.succeed("stopped"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", stop));
  });
  return yield* Effect.raceFirst(
    taskIO("script", () => child.exited),
    stopped,
  ).pipe(Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.succeed("late" as const) }));
}, Effect.scoped);

export const runScript = (command: string, options: Options) =>
  Effect.runPromise(script(command, options));
