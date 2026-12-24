import { useEffect, useRef, useState } from "react";
import type { UpdateState } from "../../../packages/protocol/update";
import { version } from "../../../package.json";
import { call } from "../app/api";
import { counted, t } from "../i18n";
import { ManagedBy, usePolicy } from "../policy/Managed";
import { usePreferences } from "../settings/context";
import { Row } from "../settings/Controls";
import { dateTime } from "../app/time";
import "./update.css";

/** Follows the app's updater. The host has no way to push, so the page asks. */
function useUpdate(every: number) {
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [error, setError] = useState("");
  const active = useRef(true);
  const read = () =>
    call("updateState").then(
      (next) => active.current && setUpdate(next),
      // The app is restarting or another call reports the fault.
      () => {},
    );
  useEffect(() => {
    active.current = true;
    void read();
    const timer = setInterval(read, every);
    addEventListener("focus", read);
    return () => {
      active.current = false;
      clearInterval(timer);
      removeEventListener("focus", read);
    };
  }, [every]);
  function act(method: "checkForUpdate" | "installUpdate") {
    setError("");
    const done = call(method).catch((e) => setError(e instanceof Error ? e.message : String(e)));
    void read();
    void done.then(read);
  }
  return { update, error: error || update?.error, act };
}

const waiting = (running: number) =>
  counted(
    running,
    "{count} agent is working. The update waits until it is done.",
    "{count} agents are working. The update waits until they are done.",
  );

/** Tells the user that a new version is there. It never covers a dialog and asks once per version. */
export function UpdateNotice() {
  const { update, error, act } = useUpdate(20_000);
  const [later, setLater] = useState<string>();
  if (!update?.next || later === update.next || !["ready", "installing"].includes(update.phase))
    return null;
  return (
    <section className="popup update-notice" aria-label={t("Update")}>
      <strong>{t("W Code Bun {version} is ready", { version: update.next })}</strong>
      <p role="status">
        {error ||
          (update.running
            ? waiting(update.running)
            : t("It installs when you restart the app. Open terminals end then."))}
      </p>
      <div className="row">
        <button onClick={() => setLater(update.next)}>{t("Later")}</button>
        <button
          className="primary"
          disabled={!!update.running || update.phase === "installing"}
          onClick={() => act("installUpdate")}
        >
          {update.phase === "installing" ? t("Restarting…") : t("Restart now")}
        </button>
      </div>
    </section>
  );
}

function describe(update: UpdateState, checked?: string) {
  switch (update.phase) {
    case "checking":
      return t("Looking for a new version…");
    case "downloading":
      return t("Downloading version {version}…", { version: update.next! });
    case "installing":
      return t("Restarting…");
    case "ready":
      return (
        t("Version {version} is ready.", { version: update.next! }) +
        " " +
        (update.running
          ? waiting(update.running)
          : t("It installs when you restart the app. Open terminals end then."))
      );
    case "idle":
      return checked
        ? t("This is the newest version. Last checked {time}.", { time: checked })
        : t("Not checked yet.");
  }
}

/** The Updates row on Settings → About. */
export function UpdateRow({ supported }: { supported: boolean }) {
  const policy = usePolicy();
  return supported ? (
    <Updates />
  ) : (
    <Row
      id="update"
      title={t("Updates")}
      description={
        policy?.limits.updates === false ? (
          <ManagedBy policy={policy} />
        ) : (
          t("This copy of W Code does not update itself.")
        )
      }
    />
  );
}
function Updates() {
  const { update, error, act } = useUpdate(1000);
  const { timeFormat } = usePreferences();
  if (!update) return <Row id="update" title={t("Updates")} description={version} />;
  const checked = update.checkedAt && dateTime(update.checkedAt, timeFormat);
  const busy = update.phase !== "idle" && update.phase !== "ready";
  return (
    <Row id="update" title={t("Updates")} description={error || describe(update, checked || undefined)}>
      <button className="pref-action" disabled={busy} onClick={() => act("checkForUpdate")}>
        {t("Check now")}
      </button>
      {update.phase === "ready" && (
        <button className="pref-action" disabled={!!update.running} onClick={() => act("installUpdate")}>
          {t("Restart now")}
        </button>
      )}
    </Row>
  );
}
