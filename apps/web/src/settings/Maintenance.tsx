import { useEffect, useState } from "react";
import type { Info, Methods } from "@w-code/contracts";
import { formatBytes } from "@w-code/diagnostics";
import { isDecided } from "@w-code/policy";
import { ranges, resolvePreferences } from "@w-code/preferences";
import { call } from "../app/api";
import { dateTime } from "../app/time";
import { Held, ManagedBy } from "../policy/Managed";
import { BackgroundActivity } from "./BackgroundActivity";
import { Choice, FieldControl, Group, Row } from "./Controls";
import { Retention } from "./WorktreeField";
import { autoUpdate, continueAfterRestart, keepAwake, providerChecks } from "./catalog";
import type { SettingsController } from "./preferences";
import { Select } from "../ui/Select";
import { AppHealth } from "./Diagnostics";
import { readCleanup, useMaintenanceHosts } from "./maintenanceHosts";
import "./maintenance.css";

type Props = { controller: SettingsController; info: Info; diagnostics: (id?: string) => void };
const rules = [
  [
    "browserArtifactsAfterDays",
    "Delete old browser artifacts",
    "Delete saved browser captures after this many days. Older capture links will no longer open.",
  ],
  [
    "logsAfterDays",
    "Delete old rotated logs",
    "Delete inactive rotated log files after this many days. Current logs are kept.",
  ],
] as const;

