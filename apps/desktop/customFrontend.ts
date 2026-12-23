import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { assetPath, type CustomFrontend } from "../../packages/host";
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
export function customFrontend(profile: string, reload: () => void) {
  const file = join(profile, "custom-frontend.json");
  let saved = savedSelection(file);
  let current: CustomFrontend | undefined;
  let stop = () => {};

  function show(directory: string) {
    stop();
    current = { directory };
    stop = watchFrontend(directory, reload);
  }
  /** Shows the server, and shows it again each time the same checkout's server comes back. */
  function follow(opened: DevServer) {
    stop();
    const { server, publicKey } = opened;
    const source = { server, connected: true };
    let connection: DevServer | undefined = opened;
    let stopped = false;
    current = source;
    stop = () => {
      stopped = true;
      connection?.close();
    };
    void (async () => {
      while (!stopped) {
        await connection?.closed;
        source.connected = false;
        while (!stopped && !(connection = await openDevServer(server, publicKey))) await Bun.sleep(1000);
        if (stopped) break;
        source.connected = true;
        reload();
      }
      connection?.close();
    })();
  }
  function save(selection: Selection) {
    writeFileSync(file, JSON.stringify(selection));
    saved = selection;
  }

  return {
    /** The remembered address or folder. The bundled workbench stands in while it is unavailable. */
    get saved() {
      return saved && label(saved);
    },
    /** What the main window shows, if not the bundled workbench. */
    get current() {
      return current;
    },
    /** Shows the saved choice if it is still what the user trusted. */
    async start() {
      const wanted = saved;
      if (!wanted) return;
      if ("directory" in wanted) {
        try {
          if (buildFolder(wanted.directory) === wanted.directory) show(wanted.directory);
        } catch {}
        return;
      }
      const opened = await openDevServer(wanted.server, wanted.publicKey);
      // The user can have chosen something else meanwhile.
      if (opened && saved === wanted) follow(opened);
      else opened?.close();
    },
    /**
     * Shows and remembers a dev server's address or a build folder. False when the user does not
     * accept that another checkout now runs at the remembered address.
     */
    async use(source: string, acceptChange: (server: string) => Promise<boolean>) {
      if (!/^https?:/i.test(source)) {
        const path = source.replace(/^~(?=[\\/])/, () => homedir());
        if (!isAbsolute(path))
          throw Error("Enter the full path to a build folder containing index.html.");
        const directory = buildFolder(path);
        save({ directory });
        show(directory);
        return true;
      }
      const opened = await openDevServer(source);
      if (!opened)
        throw Error(
          "No W Code Bun dev server answers there. Start one with “bun run dev:web” and enter the address it prints.",
        );
      const { server, publicKey } = opened;
      const changed =
        saved && "server" in saved && saved.server === server && saved.publicKey !== publicKey;
      try {
        if (changed && !(await acceptChange(server))) {
          opened.close();
          return false;
        }
        save({ server, publicKey });
      } catch (error) {
        opened.close();
        throw error;
      }
      follow(opened);
      return true;
    },
    /** Lets go of the folder or server. */
    stop: () => stop(),
    restore() {
      stop();
      stop = () => {};
      saved = current = undefined;
      rmSync(file, { force: true });
    },
  };
}
