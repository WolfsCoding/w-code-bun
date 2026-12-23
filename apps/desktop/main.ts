import { on as onMenu, setApplicationMenu } from "electrobun/main/app-menu";
import { BrowserWindow } from "electrobun/main/browser-window";
import { openFileDialog, showMessageBox, showItemInFolder } from "electrobun/main/utils";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { startHost, ProfileInUse } from "../../packages/host";
import { buildFolder, customFrontend } from "./customFrontend";
import { watchFrontend } from "./frontendReload";
import { WindowDirectory } from "../../packages/connect";
import { desktopAccount } from "../../packages/connect/desktop";
import { promptLinks } from "../../packages/connect/promptLinks";
import { osSecrets } from "../../packages/connect/secrets";
import { sweepServerFolders } from "../../packages/agents/mcp";

const profile = process.env.WCB_PROFILE || join(homedir(), ".w-code-bun");
mkdirSync(profile, { recursive: true, mode: 0o700 });
sweepServerFolders();
const bundled = join(dirname(process.execPath), "../Resources/app/web");
const windows = process.platform === "win32" ? await import("./windows") : null;
windows?.setAppIdentity();
const views = new Map<string, BrowserWindow>();
const directory = new WindowDirectory();
const database = join(profile, "state.sqlite");
let account: ReturnType<typeof desktopAccount>;
try {
  account = desktopAccount(profile, bundled, database);
} catch (error) {
  if (!(error instanceof ProfileInUse)) throw error;
  console.error(error.message);
  if (process.env.WCB_VERIFY !== "1")
    await showMessageBox({ type: "info", title: "W Code Bun", message: error.message });
  process.exit(1);
}

async function chooseFolder(startingFolder = homedir()) {
  const [path] = await openFileDialog({
    startingFolder,
    canChooseFiles: false,
    canChooseDirectory: true,
    allowsMultipleSelection: false,
  });
  return path || undefined;
}

/** Asks for a build folder and then for trust in it. */
async function chooseBuild(message: string, access: string, startIn?: string) {
  const path = await chooseFolder(startIn && existsSync(startIn) ? startIn : undefined);
  if (!path) return;
  const directory = buildFolder(path);
  const { response } = await showMessageBox({
    type: "warning",
    title: "Custom frontend",
    message,
    detail:
      directory +
      "\nThis build and future rebuilds can " +
      access +
      " The window reloads when index.html changes, which ends its terminals. Only open a build you trust.",
    buttons: ["Cancel", "Trust and open"],
    defaultId: 0,
    cancelId: 0,
  });
  return response === 1 ? directory : undefined;
}

const frontend = customFrontend(profile);
/** Opens the main window again on the same host. Agents keep running. Terminals end, as on any reload. */
let reopenMain = () => {};
async function chooseFrontend() {
  const directory = await chooseBuild(
    "Replace the workbench with this frontend?",
    "use all your projects and threads, read and write files and run local coding agents. " +
      "Choose View → Restore Bundled Frontend to go back.",
    frontend.saved,
  );
  if (!directory) return false;
  frontend.use(directory);
  reopenMain();
  return true;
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

// Electrobun 2.0.8 eagerly looks up internalBridge on WebView2. Sandboxed
// windows expose only eventBridge, so this specific proxy rejects with ERROR_NOT_FOUND.
// A frame, such as the W Connect account page, has no host objects at all, so
// Electrobun's own lookup there rejects with a bare remote-call record.
const preload = windows
  ? `if (window === top) Promise.resolve(window.__electrobunInternalBridge).catch(error => {
      if (!/0x80070490/i.test(error?.message)) throw error;
    });
    else addEventListener("unhandledrejection", event => {
      if (typeof event.reason === "object" && event.reason && "remoteObjectId" in event.reason)
        event.preventDefault();
    });`
  : null;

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
    existing.activate();
    return;
  }
  /** Whether the page draws the window controls in place of the system's title bar. */
  let chrome = false;
  /** The windows of single threads. They show what the page in the main window tells them. */
  const popouts = new Map<string, BrowserWindow>();
  const host = startHost({
    connect: builtin ? { directory, ports: process.env.WCB_CONNECT_PORTS, account } : undefined,
    root,
    assets,
    frontend: builtin ? undefined : assets,
    terminal: builtin,
    mcpSecrets: (key) => osSecrets(profile, "mcp-" + key),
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
    database,
    chooseFolder(startIn) {
      const folder = startIn.replace(/^~(?=$|[\\/])/, () => homedir());
      return chooseFolder(folder && existsSync(folder) ? folder : undefined);
    },
    setTitle: (title) => views.get(key)?.setTitle(title),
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
              preload,
              navigationRules: JSON.stringify(["^*", host.origin + "/*"]),
              url: host.origin + path,
            });
            popouts.set(thread, win);
            windows?.setWindowIcon(win, join(bundled, "code.ico"));
            win.on("close", () => popouts.delete(thread));
          },
          close: (thread) => popouts.get(thread)?.close(),
          setTitle: (thread, title) => popouts.get(thread)?.setTitle(title),
          showMain: () => views.get(key)?.activate(),
        }
      : undefined,
    promptLinks: builtin ? links.take : undefined,
    openBuiltin() {
      openWindow();
      return true;
    },
    async openFrontend(project) {
      const dir = await chooseBuild(
        "Trust this frontend with your project?",
        "read and write files and run local coding agents.",
        project,
      );
      if (!dir) return false;
      openWindow(project, dir);
      return true;
    },
  });
  function show(framed = false) {
    const custom = builtin ? frontend.current : assets;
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
    // They mirror the page that goes away, and another frontend need not know them.
    for (const popout of popouts.values()) popout.close();
    const maximized = previous?.isMaximized();
    const win = new BrowserWindow({
      title: "W Code Bun",
      titleBarStyle: chrome ? "hiddenInset" : "default",
      hidden: process.env.WCB_VERIFY === "1",
      renderer: "native",
      frame: (!maximized && previous?.getFrame()) || { width: 1500, height: 900 },
      sandbox: true,
      preload,
      navigationRules: JSON.stringify(["^*", host.origin + "/*"]),
      url: host.url,
    });
    if (maximized) win.maximize();
    views.set(key, win);
    const stopReload = custom
      ? watchFrontend(custom, () => {
          // The new build may draw the controls the last one lacked.
          if (framed) show();
          else win.webview.executeJavascript("location.reload()");
        })
      : undefined;
    windows?.setWindowIcon(win, join(bundled, "code.ico"));
    // A custom frontend may draw no window controls or menus, or nothing at all. It then gets
    // the system's title bar and a menu that leads back.
    if (chrome) windows?.installWindowControls(win, host.origin, custom ? () => show(true) : undefined);
    win.on("close", () => {
      stopReload?.();
      // Another window took this one's place on the host.
      if (views.get(key) !== win) return;
      views.delete(key);
      for (const popout of popouts.values()) popout.close();
      if (builtin) reopenMain = () => {};
      host.close();
    });
    previous?.close();
  }
  show();
  if (builtin) {
    reopenMain = () => show();
    showPromptLinks = () => {
      const main = views.get(key);
      main?.activate();
      main?.webview.executeJavascript('dispatchEvent(new Event("prompt-link"))');
    };
  }
}
// A folder given at start joins the project list. Without one the saved projects open.
openWindow(process.env.WCB_FOLDER ? resolve(process.env.WCB_FOLDER) : undefined);
