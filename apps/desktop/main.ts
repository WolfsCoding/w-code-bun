import { BrowserWindow } from "electrobun/main/browser-window";
import { openFileDialog, showMessageBox, showItemInFolder, quit } from "electrobun/main/utils";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { startHost, assetPath } from "../../packages/host";
import { watchFrontend } from "./frontendReload";
import { WindowDirectory } from "../../packages/connect";
import { desktopAccount } from "../../packages/connect/desktop";

const profile = process.env.WCB_PROFILE || join(homedir(), ".w-code-bun");
mkdirSync(profile, { recursive: true, mode: 0o700 });
const bundled = join(dirname(process.execPath), "../Resources/app/web");
const windows = process.platform === "win32" ? await import("./windows") : null;
windows?.setAppIdentity();
const views = new Map<string, BrowserWindow>();
const directory = new WindowDirectory();
const account = desktopAccount(profile, bundled);

// A separate loopback origin and fresh capability for each window.
function openWindow(folder: string, assets = bundled, newThread = false) {
  const root = realpathSync(folder);
  const key = JSON.stringify([root, assets]);
  const existing = views.get(key);
  if (existing) {
    existing.activate();
    if (newThread)
      existing.webview.executeJavascript('window.dispatchEvent(new Event("wc:new-thread"))');
    return;
  }
  const chrome = !!windows && assets === bundled;
  const host = startHost({
    connect:
      assets === bundled ? { directory, ports: process.env.WCB_CONNECT_PORTS, account } : undefined,
    root,
    assets,
    stateKey: assets === bundled ? root : key,
    terminal: assets === bundled,
    windows: chrome,
    revealEntry: showItemInFolder,
    newThread,
    openRecent: assets === bundled ? (folder, create) => openWindow(folder, bundled, create) : undefined,
    database: join(profile, "state.sqlite"),
    openWorktree:
      assets === bundled
        ? (path) => {
            openWindow(path);
            return {};
          }
        : undefined,
    setTitle: (title) => views.get(key)?.setTitle(title),
    async open(target, startIn) {
      if (target === "builtin") {
        openWindow(root);
        return true;
      }
      const folder = startIn.replace(/^~(?=$|[\\/])/, () => homedir());
      const [path] = await openFileDialog({
        startingFolder: target === "workspace" && folder && existsSync(folder) ? folder : root,
        canChooseFiles: false,
        canChooseDirectory: true,
        allowsMultipleSelection: false,
      });
      if (!path) return false;
      if (target === "workspace") {
        openWindow(path);
        return true;
      }
      // Adapted from DesktopCustomFrontend.openDirectory in T3 Code.
      const dir = realpathSync(path);
      assetPath(dir, "index.html");
      const { response } = await showMessageBox({
        type: "warning",
        title: "Custom frontend",
        message: "Trust this frontend with your project?",
        detail:
          dir +
          "\nThis build and future rebuilds can read and write files and run local coding agents. " +
          "The window reloads when index.html changes. Only open a build you trust.",
        buttons: ["Cancel", "Trust and open"],
        defaultId: 0,
        cancelId: 0,
      });
      if (response !== 1) return false;
      openWindow(root, dir);
      return true;
    },
  });
  const win = new BrowserWindow({
    title: "W Code Bun",
    titleBarStyle: chrome ? "hiddenInset" : "default",
    hidden: process.env.WCB_VERIFY === "1",
    renderer: "native",
    frame: { width: 1500, height: 900 },
    sandbox: true,
    // Electrobun 2.0.8 eagerly looks up internalBridge on WebView2. Sandboxed
    // windows expose only eventBridge, so this specific proxy rejects with ERROR_NOT_FOUND.
    // A frame, such as the W Connect account page, has no host objects at all, so
    // Electrobun's own lookup there rejects with a bare remote-call record.
    preload: windows
      ? `if (window === top) Promise.resolve(window.__electrobunInternalBridge).catch(error => {
          if (!/0x80070490/i.test(error?.message)) throw error;
        });
        else addEventListener("unhandledrejection", event => {
          if (typeof event.reason === "object" && event.reason && "remoteObjectId" in event.reason)
            event.preventDefault();
        });`
      : null,
    navigationRules: JSON.stringify(["^*", host.origin + "/*"]),
    url: host.url,
  });
  views.set(key, win);
  const stopReload =
    assets !== bundled
      ? watchFrontend(assets, () => win.webview.executeJavascript("location.reload()"))
      : undefined;
  if (chrome) windows?.installWindowControls(win, host.origin, join(bundled, "code.ico"));
  win.on("close", () => {
    stopReload?.();
    views.delete(key);
    host.close();
  });
}
const folder =
  process.env.WCB_FOLDER ||
  (
    await openFileDialog({
      startingFolder: homedir(),
      canChooseFiles: false,
      canChooseDirectory: true,
      allowsMultipleSelection: false,
    })
  )[0];
if (folder) openWindow(resolve(folder));
else quit(0);
