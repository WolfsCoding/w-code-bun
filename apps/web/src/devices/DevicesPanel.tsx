// The list, the setup and their wording follow T3 Code's DevicePanel.tsx and DeviceSetup.tsx. See
// NOTICE.md.
import { useEffect, useState } from "react";
import {
  Camera,
  ChevronLeft,
  House,
  LoaderCircle,
  PictureInPicture2,
  Plus,
  Power,
  RotateCcw,
  SlidersHorizontal,
  Smartphone2,
  Square,
  X,
} from "@w-code/icons";
import type { Device, DevicePlatform } from "@w-code/devices";
import { call } from "../app/api";
import { usePreferences } from "../settings/context";
import { Checkbox } from "../ui/Checkbox";
import { DeviceScreen, screenshot, useDeviceInput } from "./DeviceScreen";
import { DeviceTools } from "./DeviceTools";
import type { DeviceControls } from "./useDevices";
import "./devices.css";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function Setup({ enable }: Pick<DeviceControls, "enable">) {
  const [agents, setAgents] = useState(false);
  return (
    <div className="devices-setup">
      <Smartphone2 />
      <h2>Set up devices</h2>
      <p>
        See and control an Android emulator or phone beside this thread. W Code uses the Android tools on
        this computer and installs nothing here. While you watch a device, a small helper runs on it.
      </p>
      <label className="row">
        <Checkbox checked={agents} onChange={(e) => setAgents(e.target.checked)} />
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
  stop,
}: {
  device: Device;
  visible: boolean;
  controls: DeviceControls;
  stop: () => void;
}) {
  const [tools, showTools] = useState(false);
  const [wide, setWide] = useState(false);
  const [problem, setProblem] = useState("");
  const send = useDeviceInput(device.id, setProblem);
  const { usable } = device;
  const android = device.platform === "android";
  const running = device.state === "running";
  return (
    <>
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
            {android && (
              <button
                data-tip
                aria-label="Back"
                disabled={!running}
                onClick={() => send({ type: "key", key: "back" })}
              >
                <ChevronLeft />
              </button>
            )}
            <button
              data-tip
              aria-label="Home"
              disabled={!running}
              onClick={() => send({ type: "key", key: "home" })}
            >
              <House />
            </button>
            {android && (
              <button
                data-tip
                aria-label="Recents"
                disabled={!running}
                onClick={() => send({ type: "key", key: "recents" })}
              >
                <Square />
              </button>
            )}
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

function Tabs({
  devices,
  shown,
  show,
  close,
  list,
  float,
}: {
  devices: Device[];
  shown?: Device;
  show: (device: Device) => void;
  close: (device: Device) => void;
  list: () => void;
  float: () => void;
}) {
  return (
    <div className="tabs device-tabs">
      <div className="row tab-strip fill" role="tablist" aria-label="Open devices">
        {devices.map((device) => (
          <div className={"row tab" + (device === shown ? " active" : "")} key={device.id}>
            <button
              role="tab"
              aria-selected={device === shown}
              className="fill"
              data-tip={device.version + (device.machine ? " · " + device.machine : "")}
              onClick={() => show(device)}
              onAuxClick={(e) => e.button === 1 && close(device)}
            >
              <Smartphone2 />
              <span className="clip">{device.name}</span>
            </button>
            <button aria-label={"Close " + device.name} onClick={() => close(device)}>
              <X />
            </button>
          </div>
        ))}
        <button data-tip aria-label="Open another device" aria-pressed={!shown} onClick={list}>
          <Plus />
        </button>
      </div>
      <button
        data-tip
        aria-label="Float device over chat"
        disabled={shown?.state !== "running"}
        onClick={float}
      >
        <PictureInPicture2 />
      </button>
    </div>
  );
}

/** The devices of this computer and of added machines, and in tabs the ones this thread has open. */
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
  const { tabs = [], shown: shownId } = state?.open[thread] ?? {};
  const open = tabs.flatMap(({ id }) => state?.devices.find((device) => device.id === id) ?? []);
  const shown = open.find((device) => device.id === shownId);
  const stop = (devices: Device[]) =>
    run(
      call(
        "stopDevices",
        devices.map((device) => device.id),
      ),
    );
  const stoppable = state?.devices.filter((device) => device.state === "running" && !device.physical);
  const item = (device: Device) => {
    const machine = state?.machines.find(({ id }) => id === device.machine)?.name;
    const label = device.name + (machine ? " on " + machine : "");
    return (
      <div className="row devices-item" key={device.id}>
        <Smartphone2 />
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
          <button data-tip="Stop" aria-label={"Stop " + label} onClick={() => void stop([device])}>
            <Square />
          </button>
        )}
        <button
          className="devices-open"
          aria-label={(device.state === "stopped" ? "Start " : "Open ") + label}
          disabled={device.state === "unavailable" || device.state === "stopping"}
          onClick={() => void run(call("openDevice", thread, device.id))}
        >
          {device.state === "stopped" ? "Start" : "Open"}
        </button>
      </div>
    );
  };
  return (
    <>
      {enabled && open.length ? (
        <Tabs
          devices={open}
          shown={shown}
          show={(device) => void run(call("openDevice", thread, device.id))}
          close={(device) => void run(call("closeDevice", thread, device.id))}
          list={() => void run(call("listDevices", thread))}
          float={controls.float}
        />
      ) : (
        <div className="panel-title row">
          Devices
          <span className="fill" />
        </div>
      )}
      {enabled && shown ? (
        <View
          key={shown.id}
          device={shown}
          visible={visible}
          controls={controls}
          stop={() => void stop([shown])}
        />
      ) : !enabled ? (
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
              const devices = state.devices.filter(
                (device) => device.platform === platform && !device.machine,
              );
              const reason = state.missing.find((item) => item.platform === platform)?.reason;
              return (
                <section key={platform}>
                  <h3>{heading(platform, devices)}</h3>
                  {reason && <p>{reason}</p>}
                  {devices.map(item)}
                </section>
              );
            })}
          {state?.machines.map(({ id, name, listed, problem,kind }) => (
            <section key={id} aria-label={"Devices on " + name}>
              <h3>
                {name}
                <span className="devices-address"> · {kind==="expo"?"Expo":kind==="simlock"?"Simlock":"SSH"}{!kind&&name !== id && " · " + id}</span>
              </h3>
              {!listed && <p role="status">Connecting…</p>}
              {problem && <p>{problem}</p>}
              {state.devices.filter((device) => device.machine === id).map(item)}
            </section>
          ))}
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
