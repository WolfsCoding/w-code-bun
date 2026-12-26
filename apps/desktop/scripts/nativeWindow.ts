// Starts the built Windows app on a temporary profile and drives its real window from outside.
import { dlopen, JSCallback, ptr, type Pointer } from "bun:ffi";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { repoPath } from "@w-code/testing/repo";

const bin = repoPath("apps/desktop/build/verify/dev-win-x64/WCodeBun-dev/bin");
const user = dlopen("user32.dll", {
  EnumWindows: { args: ["ptr", "ptr"], returns: "i32" },
  EnumChildWindows: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
  GetWindowThreadProcessId: { args: ["ptr", "ptr"], returns: "u32" },
  GetClassNameW: { args: ["ptr", "ptr", "i32"], returns: "i32" },
  GetWindowTextW: { args: ["ptr", "ptr", "i32"], returns: "i32" },
  GetWindowRect: { args: ["ptr", "ptr"], returns: "i32" },
  IsZoomed: { args: ["ptr"], returns: "i32" },
  IsIconic: { args: ["ptr"], returns: "i32" },
  SetWindowPos: { args: ["ptr", "ptr", "i32", "i32", "i32", "i32", "u32"], returns: "i32" },
  ShowWindowAsync: { args: ["ptr", "i32"], returns: "i32" },
  PostMessageW: { args: ["ptr", "u32", "usize", "usize"], returns: "i32" },
  FindWindowExW: { args: ["i64", "ptr", "ptr", "ptr"], returns: "ptr" },
}).symbols;

const shell = dlopen("shell32.dll", {
  Shell_NotifyIconGetRect: { args: ["ptr", "ptr"], returns: "i32" },
}).symbols;
/** Whether the notification area shows the icon with number `id` of a window. */
function hasIcon(window: Pointer, id: number) {
  const icon = Buffer.alloc(40);
  icon.writeUInt32LE(icon.length, 0);
  icon.writeBigUInt64LE(BigInt(window), 8);
  icon.writeUInt32LE(id, 16);
  return shell.Shell_NotifyIconGetRect(ptr(icon), ptr(new Int32Array(4))) >= 0;
}
function text(read: typeof user.GetClassNameW, window: Pointer) {
  const buffer = Buffer.alloc(1024);
  return buffer.toString("utf16le", 0, read(window, ptr(buffer), 512) * 2);
}
function windows(parent?: Pointer) {
  const found: Pointer[] = [];
  const each = new JSCallback((window: Pointer) => (found.push(window), 1), {
    args: ["ptr", "ptr"],
    returns: "i32",
  });
  if (parent) user.EnumChildWindows(parent, each.ptr, null);
  else user.EnumWindows(each.ptr, null);
  each.close();
  return found;
}
function owner(window: Pointer) {
  const pid = new Uint32Array(1);
  user.GetWindowThreadProcessId(window, ptr(pid));
  return pid[0];
}
/** Windows of another process tell nothing when they change, so this looks again and again. */
export async function eventually<T>(what: string, look: () => T | Promise<T>, time = 8000) {
  const end = Date.now() + time;
  for (;;) {
    const found = await look();
    if (found) return found as NonNullable<T>;
    if (Date.now() > end) throw Error("Timed out: " + what);
    await Bun.sleep(50);
  }
}

/** Deletes a profile. WebView2 lets go of its files a moment after the app ended. */
export const discard = (profile: string) =>
  eventually("the profile is free", () =>
    rm(profile, { recursive: true, force: true }).then(
      () => true,
      () => false,
    ),
  );

