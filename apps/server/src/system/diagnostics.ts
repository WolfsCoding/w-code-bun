import { mkdirSync, rmSync, statSync } from "node:fs";
import { arch, cpus, freemem, release, totalmem, type, version as systemVersion } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { version } from "../../../../package.json";
import { checkedProblem } from "@w-code/diagnostics";
import { DiagnosticsReports } from "@w-code/diagnostics/reports";
import { eventLog } from "./eventLog";
import { appProcesses, toolVersions } from "./processes";
import { resources, type Machine } from "./resources";

type Options = {
  desktop: boolean;
  /** Whether the installed CLIs may be asked for their versions. */
  tools: boolean;
  reveal?: (path: string) => void;
  /** The folders of the projects, whose disks agents write to. */
  projects: () => string[];
  machine?: Partial<Machine>;
};
const PULSE = 1000;
/** As in T3 Code. */
const STALL = 2000;

export const openDiagnostics = Effect.fn("diagnostics.open")(function* (
  database: string,
  options: Options,
) {
  const folder = join(dirname(database), "logs");
  // The desktop app and web workbench can share a profile, with separate databases.
  const name = basename(database, extname(database));
  const saved = join(folder, name + "-report.txt");
  const log = yield* Effect.acquireRelease(
    Effect.sync(() => eventLog(join(folder, name + ".jsonl"))),
    (log) => Effect.sync(log.close),
  );
  const watched = yield* Effect.acquireRelease(
    Effect.sync(() => resources(() => [dirname(database), ...options.projects()], options.machine)),
    (watched) => Effect.sync(watched.close),
  );
  // Keep the native interval unreferenced so it cannot keep a CLI host alive.
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      let beat = performance.now();
      return setInterval(() => {
        const now = performance.now();
        const late = now - beat - PULSE;
        beat = now;
        if (late >= STALL) log.stall("host", late / 1000);
      }, PULSE).unref();
    }),
    (pulse) => Effect.sync(() => clearInterval(pulse)),
  );

  const reports = Context.get(
    yield* Layer.build(
      DiagnosticsReports.layer({
        processes: appProcesses,
        tools: options.tools ? toolVersions : undefined,
        system: () => ({
          app: version,
          desktop: options.desktop,
          runtime: "Bun " + Bun.version,
          system: `${process.platform === "win32" ? systemVersion() : type()} ${release()} ${arch()}`,
          cores: cpus().length,
          memory: { total: totalmem(), free: freemem() },
          uptime: process.uptime(),
        }),
        events: log.list,
        write: (text) => {
          mkdirSync(folder, { recursive: true, mode: 0o700 });
          return Bun.write(saved, text);
        },
        reveal: options.reveal && (() => options.reveal!(saved)),
      }),
    ),
    DiagnosticsReports,
  );
  return {
    log,
    history: watched.history,
    low: watched.low,
    size: () => log.size() + (statSync(saved, { throwIfNoEntry: false })?.size ?? 0),
    clear() {
      rmSync(saved, { force: true });
      log.clear();
    },
    pageError: (problem: unknown) => log.page(checkedProblem(problem)),
    read: () => Effect.runPromise(reports.read),
    save: () => Effect.runPromise(reports.save),
  };
});

export function diagnostics(database: string, options: Options) {
  const scope = Scope.makeUnsafe();
  const close = () => Effect.runSync(Scope.close(scope, Exit.void));
  const opened = Effect.runSync(
    openDiagnostics(database, options).pipe(
      Scope.provide(scope),
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
    ),
  );
  return { ...opened, close };
}
