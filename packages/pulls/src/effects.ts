import { Data, Effect } from "effect";
import { providerCall } from "@w-code/forges/operation";

export class PullError extends Data.TaggedError("PullError")<{
  operation: string;
  message: string;
}> {}
export const problem = (operation: string, cause: unknown) =>
  new PullError({ operation, message: cause instanceof Error ? cause.message : String(cause) });
export const refuse = (message: string) => Effect.fail(problem("validate", message));
export const checked = <A>(validate: () => A) =>
  Effect.try({ try: validate, catch: (cause) => problem("validate", cause) });
export const pullIO = <A>(operation: string, run: (signal: AbortSignal) => Promise<A>) =>
  providerCall(run, (cause) => problem(operation, cause));
