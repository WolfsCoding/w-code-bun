import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actionProblem, videoChunks, type DeviceAction } from ".";
import { typing } from "./android";
import { fakeAndroid, phone, shellWords } from "./fixtures/fake-android";
import { createDevices, type Devices } from "./host";
import { thisComputer, type Output, type Run } from "./run";
import { deviceTools } from "./tools";

let dir: string;
let fake: ReturnType<typeof fakeAndroid>;
let devices: Devices;
/** The ends of the servers that ran on the devices. */
let serving: Promise<string>[] = [];
const signal = new AbortController().signal;
const pixel = "avd:Pixel_9";

function start(run: Run, platform: NodeJS.Platform = "win32") {
  return createDevices({
    log: join(dir, "emulator.log"),
    // No adb server answers on port 1, so W Code starts one.
    env: { ANDROID_HOME: join(dir, "sdk"), ANDROID_ADB_SERVER_PORT: "1", PATH: "" },
    platform,
    machine: {
      ...thisComputer,
      run,
      start([, ...args]) {
        const server = fake.serve(args);
        serving.push(server.ended);
        return server;
      },
    },
    scrcpy: "scrcpy-server",
    interval: 1,
  });
}
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wcb-devices-"));
  for (const tool of ["platform-tools/adb", "emulator/emulator"]) {
    await mkdir(join(dir, "sdk", tool, ".."), { recursive: true });
    await Bun.write(join(dir, "sdk", tool + ".exe"), "");
  }
  serving = [];
  fake = fakeAndroid(join(dir, "state"));
  fake.set("running", "Pixel_9");
  fake.set("booted", "1");
  devices = start(async ([program, ...args]) =>
    program.endsWith("adb.exe")
      ? fake.adb(args)
      : { code: 0, stdout: Buffer.from(fake.avds), stderr: "" },
  );
});
afterEach(async () => {
  await devices.close();
  await Promise.all(serving);
  await rm(dir, { recursive: true, force: true });
});
const on = { devices: true, agentDevices: true };
const sent = () =>
  fake.log().flatMap(([, s, , shell, line]) => (s === "-s" && shell === "shell" ? [line] : []));

test("text arrives on the device as it was typed", () => {
  for (const text of ['it\'s 100%sure & "ok"; $HOME', "a b\nc", "%s", "-5 *"]) {
    const typed = shellWords(typing(text))
      .map((words) => (words[1] === "text" ? words[2].replaceAll("%s", " ") : "\n"))
      .join("");
    expect(typed).toBe(text);
  }
});

test("nothing runs before devices are turned on", async () => {
  await devices.look();
  expect(() => devices.frame(pixel)).toThrow("turned off");
  expect(fake.log()).toEqual([]);
  devices.configure(on);
  expect(fake.log()).toEqual([]);
});

test("lists emulators, phones and why the others cannot be used", async () => {
  devices.configure(on);
  await devices.look();
  const { devices: list, missing } = devices.state();
  expect(
    list.map(({ id, name, version, physical, state }) => [id, name, version, physical, state]),
  ).toEqual([
    [pixel, "Pixel 9", "Android 16", false, "running"],
    ["phone:" + phone, "SM-S911B", "Android 14", true, "running"],
    ["phone:9A231FFAZ", "9A231FFAZ", "Android", true, "unavailable"],
    ["avd:Broken_AVD", "Broken AVD", "Android", false, "stopped"],
  ]);
  expect(list[2].note).toContain("allow USB debugging");
  expect(missing).toEqual([
    { platform: "ios", reason: "iOS simulators need a Mac with Xcode. They can't run on Windows." },
  ]);
});

test("says what to install when the Android tools are missing", async () => {
  await rm(join(dir, "sdk"), { recursive: true });
  devices.configure(on);
  await devices.look();
  expect(devices.state().missing[0].reason).toContain("Android tools were not found");
});

