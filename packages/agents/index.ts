import { claude } from "./claude";
import { codex } from "./codex";
import { redactAsk, redactEvents, redactor } from "./mcp";
import type { AgentCommand, AgentProvider, CommandScope, Emit, RunInput } from "./provider";
import { providerIds, type Provider } from "./providers";
export type { Access, RunAccess } from "./access";
export type { ToolStep } from "./activity";
export type { AgentReply, AgentRequest } from "./requests";
export type { TokenUsage } from "./usage";
export type {
  AgentCommand,
  AgentEvent,
  AgentProvider,
  ContextUsage,
  LimitHit,
  RunInput,
  Steer,
  Subagent,
} from "./provider";
export type { Provider };

/** Every agent the host can run. A new one adds its ID to `providerIds` and its adapter here. */
export const agents: Record<Provider, AgentProvider> = { codex, claude };

export async function runAgentWith(input: RunInput, emit: Emit, executable: string[]): Promise<void> {
  if (!executable.length) throw new Error(`${input.provider} CLI not found`);
  const events = input.mcp ? redactEvents(input.mcp, emit) : { send: emit, end() {} };
  const ask = input.mcp && input.ask ? redactAsk(input.mcp, input.ask) : input.ask;
  try {
    input.signal.throwIfAborted();
    await agents[input.provider].run({ ...input, ask }, events.send, executable);
  } catch (error) {
    if (input.signal.aborted) throw new Error("Aborted");
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(input.mcp ? redactor(input.mcp)(message) : message);
  } finally {
    events.end();
  }
}

export function runAgent(input: RunInput, emit: Emit): Promise<void> {
  const binary = Bun.which(agents[input.provider].command);
  return runAgentWith(input, emit, binary ? [binary] : []);
}

/** What the composer offers after "/", next to its own commands. */
export async function agentCommands(
  provider: Provider,
  scope: CommandScope,
  executable = [Bun.which(agents[provider].command)].filter((path) => path !== null),
): Promise<AgentCommand[]> {
  return executable.length ? ((await agents[provider].commands?.(scope, executable)) ?? []) : [];
}

export async function availableProviders(): Promise<Record<Provider, boolean>> {
  return Object.fromEntries(
    providerIds.map((id) => [id, Bun.which(agents[id].command) !== null]),
  ) as Record<Provider, boolean>;
}
