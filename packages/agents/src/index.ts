import { Context, Data, Effect, Layer } from "effect";
import { delimiter } from "node:path";
import { acp, antigravity, fx, grok, kiro, opencode } from "./acpAgents";
import { endKept, stopKept } from "./acp";
import { claude } from "./claude";
import { codex } from "./codex";
export { createCodexPool } from "./codexPool";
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

export class ProviderError extends Data.TaggedError("ProviderError")<{
  provider: Provider;
  message: string;
}> {}

const makeRun = (providers: Record<Provider, AgentProvider>, cleanupMs: number) =>
  Effect.fn("AgentRunner.run")(function* (
    input: RunInput,
    emit: Emit,
    how: string[] | Launch = onPath(input.provider),
  ) {
    const fail = (message: string) => new ProviderError({ provider: input.provider, message });
    const launch = toLaunch(how);
    const { name, modes } = providerInfo[input.provider];
    if (!launch.command.length) return yield* Effect.fail(fail(`${name} is not installed.`));
    if (!modes.includes(input.access))
      return yield* Effect.fail(
        fail(`${name} cannot hold its agent to this permission mode. Pick another one.`),
      );
    const { secrets } = launch;
    const hidden = { servers: input.mcp?.servers, secrets, typed: input.mcp?.secrets };
    const redact = redactor(hidden);
    const clean = <T>(value: T): T => JSON.parse(redact(JSON.stringify(value)));
    let active = input.signal;
    let accepting = true;
    let registered = false;
    const live = () => registered && !active.aborted;
    /** Works through a turn without letting a secret out. */
    function turn<T extends Pick<RunInput, "signal" | "ask">>(
      input: T,
      emit: Emit,
      run: (input: T, emit: Emit) => Promise<void>,
    ) {
      return Effect.callback<void, ProviderError>((resume, interrupted) => {
        const events =
          launch.secrets?.length || servers ? redactEvents(hidden, emit) : { send: emit, end() {} };
        const closing = new AbortController();
        const signal = AbortSignal.any([input.signal, closing.signal]);
        active = signal;
        const stop = () => closing.abort("closing");
        interrupted.addEventListener("abort", stop, { once: true });
        const work = Promise.try(() => {
          signal.throwIfAborted();
          return run({ ...input, signal, ask: input.ask && redactAsk(hidden, input.ask) }, (event) => {
            if (!interrupted.aborted) events.send(event);
          });
        })
          .finally(() => {
            accepting = false;
            interrupted.removeEventListener("abort", stop);
            if (!interrupted.aborted) events.end();
          })
          .then(
            () => resume(Effect.void),
            (error) =>
              resume(
                Effect.fail(
                  fail(
                    signal.aborted
                      ? "Aborted"
                      : redact(error instanceof Error ? error.message : String(error)),
                  ),
                ),
              ),
          );
        // A stalled adapter must not hold shutdown open. Late failures stay observed by work.
        return Effect.promise(() => work).pipe(Effect.timeoutOption(cleanupMs), Effect.asVoid);
      });
    }
    const { mcp: servers, background } = input;
    const mcp =
      servers &&
      ({
        ...servers,
        report: (reports) => {
          if (!active.aborted) servers.report(clean(reports));
        },
      } satisfies RunInput["mcp"]);
    const kept: Background | undefined = background && {
      changed(commands) {
        if (live()) background.changed(clean(commands));
      },
      awaits: (command) => live() && background.awaits(command),
      rests() {
        if (live()) background.rests();
      },
      woke(news) {
        if (live()) background.woke(redact(news));
      },
      ended() {
        if (!registered) return;
        registered = false;
        background.ended();
      },
      opened(process) {
        // Only the first turn can transfer a process to the host. A late adapter
        // still owns its process, which must be closed outside this callback.
        if (!accepting || active.aborted) {
          queueMicrotask(() => process.close());
          return;
        }
        accepting = false;
        registered = true;
        background.opened({
          ...process,
          run: (next, emit) => asPromise(turn(next, emit, process.run)),
          output: async (id) => redact(await process.output(id)),
        });
      },
    };
    yield* turn({ ...input, mcp, background: kept }, emit, (input, emit) =>
      providers[input.provider].run(input, emit, launch),
    );
  });

export class AgentRunner extends Context.Service<AgentRunner, { run: ReturnType<typeof makeRun> }>()(
  "w-code/AgentRunner",
) {}
export const agentRunnerLayerWith = (providers: Record<Provider, AgentProvider>, cleanupMs = 3000) =>
  Layer.succeed(AgentRunner, { run: makeRun(providers, cleanupMs) });
export const agentRunnerLayer = agentRunnerLayerWith(agents);

function asPromise(effect: Effect.Effect<void, ProviderError>) {
  return Effect.runPromise(Effect.mapError(effect, (failure) => Error(failure.message)));
}

export function runAgentWith(input: RunInput, emit: Emit, how: string[] | Launch) {
  return asPromise(
    Effect.flatMap(AgentRunner, (runner) => runner.run(input, emit, how)).pipe(
      Effect.provide(agentRunnerLayer),
    ),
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
