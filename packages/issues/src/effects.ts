import { Data, Effect } from "effect";
import { providerCall } from "@w-code/github";

export class IssueError extends Data.TaggedError("IssueError")<{
  operation: string;
  message: string;
}> {}
export const problem = (operation: string, cause: unknown) =>
  new IssueError({ operation, message: cause instanceof Error ? cause.message : String(cause) });
export const checked = <A>(validate: () => A) =>
  Effect.try({ try: validate, catch: (cause) => problem("validate", cause) });
export const request = <A>(operation: string, run: () => Promise<A>) =>
  providerCall(run, (cause) => problem(operation, cause));
