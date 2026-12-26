import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { attempt, Shutdown } from "./lifecycle";
import { RelayServer } from "@w-code/remote/relay";
import { newSecret } from "@w-code/remote/store";

/** The access key hosts register with. Made once, unless the environment has one. */
function accessKey(profile: string) {
  const file = join(profile, "relay.key");
  try {
    return { key: readFileSync(file, "utf8").trim(), file };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const key = newSecret();
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  writeFileSync(file, key + "\n", { mode: 0o600, flag: "wx" });
  return { key, file };
}

/** Runs a relay until it is told to stop. */
export type RunRelayOptions = {
  profile: string;
  assets: string;
  hostname?: string;
  port?: number;
};

export const relayEffect = Effect.fn("Cli.relay")(function* (options: RunRelayOptions) {
  const shutdown = yield* Shutdown;
  const { WCB_RELAY_KEY } = process.env;
  const { key, file } = WCB_RELAY_KEY
    ? { key: WCB_RELAY_KEY.trim(), file: undefined }
    : yield* attempt(() => accessKey(options.profile));
  const { assets, hostname, port } = options;
  yield* Effect.gen(function* () {
    const relay = yield* RelayServer;
    // A log is no place for the key.
    const shown = !file ? "from WCB_RELAY_KEY" : process.stdout.isTTY ? key : "in " + file;
    console.log(`Relay       ${relay.url}\nAccess key  ${shown}\nPress Ctrl+C to stop.`);
    yield* shutdown.await;
  }).pipe(Effect.provide(RelayServer.layer({ accessKey: key, assets, hostname, port })));
});

export function runRelay(options: RunRelayOptions) {
  return Effect.runPromise(relayEffect(options).pipe(Effect.provide(Shutdown.layer())));
}
