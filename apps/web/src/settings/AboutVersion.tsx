import { useEffect, useState } from "react";
import type { Info } from "@w-code/contracts";
import type { UpdateState } from "@w-code/contracts/update";
import { version } from "../../../../package.json";
import { useAccounts } from "../agents/accounts";
import { call } from "../app/api";
import { t } from "../i18n";
import { ManagedBy, usePolicy } from "../policy/Managed";
import { ConfirmDialog, DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { Select } from "../ui/Select";
import { useUpdate, waiting } from "../update/Update";
import { Row } from "./Controls";

type Track = NonNullable<UpdateState["track"]>;
const label = (track: Track) => (track === "nightly" ? t("Nightly") : t("Stable"));

function SwitchTrack({ track, linked, close }: { track: Track; linked: boolean; close: () => void }) {
  const [machines, setMachines] = useState<string[]>([]);
  const [offer, setOffer] = useState<{ version: string; downloads?: string }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    if (linked) {
      void call("machines", { type: "list" }).then(
        ({ machines }) => {
          if (live) setMachines(machines.filter((m) => !m.disabled && m.connected).map((m) => m.label));
        },
        () => {},
      );
    }
    call("updateTrack", track, false).then(
      (result) => live && setOffer(result),
      (e) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [track, linked]);
  async function change() {
    if (!offer) return;
    setBusy(true);
    try {
      const result = await call("updateTrack", track, true, offer.version);
      if (result.downloads && !(await call("openLink", result.downloads)))
        throw Error(t("Could not open the downloads page."));
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }
  const action = t("Switch to {track}", { track: label(track) });
  const title = t("Switch to {track}?", { track: label(track) });
  return (
    <Modal alert className="wc-confirm" label={title} close={() => !busy && close()}>
      <div className="wc-confirm-copy">
        <h2>{title}</h2>
        {offer ? (
          <p>
            {t("W Code {version}", { version: offer.version })} ·{" "}
            {offer.downloads
              ? t("Install this build from the publisher’s downloads page to finish switching tracks.")
              : t("Resume updates for this build on this computer.")}
          </p>
        ) : (
          !error && <p>{t("Checking releases…")}</p>
        )}
        {offer && machines.length > 0 && (
          <p>
            {t("Update these connected machines separately. {names}", { names: machines.join(", ") })}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      <DialogActions busy={busy}>
        <DialogButton disabled={busy} onClick={close}>
          {t("Cancel")}
        </DialogButton>
        {offer && (
          <DialogButton variant="primary" disabled={busy} onClick={change}>
            {action}
          </DialogButton>
        )}
      </DialogActions>
    </Modal>
  );
}

export function AboutVersion({ info, address }: { info: Info; address?: string }) {
  const policy = usePolicy();
  const accounts = useAccounts();
  const denied = policy?.limits.updates === false;
  const enabled = !!info.updates && !denied;
  const desktop = info.desktop || !!info.updates;
  const { update, error, act, read } = useUpdate(enabled ? 1000 : 0);
  const [switchTo, choose] = useState<Track>();
  const [install, confirm] = useState<string>();
  const [copyError, fail] = useState(false);
  const current = update?.version ?? version;
  async function copy() {
    try {
      await navigator.clipboard.writeText(current);
      fail(false);
    } catch {
      fail(true);
    }
  }
  const track = update?.track ?? "stable";
  const offTrack = update?.installedTrack && update.installedTrack !== track;
  const phase = update?.phase;
  const busy =
    !enabled || !update || phase === "checking" || phase === "downloading" || phase === "installing";
  const ready = phase === "ready";
  const available = phase === "available";
  const action = ready
    ? t("Install")
    : available
      ? t("Download")
      : phase === "checking"
        ? t("Checking…")
        : phase === "downloading"
          ? t("Downloading…")
          : phase === "installing"
            ? t("Restarting…")
            : update?.checkedAt && !offTrack && !error
              ? t("Up to Date")
              : t("Check for Updates");
  function run() {
    if (ready) return confirm(update?.next);
    if (available) return act("downloadUpdate");
    for (const account of accounts)
      if (account.enabled && account.installed) void call("cliInfo", account.id).catch(() => {});
    act("checkForUpdate");
  }
  const description =
    denied && desktop ? (
      <ManagedBy policy={policy} />
    ) : desktop && !enabled ? (
      t("Automatic updates are not available in this build.")
    ) : (
      error ||
      (ready && update?.running ? (
        waiting(update.running)
      ) : update?.downloads ? (
        <>
          {t("Update {version} available.", { version: update.next! })}{" "}
          <a href={update.downloads} target="_blank" rel="noopener noreferrer">
            {t("Open downloads")}
          </a>
        </>
      ) : ready || available ? (
        t("Update available.")
      ) : (
        t("Current version of the application.")
      ))
    );
  return (
    <>
      <Row
        id={address ? "access-version" : "update"}
        title={t("Version")}
        mark={
          <button
            className="about-version"
            data-tip={t("Copy version")}
            aria-label={t("Copy version {version}", { version: current })}
            onClick={copy}
          >
            <code>{current}</code>
          </button>
        }
        description={
          <>
            {address && !denied && !error && !available && !ready ? address : description}
            {copyError && <span role="alert">{t("Could not copy version")}</span>}
          </>
        }
      >
        {desktop && (!address || enabled) && (
          <button
            className="pref-action"
            disabled={busy || (ready && !!update.running)}
            data-tip={update?.next ? t("Version {version}", { version: update.next }) : undefined}
            onClick={run}
          >
            {action}
          </button>
        )}
      </Row>
      {!address && desktop && (
        <Row
          id="update-track"
          title={t("Update track")}
          description={
            denied ? (
              <ManagedBy policy={policy} />
            ) : policy?.limits.allowNightly === false ? (
              t("Nightly builds are not available under your organization’s policy.")
            ) : offTrack ? (
              <>
                {t("This computer still runs {track}.", { track: label(update.installedTrack!) })}{" "}
                <button className="about-review" disabled={busy} onClick={() => choose(track)}>
                  {t("Review")}
                </button>
              </>
            ) : (
              t("Choose the release track for this app and its local server.")
            )
          }
        >
          <div className="pref-choice">
            <Select<Track>
              label={t("Update track")}
              value={track}
              options={
                policy?.limits.allowNightly === false
                  ? [["stable", label("stable")]]
                  : [
                      ["stable", label("stable")],
                      ["nightly", label("nightly")],
                    ]
              }
              disabled={busy || !!switchTo || ready}
              onChange={choose}
            />
          </div>
        </Row>
      )}
      {switchTo && (
        <SwitchTrack
          track={switchTo}
          linked={!!info.remote && !info.remote.device}
          close={() => {
            choose(undefined);
            void read();
          }}
        />
      )}
      {install && (
        <ConfirmDialog
          close={() => confirm(undefined)}
          dialog={{
            title: t("Install update?"),
            description: t(
              "W Code will restart to install version {version}. Open terminals will close.",
              { version: install },
            ),
            confirmLabel: t("Install"),
            cancelLabel: t("Cancel"),
            onConfirm: () => act("installUpdate"),
          }}
        />
      )}
    </>
  );
}
