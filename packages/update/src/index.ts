import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import type { UpdateState } from "@w-code/contracts/update";
import {
  isNewer,
  readRelease,
  releaseFile,
  type Installed,
  type Release,
  type SignedRelease,
} from "./release";

export type StagedUpdate = Pick<Release, "version" | "hash" | "tarSha256" | "tarSize">;
/** The part of the desktop shell that downloads a release and swaps the app's files. */
export type NativeUpdater = {
  /** Asks the feed for its newest build. */
  check: () => Promise<{ version: string; hash: string }>;
  download: () => Promise<void>;
  /** The downloaded build that `apply` would install, with the digest of what was downloaded. */
  staged: () => StagedUpdate | undefined;
  discard: () => void;
  /** Quits the app, swaps its files and starts it again. Returns only when that did not happen. */
  apply: () => Promise<never>;
};
export type UpdaterOptions = {
  installed: Installed;
  /** The folder on the web that holds the releases, without a slash at its end. */
  feed: string;
  publicKey: string;
  request?: (url: string, signal: AbortSignal) => Promise<Response>;
  native: NativeUpdater;
  /** Remembers the downloaded release until the next start. */
  record: string;
  /** How many agents are working. */
  running: () => number;
  /** When it looks for a release by itself, in milliseconds after the start and after each look. */
  timing?: { first: number; every: number };
};
type Saved = { signed: SignedRelease; attempted?: boolean };

const TIMING = { first: 15_000, every: 60 * 60_000 };
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const same = (staged: StagedUpdate | undefined, release: Release) =>
  !!staged &&
  (["version", "hash", "tarSha256", "tarSize"] as const).every((key) => staged[key] === release[key]);

export class UpdateError extends Data.TaggedError("UpdateError")<{
  message: string;
  cause?: unknown;
}> {}

const failed = (cause: unknown) => new UpdateError({ message: message(cause), cause });
const attempt = <A>(run: () => A) => Effect.try({ try: run, catch: failed });
const request = (url: string, signal: AbortSignal) => fetch(url, { signal, cache: "no-store" });

// An automatic check must never keep the process alive on its own.
const delay = (ms: number) =>
  Effect.callback<void>((resume) => {
    const timer = setTimeout(() => resume(Effect.void), ms);
    timer.unref();
    return Effect.sync(() => clearTimeout(timer));
  });

