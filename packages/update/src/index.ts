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

export type Updater = ReturnType<typeof createUpdater>;
export function createUpdater(options: UpdaterOptions) {
  const { installed, feed, publicKey, native, record, running } = options;
  const { first, every } = options.timing ?? TIMING;
  let state: Omit<UpdateState, "running"> = { version: installed.version, phase: "idle" };
  let looking: Promise<void> | undefined;

  const save = (saved: Saved) => writeFileSync(record, JSON.stringify(saved));
  /** The downloaded release, read and checked again from what is on the disk now. */
  function ready() {
    let saved: Saved;
    try {
      saved = JSON.parse(readFileSync(record, "utf8"));
    } catch {
      return;
    }
    try {
      const release = readRelease(saved.signed, publicKey, installed);
      if (isNewer(release, installed) && same(native.staged(), release)) return { saved, release };
    } catch {}
    rmSync(record, { force: true });
  }

  async function look() {
    const checked = () => ({ checkedAt: Date.now(), error: undefined });
    state = { ...state, phase: "checking", error: undefined };
    try {
      const response = await fetch(`${feed}/${releaseFile(installed)}`, {
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
      if (!response.ok) throw Error(`The update server answered with ${response.status}.`);
      const signed: SignedRelease = await response.json();
      const release = readRelease(signed, publicKey, installed);
      if (!isNewer(release, installed)) {
        state = { version: installed.version, phase: "idle", ...checked() };
        return;
      }
      if (ready()?.release.hash !== release.hash) {
        const offered = await native.check();
        if (offered.hash !== release.hash || offered.version !== release.version)
          throw Error("The update server offers a different release than the signed one.");
        state = { ...state, phase: "downloading", next: release.version };
        await native.download();
        if (!same(native.staged(), release)) {
          native.discard();
          throw Error("The downloaded update is not the signed one. It was not installed.");
        }
        save({ signed });
      }
      state = { ...state, phase: "ready", next: release.version, ...checked() };
    } catch (error) {
      const kept = ready();
      state = {
        ...state,
        phase: kept ? "ready" : "idle",
        next: kept?.release.version,
        error: message(error),
      };
    }
  }
  function check() {
    if (state.phase === "installing") return Promise.resolve();
    return (looking ??= look().finally(() => (looking = undefined)));
  }

  async function install() {
    if (looking) throw Error("The update is still being checked.");
    if (state.phase === "installing") return;
    if (running()) throw Error("An agent is working. The update waits until it is done.");
    const update = ready();
    if (!update) {
      state = { version: installed.version, phase: "idle" };
      throw Error("There is no update to install.");
    }
    const { version } = update.release;
    save({ ...update.saved, attempted: true });
    state = { ...state, phase: "installing", next: version, error: undefined };
    try {
      await native.apply();
    } catch (error) {
      state = { ...state, phase: "ready", error: message(error) };
      throw error;
    }
  }

  return {
    state: (): UpdateState => ({ ...state, running: running() }),
    check,
    install,
    /** Whether an install that was asked for must not end the app after all. */
    holds: () => state.phase === "installing" && running() > 0,
    /**
     * Installs what the last run downloaded, before a window opens. One failed try is enough:
     * the old version starts again after it, and only the user asks for another.
     */
    async installAtStart() {
      const update = ready();
      if (!update) return;
      state = { ...state, phase: "ready", next: update.release.version };
      if (update.saved.attempted) {
        state.error = "The last try to install this update did not work.";
        return;
      }
      await install().catch(() => {});
    },
    /** Looks for releases by itself while `automatic` says so. */
    start(automatic: () => boolean) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stopped = false;
      const wait = (time: number) => {
        timer = setTimeout(async () => {
          if (automatic()) await check();
          if (!stopped) wait(every);
        }, time);
        timer.unref();
      };
      wait(first);
      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    },
  };
}
