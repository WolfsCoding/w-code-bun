// The commands and tables for settings, permissions and rotation are adapted from T3 Code's
// DeviceActions.ts. See NOTICE.md.
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import type { DeviceAction, DeviceDetail, DeviceKey, DevicePermission, TextSize } from ".";
import { need, reason, type Driver, type Found, type Listing, type Machine } from "./run";
import { openScrcpy, shareScrcpy } from "./scrcpy";

export type Host = {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  machine: Machine;
  /** The server of scrcpy. Without it a screen comes in pictures. */
  scrcpy?: string;
};

export const elsewhere =
  "Connect a phone with USB debugging on, or create a virtual device in Android Studio's Device Manager, then refresh.";
const noTools =
  "Android tools were not found. Install Android Studio for emulators, or the Android SDK Platform-Tools for a phone, then refresh. Set ANDROID_HOME if the SDK is in a folder of its own.";

function findTool({ env, platform }: Host, folder: string, name: string) {
  const usual =
    platform === "win32"
      ? env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Android/Sdk")
      : env.HOME && join(env.HOME, platform === "darwin" ? "Library/Android/sdk" : "Android/Sdk");
  for (const sdk of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, usual]) {
    const file = sdk && join(sdk, folder, platform === "win32" ? name + ".exe" : name);
    if (file && existsSync(file)) return file;
  }
  return Bun.which(name, { PATH: env.PATH ?? env.Path ?? "" }) ?? undefined;
}

/** `adb shell` joins its arguments, and the shell on the device splits them again. */
const word = (value: string) =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
export const shellLine = (words: string[]) => words.map(word).join(" ");

/** `input text` reads `%s` as a space, so a real one is typed in two halves. */
export function typing(text: string) {
  const commands: string[] = [];
  text.split("\n").forEach((line, i) => {
    if (i) commands.push("input keyevent 66");
    line.split(/(?<=%)(?=s)/).forEach((part) => {
      if (part) commands.push(shellLine(["input", "text", part.replaceAll(" ", "%s")]));
    });
  });
  return commands.join(" && ");
}

const keyCodes: Record<DeviceKey, number> = {
  home: 3,
  back: 4,
  up: 19,
  down: 20,
  left: 21,
  right: 22,
  enter: 66,
  delete: 67,
  recents: 187,
};
const fontScales: Record<TextSize, string> = {
  small: "0.85",
  default: "1.0",
  large: "1.15",
  xlarge: "1.3",
};
const permissionNames: Record<DevicePermission, string[]> = {
  camera: ["CAMERA"],
  microphone: ["RECORD_AUDIO"],
  photos: ["READ_MEDIA_IMAGES", "READ_EXTERNAL_STORAGE"],
  contacts: ["READ_CONTACTS", "WRITE_CONTACTS"],
  calendar: ["READ_CALENDAR", "WRITE_CALENDAR"],
  location: ["ACCESS_FINE_LOCATION", "ACCESS_COARSE_LOCATION"],
  notifications: ["POST_NOTIFICATIONS"],
  motion: ["ACTIVITY_RECOGNITION"],
};
// In the order of Android's rotations 0 to 3 on a screen that is upright at 0. The emulator turns
// when its accelerometer reads gravity in that direction.
const rotations = ["portrait", "landscape", "portraitUpsideDown", "landscapeRight"] as const;
const gravity = ["0:9.81:0", "9.81:0:0", "0:-9.81:0", "-9.81:0:0"];

const pngStart = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (value = "") =>
  value.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, decimal, hex, name) =>
    decimal
      ? String.fromCodePoint(Number(decimal))
      : hex
        ? String.fromCodePoint(parseInt(hex, 16))
        : (entities[name] ?? all),
  );
