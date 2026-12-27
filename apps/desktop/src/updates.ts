import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import electrobun from "electrobun/main/events";
import { Updater as Electrobun } from "electrobun/main/updater";
import { join } from "node:path";
import { Updates, updaterAdapter, type NativeUpdater } from "@w-code/update";
import { discardStaged, readStaged } from "@w-code/update/staged";
import { DesktopError } from "./nativeEffect";
import { release } from "./release";

const platforms: Partial<Record<NodeJS.Platform, string>> = {
  win32: "win",
  darwin: "macos",
  linux: "linux",
};
// Every call below settles without an error of its own. Electrobun keeps the failure here.
function failed() {
  const { error } = Electrobun.updateInfo();
  if (error) throw Error(error);
}

/** The updater of an installed release. A build for development or without a feed has none. */
export const openDesktopUpdates = Effect.fn("desktop.openUpdates")(function* (
  profile: string,
  running: () => number,
  { feed, nightlyFeed, publicKey }: { feed: string; nightlyFeed?: string; publicKey: string } = release,
  allowNightly = true,
) {
  if (!feed || !publicKey) return;
  const info = yield* Effect.gen(function* () {
    const local = yield* Effect.tryPromise({
      try: () => Electrobun.getLocalInfo(),
      catch: DesktopError.from,
    });
    const folder = yield* Effect.tryPromise({
      try: () => Electrobun.appDataFolder(),
      catch: DesktopError.from,
    });
    return { local, folder };
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => console.error("This copy cannot install updates.", error)),
    ),
  );
  if (!info || info.local.channel === "dev" || info.local.updateAuthority === "none") return;
  const { local, folder } = info;
  let percent: number | undefined;
  const native: NativeUpdater = {
    async check() {
      const { version, hash } = await Electrobun.checkForUpdate();
      failed();
      return { version, hash };
    },
    async download() {
      percent = undefined;
      Electrobun.onStatusChange(({ status, details }) => {
        if (status === "download-progress" && details?.totalBytes && details.bytesDownloaded != null)
          percent = (100 * details.bytesDownloaded) / details.totalBytes;
      });
      try {
        await Electrobun.downloadUpdate();
        failed();
      } finally {
        Electrobun.onStatusChange(null);
      }
    },
    downloadPercent: () => percent,
    staged: () => readStaged(folder),
    discard: () => discardStaged(folder),
    async apply() {
      await Electrobun.applyUpdate();
      failed();
      // The app is quitting now, unless a handler of before-quit stopped it.
      await Bun.sleep(updater.holds() ? 0 : 10_000);
      throw Error(
        updater.holds()
          ? "An agent started working. The update waits until it is done."
          : "The update could not be installed.",
      );
    },
  };
  const layer = Updates.layer({
    installed: {
      identifier: local.identifier,
      channel: local.channel,
      platform: platforms[process.platform] ?? process.platform,
      arch: process.arch,
      version: local.version,
    },
    feed,
    nightlyFeed,
    publicKey,
    native,
    allowNightly,
    record: join(profile, "update.json"),
    running,
  });
  const service = Context.get(yield* Layer.build(layer), Updates);
  const updater = updaterAdapter(service);
  const onQuit = (event: { response: { allow: boolean } }) => {
    if (updater.holds()) event.response = { allow: false };
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => electrobun.on("before-quit", onQuit)),
    () => Effect.sync(() => electrobun.off("before-quit", onQuit)),
  );
  return { service, updater };
});

/** Standalone native check runs once for the lifetime of the test app. */
export function desktopUpdates(...args: Parameters<typeof openDesktopUpdates>) {
  return Effect.runPromise(
    openDesktopUpdates(...args).pipe(
      Effect.map((opened) => opened?.updater),
      Scope.provide(Scope.makeUnsafe()),
    ),
  );
}
