// The list, the setup and their wording follow T3 Code's DevicePanel.tsx and DeviceSetup.tsx. See
// NOTICE.md.
import { useEffect, useState } from "react";
import {
  ArrowLeft,
  Camera,
  ChevronLeft,
  House,
  LoaderCircle,
  PictureInPicture2,
  Power,
  RotateCcw,
  SlidersHorizontal,
  Smartphone,
  Square,
} from "lucide-react";
import { touches, type Device, type DevicePlatform } from "../../../packages/devices";
import { call } from "../app/api";
import { usePreferences } from "../settings/context";
import { DeviceScreen, screenshot, useDeviceInput } from "./DeviceScreen";
import { DeviceTools } from "./DeviceTools";
import type { DeviceControls } from "./useDevices";
import "./devices.css";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function Setup({ enable }: Pick<DeviceControls, "enable">) {
  const [agents, setAgents] = useState(false);
  return (
    <div className="devices-setup">
      <Smartphone />
      <h2>Set up devices</h2>
      <p>
        See and control an Android emulator or phone beside this thread. W Code uses the Android tools on
        this computer and installs nothing here. While you watch a device, a small helper runs on it.
      </p>
      <label className="row">
        <input type="checkbox" checked={agents} onChange={(e) => setAgents(e.target.checked)} />
        Agents can use devices
      </label>
      <p>
        Leave this off to keep manual device controls without giving agents access. You can change both
        in Settings → Devices.
      </p>
      <button className="primary" onClick={() => enable(agents)}>
        Use devices
      </button>
    </div>
  );
}

function View({
  device,
  visible,
  controls,
  back,
  stop,
}: {
  device: Device;
  visible: boolean;
  controls: DeviceControls;
  back: () => void;
  stop: () => void;
}) {
  const [tools, showTools] = useState(false);
  const [wide, setWide] = useState(false);
  const [problem, setProblem] = useState("");
  const send = useDeviceInput(device.id, setProblem);
  const usable = touches(device.platform);
  const running = device.state === "running";
  return (
    <>
      <div className="panel-title row">
        <button data-tip aria-label="All devices" onClick={back}>
          <ArrowLeft />
        </button>
        <span className="clip">{device.name}</span>
        <small className="clip fill">{device.version}</small>
        <button
          data-tip
          aria-label="Float device over chat"
          disabled={!running}
          onClick={controls.float}
        >
          <PictureInPicture2 />
        </button>
      </div>
      {running ? (
        <DeviceScreen device={device} visible={visible} send={send} onShape={setWide} />
      ) : (
        <p className="device-screen" role="status">
          <LoaderCircle className="devices-spin" />
          {device.state === "stopping"
            ? `Turning off ${device.name}…`
            : `Starting ${device.name}… This can take a minute.`}
        </p>
      )}
      {problem && (
        <p role="alert" className="devices-problem">
          {problem}
        </p>
      )}
      <div className="device-bar row" role="toolbar" aria-label="Device controls">
        {usable && (
          <>
            <button
              data-tip
              aria-label="Back"
              disabled={!running}
              onClick={() => send({ type: "key", key: "back" })}
            >
              <ChevronLeft />
            </button>
            <button
              data-tip
              aria-label="Home"
              disabled={!running}
              onClick={() => send({ type: "key", key: "home" })}
            >
              <House />
            </button>
            <button
              data-tip
              aria-label="Recents"
              disabled={!running}
              onClick={() => send({ type: "key", key: "recents" })}
            >
              <Square />
            </button>
            <button
              data-tip
              aria-label="Rotate device"
              disabled={!running}
              onClick={() => send({ type: "rotate", to: wide ? "portrait" : "landscape" })}
            >
              <RotateCcw />
            </button>
          </>
        )}
        <button
          data-tip
          aria-label="Attach screenshot to message"
          disabled={!running}
          onClick={() =>
            void screenshot(device).then(controls.attach, (error) => setProblem(message(error)))
          }
        >
          <Camera />
        </button>
        <button
          data-tip
          aria-label="Tools"
          aria-expanded={tools}
          disabled={!running}
          onClick={() => showTools(!tools)}
        >
          <SlidersHorizontal />
        </button>
        {!device.physical && (
          <button data-tip aria-label="Power off" disabled={!running} onClick={stop}>
            <Power />
          </button>
        )}
      </div>
      {tools && running && <DeviceTools device={device} close={() => showTools(false)} />}
    </>
  );
}

