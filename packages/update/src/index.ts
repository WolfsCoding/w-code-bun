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
  downloadPercent?: () => number | undefined;
  /** The downloaded build that `apply` would install, with the digest of what was downloaded. */
  staged: () => StagedUpdate | undefined;
  discard: () => void;
  /** Quits the app, swaps its files and starts it again. Returns only when that did not happen. */
  apply: () => Promise<never>;
};
export type UpdaterOptions = {
  installed: Installed;
  allowNightly?: boolean;
  /** The folder on the web that holds the releases, without a slash at its end. */
  feed: string;
  nightlyFeed?: string;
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
  type Track = NonNullable<UpdateState["track"]>;
  const installedTrack: Track = installed.channel === "canary" ? "nightly" : "stable";
  const changes = (release: Release) =>
    release.changes?.filter(
      ({ version }) =>
        Bun.semver.order(version, installed.version) > 0 &&
        Bun.semver.order(version, release.version) <= 0,
    );
  const trackFile = record + ".track";
  let selected = installedTrack;
  try {
    const saved = readFileSync(trackFile, "utf8");
    if (saved === "nightly" || saved === "stable") selected = saved;
  } catch {
    /* No track preference yet. */
  }
  if (options.allowNightly === false) selected = "stable";
  // Electrobun publishes pre-release builds under the canary channel.
  const target = (track: Track) =>
    track === installedTrack
      ? installed
      : { ...installed, channel: track === "nightly" ? "canary" : "stable" };

  /** Recheck both the signed release and the native staging area on every install. */
  const ready = Effect.gen(function* () {
    if (selected !== installedTrack) return;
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

  const published = (track: Track) =>
    Effect.tryPromise({
      try: async (signal) => {
        const response = await (options.request ?? request)(
          `${track === "nightly" ? (options.nightlyFeed ?? feed) : feed}/${releaseFile(target(track))}`,
          AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        );
        if (!response.ok) throw Error(`The update server answered with ${response.status}.`);
        const signed = (await response.json()) as SignedRelease;
        const release = readRelease(signed, publicKey, target(track));
        if (
          track !== installedTrack &&
          (!release.downloads || new URL(release.downloads).protocol !== "https:")
        )
          throw Error("The publisher has not provided an installer for this track.");
        return { signed, release };
      },
      catch: failed,
    });

  const download = Effect.fn("update.download")(function* (release: Release, signed: SignedRelease) {
    const offered = yield* Effect.tryPromise({ try: () => native.check(), catch: failed });
    if (offered.hash !== release.hash || offered.version !== release.version)
      return yield* new UpdateError({
        message: "The update server offers a different release than the signed one.",
      });
    state = { ...state, phase: "downloading", next: release.version, changes: changes(release) };
    yield* Effect.tryPromise({ try: () => native.download(), catch: failed });
    if (!same(yield* attempt(() => native.staged()), release)) {
      yield* attempt(() => native.discard());
      return yield* new UpdateError({
        message: "The downloaded update is not the signed one. It was not installed.",
      });
    }
    yield* save({ signed });
  });

  // Electrobun can only apply releases from the running app's own channel.
  // Never pass a cross-channel archive to the native updater.
  const track = (channel: Track, confirm: boolean, reviewedVersion?: string) =>
    Effect.gen(function* () {
      if (channel === "nightly" && options.allowNightly === false)
        return yield* new UpdateError({ message: "Nightly builds are disabled by policy." });
      const { release } = yield* published(channel);
      if (confirm) {
        if (reviewedVersion !== release.version)
          return yield* new UpdateError({
            message: "The release changed. Reopen this dialog to review the new version.",
          });
        if (looking || state.phase === "installing")
          return yield* new UpdateError({ message: "An update is in progress." });
        yield* attempt(() => writeFileSync(trackFile, channel));
        selected = channel;
        state = {
          version: installed.version,
          phase: "idle",
          ...(channel !== installedTrack && {
            downloads: release.downloads,
            next: release.version,
            changes: release.changes?.slice(0, 1),
          }),
        };
      }
      return {
        version: release.version,
        downloads: channel !== installedTrack ? release.downloads : undefined,
      };
    });
  const look = (fetchUpdate: boolean) =>
    Effect.gen(function* () {
      state = { ...state, phase: "checking", error: undefined };
      const { signed, release } = yield* published(selected);
      if (selected !== installedTrack) {
        state = {
          version: installed.version,
          phase: "idle",
          downloads: release.downloads,
          changes: release.changes?.slice(0, 1),
          next: release.version,
        };
        return;
      }
      if (!(yield* attempt(() => isNewer(release, installed)))) {
        state = {
          version: installed.version,
          phase: "idle",
          checkedAt: yield* Clock.currentTimeMillis,
          error: undefined,
        };
        return;
      }
      if ((yield* ready)?.release.hash !== release.hash) {
        if (!fetchUpdate) {
          state = {
            version: installed.version,
            phase: "available",
            changes: changes(release),
            next: release.version,
            checkedAt: yield* Clock.currentTimeMillis,
          };
          return;
        }
        yield* download(release, signed);
      }
      state = {
        ...state,
        phase: "ready",
        changes: changes(release),
        next: release.version,
        checkedAt: yield* Clock.currentTimeMillis,
        error: undefined,
      };
    });

  const runCheck = (fetchUpdate: boolean) =>
    Effect.gen(function* () {
      if (state.phase === "installing") return;
      if (looking) return yield* Deferred.await(looking);
      const pending = (looking = Deferred.makeUnsafe<void, UpdateError>());
      const previous = state;
      yield* look(fetchUpdate).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            const kept = yield* ready.pipe(Effect.catch(() => Effect.succeed(undefined)));
            state = {
              ...state,
              phase: kept ? "ready" : previous.phase === "available" ? "available" : "idle",
              next: kept?.release.version ?? previous.next,
              changes: kept ? changes(kept.release) : previous.changes,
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

  const check = runCheck(true);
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
    state = { ...state, phase: "ready", next: update.release.version, changes: changes(update.release) };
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
          yield* runCheck(yield* attempt(automatic));
          yield* delay(every);
        }
      }),
      { startImmediately: true },
    );
  return {
    state: Effect.sync((): UpdateState => ({
      ...state,
      track: selected,
      installedTrack,
      running: running(),
      ...(state.phase === "downloading" && { downloadPercent: native.downloadPercent?.() }),
    })),
    track,
    inspect: runCheck(false),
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
    track: (channel: "nightly" | "stable", confirm: boolean, reviewedVersion?: string) =>
      Effect.runPromise(service.track(channel, confirm, reviewedVersion)),
    inspect: () => Effect.runPromise(service.inspect),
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
