// Sections, labels and presets follow T3 Code's DeviceToolsPanel.tsx. See NOTICE.md.
import { useEffect, useState, type ReactNode } from "react";
import { X } from "@w-code/icons";
import {
  orientations,
  permissions,
  textSizes,
  type Device,
  type DeviceAction,
  type DeviceDetail,
  type DevicePermission,
  type Orientation,
  type TextSize,
} from "@w-code/devices";
import { call } from "../app/api";
import { Checkbox } from "../ui/Checkbox";
import { Segments } from "../ui/Segments";
import { Select } from "../ui/Select";
import { TextField } from "../ui/TextField";

const cities = {
  "San Francisco": [37.7749, -122.4194],
  "New York": [40.7128, -74.006],
  London: [51.5074, -0.1278],
  Stockholm: [59.3293, 18.0686],
  Tokyo: [35.6762, 139.6503],
} as const;
type City = keyof typeof cities;
const pairs = <Key extends string>(record: Record<Key, string>) =>
  Object.entries(record) as [Key, string][];

function Submit({
  label,
  action,
  disabled,
  submit,
}: {
  label: string;
  action: string;
  disabled: boolean;
  submit: (value: string) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <form
      className="row"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) submit(value.trim());
      }}
    >
      <TextField
        size="sm"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button disabled={disabled || !value.trim()}>{action}</button>
    </form>
  );
}
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

export function DeviceTools({ device, close }: { device: Device; close: () => void }) {
  const { id, platform, physical } = device;
  const android = platform === "android";
  const [detail, setDetail] = useState<DeviceDetail>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [app, setApp] = useState<string>();
  const [permission, setPermission] = useState<DevicePermission>("camera");
  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setProblem("");
    const failed = (error: unknown) =>
      setProblem((old) => old || (error instanceof Error ? error.message : String(error)));
    await work().catch(failed);
    // Also after a failure, which can leave a setting as it was.
    await call("deviceDetail", id).then(setDetail, failed);
    setBusy(false);
  }
  /** `shown` is what the controls say until the device answers. */
  function act(action: DeviceAction, shown?: DeviceDetail) {
    if (shown) setDetail((old) => ({ ...old, ...shown }));
    void run(() => call("deviceAction", id, action));
  }
  useEffect(() => {
    void run(async () => {});
  }, [id]);
  const target = app ?? detail?.app ?? "";
  const toggle = (label: string, type: "reduceMotion" | "network", on?: boolean) => (
    <label className="row">
      <span className="fill">{label}</span>
      <Checkbox
        checked={on ?? false}
        disabled={busy || on === undefined}
        onChange={({ target }) => act({ type, on: target.checked }, { [type]: target.checked })}
      />
    </label>
  );
  return (
    <aside className="device-tools" aria-label="Device tools" aria-busy={busy}>
      <div className="row device-tools-head">
        <strong className="fill">Tools</strong>
        <button data-tip aria-label="Close tools" onClick={close}>
          <X />
        </button>
      </div>
      <div className="scroll">
        {problem && <p role="alert">{problem}</p>}
        {!detail && !problem && <p role="status">Reading device settings…</p>}
        <Section title="App">
          {android && (
            <div className="row">
              <span>Foreground</span>
              <code className="fill clip">{detail?.app ?? "-"}</code>
            </div>
          )}
          {detail?.app && (
            <div className="row">
              <button disabled={busy} onClick={() => act({ type: "terminate", app: detail.app! })}>
                Terminate
              </button>
              <button disabled={busy} onClick={() => act({ type: "launch", app: detail.app! })}>
                Relaunch
              </button>
            </div>
          )}
          <Submit
            label="https://… or myapp://"
            action="Open"
            disabled={busy}
            submit={(url) => act({ type: "openLink", url })}
          />
          <Submit
            label={android ? "Package name to launch" : "Bundle ID to launch"}
            action="Launch"
            disabled={busy}
            submit={(name) => act({ type: "launch", app: name })}
          />
        </Section>
        <Section title={physical ? "Phone" : android ? "Emulator" : "Simulator"}>
          <div className="row">
            <span className="fill">Appearance</span>
            <Segments
              label="Appearance"
              value={detail?.dark === undefined ? undefined : detail.dark ? "dark" : "light"}
              options={[
                ["light", "Light"],
                ["dark", "Dark"],
              ]}
              disabled={busy}
              onChange={(value) => {
                const dark = value === "dark";
                act({ type: "appearance", dark }, { dark });
              }}
            />
          </div>
          <div className="row">
            <span className="fill">Text size</span>
            <Select<TextSize>
              label="Text size"
              value={detail?.textSize ?? "default"}
              options={pairs(textSizes)}
              disabled={busy}
              onChange={(size) => act({ type: "textSize", size }, { textSize: size })}
            />
          </div>
          {android && (
            <>
              <div className="row">
                <span className="fill">Orientation</span>
                <Select<Orientation | "">
                  label="Orientation"
                  value=""
                  options={[["", "Rotate to…"], ...pairs(orientations)]}
                  disabled={busy}
                  onChange={(to) => to && act({ type: "rotate", to })}
                />
              </div>
              {toggle("Reduce Motion", "reduceMotion", detail?.reduceMotion)}
              {toggle("Network", "network", detail?.network)}
            </>
          )}
        </Section>
        {!physical && (
          <Section title="Location">
            <div className="row">
              <span className="fill">Set location</span>
              <Select<City | "">
                label="Set location"
                value=""
                options={[
                  ["", "Choose a city…"],
                  ...(Object.keys(cities) as City[]).map((city) => [city, city] as const),
                ]}
                disabled={busy}
                onChange={(city) =>
                  city &&
                  act({ type: "location", latitude: cities[city][0], longitude: cities[city][1] })
                }
              />
            </div>
            <Submit
              label="Latitude, longitude"
              action="Set"
              disabled={busy}
              submit={(value) => {
                const [latitude, longitude] = value.split(/[,\s]+/).map(Number);
                act({ type: "location", latitude, longitude });
              }}
            />
          </Section>
        )}
        <Section title="Permissions">
          <TextField
            size="sm"
            aria-label="App ID"
            placeholder={android ? "Package name" : "Bundle ID"}
            value={target}
            onChange={(e) => setApp(e.target.value)}
          />
          <div className="row">
            <span className="fill">
              <Select
                label="Permission"
                value={permission}
                options={pairs(permissions)}
                disabled={busy}
                onChange={setPermission}
              />
            </span>
            {[true, false].map((grant) => (
              <button
                key={String(grant)}
                disabled={busy || !target}
                onClick={() => act({ type: "permission", app: target, permission, grant })}
              >
                {grant ? "Grant" : "Revoke"}
              </button>
            ))}
          </div>
        </Section>
      </div>
    </aside>
  );
}
