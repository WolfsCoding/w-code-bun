import { Effect } from "effect";
import { attempt, CliError, waitFor } from "./lifecycle";
import { join } from "node:path";
import { findCli } from "@w-code/agents";
import { prepareTriage } from "../system/triage";

const agents = [
  { id: "claude", name: "Claude Code", before: [] },
  { id: "codex", name: "Codex", before: [] },
  { id: "antigravity", name: "Antigravity", before: ["--prompt-interactive"] },
] as const;

export const triageOptions = { agent: { type: "string" } } as const;

/** Looks into a problem with W Code in this terminal, for when its window does not help. */
export const triageEffect = Effect.fn("Cli.triage")(function* (
  profile: string,
  host: string,
  { agent, model }: { agent?: string; model?: string },
) {
  if (agent && !agents.some(({ id }) => id === agent))
    return yield* Effect.fail(
      new CliError({ message: "Use: --agent " + agents.map(({ id }) => id).join("|") }),
    );
  // It goes through a command file on Windows.
  if (model && !/^[\w./:[\]-]+$/.test(model))
    return yield* Effect.fail(new CliError({ message: "Invalid model" }));
  const installed = agents.flatMap((known) => {
    const command = findCli(known.id);
    return command && (!agent || known.id === agent) ? { ...known, command } : [];
  });
  const { file, folder, source } = yield* waitFor(() =>
    prepareTriage({
      database: join(profile, "state.sqlite"),
      host,
      inside: false,
    }),
  );
  const [first] = installed;
  if (!first) {
    yield* waitFor(() => source);
    console.log(`${agent ?? "No agent"} was not found. Give this file to any coding agent:\n  ${file}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Starting ${first.name}. Another agent: --agent ${agents.map(({ id }) => id).join("|")}`);
  // It starts in the folder of the file, so that the message needs no quotes in any shell.
  const child = yield* Effect.acquireRelease(
    attempt(() =>
      Bun.spawn(
        [
          ...[first.command, ...(model ? ["--model", model] : []), ...first.before],
          "Read prompt.md in this folder and follow it",
        ],
        { cwd: folder, stdio: ["inherit", "inherit", "inherit"] },
      ),
    ),
    (child) =>
      Effect.sync(() => {
        if (child.exitCode === null) child.kill();
      }),
  );
  process.exitCode = yield* waitFor(() => child.exited);
  if (process.exitCode) console.log(`${first.name} ended early. The facts are in ${file}`);
}, Effect.scoped);

export function triageCommand(...args: Parameters<typeof triageEffect>) {
  return Effect.runPromise(triageEffect(...args));
}
