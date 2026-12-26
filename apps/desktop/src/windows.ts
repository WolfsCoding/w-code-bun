// Copyright (c) Microsoft Corporation. Licensed under the MIT License.

import { CFunction, dlopen, ptr, read, type Pointer } from "bun:ffi";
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

const guid = (text: string) => {
  const [a, b, c, d, e] = text.split("-");
  const bytes = Buffer.alloc(16);
  bytes.writeUInt32LE(parseInt(a, 16), 0);
  bytes.writeUInt16LE(parseInt(b, 16), 4);
  bytes.writeUInt16LE(parseInt(c, 16), 6);
  bytes.write(d + e, 8, "hex");
  return bytes;
};
/** Puts a picture on the window's taskbar button. Without one the button is plain again. */
export function setBadge(win: BrowserWindow, count: number, png?: Uint8Array) {
  if (!win.ptr) return;
  const ole = dlopen("ole32.dll", {
    CoInitializeEx: { args: ["ptr", "u32"], returns: "i32" },
    CoCreateInstance: { args: ["ptr", "ptr", "u32", "ptr", "ptr"], returns: "i32" },
    CoUninitialize: { args: [], returns: "void" },
  });
  const user = dlopen("user32.dll", {
    CreateIconFromResourceEx: {
      args: ["ptr", "u32", "i32", "u32", "i32", "i32", "u32"],
      returns: "ptr",
    },
    DestroyIcon: { args: ["ptr"], returns: "i32" },
  });
  const started = ole.symbols.CoInitializeEx(null, 2 /* COINIT_APARTMENTTHREADED */) >= 0;
  const icon = png?.length
    ? user.symbols.CreateIconFromResourceEx(ptr(png), png.length, 1, 0x00030000, 0, 0, 0)
    : null;
  try {
    if (png?.length && !icon) throw Error("Could not read the badge");
    const found = new BigUint64Array(1);
    const result = ole.symbols.CoCreateInstance(
      ptr(guid("56fdf344-fd6d-11d0-958a-006097c9a090")) /* CLSID_TaskbarList */,
      null,
      1 /* CLSCTX_INPROC_SERVER */,
      ptr(guid("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf")) /* IID_ITaskbarList3 */,
      ptr(found),
    );
    if (result < 0) throw Error("The taskbar is not available");
    const taskbar = Number(found[0]) as Pointer;
    const method = (index: number, args: ("ptr" | "u32")[]) =>
      CFunction({
        ptr: read.ptr(read.ptr(taskbar, 0) as Pointer, index * 8) as Pointer,
        args,
        returns: "i32",
      });
    try {
      method(3 /* HrInit */, ["ptr"])(taskbar);
      const text = Buffer.from(`${count} threads have news\0`, "utf16le");
      const set = method(18 /* SetOverlayIcon */, ["ptr", "ptr", "ptr", "ptr"]);
      if (set(taskbar, win.ptr, icon, icon ? ptr(text) : null) < 0)
        throw Error("The taskbar did not take the badge");
    } finally {
      method(2 /* Release */, ["ptr"])(taskbar);
    }
  } finally {
    // The taskbar keeps a copy.
    if (icon) user.symbols.DestroyIcon(icon);
    if (started) ole.symbols.CoUninitialize();
    user.close();
    ole.close();
  }
}

const PING = 5000;
/** A page that is only busy answers in time, also in a hidden window. */
const LONGEST_SILENCE = 30_000;
/**
 * Calls `lost` when a page that was there stops answering, as after a crash, and `missing` when a
 * loaded page has drawn no window controls after ten seconds.
 */
export function installWindowControls(
  win: BrowserWindow,
  origin: string,
  lost: (seconds: number) => void,
  missing?: () => void,
) {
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
  // Counted in questions, not in time, so a computer that slept does not count as silence.
  let unanswered = 0;
  const pings = setInterval(() => {
    if (!key) return;
    if (unanswered * PING >= LONGEST_SILENCE) {
      clearInterval(pings);
      return lost(LONGEST_SILENCE / 1000);
    }
    unanswered++;
    win.webview.executeJavascript(
      `location.origin === ${JSON.stringify(origin)} && window.__electrobunSendToHost?.({ key: ${JSON.stringify(key)}, action: "alive" })`,
    );
  }, PING);
  function reflectState() {
    const next = win.isMaximized();
    if (maximized === next) return;
    maximized = next;
    win.webview.executeJavascript(`document.documentElement?.classList.toggle("wc-maximized", ${next})`);
  }
  function onAction({ data }: { data: { detail: { key?: string; action?: string } } }) {
    if (!key || data.detail?.key !== key) return;
    unanswered = 0;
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
    unanswered = 0;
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
    clearInterval(pings);
    electrobunEventEmitter.off(channel, onAction);
  });
}