export function makeUpdater(options: UpdaterOptions) {
  const { installed, feed, publicKey, native, record, running } = options;
  const { first, every } = options.timing ?? TIMING;
  let state: Omit<UpdateState, "running"> = { version: installed.version, phase: "idle" };
  let looking: Deferred.Deferred<void, UpdateError> | undefined;
  const save = (saved: Saved) => attempt(() => writeFileSync(record, JSON.stringify(saved)));
  const verify = (signed: SignedRelease) => attempt(() => readRelease(signed, publicKey, installed));

  /** Recheck both the signed release and the native staging area on every install. */
  const ready = Effect.gen(function* () {
    const saved = yield* attempt(() => JSON.parse(readFileSync(record, "utf8")) as Saved).pipe(
      Effect.catch(() => Effect.succeed(undefined)),
    );
    if (saved === undefined) return;
    const valid = yield* attempt(() => {
      const release = readRelease(saved.signed, publicKey, installed);
      if (isNewer(release, installed) && same(native.staged(), release)) return { saved, release };
    }).pipe(Effect.catch(() => Effect.succeed(undefined)));
    if (!valid) yield* attempt(() => rmSync(record, { force: true }));
    return valid;
  });

  const published = Effect.tryPromise({
    try: async (signal) => {
      const response = await (options.request ?? request)(
        `${feed}/${releaseFile(installed)}`,
        AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      );
      if (!response.ok) throw Error(`The update server answered with ${response.status}.`);
      return (await response.json()) as SignedRelease;
    },
    catch: failed,
  });

  const download = Effect.fn("update.download")(function* (release: Release, signed: SignedRelease) {
    const offered = yield* Effect.tryPromise({ try: () => native.check(), catch: failed });
    if (offered.hash !== release.hash || offered.version !== release.version)
      return yield* new UpdateError({
        message: "The update server offers a different release than the signed one.",
      });
    state = { ...state, phase: "downloading", next: release.version };
    yield* Effect.tryPromise({ try: () => native.download(), catch: failed });
    if (!same(yield* attempt(() => native.staged()), release)) {
      yield* attempt(() => native.discard());
      return yield* new UpdateError({
        message: "The downloaded update is not the signed one. It was not installed.",
      });
    }
    yield* save({ signed });
  });

  const look = Effect.gen(function* () {
    state = { ...state, phase: "checking", error: undefined };
    const signed = yield* published;
    const release = yield* verify(signed);
    if (!(yield* attempt(() => isNewer(release, installed)))) {
      state = {
        version: installed.version,
        phase: "idle",
        checkedAt: yield* Clock.currentTimeMillis,
        error: undefined,
      };
      return;
    }
    if ((yield* ready)?.release.hash !== release.hash) yield* download(release, signed);
    state = {
      ...state,
      phase: "ready",
      next: release.version,
      checkedAt: yield* Clock.currentTimeMillis,
      error: undefined,
    };
  });

  const check = Effect.gen(function* () {
    if (state.phase === "installing") return;
    if (looking) return yield* Deferred.await(looking);
    const pending = (looking = Deferred.makeUnsafe<void, UpdateError>());
    const previous = state;
    yield* look.pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          const kept = yield* ready.pipe(Effect.catch(() => Effect.succeed(undefined)));
          state = {
            ...state,
            phase: kept ? "ready" : "idle",
            next: kept?.release.version,
            error: error.message,
          };
        }),
      ),
      Effect.onExit((exit) => {
        if (Exit.isFailure(exit)) state = previous;
        looking = undefined;
        return Deferred.done(pending, exit);
      }),
    );
  });

  const install = Effect.gen(function* () {
    if (looking) return yield* new UpdateError({ message: "The update is still being checked." });
    if (state.phase === "installing") return;
    if (yield* attempt(running))
      return yield* new UpdateError({
        message: "An agent is working. The update waits until it is done.",
      });
    const update = yield* ready;
    if (!update) {
      state = { version: installed.version, phase: "idle" };
      return yield* new UpdateError({ message: "There is no update to install." });
    }
    yield* save({ ...update.saved, attempted: true });
    state = { ...state, phase: "installing", next: update.release.version, error: undefined };
    yield* Effect.tryPromise({ try: () => native.apply(), catch: failed }).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          state = { ...state, phase: "ready", error: error.message };
        }),
      ),
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          state = { ...state, phase: "ready" };
        }),
      ),
    );
  });

  const installAtStart = Effect.gen(function* () {
    const update = yield* ready;
    if (!update) return;
    state = { ...state, phase: "ready", next: update.release.version };
    if (update.saved.attempted) {
      state.error = "The last try to install this update did not work.";
      return;
    }
    yield* Effect.ignore(install);
  });
  const start = (automatic: () => boolean) =>
    Effect.forkScoped(
      Effect.gen(function* () {
        yield* delay(first);
        while (true) {
          if (yield* attempt(automatic)) yield* check;
          yield* delay(every);
        }
      }),
      { startImmediately: true },
    );
  return {
    state: Effect.sync((): UpdateState => ({ ...state, running: running() })),
    check,
    install,
    installAtStart,
    start,
    holds: Effect.sync(() => state.phase === "installing" && running() > 0),
  };
}

export class Updates extends Context.Service<Updates, ReturnType<typeof makeUpdater>>()(
  "@w-code/update/Updates",
) {
  static layer = (options: UpdaterOptions) => Layer.sync(Updates, () => makeUpdater(options));
}

export type Updater = ReturnType<typeof updaterAdapter>;
export function updaterAdapter(service: Updates["Service"]) {
  return {
    state: () => Effect.runSync(service.state),
    check: () => Effect.runPromise(service.check),
    install: () => Effect.runPromise(service.install),
    holds: () => Effect.runSync(service.holds),
    installAtStart: () => Effect.runPromise(service.installAtStart),
    start(automatic: () => boolean) {
      const scope = Scope.makeUnsafe();
      Effect.runSync(Scope.provide(service.start(automatic), scope));
      return () => {
        void Effect.runPromise(Scope.close(scope, Exit.void));
      };
    },
  };
}

export function createUpdater(options: UpdaterOptions) {
  return updaterAdapter(makeUpdater(options));
}
