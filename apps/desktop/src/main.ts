import { on as onMenu, setApplicationMenu } from "electrobun/main/app-menu";
import { BrowserWindow } from "electrobun/main/browser-window";
import { openExternal, openPath, showItemInFolder } from "electrobun/main/utils";
import { GlobalShortcut, Screen } from "electrobun/main/native";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { startHost, ProfileInUse } from "@w-code/server";
import { agentConfigs } from "@w-code/server/agents/agentConfigs";
import { desktopAccount } from "@w-code/server/system/desktopAccount";
import { buildFolder, customFrontend } from "./customFrontend";
import { runningDevServers } from "./devServer";
import { servePicker } from "./frontendPicker";
import { watchFrontend } from "./frontendReload";
import { WindowDirectory } from "@w-code/connect";
import { memorySecrets, osSecrets, type SecretStore } from "@w-code/connect/secrets";
import { promptLinks } from "@w-code/connect/promptLinks";
import { sweepServerFolders } from "@w-code/agents/mcp";
import { windowsSnapShots } from "@w-code/snapshots/windows";
import { launcher } from "@w-code/launch";
import { control } from "@w-code/remote/control";
import { closeQuestion } from "./closeQuestion";
import { copyFile } from "./copyFile";
import { openFolderDialog, showMessageBox } from "./dialogs";
import { defaultSize, windowPlacement } from "./placement";
import { bridgePreload, openRemoteWindow } from "./remoteWindow";
import { desktopUpdates } from "./updates";
import { desktopPolicy } from "./policy";
import { trayIcon } from "./tray";
import { PolicyError } from "@w-code/policy/read";

const profile = process.env.WCB_PROFILE || join(homedir(), ".w-code-bun");
mkdirSync(profile, { recursive: true, mode: 0o700 });
sweepServerFolders();
const bundled = join(dirname(process.execPath), "../Resources/app/web");
const windows = process.platform === "win32" ? await import("./windows") : null;
windows?.setAppIdentity();
const views = new Map<string, BrowserWindow>();
const verifySecrets = new Map<string, SecretStore>();
/** Windows on other machines. */
const machines = new Set<BrowserWindow>();
const directory = new WindowDirectory();
const placement = windowPlacement(profile, () => Screen.getAllDisplays().map(({ bounds }) => bounds));
const database = join(profile, "state.sqlite");
let policy: Awaited<ReturnType<typeof desktopPolicy>>;
let account: ReturnType<typeof desktopAccount>;
/** `w-code serve` or the background service, when one of them has the profile. */
let service: { url: string } | undefined;
const windowOfHost = () => control(profile, "window").catch(() => undefined);
/** An app that closed a moment ago is still ending. It has the profile but does not answer. */
async function takeProfile() {
  for (let tries = 50; ; tries--)
    try {
      return desktopAccount(profile, bundled, database);
    } catch (error) {
      if (!(error instanceof ProfileInUse) || !tries || (await windowOfHost())) throw error;
      await Bun.sleep(100);
    }
}
try {
  policy = await desktopPolicy();
  account = await takeProfile();
} catch (error) {
  if (!(error instanceof ProfileInUse || error instanceof PolicyError)) throw error;
  const host = error instanceof ProfileInUse ? await windowOfHost() : undefined;
  // The app runs already, maybe with its window hidden.
  if (host?.kind === "app" && (await control(profile, "show").catch(() => false))) process.exit(0);
  if (!host || host.kind === "app") {
    console.error(error.message);
    if (process.env.WCB_VERIFY !== "1")
      await showMessageBox({ type: "info", title: "W Code Bun", message: error.message });
    process.exit(1);
  }
  service = host;
}