type Scope = ReturnType<typeof useMaintenanceHosts>;
function Cleanup({
  controller,
  diagnostics,
  scope,
}: Pick<Props, "controller" | "diagnostics"> & { scope: Scope }) {
  const prefs = resolvePreferences(controller.stored, "device");
  const [state, setState] = useState<Awaited<ReturnType<typeof readCleanup>>>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const enabled = state?.some((s) => s.enabled);
  const reclaimable = !scope.selected ? (state?.[0]?.reclaimable ?? 0) : 0;
  useEffect(() => {
    let active = true;
    if (!busy && !scope.pending)
      readCleanup(scope.hosts).then(
        (next) => {
          if (active) setState(next);
        },
        (err) => {
          if (active) setError(String(err));
        },
      );
    return () => {
      active = false;
    };
  }, [controller.stored, busy, scope.pending]);
  async function run() {
    setBusy(true);
    setError("");
    try {
      setState(await readCleanup(scope.hosts, true));
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Group title="Artifacts and logs">
        {rules.map(([id, label, description]) => {
          const managed = isDecided(controller.stored.policy, id);
          return (
            <Row
              key={id}
              id={id}
              title={label}
              description={
                <>
                  {description}
                  {managed && <ManagedBy policy={controller.stored.policy!} />}
                </>
              }
            >
              <Held when={managed}>
                <Retention
                  key={prefs[id]}
                  label={label}
                  value={prefs[id]}
                  off={0}
                  max={ranges[id][1]}
                  save={(value) => controller.write("device", { [id]: value })}
                />
              </Held>
            </Row>
          );
        })}
      </Group>
      <Group title="Cleanup">
        <Row
          id="cleanup"
          title="Delete now"
          description={
            error ||
            (!state
              ? "Loading last run…"
              : state.map(({ label, enabled, report }, index) => (
                  <span key={index} style={{ display: "block" }}>
                    {state.length > 1 && label + " · "}
                    {!enabled
                      ? "Turn on a cleanup rule to use this."
                      : report
                        ? report.removed && report.bytes === 0
                          ? `Last run ${dateTime(report.time, prefs.timeFormat)}. ${report.removed} removed.`
                          : `Last run ${dateTime(report.time, prefs.timeFormat)}. ${formatBytes(report.bytes)} recovered.`
                        : "Cleanup hasn't run yet."}
                  </span>
                )))
          }
        >
          <button className="pref-action" disabled={!enabled || busy || scope.pending} onClick={run}>
            {busy ? "Deleting…" : "Delete now"}
          </button>
        </Row>
        {state?.map(
          ({ report, label }, index) =>
            report && (
              <details className="maintenance-report" key={index}>
                <summary>
                  {state.length > 1 && label + " · "}
                  Last run{" "}
                  <span>
                    {`${report.removed} removed, ${report.kept} kept, ${report.failed} failed`}
                  </span>
                </summary>
                {report.entries.map(({ kind, path, result, reason, bytes }, i) => (
                  <Row
                    key={i}
                    id={"cleanup-" + index + "-" + i}
                    title={kind}
                    description={
                      <>
                        {path}
                        {reason && <> · {reason}</>}
                      </>
                    }
                  >
                    {result} {bytes !== undefined && formatBytes(bytes)}
                  </Row>
                ))}
                {report.removed + report.kept + report.failed > report.entries.length && (
                  <p>Showing the first 100 results, prioritizing failures.</p>
                )}
              </details>
            ),
        )}
        {reclaimable >= 1024 ** 3 && (
          <Row id="reclaim" title="Unused database space" description={formatBytes(reclaimable)}>
            <button className="pref-action" onClick={() => diagnostics("storage")}>
              View storage
            </button>
          </Row>
        )}
      </Group>
    </>
  );
}

export function Maintenance(props: Props) {
  const scope = useMaintenanceHosts(props.info, props.controller);
  const { first, selected, links, select, hosts, loading, error, pending, writable, mixed, scoped } =
    scope;
  const [inspect, show] = useState(false);
  const sameDestination = hosts.every(
    (h) => h.data?.agentFeedback?.destination === first?.data?.agentFeedback?.destination,
  );
  return (
    <>
      {!!links.length && (
        <div className="pref-scope">
          <Select
            label="Environment scope"
            value={selected}
            disabled={pending}
            options={[
              ["*", "All environments"],
              ["", "Local"],
              ...links.map((m) => [m.id, m.label] as const),
            ]}
            onChange={(value) => {
              show(false);
              select(value);
            }}
          />
          {inspect && (
            <button className="pref-action" onClick={() => show(false)}>
              Back to Maintenance
            </button>
          )}
        </div>
      )}
      {error && (
        <p role="alert">
          {error}{" "}
          <button className="pref-action" onClick={scope.retry}>
            Retry
          </button>
        </p>
      )}
      {loading ? (
        pending && <p role="status">Loading…</p>
      ) : inspect ? (
        <AppHealth
          key={selected}
          machine={selected}
          desktop={false}
          format={props.controller.preferences.timeFormat}
        />
      ) : (
        <>
          {!writable && <p role="status">This selection includes a read-only environment.</p>}
          {mixed && (
            <p role="status">
              Settings differ across environments. Local values are shown. Changes apply to all selected
              environments.
            </p>
          )}
          <div className="maintenance-fields" inert={!writable}>
            <Fields
              key={selected}
              scope={scope}
              controller={scoped}
              info={{
                ...props.info,
                updates: selected ? undefined : props.info.updates,
                agentFeedback: sameDestination ? first.data?.agentFeedback : undefined,
              }}
              diagnostics={selected && selected !== "*" ? () => show(true) : props.diagnostics}
            />
          </div>
          {!writable && (
            <button
              className="pref-action"
              onClick={() => (selected && selected !== "*" ? show(true) : props.diagnostics())}
            >
              View diagnostics
            </button>
          )}
        </>
      )}
    </>
  );
}
function Fields({ controller, info, diagnostics, scope }: Props & { scope: Scope }) {
  const prefs = resolvePreferences(controller.stored, "device");
  const mode = prefs.agentFeedback;
  const destination = info.agentFeedback?.destination;
  const managed = isDecided(controller.stored.policy, "agentFeedback");
  const descriptions = {
    off: "Agents send no feedback.",
    "on-request": destination
      ? `When you ask, agents show you a short report about W Code and send it to ${destination} if you approve.`
      : "When you ask, agents show you a short report about W Code and save it in local diagnostics if you approve.",
    auto: destination
      ? `Agents also report W Code problems they hit on their own to ${destination}.`
      : "Agents also save reports about W Code problems they hit on their own in local diagnostics.",
  };
  return (
    <>
      <Group title="Updates">
        {info.updates && <FieldControl field={autoUpdate} controller={controller} scope="device" />}
        <FieldControl field={providerChecks} controller={controller} scope="device" />
        <FieldControl field={continueAfterRestart} controller={controller} scope="device" />
      </Group>
      <Group title="Background activity">
        <BackgroundActivity controller={controller} />
        <FieldControl field={keepAwake} controller={controller} scope="device" />
      </Group>
      <Cleanup {...{ controller, diagnostics, scope }} />
      <Group title="Diagnostics">
        {info.agentFeedback && (
          <Row
            id="agentFeedback"
            title="Agent feedback"
            description={
              <>
                {descriptions[mode]}
                {managed && <ManagedBy policy={controller.stored.policy!} />}
              </>
            }
          >
            <Choice
              title="Agent feedback"
              value={mode}
              disabled={managed}
              options={{ off: "Off", "on-request": "When I ask", auto: "Automatic" }}
              select={(v) => controller.write("device", { agentFeedback: v as typeof mode })}
            />
          </Row>
        )}
        {scope.writable && (
          <Row
            id="diagnostics"
            title="Diagnostics"
            description={
              scope.selected === "*"
                ? "Inspect processes, resource use, and logs on one environment at a time."
                : "Inspect processes, resource use, and logs on this environment."
            }
          >
            <button className="pref-action" onClick={() => diagnostics()}>
              View diagnostics
            </button>
          </Row>
        )}
      </Group>
    </>
  );
}

export function AgentReports() {
  const [reports, setReports] = useState<ReturnType<Methods["agentReports"]>>([]);
  useEffect(() => {
    call("agentReports")
      .then(setReports)
      .catch(() => {});
  }, []);
  if (!reports.length) return null;
  return (
    <Group title="Agent feedback">
      {reports.map(({ time, report }, i) => (
        <Row key={i} id={"feedback-" + i} title={dateTime(time)} description={report} />
      ))}
    </Group>
  );
}
