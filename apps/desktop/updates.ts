import electrobun from "electrobun/main/events";
import { Updater as Electrobun } from "electrobun/main/updater";
import { join } from "node:path";
import { createUpdater, type NativeUpdater } from "../../packages/update";
import { discardStaged, readStaged } from "../../packages/update/staged";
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
export async function desktopUpdates(
  profile: string,
  running: () => number,
  { feed, publicKey } = release,
) {
  if (!feed || !publicKey) return;
  let folder: string;
  let local: Awaited<ReturnType<typeof Electrobun.getLocalInfo>>;
  try {
    local = await Electrobun.getLocalInfo();
    folder = await Electrobun.appDataFolder();
  } catch (error) {
    // The app runs from a folder the installer did not make.
    console.error("This copy cannot install updates.", error);
    return;
  }
  if (local.channel === "dev") return;
  const native: NativeUpdater = {
    async check() {
      const { version, hash } = await Electrobun.checkForUpdate();
      failed();
      return { version, hash };
    },
    async download() {
      await Electrobun.downloadUpdate();
      failed();
    },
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
  const updater = createUpdater({
    installed: {
      identifier: local.identifier,
      channel: local.channel,
      platform: platforms[process.platform] ?? process.platform,
      arch: process.arch,
      version: local.version,
    },
    feed,
    publicKey,
    native,
    record: join(profile, "update.json"),
    running,
  });
  electrobun.on("before-quit", (event: { response: { allow: boolean } }) => {
    if (updater.holds()) event.response = { allow: false };
  });
  return updater;
}
