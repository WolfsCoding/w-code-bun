import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { videoChunks } from ".";
import { fakeMac } from "./fixtures/fake-mac";
import { createDevices, type Devices } from "./host";

const id = "ios:A-1";
let dir: string;
let mac: ReturnType<typeof fakeMac>;
let devices: Devices;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wcb-simulator-"));
  await Bun.write(join(dir, process.platform === "win32" ? "serve-sim.exe" : "serve-sim"), "", {
    mode: 0o755,
  });
  mac = fakeMac();
  devices = createDevices({
    log: join(dir, "emulator.log"),
    env: { PATH: dir, ANDROID_ADB_SERVER_PORT: "1" },
    platform: "darwin",
    machine: mac.machine,
    interval: 1,
  });
  devices.configure({ devices: true, agentDevices: true });
  await devices.openDevice("a", id);
});
afterEach(async () => {
  await devices.close();
  mac.end();
  await rm(dir, { recursive: true, force: true });
});

/** Bun 1.4.3 crashes when `expect().rejects` waits right after a WebSocket message. */
const problem = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: Error) => error.message,
  );

/** Reads the video until a part `is` there. */
async function film() {
  const reader = (await devices.video(id)).getReader();
  return {
    async until(is: (kind: number, data: Uint8Array) => boolean) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) throw Error("The video ended");
        if (is(value[4], value.subarray(5))) return value.subarray(5);
      }
    },
    end: () => reader.cancel(),
  };
}

test("a simulator is filmed and begins with a whole picture", async () => {
  const video = await film();
  const start = await video.until((kind) => kind === videoChunks.key);
  // Settings and picture have start codes, as the page's decoder wants them.
  expect([...start.subarray(0, 8)]).toEqual([0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x1f]);
  expect(Buffer.from(start).includes(Buffer.from([0, 0, 0, 1, 0x68]))).toBe(true);
  expect(Buffer.from(start).includes(Buffer.from([0, 0, 0, 1, 0x65]))).toBe(true);
  await devices.act(id, { type: "touch", phase: "down", x: 500, y: 250 });
  await video.until((kind) => kind === videoChunks.delta);
  await devices.act(id, { type: "touch", phase: "up", x: 500, y: 250 });
  expect(mac.inputs).toEqual(["begin 0.50 0.25", "end 0.50 0.25"]);
  await video.end();
});

test("a finger lands where it points on a turned screen", async () => {
  const video = await film();
  for (const [to, turns, at] of [
    ["landscape", 1, "0.25 0.90"],
    ["portraitUpsideDown", 2, "0.90 0.75"],
    ["landscapeRight", 3, "0.75 0.10"],
    ["portrait", 0, "0.10 0.25"],
  ] as const) {
    await devices.act(id, { type: "rotate", to });
    await video.until((kind, data) => kind === videoChunks.turns && data[0] === turns);
    await devices.act(id, { type: "tap", x: 100, y: 250 });
    expect(mac.inputs.at(-1)).toBe("end " + at);
  }
  await video.end();
});

test("text of any script and keys reach a simulator in order", async () => {
  await Promise.all([
    devices.act(id, { type: "text", text: "It's 1. A\n" }),
    devices.act(id, { type: "text", text: "Grüße 日本 👍🏽" }),
    devices.act(id, { type: "key", key: "delete" }),
    devices.act(id, { type: "text", text: "Ok!" }),
    devices.act(id, { type: "key", key: "home" }),
    devices.act(id, { type: "key", key: "up" }),
  ]);
  expect(mac.text).toBe("It's 1. A\nGrüße 日本 👍Ok!");
  expect(mac.inputs).toEqual(["button home", "key 82"]);
  expect(await problem(devices.act(id, { type: "key", key: "recents" }))).toContain("no such key");
});

test("an input the simulator refuses says why", async () => {
  mac.refuse = "The simulator is locked.";
  expect(await problem(devices.act(id, { type: "tap", x: 1, y: 1 }))).toContain("is locked");
});

test("serve-sim ends with W Code, unless it ran before", async () => {
  await devices.act(id, { type: "tap", x: 1, y: 1 });
  await devices.act(id, { type: "tap", x: 1, y: 1 });
  expect(mac.commands.filter((line) => line.includes("--detach"))).toHaveLength(1);
  await devices.close();
  expect(mac.commands).toContain("serve-sim --kill A-1");

  mac = fakeMac();
  mac.serve();
  mac.state = "Booted";
  devices = createDevices({
    log: join(dir, "emulator.log"),
    env: { PATH: dir, ANDROID_ADB_SERVER_PORT: "1" },
    platform: "darwin",
    machine: mac.machine,
  });
  devices.configure({ devices: true, agentDevices: true });
  await devices.openDevice("a", id);
  await devices.act(id, { type: "tap", x: 1, y: 1 });
  await devices.close();
  expect(mac.commands.filter((line) => /--(detach|kill)/.test(line))).toEqual([]);
});

test("a simulator that was turned off and on is filmed again", async () => {
  const video = await film();
  await video.until((kind) => kind === videoChunks.key);
  mac.end();
  expect(await problem(video.until(() => false))).toContain("ended");
  const again = await film();
  await again.until((kind) => kind === videoChunks.key);
  await again.end();
});
