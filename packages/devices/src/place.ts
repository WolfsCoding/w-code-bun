import type { DeviceMachine, DeviceState } from ".";
import { android as androidTools } from "./android";
import { ios as iosTools } from "./ios";
import type { Found, Listing, Machine } from "./run";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const unlisted = (error: unknown): Listing => ({ devices: [], missing: message(error) });

export type Place = ReturnType<typeof createPlace> & { kind?: "expo" | "simlock" };
/** A computer and the devices last seen on it. Without a `name` it is this one. */
export function createPlace(machine: Machine, scrcpy?: string, name?: DeviceMachine) {
  const android = androidTools({ machine, scrcpy });
  const ios = iosTools(machine);
  const suffix = name ? "@" + name.id : "";
  const place = {
    name,
    found: [] as Found[],
    missing: [] as DeviceState["missing"],
    /** Why there are no devices of another machine, or what they lack. */
    problem: undefined as string | undefined,
    error: undefined as string | undefined,
    local: false,
    listed: false,
    /** Looks, starts and stops of the tools, one after another. */
    work: Promise.resolve() as Promise<unknown>,
    /** What W Code started. It has no window, so none may stay behind unseen. */
    ours: new Map<string, () => unknown>(),
    /** Asks the tools what is there now. `keep` says whether the answer still counts. */
    async look(keep: () => boolean, beforeApply?: () => void) {
      if (name && (await machine.isLocal?.().catch(() => false))) {
        if (!keep()) return;
        beforeApply?.();
        place.forget();
        place.local = true;
        place.listed = true;
        return;
      }
      let failed: string | undefined;
      const { platform, tools } = await machine.probe().catch((error) => {
        failed = message(error);
        return { platform: undefined, tools: {} };
      });
      if (!keep()) return;
      const none: Listing = { devices: [] };
      const [phones, simulators] = platform
        ? await Promise.all([
            android.list(tools, keep).catch(unlisted),
            // Only a Mac has simulators, which needs no word about any other machine.
            name && platform !== "darwin" ? none : ios.list(platform, tools).catch(unlisted),
          ])
        : [none, none];
      if (!keep()) return;
      beforeApply?.();
      place.found = [...phones.devices, ...simulators.devices].map((device) => ({
        ...device,
        id: device.id + suffix,
        ...(name && { machine: name.id }),
      }));
      place.local = false;
      place.error = failed;
      place.missing = [
        ...(name && platform !== "darwin"
          ? [{ platform: "ios" as const, reason: "iOS simulators need a Mac with Xcode." }]
          : []),
        ...(phones.missing ? [{ platform: "android" as const, reason: phones.missing }] : []),
        ...(simulators.missing ? [{ platform: "ios" as const, reason: simulators.missing }] : []),
      ];
      const lacks = [!simulators.devices.length && phones.missing, simulators.missing];
      place.problem = failed ?? (lacks.filter(Boolean).join(" ") || undefined);
      place.listed = true;
    },
    /** Starts a device that is off. `ended` hears why it closed by itself. */
    async boot({ id, platform, driver }: Found, ended: (reason: string) => void, _thread?: string) {
      const there = id.slice(0, id.length - suffix.length);
      if (platform === "android") place.ours.set(id, android.boot(there, ended));
      else {
        // Shutdown swaps out the ownership map even if this machine is enabled again.
        // A successful late boot still belongs to the old lifetime.
        const owners = place.ours;
        await ios.boot(there);
        if (place.ours !== owners) {
          await driver?.stop({ leaving: true });
          throw Error("The simulator was closed while it started.");
        }
        owners.set(id, () => driver?.stop({ leaving: true }));
      }
    },
    /** The app can exit right after its window closed, so every command starts before the first wait. */
    close(): Promise<unknown> {
      const owners = place.ours;
      place.ours = new Map();
      const ends: unknown[] = [...owners].map(([id, kill]) => {
        const driver = place.found.find((device) => device.id === id)?.driver;
        return driver ? driver.stop({ leaving: true }) : kill();
      });
      return Promise.allSettled([...ends, android.close(), ios.close()]);
    },
    forget() {
      place.found = [];
      place.missing = [];
      place.problem = undefined;
      place.error = undefined;
      place.listed = false;
    },
  };
  return place;
}

/** Says in a sentence what a machine has for devices, or throws why it cannot be reached. */
export async function describeMachine(machine: Machine) {
  if (await machine.isLocal?.().catch(() => false)) return "Already available locally";
  const { platform, tools } = await machine.probe();
  const xcode =
    platform === "darwin" &&
    (await machine.run(["xcrun", "simctl", "help"], { timeout: 60000 })).code === 0;
  const found = [
    tools.adb && "Android tools",
    tools.emulator && "the Android Emulator",
    xcode && "Xcode",
    xcode && tools.serveSim && "serve-sim",
  ].filter((item) => typeof item === "string");
  return found.length
    ? `Connected. It has ${new Intl.ListFormat("en").format(found)}.`
    : "Connected, but it has no Android tools and no Xcode.";
}