test("positions follow the screen, also after it was turned", async () => {
  devices.configure(on);
  await devices.look();
  await devices.act(pixel, { type: "tap", x: 500, y: 1000 });
  expect(sent()).toContain("input tap 270 1169");
  await devices.act(pixel, { type: "rotate", to: "landscape" });
  await devices.act(pixel, { type: "tap", x: 500, y: 1000 });
  expect(sent()).toContain("input tap 585 539");
  // A phone has no sensor to set, so its rotation is locked in place.
  await devices.act("phone:" + phone, { type: "rotate", to: "landscapeRight" });
  expect(sent()).toContain("cmd window user-rotation lock 3");
});

test("actions that arrive together are sent one after another", async () => {
  devices.configure(on);
  await devices.look();
  await Promise.all(["one ", "two ", "three"].map((text) => devices.act(pixel, { type: "text", text })));
  expect(fake.get("emulator-5554.text")).toBe("one two three");
});

/** Reads the parts of a live video one by one. */
async function film(id: string) {
  const reader = (await devices.video(id)).getReader();
  return {
    async next() {
      const { done, value } = await reader.read();
      if (done) return;
      const view = new DataView(value.buffer, value.byteOffset);
      expect(value.length).toBe(5 + view.getUint32(0));
      return { kind: value[4], data: value.subarray(5) };
    },
    end: () => reader.cancel(),
  };
}
const servers = () => sent().filter((line) => line.includes("app_process")).length;

test("live video begins with a whole picture and goes on when the screen changes", async () => {
  devices.configure(on);
  await devices.look();
  const first = await film(pixel);
  const start = await first.next();
  expect(start?.kind).toBe(videoChunks.key);
  // Its settings come first, so a decoder can begin here.
  expect([...start!.data.subarray(0, 5)]).toEqual([0, 0, 0, 1, 0x67]);
  await devices.act(pixel, { type: "touch", phase: "down", x: 500, y: 500 });
  let part = await first.next();
  while (part?.kind === videoChunks.key) part = await first.next();
  expect(part?.kind).toBe(videoChunks.delta);
  await devices.act(pixel, { type: "touch", phase: "up", x: 500, y: 250 });
  expect(await fake.scrcpy(2)).toEqual([
    ["down", "272", "584"],
    ["up", "272", "292"],
  ]);
  // Who comes later gets a whole picture first, from the same server.
  const second = await film(pixel);
  expect((await second.next())?.kind).toBe(videoChunks.key);
  expect(servers()).toBe(1);
  await first.end();
  await devices.act(pixel, { type: "tap", x: 0, y: 0 });
  expect((await fake.scrcpy(3))[2]).toEqual(["down", "0", "0"]);
  await second.end();
  await expect(devices.act(pixel, { type: "touch", phase: "down", x: 1, y: 1 })).rejects.toThrow(
    "live picture ended",
  );
});

test("any text can be typed, with live video and without", async () => {
  devices.configure(on);
  await devices.look();
  await devices.act(pixel, { type: "text", text: "Grüße\n" });
  await devices.act(pixel, { type: "text", text: "plain " });
  const video = await film(pixel);
  await devices.act(pixel, { type: "text", text: "日本 👍🏽 é" });
  await devices.act(pixel, { type: "text", text: "né~e" });
  await devices.act(pixel, { type: "key", key: "delete" });
  // Without a video, the server only stays for the text.
  expect((await fake.scrcpy(5)).map(([kind]) => kind)).toEqual([
    ...["paste", "ended"],
    ...["paste", "text", "key"],
  ]);
  expect(fake.get("emulator-5554.text")).toBe("Grüße\nplain 日本 👍🏽 éné~");
  await video.end();
});

test("a device that cannot send video says why, and still takes pictures and plain text", async () => {
  fake.set("noVideo", "1");
  devices.configure(on);
  await devices.look();
  await expect(devices.video(pixel)).rejects.toThrow("Could not create the encoder");
  await expect(devices.act(pixel, { type: "text", text: "ü" })).rejects.toThrow("encoder");
  await devices.act(pixel, { type: "text", text: "u" });
  expect(fake.get("emulator-5554.text")).toBe("u");
  expect((await devices.frame(pixel)).subarray(1, 4).toString()).toBe("PNG");
});

