import { useEffect, useState } from "react";
import type { Info, Methods, TelemetryStatus } from "@w-code/contracts";
import type { Preferences } from "@w-code/preferences";
import { isDecided } from "@w-code/policy";
import { call } from "../app/api";
import { t } from "../i18n";
import { ConfirmDialog, DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { Checkbox } from "../ui/Checkbox";
import { Select } from "../ui/Select";
import { Row } from "./Controls";
import type { SettingsController } from "./preferences";

type Tier = Preferences["telemetryTier"];
type Host = { id: string; label: string; status?: TelemetryStatus };
const levels: Record<Tier, number> = { off: 0, minimal: 1, full: 2 };

function useHosts(enabled: boolean) {
  const [hosts, setHosts] = useState<Host[]>([]);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    async function read() {
      const { machines } = await call("machines", { type: "list" });
      if (!active) return;
      const linked = machines.filter((m) => !m.disabled && m.link && m.link !== "off");
      setHosts(linked.map(({ id, label }) => ({ id, label })));
      await Promise.all(
        linked.map(async ({ id }) => {
          const status = await call("telemetrySettings", id).catch(() => undefined);
          if (active && status && Object.hasOwn(levels, status.tier))
            setHosts((list) => list.map((host) => (host.id === id ? { ...host, status } : host)));
        }),
      );
    }
    void read().catch(() => {
      if (active) setHosts([]);
    });
    return () => {
      active = false;
    };
  }, [enabled, revision]);
  return { hosts, refresh: () => refresh((n) => n + 1) };
}

