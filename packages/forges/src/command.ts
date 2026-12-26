import { Context, Data, Effect, Layer } from "effect";

export class CommandError extends Data.TaggedError("CommandError")<{
  message: string;
}> {}

type Command = {
  executable: string;
  args: string[];
  cwd?: string;
  env: Record<string, string | undefined>;
  input?: string;
  timeout: number;
};
type Child = {
  stdout: ReadableStream<Uint8Array>;
  stderr: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  exitCode: number | null;
  signalCode: string | number | null;
  kill(): void;
};
type Spawn = (command: Command) => Child;
const spawn: Spawn = ({ executable, args, cwd, env, input, timeout }) =>
  Bun.spawn([executable, ...args], {
    cwd,
    env,
    stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
    stdout: "pipe",
    stderr: "pipe",
    timeout,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });

const failed = (cause: unknown) =>
  new CommandError({ message: cause instanceof Error ? cause.message : String(cause) });

export const makeCommand = (start: Spawn) =>
  Effect.fn("forge.command")(function* (command: Command) {
    const child = yield* Effect.acquireRelease(
      Effect.try({ try: () => start(command), catch: failed }),
      (child) =>
        Effect.promise(async () => {
          if (child.exitCode !== null || child.signalCode) return;
          child.kill();
          await child.exited.catch(() => {});
        }),
    );
    const read = (stream: ReadableStream<Uint8Array>) =>
      Effect.tryPromise({ try: () => new Response(stream).text(), catch: failed });
    const [out, error, code] = yield* Effect.all(
      [
        read(child.stdout),
        read(child.stderr),
        Effect.tryPromise({ try: () => child.exited, catch: failed }),
      ],
      { concurrency: "unbounded" },
    );
    return { out, error, code, signal: child.signalCode };
  }, Effect.scoped);

export class ForgeCommand extends Context.Service<
  ForgeCommand,
  {
    which: (command: string) => string | null;
    run: ReturnType<typeof makeCommand>;
  }
>()("w-code/forges/Command") {}

export const commandLayer = Layer.succeed(ForgeCommand, {
  which: (command) => Bun.which(command, { PATH: process.env.PATH }),
  run: makeCommand(spawn),
});
