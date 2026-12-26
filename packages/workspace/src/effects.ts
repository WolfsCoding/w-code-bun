import { Data, Effect } from "effect";

export class WorkspaceError extends Data.TaggedError("WorkspaceError")<{
  readonly operation: string;
  readonly cause: unknown;
}> {
  override get message() {
    return this.cause instanceof Error ? this.cause.message : String(this.cause);
  }
}

export const attempt = <A>(operation: string, run: () => A) =>
  Effect.try({ try: run, catch: (cause) => new WorkspaceError({ operation, cause }) });

export const io = <A>(operation: string, run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new WorkspaceError({ operation, cause }) });

export const refused = (operation: string, message: string) =>
  Effect.fail(new WorkspaceError({ operation, cause: Error(message) }));

// Node callers inspect the original code, stderr and exception identity.
export const runWorkspace = <A>(effect: Effect.Effect<A, WorkspaceError>) =>
  Effect.runPromise(Effect.mapError(effect, (failure) => failure.cause));

export const workspaceMethod =
  <Args extends unknown[], A>(method: (...args: Args) => Effect.Effect<A, WorkspaceError>) =>
  (...args: Args) =>
    runWorkspace(method(...args));