const states = {
  running: "Running",
  starting: "Starting",
  stopping: "Stopping",
  stopped: "Stopped",
  unavailable: "Unavailable",
};
function heading(platform: DevicePlatform, devices: Device[]) {
  if (platform === "ios") return "iOS Simulators";
  return devices.some((device) => device.physical) ? "Android Devices" : "Android Emulators";
}

/** The devices of this computer, or the one this thread shows. */
export function DevicesPanel({
  thread,
  visible,
  controls,
}: {
  thread: string;
  visible: boolean;
  controls: DeviceControls;
}) {
  const { state } = controls;
  const enabled = usePreferences().devices;
  const [problem, setProblem] = useState("");
  const [looking, setLooking] = useState(false);
  async function run(work: Promise<unknown>) {
    setProblem("");
    try {
      await work;
    } catch (error) {
      setProblem(message(error));
    }
  }
  async function refresh() {
    setLooking(true);
    await run(call("refreshDevices"));
    setLooking(false);
  }
  const ready = visible && !!state?.enabled;
  useEffect(() => {
    if (ready) void refresh();
  }, [ready]);
  const shown = state?.devices.find((device) => device.id === state.open[thread]?.id);
  const stop = (devices: Device[]) =>
    run(
      call(
        "stopDevices",
        devices.map((device) => device.id),
      ),
    );
  if (enabled && shown)
    return (
      <View
        key={shown.id}
        device={shown}
        visible={visible}
        controls={controls}
        back={() => void run(call("closeDevice", thread))}
        stop={() => void stop([shown])}
      />
    );
  const stoppable = state?.devices.filter((device) => device.state === "running" && !device.physical);
  return (
    <>
      <div className="panel-title row">
        Devices
        <span className="fill" />
      </div>
      {!enabled ? (
        <Setup enable={controls.enable} />
      ) : (
        <div className="scroll panel-body devices-list">
          {problem && (
            <p role="alert" className="devices-problem">
              {problem}
            </p>
          )}
          {!state?.listed && <p role="status">Finding devices…</p>}
          {state?.listed &&
            (["android", "ios"] as const).map((platform) => {
              const devices = state.devices.filter((device) => device.platform === platform);
              const reason = state.missing.find((item) => item.platform === platform)?.reason;
              return (
                <section key={platform}>
                  <h3>{heading(platform, devices)}</h3>
                  {reason && <p>{reason}</p>}
                  {devices.map((device) => (
                    <div className="row devices-item" key={device.id}>
                      <Smartphone />
                      <div className="fill">
                        <div className="clip">{device.name}</div>
                        <small className="clip">
                          {[device.version, device.physical && "Physical", states[device.state]]
                            .filter(Boolean)
                            .join(" · ")}
                        </small>
                        {device.note && <small>{device.note}</small>}
                      </div>
                      {device.state === "running" && !device.physical && (
                        <button
                          data-tip="Stop"
                          aria-label={"Stop " + device.name}
                          onClick={() => void stop([device])}
                        >
                          <Square />
                        </button>
                      )}
                      <button
                        className="devices-open"
                        aria-label={(device.state === "stopped" ? "Start " : "Open ") + device.name}
                        disabled={device.state === "unavailable" || device.state === "stopping"}
                        onClick={() => void run(call("openDevice", thread, device.id))}
                      >
                        {device.state === "stopped" ? "Start" : "Open"}
                      </button>
                    </div>
                  ))}
                </section>
              );
            })}
          {state?.listed && (
            <div className="row">
              <button className="devices-open" disabled={looking} onClick={() => void refresh()}>
                {looking ? "Refreshing…" : "Refresh devices"}
              </button>
              {!!stoppable?.length && (
                <button className="devices-open" onClick={() => void stop(stoppable)}>
                  Stop all devices
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
