import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { Output, Started } from "../run";
import { serveScrcpy, type Scene } from "./fake-scrcpy";

// Stands in for adb and the Android Emulator. It keeps an emulator, a phone and a phone that has
// not allowed debugging in a folder of small files, and answers in the words of the real tools.

/** Splits a command as the shell on the device does. */
export function shellWords(command: string) {
  const commands: string[][] = [[]];
  for (const [token] of command.matchAll(/&&|;|(?:'[^']*'|\\.|[^\s';&\\])+/g))
    if (token === "&&" || token === ";") commands.push([]);
    else
      commands
        .at(-1)!
        .push(token.replace(/'([^']*)'|\\(.)/g, (_, quoted, escaped) => quoted ?? escaped));
  return commands;
}

/** Draws rectangles, later ones on top. */
export function png({ width, height, boxes }: Scene) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (const [left, top, w, h, rgb] of boxes)
    for (let y = Math.max(0, top); y < Math.min(height, top + h); y++)
      for (let x = Math.max(0, left); x < Math.min(width, left + w); x++)
        rows.writeUIntBE(rgb, y * (width * 3 + 1) + 1 + x * 3, 3);
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export const phone = "R58M12ABC";
const emulatorSerial = "emulator-5554";
export function fakeAndroid(dir: string) {
  mkdirSync(dir, { recursive: true });
  const file = (key: string) => join(dir, key.replaceAll(/[^\w.-]/g, "_"));
  const get = (key: string, fallback = "") =>
    existsSync(file(key)) ? readFileSync(file(key), "utf8") : fallback;
  const set = (key: string, value: string) => writeFileSync(file(key), value);
  const done = (stdout: string | Buffer = "", code = 0, stderr = ""): Output => ({
    code,
    stdout: Buffer.from(stdout),
    stderr,
  });
  const failed = (stderr: string, code = 1) => done("", code, stderr);

  function shell(serial: string, args: string[]): Output {
    const key = (name: string) => serial + "." + name;
    const [tool, ...rest] = args;
    const line = args.join(" ");
    switch (tool) {
      case "getprop": {
        const values: Record<string, string> = {
          "sys.boot_completed": serial === phone || get("booted") ? "1" : "",
          "ro.build.version.release": serial === phone ? "14" : "16",
          "ro.product.model": serial === phone ? "SM-S911B" : "sdk_gphone64_x86_64",
        };
        return done((values[rest[0]] ?? "") + "\n");
      }
      case "input": {
        if (get(key("refuses")))
          return failed(
            "java.lang.SecurityException: Injecting input events requires the caller to have the INJECT_EVENTS permission.\n\tat android.os.Parcel.createException(Parcel.java:2437)",
            255,
          );
        const [kind, ...values] = rest;
        if (kind === "text") set(key("text"), get(key("text")) + values[0].replaceAll("%s", " "));
        if (kind === "keyevent" && values[0] === "66") set(key("text"), get(key("text")) + "\n");
        if (kind === "keyevent" && values[0] === "67") set(key("text"), get(key("text")).slice(0, -1));
        if (kind === "tap" || kind === "swipe") set(key("touch"), values.slice(0, 4).join(" "));
        return done();
      }
      case "settings":
        if (rest[0] === "put") set(key(rest[2]), rest[3]);
        return done(
          rest[0] === "get" ? get(key(rest[2]), rest[2] === "wifi_on" ? "1" : "null") + "\n" : "",
        );
      case "svc":
        if (rest[0] === "wifi") set(key("wifi_on"), rest[1] === "enable" ? "1" : "0");
        return done();
      case "cmd":
        if (rest[0] === "window" && rest[2]) set(key("rotation"), rest[3] ?? "0");
        if (rest[0] === "uimode" && rest[2]) set(key("night"), rest[2]);
        return done(rest[0] === "uimode" ? `Night mode: ${get(key("night"), "no")}\n` : "");
      case "wm":
        return done("Physical size: 540x1170\n");
      case "dumpsys":
        return done(
          `  mCurrentFocus=Window{4f1 u0 ${get(key("app"), "com.example.shop")}/com.example.shop.MainActivity}\n`,
        );
      case "am":
        if (rest[0] === "force-stop") set(key("app"), "com.android.launcher3");
        if (rest[0] === "start" && line.includes("nothing://"))
          return done("Starting: Intent\nError: Activity not started, unable to resolve Intent\n");
        return done();
      case "monkey":
        if (rest[1] === "com.example.missing")
          return done("** No activities found to run, monkey aborted.\n", 252);
        set(key("app"), rest[1]);
        return done("Events injected: 1\n");
      case "pm":
        return rest[1] === "com.example.missing" ||
          rest[2] === "android.permission.READ_EXTERNAL_STORAGE"
          ? failed("java.lang.IllegalArgumentException: Unknown package", 255)
          : done();
      default:
        return failed(`/system/bin/sh: ${tool}: not found`, 127);
    }
  }
  function screen(serial: string): Scene {
    const turned = Number(get(serial + ".rotation", "0")) % 2 === 1;
    const [width, height] = turned ? [1170, 540] : [540, 1170];
    const dark = get(serial + ".night") === "yes";
    const [x, y] = get(serial + ".touch", "-99 -99")
      .split(" ")
      .map(Number);
    const letters = [...get(serial + ".text")].map(
      (letter, i): [number, number, number, number, number] => [
        60 + (i % 24) * 16,
        222 + Math.floor(i / 24) * 24,
        letter === " " ? 0 : 11,
        16,
        dark ? 0xe8eaed : 0x202124,
      ],
    );
    const boxes: Scene["boxes"] = [
      [0, 0, width, height, dark ? 0x1b1c1f : 0xf6f7fb],
      [0, 0, width, 130, serial === phone ? 0x2f7d5b : 0x3565c0],
      [40, 200, width - 80, 70, dark ? 0x34363b : 0xffffff],
      ...letters,
      [40, 320, 220, 80, 0x3565c0],
      [x - 14, y - 14, 28, 28, 0xe0523f],
    ];
    return { width, height, boxes };
  }
  let recorded = Promise.withResolvers<void>();
  function record(command: string[]) {
    appendFileSync(file("log"), JSON.stringify(command) + "\n");
    recorded.resolve();
    recorded = Promise.withResolvers();
  }
  /** Goes on running, as `adb shell` does with the server of scrcpy. */
  function serve(args: string[]): Started {
    record(["adb", ...args]);
    const [, serial, , line] = args;
    const id = /scid=([0-9a-f]{8})/.exec(line)?.[1];
    if (!id || get("noVideo"))
      return { ended: Promise.resolve("ERROR: Could not create the encoder"), stop() {} };
    const key = (name: string) => serial + "." + name;
    const type = (text: string) => set(key("text"), get(key("text")) + text);
    const server = serveScrcpy(Number(get("forward." + id)), () => screen(serial), {
      touch(phase, x, y) {
        set(key("touch"), `${x} ${y}`);
        record(["scrcpy", serial, phase, String(x), String(y)]);
      },
      key(code) {
        if (code === 66) type("\n");
        if (code === 67) set(key("text"), get(key("text")).slice(0, -1));
        record(["scrcpy", serial, "key", String(code)]);
      },
      text(text, pasted) {
        type(text);
        record(["scrcpy", serial, pasted ? "paste" : "text", text]);
      },
    });
    const ended = server.ended.then((why) => {
      record(["scrcpy", serial, "ended"]);
      return why;
    });
    return { ...server, ended };
  }
  const log = () =>
    get("log")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
  const tree = `<?xml version='1.0' encoding='UTF-8'?><hierarchy rotation="0"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.example.shop" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focused="false" scrollable="false" password="false" selected="false" bounds="[0,0][540,1170]"><node index="0" text="Search &amp; find" resource-id="com.example.shop:id/search" class="android.widget.EditText" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focused="true" scrollable="false" password="false" selected="false" bounds="[40,200][500,270]" /><node index="1" text="hunter2-secret" resource-id="com.example.shop:id/pin" class="android.widget.EditText" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focused="false" scrollable="false" password="true" selected="false" bounds="[40,280][500,310]" /><node index="2" text="" resource-id="com.example.shop:id/buy" class="android.widget.Button" content-desc="Buy" checkable="false" checked="false" clickable="true" enabled="true" focused="false" scrollable="false" password="false" selected="false" bounds="[40,320][260,400]" /></node></hierarchy>UI hierchary dumped to: /dev/tty\n`;

  function adb(args: string[]): Output {
    record(["adb", ...args]);
    if (args[0] === "devices") {
      const emulator =
        get("running") &&
        `${emulatorSerial}          ${get("booted") ? "device" : "offline"} transport_id:1\n`;
      const phones =
        get("phones") === "none"
          ? ""
          : `${phone}              device product:dm1q model:SM_S911B device:dm1q transport_id:2\n9A231FFAZ              unauthorized transport_id:3\n`;
      return done("List of devices attached\n" + emulator + phones + "\n");
    }
    if (args[0] !== "-s") return done();
    const [, serial, command, ...rest] = args;
    if (serial === emulatorSerial ? !get("running") : serial !== phone)
      return failed(`adb: device '${serial}' not found`);
    if (command === "emu") {
      if (rest[0] === "avd") return done(get("running") + "\r\nOK\r\n");
      if (rest[0] === "kill") {
        rmSync(file("running"));
        rmSync(file("booted"), { force: true });
      }
      if (rest[0] === "sensor") set(serial + ".rotation", rest[3] === "0:9.81:0" ? "0" : "1");
      return done("OK\r\n");
    }
    if (command === "push") return done("1 file pushed, 0 skipped.\n");
    if (command === "forward") {
      if (rest[0] !== "tcp:0") return done();
      const free = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
      free.stop(true);
      set("forward." + rest[1].split("_")[1], String(free.port));
      return done(free.port + "\n");
    }
    if (command === "exec-out" && rest[0] === "screencap") return done(png(screen(serial)));
    if (command === "exec-out") return done(tree);
    let last = done();
    // The real adb joins its arguments the same way.
    for (const words of shellWords(rest.join(" "))) {
      const next = shell(serial, words);
      last = { ...next, stdout: Buffer.concat([last.stdout, next.stdout]) };
      if (next.code) break;
    }
    return last;
  }
  return {
    adb,
    get,
    set,
    /** The names of the virtual devices. The second one never starts. */
    avds: "INFO    | Storing crashdata in: /tmp\nPixel_9\nBroken_AVD\n",
    /** Every adb command so far. */
    log,
    /** What scrcpy was told, once there were `count` commands. Sending one does not wait for it. */
    async scrcpy(count: number) {
      while (true) {
        const next = recorded.promise;
        const commands = log().flatMap(([tool, , ...rest]) => (tool === "scrcpy" ? [rest] : []));
        if (commands.length >= count) return commands;
        await next;
      }
    },
    record,
    serve,
  };
}

// Compiled and copied as adb and emulator, this is the SDK of apps/workbench/scripts/checks/devices/devices.ts.
if (import.meta.main && process.env.FAKE_ANDROID) {
  const fake = fakeAndroid(process.env.FAKE_ANDROID);
  const args = process.argv.slice(2);
  if (/^emulator/.test(process.env.FAKE_TOOL ?? basename(process.execPath))) {
    if (args[0] === "-list-avds") process.stdout.write(fake.avds);
    else {
      fake.record(["emulator", ...args]);
      if (args[1] === "Broken_AVD") {
        console.error("INFO    | Android emulator version 36\nPANIC: Broken AVD system path.");
        process.exit(1);
      }
      fake.set("running", args[1]);
      await Bun.sleep(1500);
      fake.set("booted", "1");
      // It ends when it is killed over adb, and by itself in case the check never does that.
      for (const end = Date.now() + 180000; fake.get("running") && Date.now() < end;)
        await Bun.sleep(100);
    }
  } else if (args.at(-1)?.includes("app_process")) {
    process.stderr.write(await fake.serve(args).ended);
  } else {
    const { code, stdout, stderr } = fake.adb(args);
    process.stdout.write(stdout);
    process.stderr.write(stderr);
    process.exitCode = code;
  }
}
