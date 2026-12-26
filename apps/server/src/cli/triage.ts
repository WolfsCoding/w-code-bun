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
export async function triageCommand(
  profile: string,
  host: string,
  { agent, model }: { agent?: string; model?: string },
) {
  if (agent && !agents.some(({ id }) => id === agent))
    throw Error("Use: --agent " + agents.map(({ id }) => id).join("|"));
  // It goes through a command file on Windows.
  if (model && !/^[\w./:[\]-]+$/.test(model)) throw Error("Invalid model");
  const installed = agents.flatMap((known) => {
    const command = findCli(known.id);
    return command && (!agent || known.id === agent) ? { ...known, command } : [];
  });
  const { file, folder, source } = await prepareTriage({
    database: join(profile, "state.sqlite"),
    host,
    inside: false,
  });
  const [first] = installed;
  if (!first) {
    await source;
    console.log(`${agent ?? "No agent"} was not found. Give this file to any coding agent:\n  ${file}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Starting ${first.name}. Another agent: --agent ${agents.map(({ id }) => id).join("|")}`);
  // It starts in the folder of the file, so that the message needs no quotes in any shell.
  const child = Bun.spawn(
    [
      ...[first.command, ...(model ? ["--model", model] : []), ...first.before],
      "Read prompt.md in this folder and follow it",
    ],
    { cwd: folder, stdio: ["inherit", "inherit", "inherit"] },
  );
  process.exitCode = await child.exited;
  if (process.exitCode) console.log(`${first.name} ended early. The facts are in ${file}`);
}
