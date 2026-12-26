import { Context, Effect, Layer, Scope } from "effect";
import { attempt, CliError, Shutdown } from "./lifecycle";
import { dlopen } from "bun:ffi";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createAccount } from "@w-code/connect/session";
import { osSecrets } from "@w-code/connect/secrets";
import { lockDatabase, ProfileInUse, startHost } from "@w-code/server";
import { agentConfigs } from "@w-code/server/agents/agentConfigs";
import { sweepServerFolders } from "@w-code/agents/mcp";
import type { RemoteOptions } from "@w-code/remote";

export type ServeOptions = {
  profile: string;
  assets: string;
  kind: "serve" | "service";
  /** A file for what this prints, for a host no terminal shows. */
  log?: string;
  remote?: Omit<RemoteOptions, "profile" | "kind" | "stop">;
};

const markerOf = (profile: string) => join(profile, "host.waiting");
/** Ends a host that waits for the app to close. It has no address yet to be told at. */
export const stopWaiting = (profile: string) => rmSync(markerOf(profile), { force: true });

type HostResources = {
  lock: typeof lockDatabase;
  sweep: () => void;
  account: (
    profile: string,
    assets: string,
  ) => Pick<ReturnType<typeof createAccount>, "close" | "reader">;
  start: (options: Parameters<typeof startHost>[0]) => { close: () => Promise<unknown> };
};
export class HostLifecycle extends Context.Service<HostLifecycle, HostResources>()(
  "@w-code/cli/HostLifecycle",
) {
  static readonly live = Layer.succeed(HostLifecycle, {
    lock: lockDatabase,
    sweep: sweepServerFolders,
    account: (profile, assets) => createAccount({ secrets: osSecrets(profile), assets }),
    start: startHost,
  });
}

/** Runs the host of the desktop app's profile without a window, until it is told to stop. */
export const serveEffect = Effect.fn("Cli.serve")(function* ({
  profile,
  assets,
  kind,
  log,
  remote,
}: ServeOptions) {
  const lifecycle = yield* HostLifecycle;
  const shutdown = yield* Shutdown;
  yield* attempt(() => mkdirSync(profile, { recursive: true, mode: 0o700 }));
  function say(text: string) {
    if (!log) return console.log(text);
    if ((statSync(log, { throwIfNoEntry: false })?.size ?? 0) > 1024 * 1024) writeFileSync(log, "");
    appendFileSync(log, new Date().toISOString() + " " + text + "\n", { mode: 0o600 });
  }
  if (log) {
    const original = { log: console.log, warn: console.warn, error: console.error };
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        Object.assign(console, original);
      }),
    );
    console.error = (...values: unknown[]) => say(values.map((value) => Bun.inspect(value)).join(" "));
    console.log = console.warn = console.error;
    // `start` leaves this process without a console, and then every Git or agent process opens a
    // window of its own. This one stays hidden, as `start` asks for that. A service has one already.
    if (process.platform === "win32")
      yield* attempt(() =>
        dlopen("kernel32.dll", { AllocConsole: { args: [], returns: "i32" } }).symbols.AllocConsole(),
      );
  }

  const database = join(profile, "state.sqlite");
  const marker = markerOf(profile);
  const ownMarker = () => existsSync(marker) && readFileSync(marker, "utf8") === String(process.pid);
  let waiting = false;
  const lock = Effect.gen(function* () {
    while (true) {
      const release = yield* Effect.try({
        try: () => lifecycle.lock(database),
        catch: (cause) => (cause instanceof ProfileInUse ? cause : CliError.from(cause)),
      }).pipe(
        Effect.catchIf(
          (e) => e instanceof ProfileInUse,
          () => Effect.succeed(undefined),
        ),
      );
      if (release) return release;
      if (!waiting) {
        yield* attempt(() => {
          say("W Code is already open with this profile. This starts once it closes.");
          writeFileSync(marker, String(process.pid));
        });
        waiting = true;
      }
      const retry = yield* Effect.raceFirst(
        Effect.as(Effect.sleep(2000), true),
        Effect.as(shutdown.await, false),
      );
      if (!retry) return;
      if (!(yield* attempt(ownMarker))) return;
    }
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (waiting && ownMarker()) rmSync(marker, { force: true });
    }),
  );
  const lifetime = yield* Effect.scope;
  const started = yield* Effect.scoped(
    Effect.gen(function* () {
      // Drop the extra lock as soon as the host takes its own, also on startup failure.
      const release = yield* Effect.acquireRelease(lock, (unlock) => Effect.sync(() => unlock?.()), {
        interruptible: true,
      });
      if (!release) return false;
      yield* attempt(() => {
        if (waiting && ownMarker()) rmSync(marker, { force: true });
        waiting = false;
        lifecycle.sweep();
      });
      const account = yield* Effect.acquireRelease(
        attempt(() => lifecycle.account(profile, assets)),
        (account) => Effect.promise(() => account.close()),
      ).pipe(Scope.provide(lifetime));
      yield* Effect.acquireRelease(
        attempt(() =>
          lifecycle.start({
            assets,
            database,
            terminal: true,
            connect: { ports: process.env.WCB_CONNECT_PORTS, account },
            browser: join(profile, "browser"),
            mcpSecrets: (key) => osSecrets(profile, "mcp-" + key),
            agentConfigs: agentConfigs(),
            remote: { ...remote, profile, kind, stop: shutdown.stop },
          }),
        ),
        (host) =>
          Effect.promise(() => host.close()).pipe(
            Effect.andThen(Effect.sync(() => say("W Code stopped."))),
          ),
      ).pipe(Scope.provide(lifetime));
      return true;
    }),
  );
  if (!started) return;
  yield* attempt(() => say("W Code runs. Open it with: w-code open"));
  yield* shutdown.await;
});

export function serve(options: ServeOptions) {
  return Effect.runPromise(
    serveEffect(options).pipe(
      Effect.scoped,
      Effect.provide(HostLifecycle.live),
      Effect.provide(Shutdown.layer()),
    ),
  );
}
