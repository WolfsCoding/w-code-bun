import { Data, Effect } from "effect";

/** Keep the original exception for SQLite codes, UnknownPage and the host's wire errors. */
export class PersistenceError extends Data.TaggedError("PersistenceError")<{
  readonly operation: string;
  readonly cause: unknown;
}> {
  override get message() {
    return this.cause instanceof Error ? this.cause.message : String(this.cause);
  }
}

export const persist = <A>(operation: string, run: () => A) =>
  Effect.try({ try: run, catch: (cause) => new PersistenceError({ operation, cause }) });

export const persistAsync = <A>(operation: string, run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new PersistenceError({ operation, cause }) });

export const syncResult = <A>(effect: Effect.Effect<A, PersistenceError>) =>
  Effect.runSync(Effect.mapError(effect, (failure) => failure.cause));

export const syncMethod =
  <Args extends unknown[], A>(method: (...args: Args) => Effect.Effect<A, PersistenceError>) =>
  (...args: Args) =>
    syncResult(method(...args));

export const asyncMethod =
  <Args extends unknown[], A>(method: (...args: Args) => Effect.Effect<A, PersistenceError>) =>
  (...args: Args) =>
    Effect.runPromise(Effect.mapError(method(...args), (failure) => failure.cause));
