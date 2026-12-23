import { useState } from "react";
import { Maximize2, X } from "lucide-react";
import type { Device } from "../../../packages/devices";
import { DeviceScreen, useDeviceInput } from "./DeviceScreen";
import "./devices.css";

/** The device over the chat, so both can be seen. */
export function DeviceCard({
  device,
  expand,
  close,
}: {
  device: Device;
  expand: () => void;
  close: () => void;
}) {
  const [problem, setProblem] = useState("");
  const send = useDeviceInput(device.id, setProblem);
  return (
    <section className="device-card" aria-label={device.name}>
      <div className="row">
        <span className="clip fill">{device.name}</span>
        <button data-tip aria-label="Open device in panel" onClick={expand}>
          <Maximize2 />
        </button>
        <button data-tip aria-label="Hide device" onClick={close}>
          <X />
        </button>
      </div>
      {device.state === "running" ? (
        <DeviceScreen device={device} visible send={send} />
      ) : (
        <p className="device-screen" role="status">
          Starting device…
        </p>
      )}
      {problem && (
        <p role="alert" className="devices-problem">
          {problem}
        </p>
      )}
    </section>
  );
}
