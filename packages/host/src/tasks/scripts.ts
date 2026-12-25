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
export async function runScript(
  command: string,
  { cwd, env, timeout, signal }: Options,
): Promise<number | "late" | "stopped"> {
  if (signal.aborted) return "stopped";
  const child = Bun.spawn(shellFor(command, cwd), {
    cwd,
    env: withEnv(env),
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
    windowsVerbatimArguments: true,
  });
  let ended: "late" | "stopped" | undefined;
  const end = (why: "late" | "stopped") => {
    ended ??= why;
    stopProcess(child);
  };
  const stop = () => end("stopped");
  const timer = setTimeout(end, timeout, "late");
  signal.addEventListener("abort", stop, { once: true });
  try {
    const code = await child.exited;
    return ended ?? code;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}