test("settings are read back from the device", async () => {
  devices.configure(on);
  await devices.look();
  const actions: DeviceAction[] = [
    { type: "appearance", dark: true },
    { type: "textSize", size: "xlarge" },
    { type: "reduceMotion", on: true },
    { type: "network", on: false },
    { type: "launch", app: "com.example.maps" },
  ];
  for (const action of actions) await devices.act(pixel, action);
  expect(await devices.methods.deviceDetail(pixel)).toEqual({
    app: "com.example.maps",
    dark: true,
    textSize: "xlarge",
    reduceMotion: true,
    network: false,
  });
});

test("a refused action says why in plain words", async () => {
  devices.configure(on);
  await devices.look();
  const refused = (action: DeviceAction) => devices.act(pixel, action).catch((error) => error.message);
  expect(await refused({ type: "openLink", url: "nothing://x" })).toBe(
    "No app on the device opens this link.",
  );
  expect(await refused({ type: "launch", app: "com.example.missing" })).toContain("is not installed");
  // Photos has two names, of which this device knows one.
  await devices.act(pixel, {
    type: "permission",
    app: "com.example.shop",
    permission: "photos",
    grant: true,
  });
  expect(
    await refused({ type: "permission", app: "com.example.missing", permission: "camera", grant: true }),
  ).toContain("not installed");
  fake.set("emulator-5554.refuses", "1");
  expect(await refused({ type: "key", key: "home" })).toContain("USB debugging (Security settings)");
});

test("malformed actions never reach a device", () => {
  const bad = [
    { type: "tap", x: 1001, y: 0 },
    { type: "tap", x: "1; reboot", y: 0 },
    { type: "text", text: "\x1b[A" },
    { type: "text", text: "\ud83d" },
    { type: "touch", phase: "toString", x: 0, y: 0 },
    { type: "key", key: "power" },
    { type: "launch", app: "com.example.app; reboot" },
    { type: "openLink", url: "not a link" },
    { type: "location", latitude: 91, longitude: 0 },
    { type: "rotate", to: "toString" },
    { type: "reboot" },
    null,
  ];
  for (const action of bad) expect(actionProblem(action as DeviceAction)).toBeString();
});

test("turning an emulator off takes it out of the threads that show it", async () => {
  devices.configure(on);
  await devices.openDevice("a", pixel);
  await devices.openDevice("b", "phone:" + phone);
  await devices.methods.stopDevices([pixel]);
  expect(devices.find(pixel)?.state).toBe("stopped");
  expect(Object.keys(devices.state().open)).toEqual(["b"]);
  await expect(devices.methods.stopDevices(["phone:" + phone])).rejects.toThrow(
    "does not turn off a phone",
  );
});

test("a thread has several devices open and shows one of them, or the list", async () => {
  devices.configure(on);
  const { openDevice, closeDevice, listDevices, stopDevices } = devices.methods;
  const second = "phone:" + phone;
  const open = () => {
    const { tabs = [], shown } = devices.state().open.a ?? {};
    return [tabs.map((tab) => tab.id), shown];
  };
  await openDevice("a", pixel);
  await openDevice("a", second);
  expect(open()).toEqual([[pixel, second], second]);
  await openDevice("a", pixel);
  expect(open()).toEqual([[pixel, second], pixel]);
  await closeDevice("a", pixel);
  expect(open()).toEqual([[second], second]);
  await openDevice("a", pixel);
  await closeDevice("a", second);
  expect(open()).toEqual([[pixel], pixel]);
  await openDevice("a", second);
  await listDevices("a");
  expect(open()).toEqual([[pixel, second], undefined]);
  await openDevice("a", pixel);
  await stopDevices([pixel]);
  expect(open()).toEqual([[second], undefined]);
  await closeDevice("a");
  expect(open()).toEqual([[], undefined]);
});

test("turning devices off stops the adb server W Code started, and only what it started", async () => {
  devices.configure(on);
  await devices.openDevice("a", pixel);
  const off = devices.methods.devices(devices.state().version);
  devices.configure({ devices: false, agentDevices: false });
  expect((await off).enabled).toBe(false);
  await devices.close();
  const commands = fake.log().map((command) => command.slice(1).join(" "));
  expect(commands).toContain("start-server");
  expect(commands).toContain("kill-server");
  expect(commands.some((command) => command.includes("emu kill"))).toBe(false);
});

