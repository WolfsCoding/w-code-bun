import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validMachines, videoChunks } from ".";
import { fakeAndroid, phone } from "./fixtures/fake-android";
import { fakeMac } from "./fixtures/fake-mac";
import { fakeStudio, sh } from "./fixtures/fake-ssh";
import { createDevices, type Devices } from "./host";
import { sshMachine } from "./ssh";

const target = "ada@studio";
const pixel = "avd:Pixel_9@" + target;
let dir: string;
let studio: Awaited<ReturnType<typeof fakeStudio>>;
let fake: ReturnType<typeof fakeAndroid>;
let devices: Devices;
const on = (...ids: string[]) => ({
  devices: true,
  agentDevices: true,
  deviceMachines: ids.map((id) => ({ id, name: "Studio" })),
});
const settled = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: Error) => error.message,
  );

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "wcb-ssh-"));
  studio = await fakeStudio(dir);
  fake = fakeAndroid(join(dir, "android"));
  await Bun.write(join(dir, "scrcpy-server"), "the server");
  devices = createDevices({
    log: join(dir, "emulator.log"),
    env: { PATH: "" },
    platform: "linux",
    scrcpy: join(dir, "scrcpy-server"),
    reach: (id) => sshMachine(id, studio.ssh),
    interval: 50,
  });
});
afterEach(async () => {
  fake.set("running", "");
  await devices.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test.skipIf(!sh)("whatever a command holds arrives there as it is", async () => {
  const machine = sshMachine(target, studio.ssh);
  const words = ["it's", 'a "b" $HOME `id`', "\\n %s", "日本 👍", "", "-n", "a\nb"];
  const { stdout, code } = await machine.run(["printf", "[%s]", ...words]);
  expect(stdout.toString()).toBe(words.map((word) => `[${word}]`).join(""));
  expect(code).toBe(0);
  expect((await machine.run(["sh", "-c", "echo no >&2; exit 3"])).code).toBe(3);
});

test.skipIf(!sh)(
  "a phone on another machine is listed, filmed and typed on",
  async () => {
    devices.configure(on(target));
    await devices.look();
    const id = `phone:${phone}@${target}`;
    expect(devices.state().devices).toContainEqual(
      expect.objectContaining({ id, name: "SM-S911B", state: "running", machine: target }),
    );
    expect(devices.state().machines).toEqual([{ id: target, name: "Studio", listed: true }]);
    const reader = (await devices.video(id)).getReader();
    expect((await reader.read()).value?.[4]).toBe(videoChunks.key);
    await devices.act(id, { type: "text", text: "Grüße 日本" });
    await fake.scrcpy(1);
    expect(fake.get(phone + ".text")).toBe("Grüße 日本");
    expect(await Bun.file(join(studio.home, ".w-code-bun/devices/scrcpy-server")).text()).toBe(
      "the server",
    );
    await reader.cancel();
    // Without video, pictures come through the shell unharmed.
    const png = await devices.screenshot(id);
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.subarray(-8, -4).toString()).toBe("IEND");
  },
  30000,
);

test.skipIf(!sh)(
  "an emulator there starts, says why it cannot, and ends with W Code",
  async () => {
    devices.configure(on(target));
    expect(await settled(devices.openDevice("a", "avd:Broken_AVD@" + target))).toContain(
      "PANIC: Broken AVD system path.",
    );
    await devices.openDevice("a", pixel);
    expect(devices.find(pixel)?.state).toBe("running");
    await devices.close();
    expect(fake.get("running")).toBe("");
    expect(fake.log()).toContainEqual(["adb", "kill-server"]);
  },
  30000,
);

test.skipIf(!sh)("a machine that cannot be reached says why, and the others go on", async () => {
  devices.configure(on("away", "stranger@studio", "windows", target));
  await devices.look();
  const { machines, listed } = devices.state();
  expect(listed).toBe(true);
  expect(machines.map(({ problem }) => problem)).toEqual([
    "Could not reach away over SSH.",
    "stranger@studio did not accept your SSH login. It has to work without a password prompt, so add a key to your SSH agent first.",
    "windows has no POSIX shell. Devices over SSH need a Mac or Linux there.",
    undefined,
  ]);
  expect(devices.find("phone:" + phone + "@" + target)?.state).toBe("running");
});

test.skipIf(!sh)("a machine is reached only while devices are on, and is let go", async () => {
  devices.configure({ ...on(target), devices: false });
  await devices.look();
  expect(await settled(devices.methods.testDeviceMachine(target))).toContain("turned off");
  expect(await studio.logins()).toEqual([]);
  devices.configure(on(target));
  expect(await devices.methods.testDeviceMachine(target)).toBe(
    "Connected. It has Android tools and the Android Emulator.",
  );
  expect(await settled(devices.methods.testDeviceMachine("-oProxyCommand=x"))).toContain("ada@studio");
  await devices.openDevice("a", `phone:${phone}@${target}`);
  devices.configure(on());
  expect(devices.state()).toMatchObject({ machines: [], open: {} });
  expect(devices.state().devices.filter((device) => device.machine)).toEqual([]);
});

test("a simulator on another Mac is used like one here", async () => {
  const mac = fakeMac();
  devices = createDevices({
    log: join(dir, "emulator.log"),
    env: { PATH: "" },
    platform: "win32",
    reach: () => ({
      ...mac.machine,
      probe: async () => ({ platform: "darwin", tools: { serveSim: "serve-sim" } }),
      adbRuns: async () => false,
      launch: () => () => {},
    }),
    interval: 1,
  });
  devices.configure(on("mini"));
  const id = "ios:A-1@mini";
  await devices.openDevice("a", id);
  await devices.act(id, { type: "text", text: "Hi" });
  expect(mac.text).toBe("Hi");
  await devices.close();
  expect(mac.state).toBe("Shutdown");
});

test("only addresses ssh cannot misread are machines", () => {
  const all = (...ids: string[]) => validMachines(ids.map((id) => ({ id, name: "A" })));
  expect(all("studio", "ada@studio:2222", "ada.l@10.0.0.4")).toBe(true);
  for (const id of ["", "-oProxyCommand=x", "a@-b", "a b", "a;b", "a@b@c", "[::1]"])
    expect(all(id)).toBe(false);
  expect(all("studio", "studio")).toBe(false);
  expect(validMachines([{ id: "studio", name: " " }])).toBe(false);
});
