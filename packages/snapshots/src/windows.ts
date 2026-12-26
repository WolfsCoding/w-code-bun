import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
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
    if (!open) return;
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      return lost();
    }
    receive(message);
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

export type SnapShotOptions = {
  folder: string;
  shortcuts: GlobalShortcuts;
  /** The handle of the window that gets the SnapShot, to bring it to the front. */
  window: () => number | undefined;
  start?: typeof startHelper;
};

export class SnapShotError extends Data.TaggedError("SnapShotError")<{
  cause: unknown;
  message: string;
}> {}

const native = <A>(run: () => A) =>
  Effect.try({
    try: run,
    catch: (cause) =>
      new SnapShotError({ cause, message: cause instanceof Error ? cause.message : String(cause) }),
  });

/** A helper survives shortcut edits. Each set of registered keys has a shorter lifetime. */
export const makeWindowsSnapShots = Effect.fn("snapshots.open")(function* (options: SnapShotOptions) {
  const { shortcuts, start = startHelper } = options;
  const owner = yield* Effect.scope;
  let active: { helper: ReturnType<typeof startHelper>; scope: Scope.Closeable } | undefined;
  let bindings: Scope.Closeable | undefined;
  let current: SnapShotPreferences | undefined;
  let paused = false;
  let taken: SnapShot[] = [];
  let problem = "";
  let version = 1;
  let wake = Deferred.makeUnsafe<void>();
  let closed = false;
  function changed() {
    version++;
    Deferred.doneUnsafe(wake, Effect.void);
    wake = Deferred.makeUnsafe();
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
    if (window) active?.helper.send({ action: "activate", window });
  }

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true;
      active = current = bindings = undefined;
      if (problem) report("");
      Deferred.doneUnsafe(wake, Effect.void);
    }),
  );

  const stop = Effect.gen(function* () {
    const session = active;
    active = bindings = undefined;
    if (session) yield* Scope.close(session.scope, Exit.void);
  });
  const open = Effect.gen(function* () {
    const scope = yield* Scope.fork(owner);
    const helper = yield* native(() =>
      start(
        options.folder,
        (message) => {
          if (active?.scope === scope) receive(message);
        },
        () => {
          if (active?.scope !== scope) return;
          Effect.runSync(stop);
          report("SnapShots stopped working. Turn them off and on again.");
        },
      ),
    ).pipe(Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))));
    yield* Scope.addFinalizer(scope, Effect.sync(helper.stop));
    return (active = { helper, scope });
  });

  const apply = Effect.gen(function* () {
    if (bindings) yield* Scope.close(bindings, Exit.void);
    bindings = undefined;
    if (!current?.snapShots) {
      yield* stop;
      if (problem) report("");
      return;
    }
    const { helper, scope } = active ?? (yield* open);
    const preferences = current;
    const keys = paused ? [] : [preferences.snapShotKey, preferences.snapShotRegionKey];
    yield* native(() =>
      helper.send({
        action: "configure",
        pair: (!paused && keyPairs[preferences.snapShotKey]?.code) || 0,
        text: preferences.snapShotText,
        flash: preferences.snapShotFlash,
        sound: preferences.snapShotSound,
      }),
    );
    const keysScope = yield* Scope.fork(scope);
    bindings = keysScope;
    const refused: string[] = [];
    for (const [index, key] of keys.entries()) {
      const chord = accelerator(key);
      if (!chord) continue;
      const ok = yield* native(() =>
        shortcuts.register(chord, () => {
          if (bindings === keysScope) helper.send({ action: index ? "region" : "window" });
        }),
      );
      if (ok)
        yield* Scope.addFinalizer(
          keysScope,
          Effect.sync(() => shortcuts.unregister(chord)),
        );
      else refused.push(key);
    }
    const next = refused.length
      ? refused.join(" and ") + " cannot be used. Another app has it, or Windows does not allow it."
      : "";
    if (next !== problem) report(next);
  }).pipe(
    Effect.onError(() =>
      Effect.andThen(
        stop,
        Effect.sync(() => {
          current = undefined;
        }),
      ),
    ),
  );

  const configure = Effect.fn("snapshots.configure")(function* (preferences: SnapShotPreferences) {
    if (closed) return;
    const next = Object.fromEntries(
      snapShotKeys.map((key) => [key, preferences[key]]),
    ) as SnapShotPreferences;
    if (Bun.deepEquals(next, current)) return;
    const sound = current?.snapShots && next.snapShotSound !== current.snapShotSound;
    current = next;
    yield* apply;
    if (sound) yield* native(() => active?.helper.send({ action: "play", sound: next.snapShotSound }));
  });
  const pause = Effect.fn("snapshots.pause")(function* (on: boolean) {
    if (closed || paused === on) return;
    paused = on;
    yield* apply;
  });
  const next = Effect.fn("snapshots.next")(function* (seen: number) {
    // A freshly loaded page cannot still be recording a shortcut.
    if (!seen) yield* pause(false);
    while (!closed && seen >= version) yield* Deferred.await(wake);
    taken = taken.filter((shot) => shot.id > seen);
    return { version, taken, problem };
  });
  return { configure, pause, next };
});

export class WindowsSnapShots extends Context.Service<
  WindowsSnapShots,
  Effect.Success<ReturnType<typeof makeWindowsSnapShots>>
>()("@w-code/snapshots/WindowsSnapShots") {
  static layer = (options: SnapShotOptions) =>
    Layer.effect(WindowsSnapShots, makeWindowsSnapShots(options));
}

/** The host owns the lifetime of this adapter and closes it synchronously. */
export function windowsSnapShots(options: SnapShotOptions): SnapShotHost {
  const scope = Scope.makeUnsafe();
  const service = Effect.runSync(Scope.provide(makeWindowsSnapShots(options), scope));
  return {
    configure: (preferences) => Effect.runSync(service.configure(preferences)),
    pause: (on) => Effect.runSync(service.pause(on)),
    next: (seen) => Effect.runPromise(service.next(seen)),
    close: () => Effect.runSync(Scope.close(scope, Exit.void)),
  };
}
