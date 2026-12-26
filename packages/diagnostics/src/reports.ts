import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { reportText, type Diagnostics, type LogEvent, type ProcessInfo } from ".";

export class ReportError extends Data.TaggedError("ReportError")<{
  operation: "collect" | "save" | "reveal";
  message: string;
  cause?: unknown;
}> {}

export type ReportSources = {
  system: () => Omit<Diagnostics, "processes" | "tools" | "events" | "time">;
  processes: () => Promise<ProcessInfo[] | undefined>;
  tools?: () => Promise<Diagnostics["tools"]>;
  events: () => LogEvent[];
  write?: (text: string) => Promise<unknown>;
  reveal?: () => void;
};

const failure = (operation: ReportError["operation"]) => (cause: unknown) =>
  new ReportError({ operation, message: cause instanceof Error ? cause.message : String(cause), cause });

/** The saved report must match the one the user inspected, even if a later read fails. */
export function makeReports(sources: ReportSources) {
  let last: Diagnostics | undefined;
  const collect = failure("collect");
  const read = Effect.gen(function* () {
    const [processes, tools] = yield* Effect.all(
      [
        Effect.tryPromise({ try: sources.processes, catch: collect }).pipe(
          Effect.catch(() => Effect.succeed(undefined)),
        ),
        sources.tools ? Effect.tryPromise({ try: sources.tools, catch: collect }) : Effect.succeed([]),
      ],
      { concurrency: 2 },
    );
    const time = yield* Clock.currentTimeMillis;
    const report = yield* Effect.try({
      try: (): Diagnostics => ({
        time,
        ...sources.system(),
        tools,
        ...(processes && { processes }),
        events: sources.events(),
      }),
      catch: collect,
    });
    last = report;
    return report;
  });
  const save = Effect.gen(function* () {
    const { write, reveal } = sources;
    if (!write || !reveal)
      return yield* new ReportError({
        operation: "save",
        message: "Saving a file is only available on desktop",
      });
    const report = last;
    if (!report)
      return yield* new ReportError({ operation: "save", message: "There is no report yet." });
    yield* Effect.tryPromise({ try: () => write(reportText(report)), catch: failure("save") });
    yield* Effect.try({ try: reveal, catch: failure("reveal") });
    return true;
  });
  return { read, save };
}

export class DiagnosticsReports extends Context.Service<
  DiagnosticsReports,
  ReturnType<typeof makeReports>
>()("@w-code/diagnostics/Reports") {
  static layer = (sources: ReportSources) => Layer.sync(DiagnosticsReports, () => makeReports(sources));
}
