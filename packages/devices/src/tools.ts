// Tool names and wording follow T3 Code's device toolkit. See NOTICE.md.
import { deviceKeys, orientations, type DeviceAction, type DeviceKey, type Orientation } from ".";
import type { Devices } from "./host";

type Field = { description?: string } & (
  | { type: "string"; enum?: readonly string[]; maxLength?: number }
  | { type: "integer"; minimum?: number; maximum?: number }
  | { type: "boolean" }
);
type Args = Record<string, unknown>;
type Caller = { thread: string; project?: string };
/**
 * A tool for the MCP server W Code gives to agents. The server asks the user before a call with
 * the effect `app` or `outside` where the thread's permission mode wants it.
 */
export type DeviceTool = {
  name: string;
  description: string;
  fields: Record<string, Field>;
  required: readonly string[];
  effect: "read" | "app" | "outside" | ((args: Args) => "app" | "outside");
  offered: (caller?: Caller) => boolean;
  run: (args: Args, caller: Caller, signal: AbortSignal) => Promise<unknown>;
};

const actions = [
  "tap",
  "long_press",
  "swipe",
  "type",
  "key",
  "open_link",
  "launch_app",
  "close_app",
  "rotate",
  "appearance",
] as const;
const device: Field = { type: "string", maxLength: 300, description: "An id from device_list." };
const position = (what: string): Field => ({
  type: "integer",
  minimum: 0,
  maximum: 1000,
  description: what,
});

function toAction(args: Args): DeviceAction {
  const text = String(args.text ?? "");
  const [x, y, toX, toY] = [args.x, args.y, args.to_x, args.to_y].map((value) => Number(value ?? NaN));
  switch (args.action as (typeof actions)[number]) {
    case "tap":
      return { type: "tap", x, y };
    case "long_press":
      return { type: "longPress", x, y };
    case "swipe":
      return { type: "swipe", x, y, toX, toY, ms: 300 };
    case "type":
      return { type: "text", text };
    case "key":
      return { type: "key", key: text as DeviceKey };
    case "open_link":
      return { type: "openLink", url: text };
    case "launch_app":
      return { type: "launch", app: text };
    case "close_app":
      return { type: "terminate", app: text };
    case "rotate":
      return { type: "rotate", to: text as Orientation };
    case "appearance":
      if (text !== "light" && text !== "dark") throw Error("Give light or dark as the text.");
      return { type: "appearance", dark: text === "dark" };
    default:
      throw Error("Unknown action");
  }
}

/** Lets agents use the devices. Each works on the devices its own thread has open. */
export function deviceTools(devices: Devices, allowed?: (project?: string) => boolean): DeviceTool[] {
  function opened(args: Args, { thread }: Caller) {
    const id = String(args.device ?? "");
    if (!devices.state().open[thread]?.tabs.some((tab) => tab.id === id))
      throw Error("This device is not open in your thread. Call device_open first.");
    return id;
  }
  // A phone holds someone's own data and accounts, so only Full access uses one unasked.
  const effect = (args: Args) => {
    const id = String(args.device ?? "");
    return id.startsWith("phone:") || id.startsWith("cloud:") ? "outside" : "app";
  };
  const offered = (caller?: Caller) => devices.forAgents(allowed?.(caller?.project));
  return [
    {
      name: "device_list",
      description:
        "List the Android emulators and phones and the iOS simulators of this computer and of the machines the user added, which ones your thread has open and which one it shows.",
      fields: {},
      required: [],
      effect: "read",
      offered,
      async run(_, { thread }) {
        await devices.look();
        const { devices: list, missing, machines, open } = devices.state();
        const { tabs = [], shown = null } = open[thread] ?? {};
        return {
          devices: list,
          missing,
          ...(machines.length && { machines }),
          open: tabs.map((tab) => tab.id),
          shown,
        };
      },
    },
    {
      name: "device_open",
      description:
        "Show a device in your thread, beside the chat, so that you and the user see it. Starts an emulator that is off, which can take a minute. Needed before the other device tools. Several devices can be open, each in its own tab; the one opened last is shown.",
      fields: {
        device,
        open: {
          type: "boolean",
          description: "Show a floating preview. Omit to use the user's preference.",
        },
      },
      required: ["device"],
      effect,
      offered,
      async run(args, { thread }) {
        const id = String(args.device ?? "");
        await devices.openDevice(thread, id, true, args.open as boolean | undefined);
        return { opened: devices.find(id) };
      },
    },
    {
      name: "device_screenshot",
      description: "Get a picture of the screen of an open device.",
      fields: { device },
      required: ["device"],
      effect: "read",
      offered,
      async run(args, caller) {
        const png = await devices.screenshot(opened(args, caller));
        return { content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }] };
      },
    },
    {
      name: "device_snapshot",
      description:
        "List what is on the screen of an open Android device as text: the position of each element's center, its kind, text and id. Prefer it over a picture to find where to tap.",
      fields: { device },
      required: ["device"],
      effect: "read",
      offered,
      run: async (args, caller) =>
        (await devices.tree(opened(args, caller))) ||
        "Nothing on the screen has a text or can be tapped.",
    },
    {
      name: "device_act",
      description:
        "Use an open device. Positions are thousandths of the screen: 0,0 is the top left and 1000,1000 the bottom right, as device_snapshot gives them. A device that is not `usable` takes no touches, text, keys or turns.",
      fields: {
        device,
        action: { type: "string", enum: actions },
        x: position("From the left. For tap, long_press and swipe."),
        y: position("From the top. For tap, long_press and swipe."),
        to_x: position("Where a swipe ends."),
        to_y: position("Where a swipe ends."),
        text: {
          type: "string",
          maxLength: 2000,
          description: `What to type; the link; the app ID such as com.example.app; the key (${deviceKeys.join(", ")}); the orientation (${Object.keys(orientations).join(", ")}); or light or dark.`,
        },
      },
      required: ["device", "action"],
      effect,
      offered,
      async run(args, caller, signal) {
        const id = opened(args, caller);
        const action = toAction(args);
        signal.throwIfAborted();
        await devices.act(id, action);
        return "Done.";
      },
    },
    {
      name: "device_close",
      description:
        "Take the device out of your thread. It stays on unless `turn_off` is true, which works for emulators and simulators.",
      fields: { device, turn_off: { type: "boolean" } },
      required: ["device"],
      effect,
      offered,
      async run(args, caller) {
        const id = opened(args, caller);
        if (args.turn_off === true) await devices.methods.stopDevices([id]);
        else await devices.closeDevice(caller.thread, id);
        return "Closed.";
      },
    },
  ];
}
