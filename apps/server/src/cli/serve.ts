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

/** Runs the host of the desktop app's profile without a window, until it is told to stop. */
export async function serve({ profile, assets, kind, log, remote }: ServeOptions) {
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  function say(text: string) {
    if (!log) return console.log(text);
    if ((statSync(log, { throwIfNoEntry: false })?.size ?? 0) > 1024 * 1024) writeFileSync(log, "");
    appendFileSync(log, new Date().toISOString() + " " + text + "\n", { mode: 0o600 });
  }
  if (log) {
    console.error = (...values: unknown[]) => say(values.map((value) => Bun.inspect(value)).join(" "));
    console.log = console.warn = console.error;
    // `start` leaves this process without a console, and then every Git or agent process opens a
    // window of its own. This one stays hidden, as `start` asks for that. A service has one already.
    if (process.platform === "win32")
      dlopen("kernel32.dll", { AllocConsole: { args: [], returns: "i32" } }).symbols.AllocConsole();
  }
  const database = join(profile, "state.sqlite");
  const marker = markerOf(profile);
  let release: (() => void) | undefined;
  let waiting = false;
  while (!release)
    try {
      release = lockDatabase(database);
    } catch (error) {
      if (!(error instanceof ProfileInUse)) throw error;
      if (!waiting) {
        say("W Code is already open with this profile. This starts once it closes.");
        writeFileSync(marker, String(process.pid));
      }
      waiting = true;
      await Bun.sleep(2000);
      // Another one waits in its place, or `stopWaiting` took the file away.
      if (!existsSync(marker) || readFileSync(marker, "utf8") !== String(process.pid)) return;
    }
  if (waiting) rmSync(marker, { force: true });
  sweepServerFolders();
  const ended = Promise.withResolvers<void>();
  const host = startHost({
    assets,
    database,
    terminal: true,
    connect: {
      ports: process.env.WCB_CONNECT_PORTS,
      account: createAccount({ secrets: osSecrets(profile), assets }),
    },
    browser: join(profile, "browser"),
    mcpSecrets: (key) => osSecrets(profile, "mcp-" + key),
    agentConfigs: agentConfigs(),
    remote: { ...remote, profile, kind, stop: ended.resolve },
  });
  release();
  process.once("SIGINT", ended.resolve);
  process.once("SIGTERM", ended.resolve);
  say("W Code runs. Open it with: w-code open");
  await ended.promise;
  await host.close();
  say("W Code stopped.");
}
