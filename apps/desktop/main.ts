import { BrowserWindow } from "electrobun/main/browser-window";
import { openFileDialog, showMessageBox, showItemInFolder } from "electrobun/main/utils";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { startHost, assetPath, ProfileInUse } from "../../packages/host";
import { watchFrontend } from "./frontendReload";
import { WindowDirectory } from "../../packages/connect";
import { desktopAccount } from "../../packages/connect/desktop";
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

// A separate loopback origin and fresh capability for each window. The built-in workbench is
// one window for every project. A custom frontend gets a window per project it was opened on.
function openWindow(folder?: string, assets = bundled) {
  const root = folder === undefined ? undefined : realpathSync(folder);
  const builtin = assets === bundled;
  const key = builtin ? "" : JSON.stringify([root, assets]);
  const existing = views.get(key);
  if (existing) {
    existing.activate();
    return;
  }
  const chrome = !!windows && builtin;
  const host = startHost({
    connect: builtin ? { directory, ports: process.env.WCB_CONNECT_PORTS, account } : undefined,
    root,
    assets,
    frontend: builtin ? undefined : assets,
    terminal: builtin,
    mcpSecrets: (key) => osSecrets(profile, "mcp-" + key),
    windows: chrome,
    revealEntry: showItemInFolder,
    database,
    chooseFolder(startIn) {
      const folder = startIn.replace(/^~(?=$|[\\/])/, () => homedir());
      return chooseFolder(folder && existsSync(folder) ? folder : undefined);
    },
    setTitle: (title) => views.get(key)?.setTitle(title),
    openBuiltin() {
      openWindow();
      return true;
    },
    async openFrontend(project) {
      const path = await chooseFolder(project);
      if (!path) return false;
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
      openWindow(project, dir);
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
// A folder given at start joins the project list. Without one the saved projects open.
openWindow(process.env.WCB_FOLDER ? resolve(process.env.WCB_FOLDER) : undefined);
