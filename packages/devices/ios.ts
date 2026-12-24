// The `simctl` commands are adapted from T3 Code's DeviceActions.ts. See NOTICE.md.
import type { DeviceAction, DeviceDetail, DevicePermission, TextSize } from ".";
import type { Host } from "./android";
import { need, type Driver, type Found, type Listing, type Machine } from "./run";
import { serveSim } from "./serveSim";
import { drag, shareSession } from "./session";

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

const needsHelper =
  "To touch and type on simulators, install serve-sim on the Mac: npm install -g serve-sim. Then refresh.";
const inputs = ["touch", "tap", "longPress", "swipe", "text", "key", "rotate"];

function driver(machine: Machine, udid: string, program?: string): Driver {
  const { run } = machine;
  const helper = program ? serveSim(machine, program, udid) : undefined;
  const live = helper && shareSession(helper.open);
  const simctl = (command: string, ...args: string[]) =>
    need(run, ["xcrun", "simctl", command, udid, ...args], { timeout: 60000 });
  const read = (option: string) =>
    simctl("ui", option).then(
      (out) => out.toString().trim(),
      () => "",
    );
  async function act(action: DeviceAction) {
    if (live && inputs.includes(action.type))
      return live.during((session) => {
        switch (action.type) {
          case "touch":
            return session.touch(action.phase, action.x, action.y);
          case "tap":
            return drag(session.touch, action, action, 50);
          case "longPress":
            return drag(session.touch, action, action, 700);
          case "swipe":
            return drag(session.touch, action, { x: action.toX, y: action.toY }, action.ms);
          case "text":
            return session.text(action.text);
          case "key":
            return session.key(action.key);
          case "rotate":
            return session.rotate(action.to);
        }
      });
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
        throw Error("Xcode's tools send no touches or keys. " + needsHelper);
    }
  }
  return {
    ...(live && { watch: live.watch }),
    close() {
      live?.close();
      return helper?.close();
    },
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
export function ios({ env, platform, machine }: Host) {
  const { run } = machine;
  let drivers = new Map<string, Driver>();
  let program: string | undefined;
  /** Ends what W Code runs for the simulators. */
  function close() {
    const ends = [...drivers.values()].map((driver) => driver.close?.());
    drivers = new Map();
    return Promise.allSettled(ends);
  }
  return {
    close,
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
      const helper = Bun.which("serve-sim", { PATH: env.PATH }) ?? undefined;
      if (helper !== program) void close();
      program = helper;
      const runtimes = JSON.parse(output.stdout.toString()).devices as Record<string, Simulator[]>;
      const devices = Object.entries(runtimes).flatMap(([runtime, simulators]) => {
        const version = /\.iOS-([\d-]+)$/.exec(runtime)?.[1].replaceAll("-", ".");
        if (!version) return [];
        return simulators.map(({ udid, name, state }): Found => {
          let found = drivers.get(udid);
          if (!found) drivers.set(udid, (found = driver(machine, udid, helper)));
          return {
            id: "ios:" + udid,
            platform: "ios",
            name,
            version: "iOS " + version,
            physical: false,
            usable: !!helper,
            state: state === "Booted" ? "running" : state === "Booting" ? "starting" : "stopped",
            driver: found,
          };
        });
      });
      if (!devices.length)
        return {
          devices,
          missing:
            "Xcode is installed, but no iOS Simulator is available. Install a runtime in Xcode Settings → Components.",
        };
      return { devices, ...(!helper && { missing: needsHelper }) };
    },
    boot: (id: string) => need(run, ["xcrun", "simctl", "boot", id.slice(4)], { timeout: 120000 }),
  };
}
