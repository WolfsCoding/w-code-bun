import {
  actionProblem,
  videoChunks,
  type Device,
  type DeviceAction,
  type DeviceMethods,
  type DeviceState,
  type OpenDevices,
} from ".";
import { android as androidTools } from "./android";
import { ios as iosTools } from "./ios";
import { thisComputer, type Found, type Listing, type Machine } from "./run";

export type Devices = ReturnType<typeof createDevices>;
type Preferences = { devices: boolean; agentDevices: boolean };

/**
 * The emulators, simulators and phones of this computer. Nothing runs before devices are turned
 * on and a panel or an agent asks for them.
 */
export function createDevices(options: {
  /** Where the emulator started last writes what it says. */
  log: string;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  machine?: Machine;
  /** The server of scrcpy, which W Code brings along. */
  scrcpy?: string;
  /** Milliseconds between two looks at a device that starts or stops. */
  interval?: number;
}) {
  const { env = process.env, platform = process.platform, interval = 1000 } = options;
  const machine = options.machine ?? thisComputer;
  const android = androidTools({ env, platform, machine, scrcpy: options.scrcpy }, options.log);
  const ios = iosTools({ env, platform, machine });
  let preferences: Preferences = { devices: false, agentDevices: false };
  let found: Found[] = [];
  let missing: DeviceState["missing"] = [];
  let listed = false;
  let version = 1;
  let wake = Promise.withResolvers<void>();
  let closed = false;
  /** Looks, starts and stops of the tools, one after another. */
  let work: Promise<unknown> = Promise.resolve();
  const open = new Map<string, OpenDevices>();
  const starting = new Map<string, Promise<void>>();
  const stopping = new Set<string>();
  /** What W Code started. It has no window, so none may stay behind unseen. */
  const ours = new Map<string, () => void>();
  const queues = new Map<string, Promise<unknown>>();
  const frames = new Map<string, Promise<Buffer>>();

  function changed() {
    version++;
    wake.resolve();
    wake = Promise.withResolvers();
  }
  function requireEnabled() {
    if (!preferences.devices || closed) throw Error("Devices are turned off in Settings → Devices.");
  }
  function publicDevice({ driver: _, ...device }: Found): Device {
    if (stopping.has(device.id) && device.state !== "stopped") return { ...device, state: "stopping" };
    if (starting.has(device.id) && device.state === "stopped") return { ...device, state: "starting" };
    return device;
  }
  const state = (): DeviceState => ({
    version,
    enabled: preferences.devices,
    listed,
    devices: found.map(publicDevice),
    missing,
    open: Object.fromEntries(open),
  });
  const find = (id: string) => found.find((device) => device.id === id);
  /** Takes the device out of the thread, which then shows `next`, or the list without one. */
  function drop(thread: string, id: string, next?: string) {
    const { tabs, shown } = open.get(thread) ?? { tabs: [] };
    const left = tabs.filter((tab) => tab.id !== id);
    if (left.length) open.set(thread, { tabs: left, shown: shown === id ? next : shown });
    else open.delete(thread);
  }

  function look() {
    const next = work.then(async () => {
      if (!preferences.devices || closed) return;
      const unlisted = (error: unknown): Listing => ({
        devices: [],
        missing: error instanceof Error ? error.message : String(error),
      });
      const [phones, simulators] = await Promise.all([
        android.list().catch(unlisted),
        ios.list().catch(unlisted),
      ]);
      const before = JSON.stringify(state());
      found = [...phones.devices, ...simulators.devices];
      missing = [
        ...(phones.missing ? [{ platform: "android" as const, reason: phones.missing }] : []),
        ...(simulators.missing ? [{ platform: "ios" as const, reason: simulators.missing }] : []),
      ];
      listed = true;
      for (const [thread, { tabs }] of open)
        for (const { id } of tabs) {
          const device = find(id);
          const now = device && publicDevice(device).state;
          if (now !== "running" && now !== "starting") drop(thread, id);
        }
      if (JSON.stringify(state()) !== before) changed();
    });
    work = next;
    return next;
  }
  // The app can exit right after its window closed, so every command starts before the first wait.
  function shutdown() {
    const ends: unknown[] = [...ours].map(([id, kill]) => {
      const driver = find(id)?.driver;
      return driver ? driver.stop({ leaving: true }) : kill();
    });
    ours.clear();
    return Promise.allSettled([...ends, android.close(), ios.close()]);
  }
  function running(id: string) {
    requireEnabled();
    const device = find(id);
    if (!device) throw Error("Unknown device. Refresh the list.");
    if (device.state !== "running" || stopping.has(id) || !device.driver)
      throw Error(device.note ?? device.name + " is not running.");
    return { device, driver: device.driver };
  }
  /** A call that fails may mean the device is gone, so the list is read again. */
  async function guarded<T>(call: Promise<T>) {
    try {
      return await call;
    } catch (error) {
      void look();
      throw error;
    }
  }
  async function start(device: Found) {
    let failure: string | undefined;
    if (device.state === "stopped") {
      if (device.platform === "android") {
        const kill = android.boot(device.id, (reason) => (failure = reason));
        ours.set(device.id, kill);
      } else {
        await ios.boot(device.id);
        ours.set(device.id, () => {});
      }
    }
    const end = Date.now() + 180000;
    while (true) {
      await look();
      requireEnabled();
      const now = find(device.id);
      if (now?.state === "running") return;
      if (!now) throw Error(device.name + " was disconnected.");
      if (failure) {
        ours.delete(device.id);
        throw Error(failure);
      }
      if (Date.now() > end) throw Error(device.name + " did not start within three minutes.");
      await Bun.sleep(interval);
    }
  }
  async function openDevice(thread: string, id: string, agent = false) {
    requireEnabled();
    if (typeof thread !== "string" || !thread) throw Error("Unknown thread");
    if (!find(id)) await look();
    const device = find(id);
    if (!device) throw Error("Unknown device. Refresh the list.");
    if (device.state === "unavailable") throw Error(device.note);
    if (stopping.has(id)) throw Error(device.name + " is turning off.");
    const tabs = open.get(thread)?.tabs ?? [];
    const entry = tabs.find((tab) => tab.id === id) ?? { id, agent };
    open.set(thread, { tabs: tabs.includes(entry) ? tabs : [...tabs, entry], shown: id });
    if (device.state !== "running" && !starting.has(id))
      starting.set(
        id,
        start(device).finally(() => {
          starting.delete(id);
          changed();
        }),
      );
    changed();
    try {
      await starting.get(id);
    } catch (error) {
      if (open.get(thread)?.tabs.includes(entry)) drop(thread, id);
      changed();
      throw error;
    }
  }
  async function stop(id: string) {
    const { device, driver } = running(id);
    if (device.physical) throw Error("W Code does not turn off a phone.");
    stopping.add(id);
    changed();
    try {
      await driver.stop();
      const end = Date.now() + 60000;
      while (true) {
        await look();
        const now = find(id)?.state;
        if (!now || now === "stopped") break;
        if (Date.now() > end) throw Error(device.name + " did not turn off.");
        await Bun.sleep(interval);
      }
      ours.delete(id);
    } finally {
      stopping.delete(id);
      changed();
    }
  }
  function act(id: string, action: DeviceAction) {
    const { driver } = running(id);
    const problem = actionProblem(action);
    if (problem) throw Error(problem);
    // Two fingers on one screen would mix their gestures up.
    const next = (queues.get(id) ?? Promise.resolve()).then(() => driver.act(action));
    queues.set(
      id,
      next.catch(() => {}),
    );
    return guarded(next);
  }

  const methods: {
    [M in keyof DeviceMethods]: (
      ...args: Parameters<DeviceMethods[M]>
    ) => Promise<ReturnType<DeviceMethods[M]>>;
  } = {
    async devices(seen) {
      while (version === seen && !closed) await wake.promise;
      return state();
    },
    async refreshDevices() {
      requireEnabled();
      await look();
      return true;
    },
    async openDevice(thread, id) {
      await openDevice(thread, id);
      return true;
    },
    async listDevices(thread) {
      const { tabs, shown } = open.get(thread) ?? { tabs: [] };
      if (!shown) return true;
      open.set(thread, { tabs });
      changed();
      return true;
    },
    async closeDevice(thread, id) {
      const tabs = open.get(thread)?.tabs;
      if (!tabs) return true;
      if (id) {
        const at = tabs.findIndex((tab) => tab.id === id);
        drop(thread, id, (tabs[at + 1] ?? tabs[at - 1])?.id);
      } else open.delete(thread);
      changed();
      return true;
    },
    async stopDevices(ids) {
      if (!Array.isArray(ids)) throw Error("Unknown device");
      const results = await Promise.allSettled(ids.map(stop));
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
      return true;
    },
    async deviceAction(id, action) {
      await act(id, action);
      return true;
    },
    async deviceDetail(id) {
      return running(id).driver.detail();
    },
  };
  return {
    methods,
    state,
    look,
    act,
    openDevice,
    closeDevice: methods.closeDevice,
    find: (id: string) => {
      const device = find(id);
      return device && publicDevice(device);
    },
    /** Whether agents may use devices. */
    forAgents: () => preferences.devices && preferences.agentDevices && !closed,
    /** The screen as a PNG. Views that ask at the same time share one picture. */
    frame(id: string) {
      const { driver } = running(id);
      let frame = frames.get(id);
      if (!frame) {
        frame = guarded(driver.screenshot()).finally(() => frames.delete(id));
        frames.set(id, frame);
      }
      return frame;
    },
    /** The screen as it changes. Each part is its length in four bytes, its kind and the video. */
    async video(id: string) {
      const { driver } = running(id);
      if (!driver.watch) throw Error("This device has no live video.");
      let stream!: ReadableStreamDefaultController<Uint8Array>;
      let leave = () => {};
      let over = false;
      const body = new ReadableStream<Uint8Array>(
        {
          start: (controller) => void (stream = controller),
          cancel() {
            over = true;
            leave();
          },
        },
        new ByteLengthQueuingStrategy({ highWaterMark: 8 * 1024 * 1024 }),
      );
      function end() {
        if (over) return;
        over = true;
        leave();
        stream.close();
      }
      const watching = driver.watch({
        chunk(kind, data) {
          if (over) return;
          // A page that falls this far behind starts again with a new picture.
          if (stream.desiredSize! < 0) return end();
          const part = new Uint8Array(5 + data.length);
          new DataView(part.buffer).setUint32(0, data.length);
          part[4] = videoChunks[kind];
          part.set(data, 5);
          stream.enqueue(part);
        },
        ended: end,
      });
      leave = await guarded(watching);
      if (over) leave();
      return body;
    },
    screenshot: (id: string) => guarded(running(id).driver.screenshot()),
    tree: (id: string) => running(id).driver.tree(),
    configure({ devices, agentDevices }: Preferences) {
      const was = preferences.devices;
      preferences = { devices, agentDevices };
      if (was === devices) return;
      if (!devices) {
        work = work.then(shutdown).then(() => {
          if (preferences.devices) return;
          found = [];
          missing = [];
          listed = false;
          changed();
        });
        open.clear();
      }
      changed();
    },
    async close() {
      if (closed) return;
      closed = true;
      wake.resolve();
      await shutdown();
    },
  };
}
