export * from "./sources";
import type { DeviceVersions, DeviceToolKind } from "./sources";
export type DevicePlatform = "android" | "ios";
export type Device = {
  /** `avd:Name` for an emulator, `ios:UDID` for a simulator, `phone:serial` for a real phone. */
  id: string;
  platform: DevicePlatform;
  name: string;
  version: string;
  physical: boolean;
  /** Whether it takes touches and typing. */
  usable: boolean;
  /** The other machine it is on. The device's id ends with it too. */
  machine?: string;
  state: "running" | "starting" | "stopping" | "stopped" | "unavailable";
  /** Why the device is unavailable. */
  note?: string;
};
/** Another machine whose devices are listed too. The id is how ssh reaches it. */
export type DeviceMachine = { id: string; name: string; identityFile?: string };
export type DeviceState = {
  version: number;
  enabled: boolean;
  /** The first look for devices is over. */
  listed: boolean;
  devices: Device[];
  /** Why a platform has no devices here, or what it lacks. A platform that works is left out. */
  missing: { platform: DevicePlatform; reason: string }[];
  /** The other machines, with why one has no devices or what it lacks. */
  machines: (DeviceMachine & {
    listed: boolean;
    problem?: string;
    kind?: "expo" | "simlock";
    error?: string;
  })[];
  platforms?: Record<string, DeviceState["missing"]>;
  localError?: string;
  tools?: DeviceVersions;
  updating?: DeviceToolKind;
  startingTool?: DeviceToolKind;
  listingWarnings?: string[];
  toolError?: string;
  open: Record<string, OpenDevices>;
};
/** The devices a thread has open. Without a `shown` one it shows the list, to open another. */
export type OpenDevices = { tabs: { id: string; agent: boolean; floating?: boolean }[]; shown?: string };

export const deviceKeys = [
  "home",
  "back",
  "recents",
  "enter",
  "delete",
  "up",
  "down",
  "left",
  "right",
] as const;
export type DeviceKey = (typeof deviceKeys)[number];
export const textSizes = { small: "Small", default: "Default", large: "Large", xlarge: "Extra large" };
export type TextSize = keyof typeof textSizes;
export const orientations = {
  portrait: "Portrait",
  landscape: "Landscape",
  portraitUpsideDown: "Upside down",
  landscapeRight: "Landscape right",
};
export type Orientation = keyof typeof orientations;
export const permissions = {
  camera: "Camera",
  microphone: "Microphone",
  photos: "Photos",
  contacts: "Contacts",
  calendar: "Calendar",
  location: "Location",
  notifications: "Notifications",
  motion: "Physical activity",
};
export type DevicePermission = keyof typeof permissions;

export type TouchPhase = "down" | "move" | "up";
/** Positions are thousandths of the screen's width and height, so no picture size matters. */
export type DeviceAction =
  | { type: "tap" | "longPress"; x: number; y: number }
  /** One moment of a finger on a live picture. */
  | { type: "touch"; phase: TouchPhase; x: number; y: number }
  | { type: "swipe"; x: number; y: number; toX: number; toY: number; ms: number }
  | { type: "text"; text: string }
  | { type: "key"; key: DeviceKey }
  | { type: "rotate"; to: Orientation }
  | { type: "appearance"; dark: boolean }
  | { type: "textSize"; size: TextSize }
  | { type: "reduceMotion" | "network"; on: boolean }
  | { type: "location"; latitude: number; longitude: number }
  | { type: "permission"; app: string; permission: DevicePermission; grant: boolean }
  | { type: "openLink"; url: string }
  | { type: "launch" | "terminate"; app: string };

export type DeviceDetail = {
  app?: string;
  dark?: boolean;
  textSize?: TextSize;
  reduceMotion?: boolean;
  network?: boolean;
};

/**
 * What the page asks the host for. `/api/deviceVideo` sends the screen as it changes, and
 * `/api/deviceFrame` one picture of it.
 */
export type DeviceMethods = {
  /** Answers once something changed after version `seen`. */
  devices: (seen: number) => DeviceState;
  refreshDevices: (host?: string) => boolean;
  deviceVersions: (update?: DeviceToolKind) => DeviceVersions;
  checkDeviceMachine: (id: string, identityFile?: string) => string;
  /** Shows the device in the thread, and starts it first when it is off. */
  openDevice: (thread: string, id: string) => boolean;
  /** Shows the list in the thread. What it has open stays open. */
  listDevices: (thread: string) => boolean;
  /** Takes the device out of the thread, or all of them. They stay on. */
  closeDevice: (thread: string, id?: string) => boolean;
  /** Turns emulators and simulators off. */
  stopDevices: (ids: string[]) => boolean;
  deviceAction: (id: string, action: DeviceAction) => boolean;
  deviceDetail: (id: string) => DeviceDetail;
  /** Reaches a machine over SSH and says what it has for devices. */
  testDeviceMachine: (id: string) => string;
};

