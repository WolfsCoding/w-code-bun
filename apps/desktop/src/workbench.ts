import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import electrobun from "electrobun/main/events";
import { DesktopHosts } from "./lifecycle";
import { DesktopError, native } from "./nativeEffect";
import { MachinePolicy } from "@w-code/policy/read";
import type { Updater } from "@w-code/update";
import { on as onMenu, setApplicationMenu } from "electrobun/main/app-menu";
import { BrowserWindow } from "electrobun/main/browser-window";
import { openExternal, showItemInFolder } from "electrobun/main/utils";
import { GlobalShortcut } from "electrobun/main/native";
import { join } from "node:path";
import { homedir } from "node:os";
import { remoteOnly } from "./remoteOnly";
import type { RemoteOptions } from "@w-code/remote";
import { existsSync, readFileSync, realpathSync, writeFileSync, rmSync } from "node:fs";
import { startHost } from "@w-code/server";
import { agentConfigs } from "@w-code/server/agents/agentConfigs";
import type { desktopAccount } from "@w-code/server/system/desktopAccount";
import { buildFolder, customFrontend } from "./customFrontend";
import { runningDevServers } from "./devServer";
import { servePicker } from "./frontendPicker";
import { watchFrontend } from "./frontendReload";
import { WindowDirectory } from "@w-code/connect";
import { memorySecrets, osSecrets, type SecretStore } from "@w-code/connect/secrets";
import { promptLinks } from "@w-code/connect/promptLinks";
import { windowsSnapShots } from "@w-code/snapshots/windows";
import { EditorLauncher, launcherAdapter } from "@w-code/launch";
import { desktopCommand } from "./desktopCommand";
import { closeQuestion } from "./closeQuestion";
import { copyFile } from "./copyFile";
import { openFolderDialog, showMessageBox } from "./dialogs";
import { defaultSize, windowPlacement } from "./placement";
import { bridgePreload, openRemoteWindow } from "./remoteWindow";
import { trayIcon } from "./tray";

type WorkbenchOptions = {
  profile: string;
  bundled: string;
  database: string;
  folder?: string;
  placement: ReturnType<typeof windowPlacement>;
  windows: typeof import("./windows") | null;
  account: ReturnType<typeof desktopAccount>;
  updates?: Updater;
  shutdown: () => void;
};

