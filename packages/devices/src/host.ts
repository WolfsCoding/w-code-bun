import { Effect, Exit, Scope } from "effect";
import { dirname, join } from "node:path";
import { cloudPlace, type CloudConfig } from "./cloud";
import { localTools } from "./localTools";
import { deviceToolchain } from "./toolchain";
import { makeDeviceStreams } from "./streams";
import {
  actionProblem,
  validMachineTarget,
  validIdentity,
  type Device,
  type DeviceAction,
  type DeviceMachine,
  type DeviceMethods,
  type DeviceState,
  type OpenDevices,
} from ".";
import { localMachine } from "./local";
import { createPlace, describeMachine, type Place } from "./place";
import type { Found, Machine } from "./run";
import { deviceIO, inDeviceScope } from "./session";
import { sshMachine } from "./ssh";

export type Devices = ReturnType<typeof createDevices>;
type Preferences = { devices: boolean; agentDevices: boolean; deviceMachines?: DeviceMachine[] };

/**
 * The emulators, simulators and phones of this computer and of the machines the user added.
 * Nothing runs before devices are turned on and a panel or an agent asks for them.
 */
export function createDevices(options: {
  /** Where the emulator started last writes what it says. */
  log: string;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  /** Replaces parts of this computer in tests. */
  machine?: Partial<Machine>;
  /** The way to another machine. */
  reach?: (id: string, identityFile?: string) => Machine;
  manageTools?: boolean;
  /** The server of scrcpy, which W Code brings along. */
  scrcpy?: string;
  /** Milliseconds between two looks at a device that starts or stops. */
  interval?: number;
}) {
  const { env = process.env, platform = process.platform, interval = 1000 } = options;
  const {
    log,
    scrcpy,
    reach = (id: string, identity?: string) => sshMachine(id, undefined, identity),
  } = options;
  const tools = deviceToolchain(join(dirname(log), "device"), changed);
  const managed = options.manageTools ? localTools(tools, changed) : undefined;
  const clouds = new Map<string, Place>();
  const here: Place = createPlace(
    {
      ...localMachine({ env, platform, log, tools: options.manageTools ? tools : undefined }),
      ...options.machine,
    },
    scrcpy,
  );
  let others: Place[] = [];
  let preferences: Required<Preferences> = { devices: false, agentDevices: false, deviceMachines: [] };
  let version = 1;
  let wake = Promise.withResolvers<void>();
  let closed = false;
  let closing: Promise<void> | undefined;
  const open = new Map<string, OpenDevices>();
  const starting = new Map<string, Promise<void>>();
  const stopping = new Set<string>();
  const owner = Scope.makeUnsafe("parallel");
  const ending = new Set<Promise<unknown>>();
  const streams = makeDeviceStreams(owner, (id) => running(id).driver);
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
    listed: here.listed,
    devices: places().flatMap(({ found }) => found.map(publicDevice)),
    missing: here.missing,
    ...tools.status(),
    ...managed?.status(),
    localError: here.error,
    platforms: Object.fromEntries(
      places()
        .filter((p) => p.listed && !p.local)
        .map((p) => [p.name?.id ?? "", p.missing]),
    ),
    machines: [...others, ...clouds.values()]
      .filter((p) => !p.local)
      .map(({ name, listed, problem, kind, error }) => ({
        id: name!.id,
        name: name!.name,
        listed,
        problem,
        ...(kind && { kind }),
        ...(error && { error }),
      })),
    open: Object.fromEntries(open),
  });
  const places = () => [here, ...others, ...clouds.values()];
  /** The id of a device elsewhere ends with "@" and its machine, whose own id can hold one too. */
  const placeOf = (id: string) => {
    const at = id.indexOf("@");
    return at < 0
      ? here
      : (clouds.get(id.slice(at + 1)) ?? others.find(({ name }) => name!.id === id.slice(at + 1)));
  };
  const find = (id: string) => placeOf(id)?.found.find((device) => device.id === id);
  /** Takes the device out of the thread, which then shows `next`, or the list without one. */
  function drop(thread: string, id: string, next?: string) {
    const { tabs, shown } = open.get(thread) ?? { tabs: [] };
    const left = tabs.filter((tab) => tab.id !== id);
    if (left.length) open.set(thread, { tabs: left, shown: shown === id ? next : shown });
    else open.delete(thread);
  }

  function lookAt(place: Place) {
    const counts = () => preferences.devices && !closed && places().includes(place);
    const next = place.work.then(async () => {
      if (!counts()) return;
      let before = "";
      await place.look(counts, () => {
        before = JSON.stringify(state());
      });
      if (!counts()) return;
      for (const [thread, { tabs }] of open)
        for (const { id } of tabs) {
          const device = find(id);
          const now = device && publicDevice(device).state;
          if (placeOf(id) === place && now !== "running" && now !== "starting") drop(thread, id);
        }
      if (JSON.stringify(state()) !== before) changed();
    });
    place.work = next;
    return next;
  }
  const look = () => Promise.all(places().map(lookAt)).then(() => {});
  const lookFor = (id: string) => lookAt(placeOf(id) ?? here);
  /** Ends what W Code started there, once a look that still runs is over. */
  function end(place: Place) {
    if (place.kind) void place.close();
    const done = place.work
      .then(() => place.close())
      .then(() => {
        if (preferences.devices && places().includes(place)) return;
        place.forget();
        changed();
      })
      .finally(() => ending.delete(done));
    // A removed machine is no longer in places(), but shutdown still owns its cleanup.
    ending.add(done);
    place.work = done;
  }
  function setMachines(names: DeviceMachine[]) {
    const before = others;
    others = names.map((name) => {
      const known = before.find((place) => place.name!.id === name.id);
      if (!known || known.name?.identityFile !== name.identityFile)
        return createPlace(reach(name.id, name.identityFile), scrcpy, name);
      known.name = name;
      return known;
    });
    for (const place of before.filter((place) => !others.includes(place))) end(place);
    for (const [thread, { tabs }] of open) for (const { id } of tabs) if (!placeOf(id)) drop(thread, id);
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
  async function guarded<T>(id: string, call: Promise<T>) {
    try {
      return await call;
    } catch (error) {
      if (!closed) void lookFor(id);
      throw error;
    }
  }
  const start = Effect.fn("Devices.start")(function* (device: Found, thread: string) {
    let failure: string | undefined;
    const place = placeOf(device.id)!;
    // A boot command cannot be cancelled. The place must finish stopping a late boot.
    if (device.state === "stopped")
      yield* deviceIO(() => place.boot(device, (reason) => (failure = reason), thread)).pipe(
        Effect.uninterruptible,
      );
    const end = Date.now() + 180000;
    while (true) {
      yield* deviceIO(() => lookAt(place));
      requireEnabled();
      const now = find(device.id);
      if (now?.state === "running") return;
      if (!now) return yield* Effect.fail(Error(device.name + " was disconnected."));
      if (failure) {
        place.ours.delete(device.id);
        return yield* Effect.fail(Error(failure));
      }
      if (Date.now() > end)
        return yield* Effect.fail(Error(device.name + " did not start within three minutes."));
      yield* Effect.sleep(interval);
    }
  }, inDeviceScope(owner));
  async function openDevice(thread: string, id: string, agent = false, floating?: boolean) {
    requireEnabled();
    if (typeof thread !== "string" || !thread) throw Error("Unknown thread");
    if (!find(id)) await look();
    requireEnabled();
    const device = find(id);
    if (!device) throw Error("Unknown device. Refresh the list.");
    if (device.state === "unavailable") throw Error(device.note);
    if (stopping.has(id)) throw Error(device.name + " is turning off.");
    const tabs = open.get(thread)?.tabs ?? [];
    const entry = tabs.find((tab) => tab.id === id) ?? { id, agent };
    if (agent) Object.assign(entry, { agent, floating });
    open.set(thread, { tabs: tabs.includes(entry) ? tabs : [...tabs, entry], shown: id });
    if (device.state !== "running" && !starting.has(id))
      starting.set(
        id,
        Effect.runPromise(start(device, thread)).finally(() => {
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
    if (device.physical && !placeOf(id)?.kind) throw Error("W Code does not turn off a phone.");
    stopping.add(id);
    changed();
    try {
      await driver.stop();
      const end = Date.now() + 60000;
      while (true) {
        await lookFor(id);
        const now = find(id)?.state;
        if (!now || now === "stopped") break;
        if (Date.now() > end) throw Error(device.name + " did not turn off.");
        await Bun.sleep(interval);
      }
      placeOf(id)?.ours.delete(id);
    } finally {
      stopping.delete(id);
      changed();
    }
  }
  function act(id: string, action: DeviceAction) {
    running(id);
    const problem = actionProblem(action);
    if (problem) throw Error(problem);
    return guarded(id, Effect.runPromise(streams.act(id, action)));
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
    async deviceVersions(update) {
      if (update != null) {
        await tools.ensure(update);
        if (preferences.devices) await managed?.configure(true, preferences.agentDevices);
      }
      return tools.check();
    },
    async checkDeviceMachine(id, identityFile) {
      if (!validMachineTarget(id) || !validIdentity(identityFile ?? undefined))
        throw Error("Type an SSH address, such as ada@studio.");
      return describeMachine(reach(id, identityFile ?? undefined));
    },
    async refreshDevices(host) {
      requireEnabled();
      if (host === "" && managed) await managed.configure(true, preferences.agentDevices);
      if (host == null) await look();
      else {
        const place = places().find((p) => (p.name?.id ?? "") === host);
        if (!place) throw Error("This device host no longer exists.");
        await lookAt(place);
      }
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
      for (const tab of tabs) {
        if (id && tab.id !== id) continue;
        const place = placeOf(tab.id);
        if (
          !place?.kind ||
          [...open.values()].some((entry) => entry.tabs.some((other) => other.id === tab.id))
        )
          continue;
        await starting.get(tab.id)?.catch(() => {});
        await place.ours.get(tab.id)?.();
      }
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
    async testDeviceMachine(id) {
      requireEnabled();
      if (!validMachineTarget(id)) throw Error("Type an SSH address, such as ada@studio.");
      return describeMachine(reach(id));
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
    forAgents: (allowed = preferences.agentDevices) => preferences.devices && allowed && !closed,
    setSources(configs: CloudConfig[], restart?: string) {
      for (const [id, place] of clouds) {
        if (id !== restart && configs.some((c) => c.source.id === id)) continue;
        clouds.delete(id);
        end(place);
        for (const [thread, { tabs }] of open)
          for (const tab of tabs) if (!placeOf(tab.id)) drop(thread, tab.id);
      }
      for (const config of configs) {
        const id = config.source.id;
        if (clouds.has(id)) continue;
        const place: Place = cloudPlace(config, tools, () => {
          if (preferences.devices && !closed && clouds.get(id) === place) void lookAt(place);
        });
        clouds.set(id, place);
        if (preferences.devices && here.listed) void lookAt(place);
      }
      changed();
    },
    /** The screen as a PNG. Views that ask at the same time share one picture. */
    frame(id: string) {
      running(id);
      let frame = frames.get(id);
      if (!frame) {
        frame = guarded(id, Effect.runPromise(streams.screenshot(id))).finally(() => frames.delete(id));
        frames.set(id, frame);
      }
      return frame;
    },
    /** The screen as it changes. Each part is its length in four bytes, its kind and the video. */
    video: (id: string) => guarded(id, Effect.runPromise(streams.video(id))),
    screenshot: (id: string) => guarded(id, Effect.runPromise(streams.screenshot(id))),
    tree: (id: string) => running(id).driver.tree(),
    configure({ devices, agentDevices, deviceMachines = [] }: Preferences) {
      if (closed) return;
      const was = preferences;
      preferences = { devices, agentDevices, deviceMachines };
      const moved = JSON.stringify(was.deviceMachines) !== JSON.stringify(deviceMachines);
      if (moved) setMachines(deviceMachines);
      if (was.devices !== devices || was.agentDevices !== agentDevices)
        void managed?.configure(devices, agentDevices);
      if (was.devices && !devices) {
        places().forEach(end);
        open.clear();
      }
      if (moved || was.devices !== devices) changed();
      // The list may show already, and then nothing else asks for what is on a new machine.
      if (moved && devices && here.listed)
        for (const place of others) if (!place.listed) void lookAt(place);
    },
    close() {
      if (closing) return closing;
      closed = true;
      wake.resolve();
      // Start every stop command synchronously before the host may exit.
      const released = Effect.runPromise(Scope.close(owner, Exit.void));
      closing = Promise.allSettled([
        released,
        managed?.configure(false, false),
        ...ending,
        ...places().flatMap((place) => [place.close(), place.work]),
      ]).then((results) => {
        const failed = results.find((result) => result.status === "rejected");
        if (failed) throw failed.reason;
      });
      return closing;
    },
  };
}
