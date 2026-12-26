import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
export class DesktopError extends Data.TaggedError("DesktopError")<{
  message: string;
  cause: unknown;
}> {
  static from(cause: unknown) {
    return new DesktopError({ message: cause instanceof Error ? cause.message : String(cause), cause });
  }
}

export const native = <A>(run: () => A) => Effect.try({ try: run, catch: DesktopError.from });