export function Telemetry({
  controller,
  info,
  privacy,
}: {
  controller: SettingsController;
  info: Info;
  privacy: () => void;
}) {
  const { hosts, refresh } = useHosts(
    !!info.remote && !info.remote.device && info.policy?.limits.connect !== false,
  );
  const [review, setReview] = useState<{ tier: Tier; peers: Host[]; selected: string[] }>();
  const next = review?.tier;
  const [details, show] = useState<ReturnType<Methods["telemetrySummary"]>>();
  const { destination, locked } = info.telemetry ?? {};
  const tier = locked ? "off" : controller.preferences.telemetryTier;
  const reason = locked
    ? t("Locked by {source}.", { source: "DO_NOT_TRACK" })
    : isDecided(info.policy, "telemetryTier")
      ? t("Managed by {organization}", { organization: info.policy!.organization })
      : info.remote?.device
        ? t("Read-only")
        : undefined;
  const labels = { off: t("Off"), minimal: t("Minimal"), full: t("Full") };
  const descriptions = {
    off: t("Sends no usage data, error reports or diagnostics."),
    minimal: t("Counts turns by provider."),
    full: t("Also records error counts and turn durations."),
  };
  const where = destination
    ? t("Reports go to {destination}. Full reports include model names and error types.", {
        destination,
      })
    : t("Counts stay in memory on this host. No external collector is configured.");
  const [error, fail] = useState("");
  const differing = hosts.filter((host) => host.status?.tier !== tier);
  function choose(level: Tier) {
    fail("");
    // Freeze the list and reviewed destinations while the confirmation is open.
    setReview({
      tier: level,
      peers: hosts.filter(({ status }) => status && !status.locked && status.tier !== level),
      selected: [],
    });
  }
  async function apply() {
    if (!review) return;
    const { tier: level, peers, selected } = review;
    if (level !== tier) controller.write("device", { telemetryTier: level });
    const failures = await Promise.all(
      peers.map(async ({ id, label, status }) => {
        if (!status || (levels[status.tier] < levels[level] && !selected.includes(id))) return;
        try {
          await call("telemetrySettings", id, {
            from: status.tier,
            tier: level,
            destination: status.destination,
          });
        } catch {
          return label;
        }
      }),
    );
    const names = failures.filter(Boolean).join(", ");
    if (names) fail(t("Not changed: {names}.", { names }));
    if (peers.length) refresh();
  }
  function learn() {
    fail("");
    call("telemetrySummary").then(show, (e) => fail(String(e)));
  }
  return (
    <Row
      id="telemetryTier"
      title={t("Telemetry")}
      description={
        <>
          {reason ?? descriptions[tier]} {!reason && tier !== "off" && where}{" "}
          <button className="telemetry-link" onClick={learn}>
            {t("Learn more")}
          </button>
        </>
      }
      below={
        error || differing.length ? (
          <div className="telemetry-hosts">
            {error && <p role="alert">{error}</p>}
            {differing.map(({ id, label, status }) => (
              <p key={id}>
                {label} &middot; {status ? labels[status.tier] : t("Unavailable")}{" "}
                {status?.locked && t("Read-only")}
              </p>
            ))}
            {!reason && differing.some(({ status }) => status && !status.locked) && (
              <button className="pref-action" onClick={() => choose(tier)}>
                {t("Apply everywhere")}
              </button>
            )}
            {differing.some(({ status }) => !status) && (
              <button className="pref-action" onClick={refresh}>
                {t("Refresh")}
              </button>
            )}
          </div>
        ) : undefined
      }
    >
      <div className="pref-choice">
        <Select<Tier>
          align="end"
          label={t("Telemetry level")}
          value={tier}
          disabled={!!reason}
          options={Object.entries(labels) as [Tier, string][]}
          onChange={choose}
        />
      </div>
      {review && next && (
        <ConfirmDialog
          dialog={{
            title:
              next === "off"
                ? t("Turn telemetry off?")
                : t("Use {level} telemetry?", { level: labels[next] }),
            description:
              next === "off"
                ? t("This clears the session counts and stops reporting on this host.")
                : descriptions.minimal + " " + (next === "full" ? descriptions.full + " " : "") + where,
            confirmLabel: next === "off" ? t("Turn off") : t("Use {level}", { level: labels[next] }),
            cancelLabel: t("Cancel"),
            onConfirm: apply,
          }}
          close={() => setReview(undefined)}
        >
          {review.peers.map(({ id, label, status }) => {
            if (!status) return null;
            if (levels[status.tier] > levels[next])
              return (
                <p key={id}>
                  {label} &middot; {labels[status.tier]} &rarr; {labels[next]}
                </p>
              );
            return (
              <label key={id} className="telemetry-peer">
                <Checkbox
                  checked={review.selected.includes(id)}
                  onChange={(event) =>
                    setReview({
                      ...review,
                      selected: event.target.checked
                        ? [...review.selected, id]
                        : review.selected.filter((key) => key !== id),
                    })
                  }
                />
                <span>
                  {t("Also send more from")} {label} &middot; {status.destination ?? t("Local only")}
                </span>
              </label>
            );
          })}
        </ConfirmDialog>
      )}
      {details && (
        <Modal label={t("Privacy & telemetry")} close={() => show(undefined)} className="wc-confirm">
          <div className="wc-confirm-copy">
            <h2>{t("Privacy & telemetry")}</h2>
            <p>{where}</p>
            <p>
              {t(
                "Changing the level clears the session counts. Local diagnostic logs are separate. Telemetry excludes prompts, replies, files and error messages.",
              )}
            </p>
            {Object.entries(details.providers).map(([provider, count]) => (
              <p key={provider}>
                {provider} · {count}
              </p>
            ))}
            {tier === "full" && (
              <p>
                {t("{errors} errors · {seconds} seconds", {
                  errors: details.errors,
                  seconds: details.seconds,
                })}
              </p>
            )}
            {details.failed > 0 && <p role="alert">{t("Some reports could not be delivered.")}</p>}
          </div>
          <DialogActions>
            <DialogButton onClick={privacy}>{t("Privacy policy")}</DialogButton>
            <DialogButton onClick={() => show(undefined)}>{t("Close")}</DialogButton>
          </DialogActions>
        </Modal>
      )}
    </Row>
  );
}
