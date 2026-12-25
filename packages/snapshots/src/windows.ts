import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  accelerator,
  keyPairs,
  snapShotKeys,
  type SnapShot,
  type SnapShotHost,
  type SnapShotNode,
  type SnapShotPreferences,
} from ".";

const bootstrap = `
$ErrorActionPreference = 'Stop'
$wpf = [System.Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory() + 'WPF\\'
Add-Type -Path .\\snapShot.cs -ReferencedAssemblies System.Core,System.Drawing,System.Windows.Forms,System.Web.Extensions,($wpf+'UIAutomationClient.dll'),($wpf+'UIAutomationTypes.dll'),($wpf+'WindowsBase.dll')
[SnapShot]::Run($PWD.Path)`;

type Captured = {
  type: "captured";
  kind: "png" | "jpeg";
  image: string;
  width: number;
  height: number;
  app: string;
  title: string;
  icon: string | null;
  root: SnapShotNode | null;
  truncated: boolean;
};
type Message = Captured | { type: "ready" } | { type: "failed"; message: string };
type Request =
  | { action: "configure"; pair: number; text: boolean; flash: boolean; sound: string }
  | { action: "window" | "region" }
  | { action: "window" | "activate"; window: number }
  | { action: "play"; sound: string };

/**
 * Starts the program in snapShot.cs, which Windows compiles in memory. `folder` holds it and its
 * sounds. It stays running, as a start takes about a second.
 */
export function startHelper(folder: string, receive: (message: Message) => void, ended: () => void) {
  const shell = join(
    process.env.SystemRoot || "C:\\Windows",
    "System32/WindowsPowerShell/v1.0/powershell.exe",
  );
  const child: ChildProcess = spawn(
    shell,
    ["-NoProfile", "-NonInteractive", "-STA", "-Command", bootstrap],
    { cwd: folder, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
  );
  let open = true;
  const stop = () => {
    if (!open) return;
    open = false;
    child.stdin!.end();
    child.kill();
  };
  const lost = () => {
    if (!open) return;
    stop();
    ended();
  };
  child.once("error", lost);
  child.once("exit", lost);
  child.stdin!.on("error", lost);
  createInterface({ input: child.stdout! }).on("line", (line) => {
    if (open) receive(JSON.parse(line) as Message);
  });
  return {
    pid: child.pid,
    stop,
    send: (request: Request) => void (open && child.stdin!.write(JSON.stringify(request) + "\n")),
  };
}

export type GlobalShortcuts = {
  register: (accelerator: string, run: () => void) => boolean;
  unregister: (accelerator: string) => unknown;
};

/** SnapShots on Windows. Pictures stay in memory until the page takes them. */
export function windowsSnapShots(options: {
  folder: string;
  shortcuts: GlobalShortcuts;
  /** The handle of the window that gets the SnapShot, to bring it to the front. */
  window: () => number | undefined;
}): SnapShotHost {
  const { shortcuts } = options;
  let helper: ReturnType<typeof startHelper> | undefined;
  let current: SnapShotPreferences | undefined;
  let paused = false;
  let registered: string[] = [];
  let taken: SnapShot[] = [];
  let problem = "";
  let version = 1;
  let wake = Promise.withResolvers<void>();
  let closed = false;
  function changed() {
    version++;
    wake.resolve();
    wake = Promise.withResolvers();
  }
  function report(next: string) {
    problem = next;
    changed();
  }
  function receive(message: Message) {
    if (message.type === "failed") return report(message.message);
    if (message.type !== "captured") return;
    const { kind, image, width, height, app, title, icon, root, truncated } = message;
    const shot: SnapShot = {
      id: version + 1,
      image: `data:image/${kind};base64,${image}`,
      source: {
        capturedAt: Date.now(),
        app: app.slice(0, 255),
        title: title.slice(0, 1000),
        size: { width, height },
        ...(icon && { icon: "data:image/png;base64," + icon }),
        ...(root && { text: { root, truncated } }),
      },
    };
    // A page that does not take them must not fill the memory.
    taken = [...taken, shot].slice(-4);
    problem = "";
    changed();
    const window = options.window();
    if (window) helper?.send({ action: "activate", window });
  }
  function apply() {
    for (const key of registered) shortcuts.unregister(key);
    registered = [];
    if (!current?.snapShots) {
      helper?.stop();
      helper = undefined;
      return problem && report("");
    }
    helper ??= startHelper(options.folder, receive, () => {
      helper = undefined;
      for (const key of registered.splice(0)) shortcuts.unregister(key);
      report("SnapShots stopped working. Turn them off and on again.");
    });
    const keys = paused ? [] : [current.snapShotKey, current.snapShotRegionKey];
    helper.send({
      action: "configure",
      pair: (!paused && keyPairs[current.snapShotKey]?.code) || 0,
      text: current.snapShotText,
      flash: current.snapShotFlash,
      sound: current.snapShotSound,
    });
    const refused = keys.filter((key, index) => {
      const chord = accelerator(key);
      if (!chord) return false;
      const ok = shortcuts.register(chord, () => helper?.send({ action: index ? "region" : "window" }));
      if (ok) registered.push(chord);
      return !ok;
    });
    const next = refused.length
      ? refused.join(" and ") + " cannot be used. Another app has it, or Windows does not allow it."
      : "";
    if (next !== problem) report(next);
  }
  return {
    configure(preferences) {
      const next = Object.fromEntries(
        snapShotKeys.map((key) => [key, preferences[key]]),
      ) as SnapShotPreferences;
      if (Bun.deepEquals(next, current)) return;
      const sound = current?.snapShots && next.snapShotSound !== current.snapShotSound;
      current = next;
      apply();
      if (sound) helper?.send({ action: "play", sound: next.snapShotSound });
    },
    pause(on) {
      if (paused === on) return;
      paused = on;
      apply();
    },
    async next(seen) {
      // A page that has seen nothing was just loaded, and so it is not recording a shortcut.
      if (!seen) this.pause(false);
      while (!closed && seen >= version) await wake.promise;
      taken = taken.filter((shot) => shot.id > seen);
      return { version, taken, problem };
    },
    close() {
      closed = true;
      wake.resolve();
      current = undefined;
      apply();
    },
  };
}
