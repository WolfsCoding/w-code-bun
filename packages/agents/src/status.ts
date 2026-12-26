import { Effect } from "effect";
import { tmpdir } from "node:os";
import type { AgentStatus } from "@w-code/contracts";
import type { TextProvider as Provider } from "@w-code/preferences";
import { findCli } from ".";
import { captureCli, commandFor } from "./process";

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

/** Asks each installed CLI whether it is signed in. No model is called and no account is read. */
export async function readStatusWith(
  find: (provider: Provider) => string[] | undefined,
): Promise<Record<Provider, AgentStatus>> {
  function status(provider: Provider): Effect.Effect<AgentStatus> {
    const executable = find(provider);
    if (!executable) return Effect.succeed({ installed: false });
    const [binary, ...rest] = executable;
    const { args, read } = readers[provider];
    return captureCli(commandFor(binary, [...rest, ...args]), {
      cwd: tmpdir(),
      env: process.env,
      timeout: 15000,
    }).pipe(
      Effect.match({
        // Codex answers on stderr.
        onSuccess: ({ stdout, stderr }) => ({ installed: true, signedIn: read(stdout) ?? read(stderr) }),
        onFailure: () => ({ installed: true, signedIn: undefined }),
      }),
    );
  }
  return Effect.runPromise(
    Effect.all(
      { codex: status("codex"), claude: status("claude") },
      {
        concurrency: "unbounded",
      },
    ),
  );
}
export const readStatus = (allows = (_: Provider) => true) =>
  readStatusWith((provider) => {
    const binary = allows(provider) && findCli(provider);
    return binary ? [binary] : undefined;
  });
