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

export function installWindowControls(win: BrowserWindow, origin: string, icon: string) {
  if (!win.ptr) throw new Error("Missing W Code window handle");
  const hwnd = win.ptr;
  const user = dlopen("user32.dll", {
    LoadImageW: { args: ["ptr", "ptr", "u32", "i32", "i32", "u32"], returns: "ptr" },
    SendMessageW: { args: ["ptr", "u32", "usize", "ptr"], returns: "usize" },
    DestroyIcon: { args: ["ptr"], returns: "i32" },
    GetCursorPos: { args: ["ptr"], returns: "i32" },
    GetAsyncKeyState: { args: ["i32"], returns: "i16" },
    PostMessageW: { args: ["ptr", "u32", "usize", "usize"], returns: "i32" },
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

  // Sandboxed views have an event-only bridge. Bind a capability to the main
  // workbench document, never to extension frames or arbitrary navigations.
  const channel = "host-message-" + win.webview.id;
  let key = "";
  let maximized: boolean | undefined;
  function reflectState() {
    const next = win.isMaximized();
    if (maximized === next) return;
    maximized = next;
    win.webview.executeJavascript(`document.documentElement?.classList.toggle("wc-maximized", ${next})`);
  }
  function onAction({ data }: { data: { detail: { key?: string; action?: string } } }) {
    if (!key || data.detail?.key !== key) return;
    switch (data.detail.action) {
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
        win.close();
        break;
      case "drag": {
        const point = new Int32Array(2);
        if (ui.GetAsyncKeyState(1) < 0 && ui.GetCursorPos(ptr(point))) {
          // Let Windows handle snapping, dragging a maximized window and multiple monitors.
          const position = ((point[0] & 0xffff) | (point[1] << 16)) >>> 0;
          ui.PostMessageW(hwnd, 0xa1 /* WM_NCLBUTTONDOWN */, 2 /* HTCAPTION */, position);
        }
        break;
      }
    }
  }
  electrobunEventEmitter.on(channel, onAction);
  win.on("resize", reflectState);
  win.webview.on("dom-ready", () => {
    key = crypto.randomUUID();
    maximized = undefined;
    reflectState();
    win.webview.executeJavascript(`(() => {
			if (window !== window.top || location.origin !== ${JSON.stringify(origin)}) return;
			const send = window.__electrobunSendToHost;
			const action = action => send({ key: ${JSON.stringify(key)}, action });
			const header = target => target.closest(".wc-titlebar") &&
				!target.closest("button, a, input, .menubar, .monaco-action-bar, .wc-window-controls");
			document.addEventListener("click", event => {
				const control = event.target.closest(".wc-window-controls button");
				if (event.isTrusted && control) action(control.dataset.windowAction);
			}, true);
			document.addEventListener("dblclick", event => {
				if (event.isTrusted && event.button === 0 && header(event.target)) {
					action(document.documentElement.classList.contains("wc-maximized") ? "restore" : "maximize");
				}
			}, true);
			let start;
			document.addEventListener("mousedown", event => {
				start = event.isTrusted && event.button === 0 && header(event.target) ? event : undefined;
			}, true);
			document.addEventListener("mousemove", event => {
				if (!start || !event.isTrusted) return;
				if (!(event.buttons & 1)) start = undefined;
				else if (Math.hypot(event.screenX - start.screenX, event.screenY - start.screenY) >= 3) {
					start = undefined;
					action("drag");
				}
			}, true);
		})()`);
  });
  win.on("close", () => {
    electrobunEventEmitter.off(channel, onAction);
    for (const handle of icons) ui.DestroyIcon(handle);
    user.close();
  });
}
