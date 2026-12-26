import { expect, test } from "bun:test";
import { createDevices, type Devices } from "./host";
import type { Machine } from "./run";

const id = "ios:test";

/** Hold a fake command until the test allows it to complete. */
function barrier() {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  return {
    entered: entered.promise,
    release: release.resolve,
    wait() {
      entered.resolve();
      return release.promise;
    },
  };
}

function simulator(state: "Shutdown" | "Booted", holds: Record<string, ReturnType<typeof barrier>>) {
  const events: string[] = [];
  const devices = createDevices({
    log: "unused",
    machine: {
      probe: async () => ({ platform: "darwin", tools: { serveSim: "helper" } }),
      async run(args) {
        const command = args[0] === "helper" ? args[1] : args[2];
        if (command !== "list") events.push(command);
        if (holds[command]) {
          await holds[command].wait();
          events.push(command + " finished");
        }
        const result =
          command === "list"
            ? { devices: { "runtime.iOS-18-1": [{ udid: "test", name: "Phone", state }] } }
            : { running: false, port: 1234, streamUrl: "http://localhost/helper/test" };
        return { code: 0, stdout: Buffer.from(JSON.stringify(result)), stderr: "" };
      },
      async forward() {
        events.push("forward");
        throw Error("Unexpected connection");
      },
    },
  });
  devices.configure({ devices: true, agentDevices: false });
  return { devices, events };
}

function closeTwice(devices: Devices, events: string[]) {
  return Promise.all([
    devices.close().then(() => events.push("closed")),
    devices.close().then(() => events.push("closed")),
  ]);
}

// Give an incorrectly early close a full turn to resolve while the command is still held.
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

test("both close calls wait for a shared late boot and its single shutdown", async () => {
  const boot = barrier();
  const shutdown = barrier();
  const { devices, events } = simulator("Shutdown", { boot, shutdown });
  const opening = Promise.allSettled([devices.openDevice("one", id), devices.openDevice("two", id)]);
  await boot.entered;
  const closing = closeTwice(devices, events);
  await nextTurn();
  boot.release();
  await shutdown.entered;
  await nextTurn();
  shutdown.release();
  await closing;
  expect((await opening).map((result) => result.status)).toEqual(["rejected", "rejected"]);
  expect(events).toEqual(["boot", "boot finished", "shutdown", "shutdown finished", "closed", "closed"]);
});

test("closing during a shared helper probe prevents detach and waits for the probe", async () => {
  const probe = barrier();
  const { devices, events } = simulator("Booted", { "--list": probe });
  await devices.look();
  const pending = Promise.allSettled([devices.video(id), devices.act(id, { type: "key", key: "home" })]);
  await probe.entered;
  const closing = closeTwice(devices, events);
  await nextTurn();
  probe.release();
  await closing;
  expect((await pending).map((result) => result.status)).toEqual(["rejected", "rejected"]);
  expect(events).toEqual(["--list", "--list finished", "closed", "closed"]);
});

test("closing during detach waits for the helper to start and then for its kill", async () => {
  const detach = barrier();
  const kill = barrier();
  const { devices, events } = simulator("Booted", { "--detach": detach, "--kill": kill });
  await devices.look();
  const pending = Promise.allSettled([devices.video(id)]);
  await detach.entered;
  const closing = closeTwice(devices, events);
  await nextTurn();
  detach.release();
  await kill.entered;
  await nextTurn();
  kill.release();
  await closing;
  expect((await pending)[0].status).toBe("rejected");
  expect(events).toEqual([
    "--list",
    "--detach",
    "--detach finished",
    "--kill",
    "--kill finished",
    "closed",
    "closed",
  ]);
});

test("close joins the active input and discards queued input", async () => {
  const input = barrier();
  const { devices, events } = simulator("Booted", { ui: input });
  await devices.look();
  const first = devices.act(id, { type: "appearance", dark: true });
  await input.entered;
  const second = devices.act(id, { type: "openLink", url: "https://example.com" });
  const pending = Promise.allSettled([first, second]);
  const closing = closeTwice(devices, events);
  await nextTurn();
  input.release();
  await closing;
  expect((await pending)[1].status).toBe("rejected");
  expect(events).toEqual(["ui", "ui finished", "closed", "closed"]);
});

test("closing during the adb probe prevents starting a server", async () => {
  const probe = barrier();
  const events: string[] = [];
  const devices = createDevices({
    log: "unused",
    machine: {
      probe: async () => ({ platform: "linux", tools: { adb: "adb" } }),
      async adbRuns() {
        await probe.wait();
        events.push("probed");
        return false;
      },
      async run(args) {
        events.push(args[1]);
        throw Error("Unexpected command");
      },
    },
  });
  devices.configure({ devices: true, agentDevices: false });
  const listing = devices.look();
  await probe.entered;
  const closing = closeTwice(devices, events);
  await nextTurn();
  probe.release();
  await Promise.all([closing, listing]);
  expect(events).toEqual(["probed", "closed", "closed"]);
});

test("shutdown joins adb startup and cleanup on a machine removed during discovery", async () => {
  const start = barrier();
  const stop = barrier();
  const events: string[] = [];
  const remote: Machine = {
    probe: async () => ({ platform: "linux", tools: { adb: "adb" } }),
    adbRuns: async () => false,
    async run(args) {
      events.push(args[1]);
      if (args[1] === "start-server") await start.wait();
      if (args[1] === "kill-server") await stop.wait();
      events.push(args[1] + " finished");
      return { code: 0, stdout: Buffer.alloc(0), stderr: "" };
    },
    forward: async (port) => ({ port, stop() {} }),
    place: async (path) => path,
    launch: () => () => {},
    start() {
      throw Error("Unexpected helper");
    },
  };
  const devices = createDevices({
    log: "unused",
    machine: { probe: async () => ({ platform: "linux", tools: {} }) },
    reach: () => remote,
  });
  const on = { devices: true, agentDevices: false };
  devices.configure({ ...on, deviceMachines: [{ id: "remote", name: "Remote" }] });
  const listing = devices.look();
  await start.entered;
  devices.configure(on);
  const closing = closeTwice(devices, events);
  await nextTurn();
  start.release();
  await stop.entered;
  await nextTurn();
  stop.release();
  await Promise.all([closing, listing]);
  expect(events).toEqual([
    "start-server",
    "start-server finished",
    "kill-server",
    "kill-server finished",
    "closed",
    "closed",
  ]);
});
