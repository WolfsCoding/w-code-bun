import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProviderLimits, UsageRecord } from "@w-code/contracts";
import type { ThreadMethods } from "@w-code/contracts/threadCommands";
import type { AccessAction, AccessReply } from "./types";

/** What runs the host: the desktop app, `w-code serve`, or the background service. */
export type HostKind = "app" | "serve" | "service";
/** What the `w-code` command may ask a running host. */
export type ControlMethods = {
  /** What the accounts have left. No model is called. */
  usageLimits: () => ProviderLimits[];
  usage: () => UsageRecord[];
  /** `running` counts the turns agents work on. */
  status: () => AccessReply & { pid: number; running: number; kind: HostKind };
  access: (action: AccessAction) => AccessReply;
  /** Brings the window of the app to the front, also from the tray. False when there is none. */
  show: () => boolean;
  /** The private address of the host's workbench. */
  window: () => { url: string; kind: HostKind };
  /** Adds a folder to the project list. */
  project: (folder: string) => { name: string; root: string };
  /** The loopback port of the gateway, for a machine that came in over SSH or WSL. */
  gateway: (port?: number) => { port: number; id: string; label: string };
  stop: () => boolean;
} & ThreadMethods;
type Commands = {
  [M in keyof ControlMethods]: (
    ...args: Parameters<ControlMethods[M]>
  ) => ReturnType<ControlMethods[M]> | Promise<ReturnType<ControlMethods[M]>>;
};
type HostFile = { pid: number; port: number; token: string };
const fileOf = (profile: string) => join(profile, "host.json");

/** Tells the command where this host is, in a file only the user can read, and answers it. */
export function announceHost(profile: string, port: number, commands: Commands) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  const file = fileOf(profile);
  rmSync(file, { force: true });
  writeFileSync(file, JSON.stringify({ pid: process.pid, port, token } satisfies HostFile), {
    mode: 0o600,
    flag: "wx",
  });
  return {
    async answer(request: Request, method: string) {
      // A web page always sends an origin or fetch metadata, so none gets here.
      if (
        request.method !== "POST" ||
        request.headers.get("authorization") !== "Bearer " + token ||
        request.headers.has("origin") ||
        request.headers.has("sec-fetch-site") ||
        !Object.hasOwn(commands, method)
      )
        return new Response(null, { status: 403 });
      try {
        const args = await request.json();
        return Response.json(await Reflect.apply(commands[method as keyof Commands], commands, args));
      } catch (error) {
        return new Response(error instanceof Error ? error.message : "Bad request", { status: 400 });
      }
    },
    remove() {
      try {
        if ((JSON.parse(readFileSync(file, "utf8")) as HostFile).token === token) rmSync(file);
      } catch {
        // Another host took over, or the profile is gone.
      }
    },
  };
}

export class NoHost extends Error {
  constructor() {
    super("W Code is not running with this profile. Start it with: w-code start");
  }
}
/** Calls the host that runs on this profile. */
export async function control<M extends keyof ControlMethods>(
  profile: string,
  method: M,
  ...args: Parameters<ControlMethods[M]>
): Promise<ReturnType<ControlMethods[M]>> {
  let response: Response;
  try {
    const host = JSON.parse(readFileSync(fileOf(profile), "utf8")) as HostFile;
    response = await fetch(`http://127.0.0.1:${host.port}/control/${method}`, {
      method: "POST",
      headers: { authorization: "Bearer " + host.token },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError")
      throw Error("W Code did not answer in time.");
    throw new NoHost();
  }
  // A host that crashed leaves its file, and another program can have its port by now.
  if (response.status === 403 || response.status === 404) throw new NoHost();
  if (!response.ok) throw Error(await response.text());
  return response.json();
}
