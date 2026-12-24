import { useEffect, useState } from "react";
import type { DeviceState } from "../../../packages/devices";
import type { Attachment } from "../../../packages/protocol";
import { call } from "../app/api";

/** Follows the devices of this computer while they are turned on. */
export function useDevices(enabled: boolean) {
  const [state, setState] = useState<DeviceState>();
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void (async () => {
      for (let seen = 0; live;) {
        try {
          const next = await call("devices", seen);
          if (!live) return;
          seen = next.version;
          setState(next);
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      }
    })();
    return () => {
      live = false;
      setState(undefined);
    };
  }, [enabled]);
  return enabled ? state : undefined;
}

/** What the panel and the card over the chat do with the thread they belong to. */
export type DeviceControls = {
  state?: DeviceState;
  enable: (agents: boolean) => void;
  float: () => void;
  attach: (file: Attachment) => void;
};