/** The elements of a `uiautomator` dump that say something or can be used, one per line. */
export function readTree(xml: string, width: number, height: number) {
  const lines: string[] = [];
  for (const [, source] of xml.matchAll(/<node\b([^>]*)>/g)) {
    const at = Object.fromEntries(
      [...source.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, decode(value)]),
    );
    const bounds = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(at.bounds ?? "");
    const label = at.password === "true" ? "" : at.text || at["content-desc"];
    const uses = ["clickable", "scrollable", "checkable"].filter((name) => at[name] === "true");
    if (!bounds || (!label && !uses.length)) continue;
    const [left, top, right, bottom] = bounds.slice(1).map(Number);
    const x = Math.round((((left + right) / 2) * 1000) / width);
    const y = Math.round((((top + bottom) / 2) * 1000) / height);
    if (x < 0 || y < 0 || x > 1000 || y > 1000) continue;
    const id = at["resource-id"]?.split("/").at(-1);
    lines.push(
      [
        `${x},${y}`,
        at.class?.split(".").at(-1),
        label && JSON.stringify(label.slice(0, 300)),
        id && `id=${id}`,
        ...uses,
        at.password === "true" && "password",
        at.checked === "true" && "checked",
        at.selected === "true" && "selected",
        at.focused === "true" && "focused",
        at.enabled === "false" && "disabled",
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
  return lines.slice(0, 400).join("\n");
}

function driver({ machine, scrcpy }: Host, adb: string, serial: string, emulator: boolean): Driver {
  const { run } = machine;
  let size: { width: number; height: number } | undefined;
  const live = shareScrcpy(async () => {
    if (!scrcpy) throw Error("This copy of W Code has no video helper.");
    const session = await openScrcpy(machine, [adb, "-s", serial], scrcpy);
    // The device can be turned meanwhile, and nobody looks at pictures then.
    void session.ended.then(() => (size = undefined));
    return session;
  });
  const send = (args: string[]) => need(run, [adb, "-s", serial, ...args]);
  const line = async (command: string) => {
    try {
      return (await send(["shell", command])).toString();
    } catch (error) {
      if (String(error).includes("INJECT_EVENTS"))
        throw Error(
          "The phone refuses input. Turn on “USB debugging (Security settings)” in its developer options.",
        );
      throw error;
    }
  };
  const shell = (...words: string[]) => line(shellLine(words));
  const read = (...words: string[]) =>
    shell(...words)
      .then((out) => out.trim())
      .catch(() => "");

  async function screenshot() {
    const output = await send(["exec-out", "screencap", "-p"]);
    // A device with several displays prints a warning before the picture.
    const start = output.indexOf(pngStart);
    if (start < 0 || output.length < start + 24) throw Error("The device sent no picture.");
    const png = output.subarray(start);
    size = { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
    return png;
  }
  async function point(x: number, y: number) {
    if (!size) await screenshot();
    const { width, height } = size!;
    return [Math.round((x / 1000) * (width - 1)), Math.round((y / 1000) * (height - 1))].map(String);
  }
  async function rotate(to: (typeof rotations)[number]) {
    const sizes = [...(await read("wm", "size")).matchAll(/size: (\d+)x(\d+)/g)].at(-1);
    // A tablet that is wide by nature stands a quarter turn further along.
    const wide = !!sizes && Number(sizes[1]) > Number(sizes[2]);
    const turn = (rotations.indexOf(to) + (wide ? 3 : 0)) % 4;
    size = undefined;
    if (!emulator) return shell("cmd", "window", "user-rotation", "lock", String(turn));
    await shell("settings", "put", "system", "accelerometer_rotation", "1");
    await shell("cmd", "window", "user-rotation", "free");
    return send(["emu", "sensor", "set", "acceleration", gravity[turn]]);
  }
  async function act(action: DeviceAction): Promise<unknown> {
    const session = await live.current();
    switch (action.type) {
      case "touch":
        if (!session) throw Error("The live picture ended. Try again.");
        return session.touch(action.phase, action.x, action.y);
      case "tap":
        if (session) return session.drag(action, action, 50);
        return shell("input", "tap", ...(await point(action.x, action.y)));
      case "longPress": {
        if (session) return session.drag(action, action, 700);
        const at = await point(action.x, action.y);
        return shell("input", "swipe", ...at, ...at, "700");
      }
      case "swipe": {
        if (session) return session.drag(action, { x: action.toX, y: action.toY }, action.ms);
        const from = await point(action.x, action.y);
        const to = await point(action.toX, action.toY);
        return shell("input", "swipe", ...from, ...to, String(Math.round(action.ms)));
      }
      case "text":
        if (session) return session.text(action.text);
        if (/^[\x20-\x7e\n]*$/.test(action.text)) return line(typing(action.text));
        // `adb shell input text` crashes on anything else.
        return typeLive(action.text);
      case "key":
        if (session) return session.key(keyCodes[action.key]);
        return shell("input", "keyevent", String(keyCodes[action.key]));
      case "rotate":
        return rotate(action.to);
      case "appearance":
        return shell("cmd", "uimode", "night", action.dark ? "yes" : "no");
      case "textSize":
        return shell("settings", "put", "system", "font_scale", fontScales[action.size]);
      case "reduceMotion":
        for (const key of [
          "animator_duration_scale",
          "transition_animation_scale",
          "window_animation_scale",
        ])
          await shell("settings", "put", "global", key, action.on ? "0" : "1");
        return;
      case "network":
        await shell("svc", "wifi", action.on ? "enable" : "disable");
        return shell("svc", "data", action.on ? "enable" : "disable");
      case "location":
        if (!emulator) throw Error("Only an emulator's location can be set.");
        return send(["emu", "geo", "fix", String(action.longitude), String(action.latitude)]);
      case "permission": {
        // An app declares some of these, and Photos has an older and a newer name.
        const results = await Promise.allSettled(
          permissionNames[action.permission].map((name) =>
            shell("pm", action.grant ? "grant" : "revoke", action.app, "android.permission." + name),
          ),
        );
        if (results.every((result) => result.status === "rejected"))
          throw Error("The app does not ask for this permission, or it is not installed.");
        return;
      }
      case "openLink": {
        const out = await shell("am", "start", "-a", "android.intent.action.VIEW", "-d", action.url);
        if (/^Error/m.test(out)) throw Error("No app on the device opens this link.");
        return;
      }
      case "launch":
        return shell("monkey", "-p", action.app, "-c", "android.intent.category.LAUNCHER", "1").catch(
          () => {
            throw Error(action.app + " is not installed or has no screen to open.");
          },
        );
      case "terminate":
        return shell("am", "force-stop", action.app);
    }
  }
  async function typeLive(text: string) {
    const { session, release } = await live.use();
    try {
      await session.text(text);
    } finally {
      release();
    }
  }
  async function detail(): Promise<DeviceDetail> {
    const [night, font, animator, wifi, focus] = await Promise.all([
      read("cmd", "uimode", "night"),
      read("settings", "get", "system", "font_scale"),
      read("settings", "get", "global", "animator_duration_scale"),
      read("settings", "get", "global", "wifi_on"),
      read("dumpsys", "window"),
    ]);
    const scale = parseFloat(font);
    const app = /m(?:CurrentFocus|FocusedApp)=\w+\{[^ ]+ u\d+ ([^/ ]+)\//.exec(focus)?.[1];
    return {
      ...(app && { app }),
      ...(/yes|no/.test(night) && { dark: night.includes("yes") }),
      ...(scale && {
        textSize: scale <= 0.9 ? "small" : scale >= 1.25 ? "xlarge" : scale >= 1.1 ? "large" : "default",
      }),
      // A device where nobody changed it says null, and animates.
      ...(/^([\d.]+|null)$/.test(animator) && { reduceMotion: parseFloat(animator) === 0 }),
      ...(/^[01]$/.test(wifi) && { network: wifi === "1" }),
    };
  }
  return {
    screenshot,
    async watch(viewer) {
      const { session, release } = await live.use();
      try {
        const leave = session.watch(viewer);
        return () => {
          leave();
          release();
        };
      } catch (error) {
        release();
        throw error;
      }
    },
    act,
    detail,
    async tree() {
      await screenshot();
      const xml = (await send(["exec-out", "uiautomator", "dump", "/dev/tty"])).toString();
      if (!xml.includes("<hierarchy")) throw Error("The device did not describe its screen. Try again.");
      return readTree(xml, size!.width, size!.height);
    },
    stop: (options) => need(run, [adb, "-s", serial, "emu", "kill"], options),
    close: live.close,
  };
}

const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1");
    const done = (up: boolean) => {
      socket.destroy();
      resolve(up);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(1000, () => done(false));
  });

export function android(host: Host, log: string) {
  const { env } = host;
  const { run } = host.machine;
  const drivers = new Map<string, Driver>();
  let server: { adb: string; ours: boolean } | undefined;

  async function startServer(adb: string) {
    if (server) return;
    const ours = !(await listening(Number(env.ANDROID_ADB_SERVER_PORT) || 5037));
    server = { adb, ours };
    if (!ours) return;
    const output = await run([adb, "start-server"], { timeout: 30000 });
    if (output.code) {
      server = undefined;
      throw Error(reason(output, "adb did not start."));
    }
  }
  function drive(adb: string, serial: string, emulator: boolean) {
    let found = drivers.get(serial);
    if (!found) drivers.set(serial, (found = driver(host, adb, serial, emulator)));
    return found;
  }
  async function connected(adb: string, serial: string, state: string, model?: string): Promise<Found> {
    const emulator = /^emulator-\d+$/.test(serial);
    const ask = (args: string[]) =>
      need(run, [adb, "-s", serial, ...args], { timeout: 5000 }).then(
        (out) => out.toString().split(/\r?\n/),
        () => [],
      );
    const up = state === "device";
    const [avd, props] = await Promise.all([
      emulator ? ask(["emu", "avd", "name"]) : [],
      up
        ? ask([
            "shell",
            "getprop sys.boot_completed; getprop ro.build.version.release; getprop ro.product.model",
          ])
        : [],
    ]);
    const [booted, version, product] = props.map((value) => value.trim());
    const name = emulator ? avd[0]?.trim() : product || model;
    const ready = up && booted === "1";
    return {
      id: emulator ? "avd:" + (name || serial) : "phone:" + serial,
      platform: "android",
      name: name?.replaceAll("_", " ") || serial,
      version: version ? "Android " + version : "Android",
      physical: !emulator,
      driver: drive(adb, serial, emulator),
      ...(ready
        ? { state: "running" }
        : emulator || up
          ? { state: "starting" }
          : {
              state: "unavailable",
              note:
                state === "unauthorized"
                  ? "Unlock the phone and allow USB debugging, then refresh."
                  : state === "offline"
                    ? "The phone is offline. Reconnect it, then refresh."
                    : "The phone cannot be used: " + state,
            }),
    };
  }
  return {
    async list(): Promise<Listing> {
      const adb = findTool(host, "platform-tools", "adb");
      const emulator = findTool(host, "emulator", "emulator");
      if (!adb) return { devices: [], missing: noTools };
      await startServer(adb);
      const [listed, avds] = await Promise.all([
        need(run, [adb, "devices", "-l"]),
        emulator ? run([emulator, "-list-avds"]).then(({ stdout }) => stdout.toString()) : "",
      ]);
      const devices = await Promise.all(
        [
          ...listed.toString().matchAll(/^(\S+)\s+(device|offline|unauthorized|authorizing)\b(.*)$/gm),
        ].map(([, serial, state, rest]) =>
          connected(adb, serial, state, /\bmodel:(\S+)/.exec(rest)?.[1]),
        ),
      );
      // The emulator can print notices between the names.
      for (const name of avds.split(/\r?\n/).filter((item) => /^[\w.-]+$/.test(item)))
        if (!devices.some((device) => device.id === "avd:" + name))
          devices.push({
            id: "avd:" + name,
            platform: "android",
            name: name.replaceAll("_", " "),
            version: "Android",
            physical: false,
            state: "stopped",
          });
      return { devices, ...(devices.length ? {} : { missing: elsewhere }) };
    },
    /**
     * Starts an emulator without a window of its own and returns how to end one adb does not
     * list yet. `ended` hears why it closed by itself.
     */
    boot(id: string, ended: (reason: string) => void) {
      const emulator = findTool(host, "emulator", "emulator");
      if (!emulator) throw Error("The Android Emulator was not found.");
      const file = openSync(log, "w");
      const child = spawn(
        emulator,
        ["-avd", id.slice(4), "-no-window", "-no-boot-anim"],
        // Detached, so it can save its state while W Code closes.
        {
          detached: true,
          windowsHide: true,
          stdio: ["ignore", file, file],
          env: env as NodeJS.ProcessEnv,
        },
      );
      closeSync(file);
      child.unref();
      const stopped = () => {
        const lines = readFileSync(log, "utf8").trim().split(/\r?\n/);
        const said = lines.findLast((line) => /PANIC|FATAL|ERROR/i.test(line)) ?? lines.at(-1);
        ended("The emulator closed before it started. " + (said?.slice(0, 300) ?? ""));
      };
      child.once("error", stopped);
      child.once("exit", stopped);
      return () => void child.kill();
    },
    /** Stops the adb server, unless it ran before W Code needed it. */
    async close() {
      const last = server;
      server = undefined;
      for (const { close } of drivers.values()) close?.();
      drivers.clear();
      if (last?.ours) await run([last.adb, "kill-server"], { leaving: true });
    },
  };
}
