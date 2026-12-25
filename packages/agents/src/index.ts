import { delimiter } from "node:path";
import { acp, antigravity, fx, grok, kiro, opencode } from "./acpAgents";
import { endKept, stopKept } from "./acp";
import { claude } from "./claude";
import { codex } from "./codex";
import { toLaunch, type Launch } from "./launch";
import { redactAsk, redactEvents, redactor } from "./mcp";
import type { AgentCommand, AgentProvider, Background, CommandScope, Emit, RunInput } from "./provider";
import { cliProviders, providerInfo, type Found, type Provider } from "./providers";
export type { Access, RunAccess } from "./access";
export type { AgentTask, Asked, ToolStep } from "./activity";
export type { StepPatches } from "./stepPatches";
export type { Launch } from "./launch";
export type { AgentReply, AgentRequest } from "./requests";
export type { TokenUsage } from "./usage";
export type {
  AgentCommand,
  AgentEvent,
  AgentProcess,
  AgentProvider,
  Background,
  BackgroundCommand,
  ContextUsage,
  LimitHit,
  RunInput,
  Steer,
  AgentGoal,
  Subagent,
} from "./provider";
export type { Provider };
export { endKept, stopKept };

/** Every agent the host can run. A new one adds its ID to `providerIds` and its adapter here. */
export const agents: Record<Provider, AgentProvider> = {
  codex,
  claude,
  antigravity,
  kiro,
  fx,
  opencode,
  grok,
  acp,
};

/** `how` is the command of the CLI alone, or the launch of an account. */
export async function runAgentWith(input: RunInput, emit: Emit, how: string[] | Launch): Promise<void> {
  const launch = toLaunch(how);
  const { name, modes } = providerInfo[input.provider];
  if (!launch.command.length) throw new Error(`${name} is not installed.`);
  if (!modes.includes(input.access))
    throw Error(`${name} cannot hold its agent to this permission mode. Pick another one.`);
  const { secrets } = launch;
  const hidden = { servers: input.mcp?.servers, secrets, typed: input.mcp?.secrets };
  const redact = redactor(hidden);
  const clean = <T>(value: T): T => JSON.parse(redact(JSON.stringify(value)));
  /** Works through a turn without letting a secret out. */
  async function turn<T extends Pick<RunInput, "signal" | "ask">>(
    input: T,
    emit: Emit,
    run: (input: T, emit: Emit) => Promise<void>,
  ) {
    const events =
      launch.secrets?.length || servers ? redactEvents(hidden, emit) : { send: emit, end() {} };
    try {
      input.signal.throwIfAborted();
      await run({ ...input, ask: input.ask && redactAsk(hidden, input.ask) }, events.send);
    } catch (error) {
      if (input.signal.aborted) throw new Error("Aborted");
      throw new Error(redact(error instanceof Error ? error.message : String(error)));
    } finally {
      events.end();
    }
  }
  const { mcp: servers, background } = input;
  const mcp =
    servers &&
    ({
      ...servers,
      report: (reports) => servers.report(clean(reports)),
    } satisfies RunInput["mcp"]);
  const kept: Background | undefined = background && {
    ...background,
    changed: (commands) => background.changed(clean(commands)),
    woke: (news) => background.woke(redact(news)),
    opened: (process) =>
      background.opened({
        ...process,
        run: (next, emit) => turn(next, emit, process.run),
        output: async (id) => redact(await process.output(id)),
      }),
  };
  await turn({ ...input, mcp, background: kept }, emit, (input, emit) =>
    agents[input.provider].run(input, emit, launch),
  );
}

/** The provider's CLI on the PATH, or else where its installer puts it. */
export function findCli(provider: Provider, PATH = process.env.PATH) {
  const { command, cli } = agents[provider];
  return Bun.which(command, { PATH }) ?? Bun.which(command, { PATH: cli.folders().join(delimiter) });
}
/** The installed CLI with nothing added, where there is one. */
function onPath(provider: Provider): Launch {
  const binary = findCli(provider);
  return { command: binary ? [binary] : [] };
}

export const runAgent = (input: RunInput, emit: Emit, launch = onPath(input.provider)) =>
  runAgentWith(input, emit, launch);

/** What the composer offers after "/", next to its own commands. */
export async function agentCommands(
  provider: Provider,
  scope: CommandScope,
  how: string[] | Launch = onPath(provider),
): Promise<AgentCommand[]> {
  const launch = toLaunch(how);
  if (!launch.command.length) return [];
  const listed = (await agents[provider].commands?.(scope, launch)) ?? [];
  return JSON.parse(redactor(launch)(JSON.stringify(listed)));
}

export async function availableProviders(): Promise<Found> {
  return Object.fromEntries(cliProviders.map((id) => [id, findCli(id) !== null]));
}
