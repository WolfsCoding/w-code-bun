import { Context, Data, Effect, Layer } from "effect";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

export type Params = Record<string, unknown>;
export type CdpEvent = { method: string; params: any; sessionId?: string };
export type Chromium = {
  send: (method: string, params?: Params, session?: string, signal?: AbortSignal) => Promise<any>;
  pid: number | undefined;
  /** Pixels in a frame for one pixel of the page. */
  scale: number;
  exited: Promise<void>;
  close: () => Promise<void>;
};

/** An installed Chromium. Its own profile is never opened, only the program is used. */
export function findChromium() {
  const { env, platform } = process;
  if (env.WCB_BROWSER) return existsSync(env.WCB_BROWSER) ? env.WCB_BROWSER : undefined;
  const paths =
    platform === "win32"
      ? [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA].flatMap((folder) =>
          folder
            ? [
                join(folder, "Microsoft/Edge/Application/msedge.exe"),
                join(folder, "Google/Chrome/Application/chrome.exe"),
                join(folder, "Chromium/Application/chrome.exe"),
              ]
            : [],
        )
      : platform === "darwin"
        ? ["Google Chrome", "Microsoft Edge", "Chromium"].map(
            (name) => `/Applications/${name}.app/Contents/MacOS/${name}`,
          )
        : ["google-chrome", "microsoft-edge", "chromium", "chromium-browser"].map(
            (name) => "/usr/bin/" + name,
          );
  return paths.find((path) => existsSync(path));
}

/**
 * Starts a Chromium of our own without a window. It is driven through two inherited pipes, so no
 * debugging port is open for a page or another program to find, and it ends when they close.
 */
export function launchChromium(
  program: string,
  folder: string,
  scale: number,
  onEvent: (event: CdpEvent) => void,
): Chromium {
  const child = spawn(
    program,
    [
      "--headless=new",
      "--force-device-scale-factor=" + scale,
      "--remote-debugging-pipe",
      "--user-data-dir=" + folder,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disable-sync",
      "--disable-background-networking",
      "--deny-permission-prompts",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: true },
  );
  const input = child.stdio[3] as Writable;
  const output = child.stdio[4] as Readable;
  const waiting = new Map<number, PromiseWithResolvers<any>>();
  let last = 0;
  let gone = false;
  const { promise: exited, resolve: end } = Promise.withResolvers<void>();
  function stop() {
    if (gone) return;
    gone = true;
    for (const { reject } of waiting.values()) reject(Error("The browser closed"));
    waiting.clear();
    end();
  }
  child.once("exit", stop);
  child.once("error", stop);
  input.on("error", stop);
  output.on("error", stop);
  let parts: Buffer[] = [];
  output.on("data", (chunk: Buffer) => {
    for (let at; (at = chunk.indexOf(0)) >= 0; chunk = chunk.subarray(at + 1)) {
      const message = JSON.parse(Buffer.concat([...parts, chunk.subarray(0, at)]).toString());
      parts = [];
      if (message.id === undefined) {
        onEvent(message);
        continue;
      }
      const call = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) call?.reject(Error(message.error.message));
      else call?.resolve(message.result);
    }
    if (chunk.length) parts.push(chunk);
  });
  function send(method: string, params: Params = {}, sessionId?: string, signal?: AbortSignal) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (gone) return Promise.reject(Error("The browser closed"));
    const id = ++last;
    const call = Promise.withResolvers<any>();
    waiting.set(id, call);
    try {
      input.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    } catch (error) {
      waiting.delete(id);
      return Promise.reject(error);
    }
    if (!signal) return call.promise;
    // The pipe cannot retract bytes already written. Discard a late reply and stop
    // the caller before it can dispatch another command for this action.
    const abort = () => {
      if (waiting.delete(id)) call.reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    return call.promise.finally(() => signal.removeEventListener("abort", abort));
  }
  return {
    send,
    pid: child.pid,
    scale,
    exited,
    async close() {
      if (gone) return;
      send("Browser.close").catch(() => {});
      await Effect.runPromise(
        Effect.promise(() => exited).pipe(
          Effect.timeoutOrElse({
            duration: 3000,
            orElse: () =>
              Effect.sync(() => child.kill()).pipe(Effect.andThen(Effect.promise(() => exited))),
          }),
        ),
      );
    },
  };
}

export class BrowserError extends Data.TaggedError("BrowserError")<{
  message: string;
  cause?: unknown;
}> {}

export const browserError = (cause: unknown) =>
  cause instanceof BrowserError
    ? cause
    : new BrowserError({ message: cause instanceof Error ? cause.message : String(cause), cause });
export const browserIO = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: browserError });

export class ChromiumLauncher extends Context.Service<
  ChromiumLauncher,
  {
    available: boolean;
    /** Maximum time for the version query and initial CDP configuration together. */
    handshakeTimeoutMs?: number;
    launch: (
      folder: string,
      scale: number,
      onEvent: (event: CdpEvent) => void,
    ) => Effect.Effect<Chromium, BrowserError>;
  }
>()("w-code/ChromiumLauncher") {}

export function nativeLauncher() {
  const program = findChromium();
  return ChromiumLauncher.of({
    available: !!program,
    launch: (folder, scale, onEvent) =>
      Effect.try({
        try: () => {
          if (!program)
            throw Error(
              "The built-in browser needs Microsoft Edge, Google Chrome or Chromium. Install one of them.",
            );
          mkdirSync(folder, { recursive: true, mode: 0o700 });
          return launchChromium(program, folder, scale, onEvent);
        },
        catch: browserError,
      }),
  });
}
export const ChromiumLauncherLive = Layer.effect(ChromiumLauncher, Effect.sync(nativeLauncher));

/** The process belongs to its profile, including the time before CDP is ready. */
export const startChromium = Effect.fn("ChromiumLauncher.start")(function* (
  folder: string,
  scale: number,
  onEvent: (event: CdpEvent) => void,
  onExit: () => void,
  downloads: string,
) {
  const launcher = yield* ChromiumLauncher;
  const chromium = yield* Effect.acquireRelease(launcher.launch(folder, scale, onEvent), (chromium) =>
    browserIO(() => chromium.close()).pipe(Effect.orDie),
  );
  yield* Effect.forkScoped(
    Effect.promise(() => chromium.exited).pipe(Effect.andThen(Effect.sync(onExit))),
  );
  const handshake = Effect.gen(function* () {
    const { userAgent } = yield* browserIO(() => chromium.send("Browser.getVersion"));
    yield* Effect.all(
      [
        browserIO(() =>
          chromium.send("Target.setDiscoverTargets", { discover: true, filter: [{ type: "page" }] }),
        ),
        // A new page waits until configured, so its first request uses all of the tab's settings.
        browserIO(() =>
          chromium.send("Target.setAutoAttach", {
            autoAttach: true,
            waitForDebuggerOnStart: true,
            flatten: true,
            filter: [{ type: "page" }],
          }),
        ),
        browserIO(() =>
          chromium.send("Browser.setDownloadBehavior", {
            behavior: "allowAndName",
            downloadPath: downloads,
            eventsEnabled: true,
          }),
        ),
      ],
      { concurrency: "unbounded", discard: true },
    );
    return { chromium, userAgent: (userAgent as string).replaceAll("Headless", "") };
  });
  return yield* handshake.pipe(
    Effect.timeoutOrElse({
      duration: launcher.handshakeTimeoutMs ?? 15_000,
      orElse: () =>
        Effect.fail(
          new BrowserError({ message: "The browser did not answer during startup. Try again." }),
        ),
    }),
  );
});
