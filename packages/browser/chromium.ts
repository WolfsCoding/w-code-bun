import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

export type Params = Record<string, unknown>;
export type CdpEvent = { method: string; params: any; sessionId?: string };
export type Chromium = {
  send: (method: string, params?: Params, session?: string) => Promise<any>;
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
  function send(method: string, params: Params = {}, sessionId?: string) {
    if (gone) return Promise.reject(Error("The browser closed"));
    const id = ++last;
    const call = Promise.withResolvers<any>();
    waiting.set(id, call);
    input.write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    return call.promise;
  }
  return {
    send,
    pid: child.pid,
    scale,
    exited,
    async close() {
      if (gone) return;
      send("Browser.close").catch(() => {});
      const timer = setTimeout(() => child.kill(), 3000);
      await exited;
      clearTimeout(timer);
    },
  };
}
