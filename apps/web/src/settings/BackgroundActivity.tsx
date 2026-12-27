import { useState } from "react";
import { Info, Minus, Plus, Settings } from "@w-code/icons";
import { isDecided } from "@w-code/policy";
import { baseline, ranges, resolvePreferences } from "@w-code/preferences";
import {
  backgroundKeys,
  backgroundPatch,
  customized,
  type Profile,
} from "@w-code/preferences/background";
import { t } from "../i18n";
import { ManagedBy } from "../policy/Managed";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { Switch } from "../ui/Switch";
import { Choice, Row } from "./Controls";
import type { SettingsController } from "./preferences";

const intervals = [
  [
    "gitFetchSeconds",
    "Git fetch interval",
    "Refresh remote branch status in the background.",
    5,
    "Git fetch interval",
  ],
  [
    "providerCheckSeconds",
    "Provider health interval",
    "Refresh provider availability, versions, and auth state. Model catalog updates follow Provider update checks.",
    30,
    "Provider health interval",
  ],
  [
    "powerActiveSeconds",
    "Host power monitor",
    "Poll host power state while clients are active.",
    5,
    "Active host power interval",
  ],
  [
    "powerIdleSeconds",
    "Idle host monitor",
    "Poll host power state when no foreground client is active.",
    30,
    "Idle host power interval",
  ],
] as const;
const pauses = [
  ["pauseWhenHostLocked", "Pause when host is locked"],
  ["pauseWhenHostLowPower", "Pause on host low power"],
  ["pauseWhenClientLowPower", "Pause on client low power"],
  ["pauseWhenOnBattery", "Pause on battery"],
] as const;

function Interval({
  label,
  value,
  min,
  max,
  step,
  save,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  save: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const current = draft?.trim() ? Number(draft) : value;
  const amount = Number.isFinite(current) ? Math.min(max, Math.max(min, Math.round(current))) : value;
  function commit(next: number) {
    setDraft(undefined);
    const seconds = Math.min(max, Math.max(min, next));
    if (seconds !== value) save(seconds);
  }
  return (
    <>
      <button
        aria-label={t("Decrease {label}", { label })}
        disabled={amount <= min}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => commit(amount - step)}
      >
        <Minus />
      </button>
      <input
        role="spinbutton"
        inputMode="numeric"
        aria-label={t("{label} in seconds", { label })}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={amount}
        value={draft ?? String(value)}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={() => commit(amount)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            commit(amount + (event.key === "ArrowUp" ? step : -step));
          }
          if (event.key === "Escape" && draft !== undefined) {
            event.preventDefault();
            event.stopPropagation();
            setDraft(undefined);
          }
        }}
      />
      <span>{t(amount === 1 ? "second" : "seconds")}</span>
      <button
        aria-label={t("Increase {label}", { label })}
        disabled={amount >= max}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => commit(amount + step)}
      >
        <Plus />
      </button>
    </>
  );
}

export function BackgroundActivity({ controller }: { controller: SettingsController }) {
  const [open, setOpen] = useState(false);
  const prefs = resolvePreferences(controller.stored, "device");
  const { policy } = controller.stored;
  const base = baseline(policy);
  const profile = prefs.backgroundProfile;
  const custom = customized(prefs).length > 0;
  const managed = isDecided(policy, "backgroundProfile");
  const names = {
    balanced: t("Balanced"),
    performance: t("Performance"),
    "battery-saver": t("Battery saver"),
  };
  const descriptions = {
    balanced: t("Pauses probes for idle clients, locked hosts, or low power mode."),
    performance: t("Allows scoped background probes while any subscribed client remains connected."),
    "battery-saver": t("Also pauses background probes when the host or client is on battery."),
  };
  const reset = () =>
    controller.write(
      "device",
      Object.fromEntries(["backgroundProfile", ...backgroundKeys].map((key) => [key, null])),
    );
  const changed =
    profile !== base.backgroundProfile || backgroundKeys.some((key) => prefs[key] !== base[key]);
  const close = () => setOpen(false);
  const hint = t(
    "This shared policy gates background work such as Git refreshes and provider health probes after their individual intervals elapse.",
  );
  return (
    <Row
      id="backgroundProfile"
      title={t("Background activity")}
      mark={
        <span tabIndex={0} data-tip={hint} aria-label={hint} className="maintenance-hint">
          <Info />
        </span>
      }
      description={
        <>
          {custom
            ? t("Uses custom intervals. Shared policy: {profile}.", { profile: names[profile] })
            : descriptions[profile]}
          {managed && <ManagedBy policy={policy!} />}
        </>
      }
      reset={changed && !managed ? reset : undefined}
    >
      <Choice
        title={t("Background activity")}
        value={custom ? "advanced" : profile}
        options={{ ...names, advanced: t("Advanced") }}
        disabled={managed}
        select={(key) =>
          key === "advanced"
            ? setOpen(true)
            : controller.write("device", backgroundPatch(key as Profile))
        }
      />
      {custom && (
        <button
          className="pref-action"
          aria-label={t("Configure advanced background activity")}
          data-tip={t("Configure background activity")}
          onClick={() => setOpen(true)}
        >
          <Settings />
        </button>
      )}
      {open && (
        <Modal label={t("Background Activity")} className="maintenance-advanced" close={close}>
          <div className="wc-confirm-copy">
            <h2>{t("Background Activity")}</h2>
            <p>{t("Tune the shared power policy and the background intervals that feed it.")}</p>
          </div>
          <div className="scroll maintenance-options">
            <div className="pref-group">
              <Row
                id="sharedPolicy"
                title={t("Shared policy")}
                description={t(
                  "Controls whether background work may run after a subscribed interval fires.",
                )}
              >
                <Choice
                  title={t("Shared background policy")}
                  value={profile}
                  options={names}
                  disabled={managed}
                  select={(value) =>
                    controller.write("device", backgroundPatch(value as Profile, prefs))
                  }
                />
              </Row>
              {intervals.map(([id, title, description, step, label]) => {
                const [min, max] = ranges[id];
                const value = prefs[id];
                const save = (n: number) => controller.write("device", { [id]: n });
                return (
                  <Row key={id} id={id} title={t(title)} description={t(description)}>
                    <fieldset disabled={isDecided(policy, id)} className="maintenance-seconds">
                      <Interval label={t(label)} {...{ value, min, max, step, save }} />
                    </fieldset>
                  </Row>
                );
              })}
              <div className="maintenance-pauses">
                {pauses.map(([id, label]) => (
                  <label key={id}>
                    {t(label)}
                    <Switch
                      label={t(label)}
                      checked={prefs[id]}
                      disabled={isDecided(policy, id)}
                      onChange={(v) => controller.write("device", { [id]: v })}
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>
          <DialogActions>
            <DialogButton onClick={reset}>{t("Reset all")}</DialogButton>
            <DialogButton variant="primary" onClick={close}>
              {t("Done")}
            </DialogButton>
          </DialogActions>
        </Modal>
      )}
    </Row>
  );
}
