import { tmpdir } from "node:os";
import type { AgentStatus } from "@w-code/contracts";
import type { TextProvider as Provider } from "@w-code/preferences";
import { findCli } from ".";
import { commandFor, stopProcess } from "./process";

/** Reads what a CLI answers about its own sign-in. Undefined when the answer says neither. */
export const readers: Record<
  Provider,
  { args: string[]; read: (output: string) => boolean | undefined }
> = {
  codex: {
    args: ["login", "status"],
    read: (output) =>
      /\bnot logged in\b/i.test(output) ? false : /\blogged in\b/i.test(output) ? true : undefined,
  },
  claude: {
    args: ["auth", "status"],
    read(output) {
      try {
        const { loggedIn } = JSON.parse(output.slice(output.indexOf("{")));
        return typeof loggedIn === "boolean" ? loggedIn : undefined;
      } catch {
        return undefined;
      }
    },
  },
};

async function output(executable: string[], args: string[]) {
  const [binary, ...rest] = executable;
  const child = Bun.spawn(commandFor(binary, [...rest, ...args]), {
    cwd: tmpdir(),
    // Without this Bun passes on the environment the app was started with, not the current one.
    env: process.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const timer = setTimeout(() => stopProcess(child), 15000);
  try {
    // Codex answers on stderr.
    const texts = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    await child.exited;
    return texts;
  } finally {
    clearTimeout(timer);
  }
}

/** Asks each installed CLI whether it is signed in. No model is called and no account is read. */
export async function readStatusWith(
  find: (provider: Provider) => string[] | undefined,
): Promise<Record<Provider, AgentStatus>> {
  async function status(provider: Provider): Promise<AgentStatus> {
    const executable = find(provider);
    if (!executable) return { installed: false };
    const { args, read } = readers[provider];
    const [stdout, stderr] = await output(executable, args).catch(() => ["", ""]);
    return { installed: true, signedIn: read(stdout) ?? read(stderr) };
  }
  const [codex, claude] = await Promise.all([status("codex"), status("claude")]);
  return { codex, claude };
}
export const readStatus = (allows = (_: Provider) => true) =>
  readStatusWith((provider) => {
    const binary = allows(provider) && findCli(provider);
    return binary ? [binary] : undefined;
  });
