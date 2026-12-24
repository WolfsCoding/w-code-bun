// Copyright (c) Microsoft Corporation. Licensed under the MIT License.

import { dlopen, ptr } from "bun:ffi";
import type { BrowserWindow } from "electrobun/main/browser-window";
import { electrobunEventEmitter } from "electrobun/main/events";

export function setAppIdentity() {
  const shell = dlopen("shell32.dll", {
    SetCurrentProcessExplicitAppUserModelID: { args: ["ptr"], returns: "i32" },
  });
  try {
    const id = "dev.wcode.bun";
    shell.symbols.SetCurrentProcessExplicitAppUserModelID(ptr(Buffer.from(id + "\0", "utf16le")));
  } finally {
    shell.close();
  }
}

/** Without one, a window shows the icon of the Bun executable that runs the app. */
export function setWindowIcon(win: BrowserWindow, icon: string) {
  if (!win.ptr) throw new Error("Missing W Code window handle");
  const hwnd = win.ptr;
  const user = dlopen("user32.dll", {
    LoadImageW: { args: ["ptr", "ptr", "u32", "i32", "i32", "u32"], returns: "ptr" },
    SendMessageW: { args: ["ptr", "u32", "usize", "ptr"], returns: "usize" },
    DestroyIcon: { args: ["ptr"], returns: "i32" },
  });
  const ui = user.symbols;
  const file = Buffer.from(icon + "\0", "utf16le");
  const icons = [16, 32].map((size, kind) => {
    const handle = ui.LoadImageW(
      null,
      ptr(file),
      1 /* IMAGE_ICON */,
      size,
      size,
      0x10 /* LR_LOADFROMFILE */,
    );
    if (!handle) throw new Error("Could not load the W Code window icon");
    ui.SendMessageW(hwnd, 0x80 /* WM_SETICON */, kind, handle);
    return handle;
  });
  win.on("close", () => {
    for (const handle of icons) ui.DestroyIcon(handle);
    user.close();
  });
}

/** Calls `missing` when a loaded page has drawn no window controls after ten seconds. */
export function installWindowControls(win: BrowserWindow, origin: string, missing?: () => void) {
  // Sandboxed views have an event-only bridge. Bind a capability to the main
  // workbench document, never to extension frames or arbitrary navigations.
  const channel = "host-message-" + win.webview.id;
  let key = "";
  let maximized: boolean | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  function expectControls() {
    clearTimeout(deadline);
    if (missing) deadline = setTimeout(missing, 10_000);
  }
  function reflectState() {
    const next = win.isMaximized();
    if (maximized === next) return;
    maximized = next;
    win.webview.executeJavascript(`document.documentElement?.classList.toggle("wc-maximized", ${next})`);
  }
  function onAction({ data }: { data: { detail: { key?: string; action?: string } } }) {
    if (!key || data.detail?.key !== key) return;
    switch (data.detail.action) {
      case "ready":
        clearTimeout(deadline);
        break;
      case "minimize":
        win.minimize();
        break;
      case "maximize":
        win.maximize();
        break;
      case "restore":
        win.unmaximize();
        break;
      case "close":
        win.requestClose();
        break;
    }
  }
  electrobunEventEmitter.on(channel, onAction);
  win.on("resize", reflectState);
  expectControls();
  win.webview.on("dom-ready", () => {
    expectControls();
    key = crypto.randomUUID();
    maximized = undefined;
    reflectState();
    win.webview.executeJavascript(`(() => {
			if (window !== window.top || location.origin !== ${JSON.stringify(origin)}) return;
			const send = window.__electrobunSendToHost;
			const action = action => send({ key: ${JSON.stringify(key)}, action });
			document.addEventListener("click", event => {
				const control = event.target.closest(".wc-window-controls button");
				if (event.isTrusted && control) action(control.dataset.windowAction);
			}, true);
			const ready = () => document.querySelector(".wc-window-controls") && (action("ready"), true);
			if (!ready())
				new MutationObserver((_, observer) => ready() && observer.disconnect())
					.observe(document, { childList: true, subtree: true });
		})()`);
  });
  win.on("close", () => {
    clearTimeout(deadline);
    electrobunEventEmitter.off(channel, onAction);
  });
}