test("agents work on the devices their own thread has open", async () => {
  const tools = new Map(deviceTools(devices).map((tool) => [tool.name, tool]));
  const call = (name: string, args = {}, thread = "a") =>
    tools.get(name)!.run(args, { thread }, signal) as Promise<never>;
  expect(tools.get("device_list")!.offered()).toBe(false);
  devices.configure(on);
  expect(tools.get("device_list")!.offered()).toBe(true);
  expect(await call("device_list")).toMatchObject({ open: [], shown: null });
  await expect(call("device_screenshot", { device: pixel })).rejects.toThrow("Call device_open first");
  await call("device_open", { device: pixel });
  expect(devices.state().open).toEqual({ a: { tabs: [{ id: pixel, agent: true }], shown: pixel } });
  await call("device_open", { device: "phone:" + phone });
  expect(await call("device_list")).toMatchObject({
    open: [pixel, "phone:" + phone],
    shown: "phone:" + phone,
  });
  await expect(call("device_act", { device: pixel, action: "key", text: "home" }, "b")).rejects.toThrow(
    "not open in your thread",
  );
  expect(await call("device_snapshot", { device: pixel })).toBe(
    [
      '500,201 EditText "Search & find" id=search clickable focused',
      "500,252 EditText id=pin clickable password",
      '278,308 Button "Buy" id=buy clickable',
    ].join("\n") as never,
  );
  await call("device_act", { device: pixel, action: "tap", x: 278, y: 308 });
  expect(sent()).toContain("input tap 150 360");
  await expect(call("device_act", { device: pixel, action: "tap" })).rejects.toThrow("0 to 1000");
  const picture = (await call("device_screenshot", { device: pixel })) as Output & {
    content: { type: string; data: string }[];
  };
  expect(Buffer.from(picture.content[0].data, "base64").subarray(1, 4).toString()).toBe("PNG");
  await call("device_close", { device: pixel });
  expect(await call("device_list")).toMatchObject({ open: ["phone:" + phone] });
});

test("a phone needs a yes in every mode but Full access", () => {
  for (const { name, effect } of deviceTools(devices)) {
    if (typeof effect === "string") expect([name, effect]).toEqual([name, "read"]);
    else
      expect([name, effect({ device: pixel }), effect({ device: "phone:" + phone })]).toEqual([
        name,
        "app",
        "outside",
      ]);
  }
});

test("simulators are listed, shown and set up with Xcode's tools on a Mac", async () => {
  const commands: string[] = [];
  let state = "Shutdown";
  const mac = start(async (command) => {
    const line = command.join(" ");
    commands.push(line);
    if (line.includes("list devices")) {
      const phone = { udid: "A-1", name: "iPhone 17", state };
      const tv = { udid: "T-1", name: "Apple TV", state };
      const runtime = "com.apple.CoreSimulator.SimRuntime.";
      const list = { devices: { [runtime + "iOS-26-1"]: [phone], [runtime + "tvOS-26-1"]: [tv] } };
      return { code: 0, stdout: Buffer.from(JSON.stringify(list)), stderr: "" };
    }
    if (line.includes(" boot ")) state = "Booted";
    if (line.includes(" shutdown ")) state = "Shutdown";
    return { code: 0, stdout: Buffer.from("light"), stderr: "" };
  }, "darwin");
  mac.configure(on);
  await mac.openDevice("a", "ios:A-1");
  expect(mac.state().devices).toMatchObject([
    { id: "ios:A-1", name: "iPhone 17", version: "iOS 26.1", state: "running" },
  ]);
  await mac.act("ios:A-1", { type: "openLink", url: "https://example.com" });
  expect(commands).toContain("xcrun simctl openurl A-1 https://example.com");
  expect(mac.state().devices[0].usable).toBe(false);
  expect(mac.state().missing.at(-1)?.reason).toContain("npm install -g serve-sim");
  await expect(mac.act("ios:A-1", { type: "tap", x: 1, y: 1 })).rejects.toThrow("install serve-sim");
  await mac.frame("ios:A-1");
  expect(commands).toContain("xcrun simctl io A-1 screenshot --type=png -");
  // It has no window, so it ends with W Code.
  await mac.close();
  expect(state).toBe("Shutdown");
});
