import { Platform as Native } from "react-native";
import type { Platform } from "../core/net";

/** What the computer's list of paired devices calls this phone. */
export const deviceName =
  Native.OS === "ios"
    ? Native.isPad
      ? "iPad"
      : "iPhone"
    : Native.OS === "android"
      ? `${Native.constants.Manufacturer} ${Native.constants.Model}`.slice(0, 60)
      : "Browser";
export const platform: Platform = {
  fetch: (url, init) => fetch(url, init),
  WebSocket,
};
