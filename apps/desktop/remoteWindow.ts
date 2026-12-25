import { BrowserWindow } from "electrobun/main/browser-window";
import { join } from "node:path";
import { defaultSize } from "./placement";

// Electrobun 2.0.8 eagerly looks up internalBridge on WebView2. Sandboxed
// windows expose only eventBridge, so this specific proxy rejects with ERROR_NOT_FOUND.
// A frame, such as the W Connect account page, has no host objects at all, so
// Electrobun's own lookup there rejects with a bare remote-call record.
export const bridgePreload =
  process.platform === "win32"
    ? `if (window === top) Promise.resolve(window.__electrobunInternalBridge).catch(error => {
          if (!/0x80070490/i.test(error?.message)) throw error;
        });
        else addEventListener("unhandledrejection", event => {
          if (typeof event.reason === "object" && event.reason && "remoteObjectId" in event.reason)
            event.preventDefault();
        });`
    : null;

/**
 * Shows the workbench another host serves: the background service on this profile, or another
 * machine. The page stays on that host's address and gets nothing of this process.
 */
export function openRemoteWindow(url: string, title: string, bundled: string, frame = defaultSize) {
  const win = new BrowserWindow({
    title,
    hidden: process.env.WCB_VERIFY === "1",
    renderer: "native",
    frame,
    sandbox: true,
    preload: bridgePreload,
    navigationRules: JSON.stringify(["^*", new URL(url).origin + "/*"]),
    url,
  });
  if (process.platform === "win32")
    void import("./windows").then(({ setWindowIcon }) => setWindowIcon(win, join(bundled, "code.ico")));
  return win;
}
