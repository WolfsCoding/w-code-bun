// The `simctl` commands are adapted from T3 Code's DeviceActions.ts. See NOTICE.md.
import type { DeviceAction, DeviceDetail, DevicePermission, TextSize } from ".";
import type { Host } from "./android";
import { need, type Driver, type Found, type Listing, type Run } from "./run";

const contentSizes: Record<TextSize, string> = {
  small: "small",
  default: "large",
  large: "extra-extra-large",
  xlarge: "accessibility-large",
};
const services: Partial<Record<DevicePermission, string>> = {
  camera: "camera",
  microphone: "microphone",
  photos: "photos",
  contacts: "contacts",
  calendar: "calendar",
  location: "location",
  motion: "motion",
};

function driver(run: Run, udid: string): Driver {
  const simctl = (command: string, ...args: string[]) =>
    need(run, ["xcrun", "simctl", command, udid, ...args], { timeout: 60000 });
  const read = (option: string) =>
    simctl("ui", option).then(
      (out) => out.toString().trim(),
      () => "",
    );
  async function act(action: DeviceAction) {
    switch (action.type) {
      case "appearance":
        return simctl("ui", "appearance", action.dark ? "dark" : "light");
      case "textSize":
        return simctl("ui", "content_size", contentSizes[action.size]);
      case "location":
        return simctl("location", "set", `${action.latitude},${action.longitude}`);
      case "permission": {
        const service = services[action.permission];
        if (!service) throw Error("This permission cannot be changed on a simulator.");
        return simctl("privacy", action.grant ? "grant" : "revoke", service, action.app);
      }
      case "openLink":
        return simctl("openurl", action.url);
      case "launch":
      case "terminate":
        return simctl(action.type, action.app);
      default:
        throw Error("Xcode's tools send no touches or keys. Use the Simulator app for that.");
    }
  }
  return {
    screenshot: () => simctl("io", "screenshot", "--type=png", "-"),
    act,
    async detail(): Promise<DeviceDetail> {
      const [appearance, size] = await Promise.all([read("appearance"), read("content_size")]);
      const known = (Object.keys(contentSizes) as TextSize[]).find((key) => contentSizes[key] === size);
      return {
        ...(/^(dark|light)$/.test(appearance) && { dark: appearance === "dark" }),
        ...(known && { textSize: known }),
      };
    },
    async tree() {
      throw Error("Xcode's tools do not describe a simulator's screen. Take a screenshot.");
    },
    stop: (options) => need(run, ["xcrun", "simctl", "shutdown", udid], options),
  };
}

type Simulator = { udid: string; name: string; state: string };
export function ios({ platform, machine: { run } }: Host) {
  const drivers = new Map<string, Driver>();
  return {
    async list(): Promise<Listing> {
      if (platform !== "darwin")
        return {
          devices: [],
          missing: `iOS simulators need a Mac with Xcode. They can't run on ${platform === "win32" ? "Windows" : "this computer"}.`,
        };
      const output = await run(["xcrun", "simctl", "list", "devices", "available", "--json"], {
        timeout: 60000,
      }).catch(() => undefined);
      if (!output || output.code)
        return { devices: [], missing: "Install Xcode and open it once, then refresh." };
      const runtimes = JSON.parse(output.stdout.toString()).devices as Record<string, Simulator[]>;
      const devices = Object.entries(runtimes).flatMap(([runtime, simulators]) => {
        const version = /\.iOS-([\d-]+)$/.exec(runtime)?.[1].replaceAll("-", ".");
        if (!version) return [];
        return simulators.map(({ udid, name, state }): Found => {
          let found = drivers.get(udid);
          if (!found) drivers.set(udid, (found = driver(run, udid)));
          return {
            id: "ios:" + udid,
            platform: "ios",
            name,
            version: "iOS " + version,
            physical: false,
            state: state === "Booted" ? "running" : state === "Booting" ? "starting" : "stopped",
            driver: found,
          };
        });
      });
      return {
        devices,
        ...(devices.length
          ? {}
          : {
              missing:
                "Xcode is installed, but no iOS Simulator is available. Install a runtime in Xcode Settings → Components.",
            }),
      };
    },
    boot: (id: string) => need(run, ["xcrun", "simctl", "boot", id.slice(4)], { timeout: 120000 }),
  };
}
