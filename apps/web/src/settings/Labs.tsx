// Adapted from T3 Code's LabsSettingsPanel. See licenses/t3code.txt.
import { useState } from "react";
import { TriangleAlert, X } from "@w-code/icons";
import { isDecided } from "@w-code/policy";
import { defaults, ranges } from "@w-code/preferences";
import { t } from "../i18n";
import { Switch } from "../ui/Switch";
import { ManagedBy } from "../policy/Managed";
import { Group, NumberInput, Row } from "./Controls";
import type { Context } from "./catalog";
import { labs } from "./labsFields";
import { enableAlerts } from "./notifications";
import type { SettingsController } from "./preferences";
import { serverSetting, useLabsScope } from "./labsScope";
import "./labs.css";

type Props = {
  controller: SettingsController;
  context: Context;
  linked: boolean;
  readOnly: boolean;
  connect: () => void;
};

export function Labs({ controller, context, connect, linked, readOnly }: Props) {
  const scope = useLabsScope(linked, !!context.fastCheckout);
  const prefs = scope.local
    ? context.preferences
    : { ...context.preferences, ...scope.remotes[0]?.settings };
  const { policy } = controller.stored;
  const [requesting, request] = useState(false);
  const [error, warn] = useState("");
  async function notify() {
    const notificationMode =
      prefs.notificationMode === "sound" ? "notifications-and-sound" : "notifications";
    request(true);
    warn("");
    try {
      await enableAlerts(notificationMode);
      controller.write("device", { notificationMode });
    } catch (e) {
      warn(e instanceof Error ? t(e.message) : String(e));
    } finally {
      request(false);
    }
  }
  return (
    <>
      {!prefs.labsWarningAccepted && (
        <div role="alert" className="labs-notice">
          <TriangleAlert />
          <div>
            <h3>{t("These are EXPERIMENTAL features.")}</h3>
            <p>{t("Things here can break, change and disappear at any point")}</p>
          </div>
          <button
            aria-label={t("Dismiss")}
            onClick={() => controller.write("device", { labsWarningAccepted: true })}
          >
            <X />
          </button>
        </div>
      )}
      {scope.bar}
      <Group title={t("Beta")}>
        {labs.map((field) => {
          const { id } = field;
          if (field.when && !field.when({ ...context, fastCheckout: scope.fastCheckout })) return null;
          const server = serverSetting(id);
          if (server && !scope.ready) return null;
          const mixed = server && scope.remotes.some((m) => m.settings[id] !== prefs[id]);
          const save = (value: boolean | number | null) => {
            if (!server || scope.local) controller.write("device", { [id]: value });
            if (server) void scope.write({ [id]: value });
          };
          if (id === "twoLineFolderRows" && !prefs.boringSidebarEnabled) return null;
          if (
            id === "workflowSkippedRunsKept" &&
            !prefs.workflowsEnabled &&
            !scope.remotes.some((m) => m.settings.workflowsEnabled)
          )
            return null;
          const guest = id === "guestSharingEnabled";
          const managed =
            (!server || scope.local) &&
            (isDecided(policy, id) ||
              (guest && !prefs.guestSharingEnabled && policy?.limits.connect === false));
          const disabled = readOnly || managed || (server && scope.disabled(id));
          const title = t(field.title);
          const reset =
            id === "workflowSkippedRunsKept" &&
            !disabled &&
            (mixed || prefs[id] !== defaults.workflowSkippedRunsKept);
          return (
            <Row
              key={id}
              id={id}
              title={title}
              description={
                <>
                  {guest ? (
                    <>
                      {t(
                        "Share a thread with a guest who watches it live in a browser and sends messages you approve. Manage access in",
                      )}{" "}
                      <button className="labs-connect" onClick={connect}>
                        {t("Sharing & access")}
                      </button>
                      . {t("Turning it off stops every guest link.")}
                    </>
                  ) : (
                    t(field.description)
                  )}
                  {managed && policy && <ManagedBy policy={policy} />}
                  {id === "closeToTray" && error && <span role="alert">{error}</span>}
                </>
              }
              resetLabel={t("Reset skipped runs kept to default")}
              reset={reset ? () => save(null) : undefined}
            >
              {id === "closeToTray" &&
                prefs.closeToTray &&
                !prefs.notificationMode.includes("notifications") && (
                  <button
                    className="pref-action"
                    disabled={requesting || isDecided(policy, "notificationMode")}
                    onClick={notify}
                  >
                    {t("Turn on notifications")}
                  </button>
                )}
              {field.kind === "switch" && (
                <Switch
                  label={title}
                  checked={!mixed && prefs[field.id]}
                  mixed={mixed}
                  disabled={disabled}
                  onChange={save}
                />
              )}
              {id === "workflowSkippedRunsKept" &&
                (disabled ? (
                  <span>{mixed ? t("Mixed") : prefs[id]}</span>
                ) : (
                  <NumberInput
                    label={title}
                    min={ranges[id][0]}
                    max={ranges[id][1]}
                    value={prefs[id]}
                    mixed={mixed}
                    save={save}
                  />
                ))}
            </Row>
          );
        })}
      </Group>
    </>
  );
}
