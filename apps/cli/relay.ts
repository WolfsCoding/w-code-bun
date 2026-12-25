import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startRelay } from "../../packages/remote/relay";
import { newSecret } from "../../packages/remote/store";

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
export async function runRelay(options: {
  profile: string;
  assets: string;
  hostname?: string;
  port?: number;
}) {
  const { WCB_RELAY_KEY } = process.env;
  const { key, file } = WCB_RELAY_KEY
    ? { key: WCB_RELAY_KEY.trim(), file: undefined }
    : accessKey(options.profile);
  const ended = Promise.withResolvers<void>();
  process.once("SIGINT", () => ended.resolve());
  process.once("SIGTERM", () => ended.resolve());
  const { assets, hostname, port } = options;
  const relay = startRelay({ accessKey: key, assets, hostname, port });
  // A log is no place for the key.
  const shown = !file ? "from WCB_RELAY_KEY" : process.stdout.isTTY ? key : "in " + file;
  console.log(`Relay       ${relay.url}\nAccess key  ${shown}\nPress Ctrl+C to stop.`);
  await ended.promise;
  await relay.stop();
}
