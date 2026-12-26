import * as Effect from "effect/Effect";
import { attempt, disconnected, originalError, type ThreadFailure } from "../threads/threadEffects";
import { agentTool, type Caller, type Effect as Reach, type Fields } from "./agentServer";

/** Keep field inference and the Promise interface used by direct tool callers. */
type Declaration<F extends Fields, R extends keyof F & string> = Parameters<typeof agentTool<F, R>>[0];
type Args<F extends Fields, R extends keyof F & string> = Parameters<Declaration<F, R>["run"]>[0];
type Handler<Args extends unknown[], A> = (...args: Args) => Effect.fn.Return<A, ThreadFailure>;

function handler<Args extends unknown[], A>(name: string, body: Handler<Args, A>) {
  const operation = Effect.fn(name)(body);
  const effect = (...args: Args) => Effect.mapError(operation(...args), originalError);
  return Object.assign((...args: Args) => Effect.runPromise(effect(...args)), { effect });
}

export function threadTool<const F extends Fields, const R extends keyof F & string = never>(
  tool: Omit<Declaration<F, R>, "run" | "check" | "effect"> & {
    effect: Reach | Handler<[Args<F, R>, Caller], Reach>;
    check?: Handler<[Args<F, R>, Caller], unknown>;
    run: Handler<[Args<F, R>, Caller, AbortSignal], unknown>;
  },
) {
  const name = "AgentTools." + tool.name;
  return agentTool<F, R, unknown>({
    ...tool,
    effect: typeof tool.effect === "string" ? tool.effect : handler(name + ".reach", tool.effect),
    check: tool.check && handler(name + ".check", tool.check),
    run: handler(name, tool.run),
  });
}

/** Waits are shared by multiple callers. Only interrupt this caller's subscription. */
export const waitFor = Effect.fn("AgentTools.waitFor")(function* <A>(
  work: Effect.Effect<A, ThreadFailure>,
  minutes: number,
  signal: AbortSignal,
) {
  const check = attempt("wait for a turn", () => signal.throwIfAborted());
  yield* check;
  const result = yield* Effect.raceFirst(
    Effect.timeoutOption(work, minutes * 60_000),
    disconnected(signal),
  );
  yield* check;
  return result;
});