/**
 * What a part of live video is: H.264 with start codes that goes on or begins anew, or one byte with
 * the quarter turns clockwise that put the pictures after it upright.
 */
export const videoChunks = { delta: 0, key: 1, turns: 2 } as const;
export const maxDeviceMachines = 10;
export const validMachineName = (value: unknown): value is string =>
  typeof value === "string" && /^[^\0-\x1f\x7f]{1,40}$/.test(value) && value === value.trim();
/** `user@host`, `host:port` or a name from the SSH config. It never reads as an option of ssh. */
export const validMachineTarget = (value: unknown): value is string =>
  typeof value === "string" &&
  /^(?:\w[\w.-]*@)?\w[\w.-]{0,200}(?::\d{1,5})?$/.test(value) &&
  (!value.includes(":") || (+value.split(":")[1] > 0 && +value.split(":")[1] <= 65535));
export const validIdentity = (value: unknown) =>
  value === undefined ||
  (typeof value === "string" && /^[^\0-\x1f\x7f]{1,2048}$/.test(value) && value === value.trim());
export const validMachines = (value: unknown): value is DeviceMachine[] =>
  Array.isArray(value) &&
  value.length <= maxDeviceMachines &&
  value.every(
    (item: Partial<Record<keyof DeviceMachine, unknown>> | null) =>
      !!item &&
      typeof item === "object" &&
      Object.keys(item).every((key) => ["id", "name", "identityFile"].includes(key)) &&
      validIdentity(item.identityFile) &&
      validMachineTarget(item.id) &&
      validMachineName(item.name),
  ) &&
  new Set(value.map((item) => item.id)).size === value.length;

export const maxDeviceText = 2000;
const appId = /^[A-Za-z][\w-]*(\.[\w-]+)+$/;
const link = /^[A-Za-z][A-Za-z0-9+.-]*:[^\s\0-\x1f\x7f]+$/;

/** Why the action cannot be sent to a device, or undefined when it can. */
export function actionProblem(action: DeviceAction): string | undefined {
  const within = (value: unknown, min: number, max: number) =>
    typeof value === "number" && value >= min && value <= max;
  switch (action?.type) {
    case "tap":
    case "longPress":
    case "touch":
    case "swipe": {
      const points = action.type === "swipe" ? [action.toX, action.toY] : [];
      if (![action.x, action.y, ...points].every((value) => within(value, 0, 1000)))
        return "Give positions from 0 to 1000.";
      if (action.type === "swipe" && !within(action.ms, 1, 10000)) return "Invalid swipe duration";
      if (action.type === "touch" && !["down", "move", "up"].includes(action.phase))
        return "Unknown touch";
      return;
    }
    case "text":
      if (typeof action.text !== "string" || !action.text) return "Give the text to type.";
      if (action.text.length > maxDeviceText) return "Type up to 2000 characters at a time.";
      return /[\0-\x08\x0b-\x1f\x7f]/.test(action.text) || !action.text.isWellFormed()
        ? "The text has characters that cannot be typed."
        : undefined;
    case "key":
      return deviceKeys.includes(action.key) ? undefined : "Unknown key";
    case "rotate":
      return Object.hasOwn(orientations, action.to) ? undefined : "Unknown orientation";
    case "appearance":
      return typeof action.dark === "boolean" ? undefined : "Invalid appearance";
    case "textSize":
      return Object.hasOwn(textSizes, action.size) ? undefined : "Unknown text size";
    case "reduceMotion":
    case "network":
      return typeof action.on === "boolean" ? undefined : "Invalid setting";
    case "location":
      return within(action.latitude, -90, 90) && within(action.longitude, -180, 180)
        ? undefined
        : "Give a latitude from -90 to 90 and a longitude from -180 to 180.";
    case "permission":
      if (!Object.hasOwn(permissions, action.permission) || typeof action.grant !== "boolean")
        return "Unknown permission";
      return appId.test(action.app) ? undefined : "Give an app ID such as com.example.app.";
    case "launch":
    case "terminate":
      return typeof action.app === "string" && appId.test(action.app)
        ? undefined
        : "Give an app ID such as com.example.app.";
    case "openLink":
      return typeof action.url === "string" && action.url.length <= 2000 && link.test(action.url)
        ? undefined
        : "Give a link such as https://example.com or myapp://page.";
    default:
      return "Unknown action";
  }
}