export async function openApp(profile: string, env: Record<string, string> = {}) {
  const socket = createServer();
  await new Promise<void>((done) => socket.listen(0, "127.0.0.1", done));
  const { port } = socket.address() as { port: number };
  socket.close();
  const options = {
    cwd: bin,
    env: {
      ...process.env,
      WCB_VERIFY: "1",
      WCB_PROFILE: profile,
      // Never the agents' real settings and conversations.
      ...{ CLAUDE_CONFIG_DIR: profile, CODEX_HOME: profile },
      WEBVIEW2_USER_DATA_FOLDER: join(profile, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
      ...env,
    },
    stdout: "pipe" as const,
    stderr: "pipe" as const,
  };
  const launch = () => Bun.spawn([join(bin, "launcher.exe")], options);
  const launcher = launch();
  let output = "";
  for (const stream of [launcher.stdout, launcher.stderr])
    void stream.pipeTo(
      new WritableStream({ write: (chunk) => void (output += new TextDecoder().decode(chunk)) }),
    );
  const stop = () => {
    if (launcher.exitCode === null)
      Bun.spawnSync(["taskkill.exe", "/PID", String(launcher.pid), "/T", "/F"]);
  };
  try {
    const pid = Number(
      await eventually("the app process", () => /"event":"spawn".*?"pid":(\d+)/.exec(output)?.[1]),
    );
    const endpoint = "http://127.0.0.1:" + port;
    await eventually("the page", () =>
      fetch(endpoint + "/json/version").then(
        (response) => response.ok,
        () => false,
      ),
    );
    const window = await eventually("the window", () =>
      windows().find((window) => owner(window) === pid && windows(window).length),
    );
    const post = (message: number, wide: number) => user.PostMessageW(window, message, wide, 0);
    return {
      pid,
      stop,
      output: () => output,
      frame() {
        const [x, y, right, bottom] = (() => {
          const rect = new Int32Array(4);
          user.GetWindowRect(window, ptr(rect));
          return rect;
        })();
        return { x, y, width: right - x, height: bottom - y };
      },
      get maximized() {
        return !!user.IsZoomed(window);
      },
      get minimized() {
        return !!user.IsIconic(window);
      },
      move(x: number, y: number, width: number, height: number) {
        user.SetWindowPos(window, null, x, y, width, height, 0x14 /* NOZORDER | NOACTIVATE */);
      },
      maximize: () => user.ShowWindowAsync(window, 3),
      /** Without taking the focus from whoever works on this computer. */
      minimize: () => user.ShowWindowAsync(window, 7),
      restore: () => user.ShowWindowAsync(window, 9),
      /** What Alt+F4 and the title bar send. */
      close: () => post(0x112 /* WM_SYSCOMMAND */, 0xf060 /* SC_CLOSE */),
      ended: () => eventually("the app ends", () => launcher.exitCode !== null),
      /** What a second start of the app on this profile exits with. */
      again: () => launch().exited,
      /** The icon in the notification area, if any. */
      tray() {
        const name = Buffer.from("TrayWindowClass\0", "utf16le");
        let icon: Pointer | null = null;
        const next = () =>
          user.FindWindowExW(-3 /* HWND_MESSAGE */, icon, ptr(name), null) as Pointer | null;
        while ((icon = next())) if (owner(icon) === pid && hasIcon(icon, 1)) break;
        const found = icon;
        if (!found) return;
        return { click: () => user.PostMessageW(found, 0x464, 1, 0x202 /* WM_LBUTTONUP */) };
      },
      /** The native message box the app shows, if any. */
      box() {
        const box = windows().find(
          (window) => owner(window) === pid && text(user.GetClassNameW, window) === "#32770",
        );
        if (!box) return;
        const buttons = windows(box).filter((child) => text(user.GetClassNameW, child) === "Button");
        const labels = buttons.map((button) => text(user.GetWindowTextW, button)).filter(Boolean);
        // It gets its buttons and their labels one after the other.
        if (labels.length < 2) return;
        return {
          buttons: labels,
          /** Its own picture, whatever is in front of it. */
          capture(path: string) {
            const script = `Add-Type -AssemblyName System.Drawing
Add-Type 'using System; using System.Runtime.InteropServices; public class W {
[DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr w, IntPtr d, uint f);
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr w, int[] r); }'
$r = New-Object int[] 4; [void][W]::GetWindowRect(${box}, $r)
$b = New-Object Drawing.Bitmap ($r[2] - $r[0]), ($r[3] - $r[1])
$g = [Drawing.Graphics]::FromImage($b); $d = $g.GetHdc()
[void][W]::PrintWindow(${box}, $d, 2); $g.ReleaseHdc($d); $b.Save($env:SHOT)`;
            const env = { ...process.env, SHOT: resolve(path) };
            Bun.spawnSync(["powershell.exe", "-NoProfile", "-Command", script], { env });
          },
          press(label: string) {
            const button = buttons.find((button) => text(user.GetWindowTextW, button) === label);
            if (!button) throw Error("No button " + label);
            user.PostMessageW(button, 0xf5 /* BM_CLICK */, 0, 0);
          },
        };
      },
      async page() {
        const browser = await chromium.connectOverCDP(endpoint, { timeout: 6000 });
        const [context] = browser.contexts();
        const page = context.pages()[0] ?? (await context.waitForEvent("page", { timeout: 6000 }));
        page.setDefaultTimeout(7500);
        return page;
      },
    };
  } catch (error) {
    stop();
    throw Error(output, { cause: error });
  }
}
