import * as Effect from "effect/Effect";
import { DesktopError, native } from "./nativeEffect";
import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { assetPath, type CustomFrontend } from "@w-code/server";
import { openDevServer, type DevServer } from "./devServer";
import { watchFrontend } from "./frontendReload";

/** The real path of a build folder. Throws when it holds no index.html. */
export function buildFolder(path: string) {
  try {
    const directory = realpathSync(path);
    assetPath(directory, "index.html");
    return directory;
  } catch {
    throw Error("Choose a build folder that contains index.html.");
  }
}

/** What the user trusted, as it is saved. */
type Selection = { directory: string } | { server: string; publicKey: string };
const label = (selection: Selection) => ("server" in selection ? selection.server : selection.directory);

function savedSelection(file: string): Selection | undefined {
  try {
    const { directory, server, publicKey } = JSON.parse(readFileSync(file, "utf8"));
    if (typeof server === "string" && typeof publicKey === "string") return { server, publicKey };
    if (typeof directory === "string") return { directory };
  } catch {}
}

// Adapted from DesktopCustomFrontend in T3 Code. The choice is kept outside the database, so
// deleting one file brings the bundled workbench back.
export function customFrontend(profile: string, reload: () => void, connect = openDevServer) {
  const file = join(profile, "custom-frontend.json");
  let saved = savedSelection(file);
  let current: CustomFrontend | undefined;
  let generation = 0;
  let release = () => {};
  function stop() {
    generation++;
    const close = release;
    release = () => {};
    close();
  }
  function show(directory: string) {
    stop();
    current = { directory };
    release = watchFrontend(directory, reload);
  }
  const open = (server: string, key?: string) =>
    Effect.tryPromise({ try: (signal) => connect(server, key, signal), catch: DesktopError.from });

  /** Keep reconnecting to the same trusted checkout until the selection changes. */
  function follow(opened: DevServer) {
    stop();
    const { server, publicKey } = opened;
    const source = { server, connected: true };
    current = source;
    let connection: DevServer | undefined = opened;
    const watch = Effect.gen(function* () {
      while (true) {
        const previous = connection!;
        yield* Effect.promise(() => previous.closed);
        source.connected = false;
        while (!(connection = yield* open(server, publicKey))) yield* Effect.sleep(1000);
        source.connected = true;
        yield* native(reload);
      }
    });
    release = Effect.runCallback(
      watch.pipe(
        Effect.ensuring(Effect.sync(() => connection?.close())),
        Effect.catch((error) => Effect.sync(() => console.error(error))),
      ),
    );
  }
  function save(selection: Selection) {
    writeFileSync(file, JSON.stringify(selection));
    saved = selection;
  }

  /** Closing the workbench during discovery also invalidates a late connection. */
  const startEffect = Effect.gen(function* () {
    const wanted = saved;
    if (!wanted) return;
    if ("directory" in wanted) {
      yield* native(() => {
        if (buildFolder(wanted.directory) === wanted.directory) show(wanted.directory);
      }).pipe(Effect.ignore);
      return;
    }
    const before = generation;
    const opened = yield* open(wanted.server, wanted.publicKey);
    if (opened && saved === wanted && generation === before) follow(opened);
    else opened?.close();
  });

  const use = Effect.fn("desktop.frontend.use")(function* (
    source: string,
    acceptChange: (server: string) => Promise<boolean>,
  ) {
    if (!/^https?:/i.test(source)) {
      return yield* native(() => {
        const path = source.replace(/^~(?=[\\/])/, () => homedir());
        if (!isAbsolute(path))
          throw Error("Enter the full path to a build folder containing index.html.");
        const directory = buildFolder(path);
        save({ directory });
        show(directory);
        return true;
      });
    }
    const before = generation;
    const opened = yield* open(source);
    if (!opened)
      return yield* DesktopError.from(
        Error(
          "No W Code Bun dev server answers there. Start one with “bun run dev:web” and enter the address it prints.",
        ),
      );
    let accepted = false;
    return yield* Effect.gen(function* () {
      const { server, publicKey } = opened;
      const changed =
        saved && "server" in saved && saved.server === server && saved.publicKey !== publicKey;
      if (before !== generation) return false;
      if (
        changed &&
        !(yield* Effect.tryPromise({ try: () => acceptChange(server), catch: DesktopError.from }))
      )
        return false;
      if (before !== generation) return false;
      yield* native(() => save({ server, publicKey }));
      follow(opened);
      return (accepted = true);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (!accepted) opened.close();
        }),
      ),
    );
  });

  return {
    get saved() {
      return saved && label(saved);
    },
    get current() {
      return current;
    },
    startEffect,
    start: () => Effect.runPromise(startEffect),
    use: (...args: Parameters<typeof use>) => Effect.runPromise(use(...args)),
    stop,
    restore() {
      stop();
      saved = current = undefined;
      rmSync(file, { force: true });
    },
  };
}