export const openWorkbench = Effect.fn("desktop.openWorkbench")(function* ({
  profile,
  bundled,
  database,
  folder,
  placement,
  windows,
  account,
  updates,
  shutdown,
}: WorkbenchOptions) {
  const { policy } = yield* MachinePolicy;
  const hosts = yield* DesktopHosts;
  const apps = launcherAdapter(yield* EditorLauncher);
  const views = new Map<string, BrowserWindow>();
  const verifySecrets = new Map<string, SecretStore>();
  /** Windows on other machines. */
  const machines = new Set<BrowserWindow>();
  const directory = new WindowDirectory();
  const chooseFolder = (startingFolder = homedir()) => openFolderDialog(startingFolder);

  /** Asks for a build folder to open on a project, and then for trust in it. */
  async function chooseBuild(project: string) {
    const path = await chooseFolder(existsSync(project) ? project : undefined);
    if (!path) return;
    const directory = buildFolder(path);
    const { response } = await showMessageBox({
      type: "warning",
      title: "Custom frontend",
      message: "Trust this frontend with your project?",
      detail:
        directory +
        "\nThis build and future rebuilds can read and write files and run local coding agents. The window reloads when index.html changes. Only open a build you trust.",
      buttons: ["Cancel", "Trust and open"],
      defaultId: 0,
      cancelId: 0,
    });
    return response === 1 ? directory : undefined;
  }

  let reloadMain = () => {};
  const frontend = yield* Effect.acquireRelease(
    native(() => customFrontend(profile, () => reloadMain())),
    (frontend) => Effect.sync(frontend.stop),
  );
  /** Opens the main window again on the same host. Agents and terminals keep running. */
  let reopenMain = () => {};
  /** Brings the main window to the front, also when it was closed to the tray. */
  let showMain = () => {};
  async function acceptChange(server: string) {
    const { response } = await showMessageBox({
      type: "warning",
      title: "Custom frontend",
      message: "Another checkout now runs at this address",
      detail:
        server +
        "\nIt is not the one you trusted before. Only continue if you started it and trust its code.",
      buttons: ["Cancel", "Trust and Use"],
      defaultId: 0,
      cancelId: 0,
    });
    return response === 1;
  }
  let picker: BrowserWindow | undefined;
  /** Opens the picker in a window of its own, so a blank or broken frontend cannot hide it. */
  const choose = Effect.scoped(
    Effect.gen(function* () {
      if (picker) {
        const existing = picker;
        yield* native(() => existing.activate());
        return false;
      }
      const closed = yield* Deferred.make<void>();
      let chosen = false;
      const page = yield* Effect.acquireRelease(
        native(() =>
          servePicker({
            saved: frontend.saved,
            servers: () => runningDevServers(profile),
            browse: () => chooseFolder(),
            use: async (source) => (chosen = await frontend.use(source, acceptChange)),
            grow(by) {
              const { width, height } = win.getSize();
              win.setSize(width, height + by);
            },
            close: () => win.close(),
          }),
        ),
        (page) => Effect.sync(page.stop),
      );
      const size = { width: 520, height: 350 };
      const owner = views.get("")?.getFrame();
      const win: BrowserWindow = yield* native(
        () =>
          new BrowserWindow({
            title: "Custom frontend",
            hidden: process.env.WCB_VERIFY === "1",
            renderer: "native",
            frame: owner
              ? {
                  ...size,
                  x: Math.round(owner.x + (owner.width - size.width) / 2),
                  y: Math.round(owner.y + (owner.height - size.height) / 2),
                }
              : size,
            styleMask: { Resizable: false },
            sandbox: true,
            preload: bridgePreload,
            navigationRules: JSON.stringify(["^*", page.url + "*"]),
            url: page.url,
          }),
      );
      picker = win;
      win.on("close", () => {
        picker = undefined;
        Deferred.doneUnsafe(closed, Effect.void);
      });
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          if (picker === win) {
            picker = undefined;
            win.close();
          }
        }),
      );
      yield* native(() => windows?.setWindowIcon(win, join(bundled, "code.ico")));
      yield* Deferred.await(closed);
      if (chosen) yield* native(reopenMain);
      return chosen;
    }),
  );
  const chooseFrontend = () => Effect.runPromise(choose);
  function restoreFrontend() {
    if (!frontend.saved) return;
    try {
      frontend.restore();
    } finally {
      reopenMain();
    }
  }
  const onMenuClick = (event: unknown) => {
    const { action } = (event as { data: { action: string } }).data;
    const task =
      action === "use-frontend"
        ? Effect.asVoid(choose)
        : action === "restore-frontend"
          ? native(restoreFrontend)
          : Effect.void;
    Effect.runCallback(
      task.pipe(
        Effect.catch((error) =>
          Effect.tryPromise({
            try: () =>
              showMessageBox({ type: "error", title: "Custom frontend", message: error.message }),
            catch: DesktopError.from,
          }),
        ),
      ),
    );
  };
  yield* Effect.acquireRelease(
    native(() => onMenu("application-menu-clicked", onMenuClick)),
    () => Effect.sync(() => electrobun.off("application-menu-clicked", onMenuClick)),
  );

  let showPromptLinks = () => {};
  const links = yield* Effect.acquireRelease(
    native(() => promptLinks(profile, () => showPromptLinks())),
    (links) => Effect.sync(links.close),
  );

  // A separate loopback origin and fresh capability for each window. The built-in workbench is
  // one window for every project, and a custom frontend can take its place there. Opened on a
  // project instead, a custom frontend gets a window and a state of its own.
  function openWindow(folder?: string, assets = bundled) {
    const root = folder === undefined ? undefined : realpathSync(folder);
    const builtin = assets === bundled;
    const key = builtin ? "" : JSON.stringify([root, assets]);
    const existing = views.get(key);
    if (existing) {
      if (builtin) showMain();
      else existing.activate();
      return;
    }
    /** Whether the page draws the window controls in place of the system's title bar. */
    let chrome = false;
    let asking = false;
    async function quit() {
      if (asking) return;
      let question: ReturnType<typeof closeQuestion>;
      try {
        question = closeQuestion(host.running, host.busyTerminals);
      } catch (error) {
        // An error in here would keep the window from ever closing.
        console.error(error);
      }
      try {
        asking = true;
        if (!question || (await showMessageBox(question)).response === 1) views.get(key)?.close();
      } finally {
        asking = false;
      }
    }
    function bringBack() {
      const win = views.get(key);
      if (tray.hide() && process.env.WCB_VERIFY !== "1") win?.show();
      if (win?.isMinimized()) win.unminimize();
      win?.activate();
    }
    /** Shown while the main window is hidden behind it. */
    const tray = trayIcon(
      join(bundled, process.platform === "win32" ? "code.ico" : "code.png"),
      bringBack,
    );
    /** The windows of single threads. They show what the page in the main window tells them. */
    const popouts = new Map<string, BrowserWindow>();
    const flag = join(profile, "remote-only");
    const pickerOnly = builtin && existsSync(flag);
    const snapShots =
      windows && builtin && !pickerOnly
        ? windowsSnapShots({
            folder: join(bundled, "../snapshots"),
            shortcuts: GlobalShortcut,
            window: () =>
              process.env.WCB_VERIFY === "1" ? undefined : (views.get(key)?.ptr ?? undefined),
          })
        : undefined;
    const remote: RemoteOptions | undefined = builtin
      ? {
          profile,
          show: bringBack,
          // A verify run leaves nothing in the system's credential store.
          machineSecrets:
            process.env.WCB_VERIFY === "1"
              ? (id) => {
                  const kept = verifySecrets.get(id) ?? memorySecrets();
                  verifySecrets.set(id, kept);
                  return kept;
                }
              : undefined,
          openMachine(url, title) {
            const win = openRemoteWindow(url, title, bundled);
            machines.add(win);
            win.on("close", () => machines.delete(win));
          },
        }
      : undefined;

    let restarting = false;
    function restart(enabled: boolean, wsl?: string) {
      if (restarting || enabled === !pickerOnly) return;
      if (enabled) rmSync(flag, { force: true });
      else writeFileSync(flag, wsl ? "wsl:" + wsl : "1");
      restarting = true;
      // Let the acknowledgement reach the renderer before draining this window's host.
      setTimeout(async () => {
        const old = views.get(key);
        if (!old) return;
        try {
          await Effect.runPromise(session.close);
          views.delete(key);
          if (enabled) await frontend.start();
          openWindow();
          old.close();
        } catch (error) {
          console.error(error);
          await showMessageBox({
            type: "error",
            title: "W Code",
            message: "Restart W Code to finish changing the local environment.",
            buttons: ["OK"],
          });
          shutdown();
        }
      }, 150);
    }
    const session = Effect.runSync(
      hosts
        .open(
          () =>
            pickerOnly && remote
              ? remoteOnly(database, bundled, remote, restart, readFileSync(flag, "utf8"))
              : startHost({
                  connect: builtin
                    ? { directory, ports: process.env.WCB_CONNECT_PORTS, account }
                    : undefined,
                  root,
                  assets,
                  frontend: builtin ? undefined : assets,
                  terminal: builtin,
                  browser: builtin ? join(profile, "browser") : undefined,
                  openExternal,
                  cliCommand: builtin ? desktopCommand(join(bundled, "cli/main.js")) : undefined,
                  updates: builtin ? updates : undefined,
                  policy,
                  remote,
                  localEnvironment: builtin ? restart : undefined,
                  mcpSecrets: (key) => osSecrets(profile, "mcp-" + key),
                  agentConfigs: agentConfigs(),
                  snapShots,
                  forges: { secrets: (key) => osSecrets(profile, "forge-" + key) },
                  get windows() {
                    return chrome;
                  },
                  customFrontend: builtin
                    ? {
                        get saved() {
                          return frontend.saved;
                        },
                        get current() {
                          return frontend.current;
                        },
                        choose: chooseFrontend,
                        restore: restoreFrontend,
                      }
                    : undefined,
                  revealEntry: showItemInFolder,
                  copyFile: windows ? copyFile : undefined,
                  quit: () => void quit(),
                  launcher: apps,
                  database,
                  chooseFolder(startIn) {
                    const folder = startIn.replace(/^~(?=$|[\\/])/, () => homedir());
                    return chooseFolder(folder && existsSync(folder) ? folder : undefined);
                  },
                  setTitle: (title) => views.get(key)?.setTitle(title),
                  setBadge(count, png) {
                    const win = views.get(key);
                    if (win) windows?.setBadge(win, count, png);
                  },
                  popouts: builtin
                    ? {
                        open(thread, path) {
                          const existing = popouts.get(thread);
                          if (existing) return existing.activate();
                          const win = new BrowserWindow({
                            title: "W Code Bun",
                            hidden: process.env.WCB_VERIFY === "1",
                            renderer: "native",
                            frame: { width: 760, height: 900 },
                            sandbox: true,
                            preload: bridgePreload,
                            navigationRules: JSON.stringify(["^*", host.origin + "/*"]),
                            url: host.origin + path,
                          });
                          popouts.set(thread, win);
                          windows?.setWindowIcon(win, join(bundled, "code.ico"));
                          win.on("close", () => popouts.delete(thread));
                        },
                        close: (thread) => popouts.get(thread)?.close(),
                        setTitle: (thread, title) => popouts.get(thread)?.setTitle(title),
                        showMain: bringBack,
                      }
                    : undefined,
                  promptLinks: builtin ? links.take : undefined,
                  openBuiltin() {
                    openWindow();
                    return true;
                  },
                  async openFrontend(project) {
                    const dir = await chooseBuild(project);
                    if (!dir) return false;
                    openWindow(project, dir);
                    return true;
                  },
                }),
          () => {
            tray.remove();
            if (builtin) {
              reopenMain = reloadMain = showMain = showPromptLinks = () => {};
              picker?.close();
              frontend.stop();
            }
            for (const popout of popouts.values()) popout.close();
          },
          () => {
            if (builtin) for (const machine of [...machines]) machine.close();
          },
        )
        .pipe(Effect.onError(() => Effect.sync(() => snapShots?.close()))),
    );
    const { host } = session;
    const closeSession = () => {
      const last = !views.size;
      void Effect.runPromise(last ? session.closeLast : session.close)
        .catch(console.error)
        .finally(() => {
          if (last && !views.size) shutdown();
        });
    };
    function show(framed = false) {
      const custom = !builtin || !!frontend.current;
      chrome = !!windows && builtin && !framed && !pickerOnly;
      if (builtin)
        setApplicationMenu(
          custom && !chrome
            ? [
                {
                  label: "View",
                  submenu: [
                    { label: "Use Custom Frontend…", action: "use-frontend" },
                    { label: "Restore Bundled Frontend", action: "restore-frontend" },
                  ],
                },
              ]
            : [],
        );
      const previous = views.get(key);
      tray.hide();
      // They mirror the page that goes away, and another frontend need not know them.
      for (const popout of popouts.values()) popout.close();
      const create = (frame: typeof defaultSize) =>
        new BrowserWindow({
          title: "W Code Bun",
          titleBarStyle: chrome ? "hiddenInset" : "default",
          hidden: process.env.WCB_VERIFY === "1",
          renderer: "native",
          frame,
          sandbox: true,
          preload: bridgePreload,
          navigationRules: JSON.stringify(["^*", host.origin + "/*"]),
          url: host.url,
        });
      const win = builtin ? placement.open(create) : create(defaultSize);
      views.set(key, win);
      const reload = () => {
        // The new build may draw the controls the last one lacked.
        if (framed) show();
        else win.webview.executeJavascript("location.reload()");
      };
      if (builtin) reloadMain = reload;
      const stopReload = builtin ? undefined : watchFrontend(assets, reload);
      win.on("close", () => {
        stopReload?.();
        // Another window took this one's place on the host.
        if (views.get(key) !== win) return;
        views.delete(key);
        closeSession();
      });
      windows?.setWindowIcon(win, join(bundled, "code.ico"));
      // A custom frontend may draw no window controls or menus, or nothing at all. It then gets
      // the system's title bar and a menu that leads back.
      const lost = (seconds: number) => {
        host.pageLost(seconds);
        show();
      };
      if (chrome)
        windows?.installWindowControls(win, host.origin, lost, custom ? () => show(true) : undefined);
      win.on("will-close", (event) => {
        // A restart or frontend change has already put another window in its place.
        if (views.get(key) !== win) return;
        (event as { response: { allow: boolean } }).response = { allow: false };
        let hidden = false;
        try {
          hidden = !!windows && builtin && host.closesToTray && tray.show();
        } catch (error) {
          console.error(error);
        }
        if (hidden) win.hide();
        else void quit();
      });
      previous?.close();
    }
    try {
      show();
    } catch (error) {
      const failed = views.get(key);
      views.delete(key);
      failed?.close();
      closeSession();
      throw error;
    }
    if (builtin) {
      reopenMain = () => show();
      showMain = bringBack;
      showPromptLinks = () => {
        bringBack();
        views.get(key)?.webview.executeJavascript('dispatchEvent(new Event("prompt-link"))');
      };
    }
  }
  // A slow trusted dev server must not delay the window. Keep the same attempt alive
  // so it can still replace the bundled frontend when it answers.
  const started = yield* Effect.forkScoped(frontend.startEffect, { startImmediately: true });
  yield* Fiber.join(started).pipe(Effect.timeoutOption(500));
  const bundledFirst = !frontend.current;
  yield* native(() => openWindow(folder));
  if (bundledFirst)
    yield* Effect.forkScoped(
      Fiber.join(started).pipe(
        Effect.andThen(() =>
          native(() => {
            if (frontend.current) reopenMain();
          }),
        ),
        Effect.catch((error) => Effect.sync(() => console.error(error))),
      ),
    );
});
