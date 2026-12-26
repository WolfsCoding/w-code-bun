import { expect, test } from "bun:test";
import { Effect, Exit, Scope } from "effect";
import { AgentCli, agentCliLayer, CliError } from "./process";
import { UsageLimits, usageLimitsFromCli } from "./limits";
import { AgentRunner, agents, agentRunnerLayerWith, type RunInput } from ".";

const input: RunInput = {
  provider: "codex",
  cwd: import.meta.dir,
  prompt: "hello",
  access: "read-only",
  signal: new AbortController().signal,
};

test("closing the run scope aborts a hung adapter with a bounded wait and ignores late output", async () => {
  const hung = Promise.withResolvers<void>();
  const started = Promise.withResolvers<AbortSignal>();
  let late: (() => void) | undefined;
  let closed = 0;
  const callbacks: string[] = [];
  const background: NonNullable<RunInput["background"]> = {
    opened: () => callbacks.push("opened"),
    changed: () => callbacks.push("changed"),
    rests: () => callbacks.push("rests"),
    woke: () => callbacks.push("woke"),
    awaits: () => true,
    ended: () => callbacks.push("ended"),
  };
  const layer = agentRunnerLayerWith(
    {
      ...agents,
      codex: {
        ...agents.codex,
        run({ signal, background }, emit) {
          started.resolve(signal);
          late = () => {
            emit({ type: "text", value: "after shutdown" });
            background!.opened({
              close() {
                closed++;
                background!.ended();
              },
              run: async () => {},
              stop() {},
              output: async () => "",
            });
            background!.changed([{ id: "late", started: 0 }]);
            background!.rests();
            background!.woke("late");
          };
          return hung.promise;
        },
      },
    },
    20,
  );
  let emitted = 0;
  const scope = Scope.makeUnsafe();
  const turn = Effect.flatMap(AgentRunner, (runner) =>
    runner.run({ ...input, background }, () => emitted++, ["fake"]),
  );
  await Effect.runPromise(Effect.forkIn(Effect.provide(turn, layer), scope, { startImmediately: true }));
  const signal = await started.promise;
  await Effect.runPromise(Scope.close(scope, Exit.void));
  expect(signal.aborted).toBeTrue();
  expect(signal.reason).toBe("closing");
  late?.();
  hung.reject(Error("late failure"));
  await Bun.sleep(0);
  expect(emitted).toBe(0);
  expect(callbacks).toEqual([]);
  expect(closed).toBe(1);
}, 1500);

test("releasing an active process stops the child, and failed acquisition has a typed error", async () => {
  const started = Effect.gen(function* () {
    const cli = yield* AgentCli;
    const { child } = yield* cli.open([process.execPath, "-e", "await Bun.sleep(30000)"], {
      cwd: import.meta.dir,
      signal: new AbortController().signal,
    });
    return child;
  });
  const child = await Effect.runPromise(started.pipe(Effect.scoped, Effect.provide(agentCliLayer)));
  await child.exited;
  expect(child.exitCode).not.toBeNull();
  const failed = Effect.flatMap(AgentCli, (cli) =>
    cli.open(["w-code-missing-" + crypto.randomUUID()], {
      cwd: import.meta.dir,
      signal: new AbortController().signal,
    }),
  );
  const error = await Effect.runPromise(
    failed.pipe(Effect.scoped, Effect.provide(agentCliLayer), Effect.flip),
  );
  expect(error).toBeInstanceOf(CliError);
  expect(error.operation).toBe("start");
}, 10000);

test("cancelling a limit probe releases the injected CLI before reporting the failure", async () => {
  const started = Promise.withResolvers<void>();
  const stop = new AbortController();
  let released = 0;
  const read = Effect.flatMap(UsageLimits, (limits) =>
    limits.read((id) => (id === "antigravity" ? ["fake"] : undefined), stop.signal),
  );
  const report = Effect.runPromise(
    read.pipe(
      Effect.provide(usageLimitsFromCli),
      Effect.provideService(AgentCli, {
        open: () => Effect.die("unexpected interactive CLI"),
        capture: () =>
          Effect.sync(() => started.resolve()).pipe(
            Effect.andThen(Effect.never),
            Effect.ensuring(Effect.sync(() => released++)),
          ),
      }),
    ),
  );
  await started.promise;
  stop.abort();
  expect(await report).toMatchObject([
    { provider: "antigravity", error: expect.stringMatching(/did not report/) },
  ]);
  expect(released).toBe(1);
});
