import { Context, Data, Effect, Layer } from "effect";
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

export class NoHost extends Data.TaggedError("NoHost") {
  override get message() {
    return "W Code is not running with this profile. Start it with: w-code start";
  }
}
export class ControlError extends Data.TaggedError("ControlError")<{ message: string }> {}

type HostRequest = (url: string, init: RequestInit) => Promise<Response>;

function forProfile(profile: string, request: HostRequest = fetch) {
  return function call<M extends keyof ControlMethods>(
    method: M,
    ...args: Parameters<ControlMethods[M]>
  ): Effect.Effect<ReturnType<ControlMethods[M]>, NoHost | ControlError> {
    return Effect.gen(function* () {
      const host = yield* Effect.try({
        try: () => JSON.parse(readFileSync(fileOf(profile), "utf8")) as HostFile,
        catch: () => new NoHost(),
      });
      // Fetch resolves at headers. Keep cancellation attached until the body is read.
      const signal = yield* Effect.abortSignal;
      const response = yield* Effect.tryPromise({
        try: () =>
          request(`http://127.0.0.1:${host.port}/control/${method}`, {
            method: "POST",
            headers: { authorization: "Bearer " + host.token },
            body: JSON.stringify(args),
            signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
          }),
        catch: (cause) =>
          cause instanceof DOMException && cause.name === "TimeoutError"
            ? new ControlError({ message: "W Code did not answer in time." })
            : new NoHost(),
      });
      // A stale host file may point at a port since taken by another program.
      if (response.status === 403 || response.status === 404) return yield* Effect.fail(new NoHost());
      const readError = () => new ControlError({ message: "Could not read the host's reply." });
      if (!response.ok) {
        const message = yield* Effect.tryPromise({ try: () => response.text(), catch: readError });
        return yield* Effect.fail(new ControlError({ message }));
      }
      return yield* Effect.tryPromise({
        try: () => response.json() as Promise<ReturnType<ControlMethods[M]>>,
        catch: readError,
      });
    }).pipe(Effect.scoped);
  };
}

export class HostControl extends Context.Service<HostControl, ReturnType<typeof forProfile>>()(
  "@w-code/remote/HostControl",
) {
  static layer(profile: string, request?: HostRequest) {
    return Layer.succeed(HostControl, forProfile(profile, request));
  }
}

/** Calls the host that runs on this profile. */
export function control<M extends keyof ControlMethods>(
  profile: string,
  method: M,
  ...args: Parameters<ControlMethods[M]>
) {
  return Effect.runPromise(forProfile(profile)(method, ...args));
}