const hosts = new Set<ReturnType<typeof startHost>>();
const apps = launcher(openPath);
const running = () => [...hosts].reduce((count, host) => count + host.running, 0);
const updates = policy?.limits.updates === false ? undefined : await desktopUpdates(profile, running);
await updates?.installAtStart();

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
const frontend = customFrontend(profile, () => reloadMain());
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
async function chooseFrontend() {
  if (picker) {
    picker.activate();
    return false;
  }
  return new Promise<boolean>((done) => {
    let chosen = false;
    const page = servePicker({
      saved: frontend.saved,
      servers: () => runningDevServers(profile),
      browse: () => chooseFolder(),
      use: async (source) => (chosen = await frontend.use(source, acceptChange)),
      grow(by) {
        const { width, height } = win.getSize();
        win.setSize(width, height + by);
      },
      close: () => win.close(),
    });
    const size = { width: 520, height: 350 };
    const owner = views.get("")?.getFrame();
    const win = new BrowserWindow({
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
    });
    picker = win;
    windows?.setWindowIcon(win, join(bundled, "code.ico"));
    win.on("close", () => {
      picker = undefined;
      page.stop();
      if (chosen) reopenMain();
      done(chosen);
    });
  });
}
function restoreFrontend() {
  if (!frontend.saved) return;
  try {
    frontend.restore();
  } finally {
    reopenMain();
  }
}
onMenu("application-menu-clicked", (event) => {
  const { action } = (event as { data: { action: string } }).data;
  Promise.try(() => {
    if (action === "use-frontend") return chooseFrontend();
    if (action === "restore-frontend") restoreFrontend();
  }).catch((error) =>
    showMessageBox({
      type: "error",
      title: "Custom frontend",
      message: error instanceof Error ? error.message : String(error),
    }),
  );
});

let showPromptLinks = () => {};
const links = promptLinks(profile, () => showPromptLinks());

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
  const tray = trayIcon(join(bundled, "code.ico"), bringBack);
  /** The windows of single threads. They show what the page in the main window tells them. */
  const popouts = new Map<string, BrowserWindow>();
  const host = startHost({
    connect: builtin ? { directory, ports: process.env.WCB_CONNECT_PORTS, account } : undefined,
    root,
    assets,
    frontend: builtin ? undefined : assets,
    terminal: builtin,
    browser: builtin ? join(profile, "browser") : undefined,
    openExternal,
    updates: builtin ? updates : undefined,
    policy,
    remote: builtin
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
      : undefined,
    mcpSecrets: (key) => osSecrets(profile, "mcp-" + key),
    agentConfigs: agentConfigs(),
    snapShots:
      windows && builtin
        ? windowsSnapShots({
            folder: join(bundled, "../snapshots"),
            shortcuts: GlobalShortcut,
            window: () =>
              process.env.WCB_VERIFY === "1" ? undefined : (views.get(key)?.ptr ?? undefined),
          })
        : undefined,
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
  });
  hosts.add(host);
  function show(framed = false) {
    const custom = !builtin || !!frontend.current;
    chrome = !!windows && builtin && !framed;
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
    win.on("close", () => {
      stopReload?.();
      // Another window took this one's place on the host.
      if (views.get(key) !== win) return;
      views.delete(key);
      tray.remove();
      if (builtin) {
        reopenMain = reloadMain = showMain = () => {};
        picker?.close();
        frontend.stop();
      }
      for (const popout of popouts.values()) popout.close();
      hosts.delete(host);
      host.close();
      // Their connections went through this host.
      if (builtin) for (const machine of [...machines]) machine.close();
    });
    previous?.close();
  }
  show();
  if (builtin) {
    reopenMain = () => show();
    showMain = bringBack;
    showPromptLinks = () => {
      bringBack();
      views.get(key)?.webview.executeJavascript('dispatchEvent(new Event("prompt-link"))');
    };
  }
}
// A dev server that runs answers at once. One that does not must not hold up the window.
const started = frontend.start();
await Promise.race([started, Bun.sleep(500)]);
const bundledFirst = !frontend.current;
// A folder given at start joins the project list. Without one the saved projects open.
const folder = process.env.WCB_FOLDER ? resolve(process.env.WCB_FOLDER) : undefined;
if (service) {
  if (folder) await control(profile, "project", folder);
  const { url } = service;
  placement.open((frame) => openRemoteWindow(url, "W Code Bun", bundled, frame));
} else openWindow(folder);
void started.then(() => {
  if (bundledFirst && frontend.current) reopenMain();
});
