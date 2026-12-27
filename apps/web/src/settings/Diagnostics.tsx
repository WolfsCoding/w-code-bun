import { useEffect, useState } from "react";
import { CircleStop, Copy, Download, RefreshCw } from "@w-code/icons";
import {
  eventText,
  formatBytes,
  leftOut,
  problemText,
  processTotals,
  reportText,
  systemLines,
  type Diagnostics,
  type ProcessInfo,
} from "@w-code/diagnostics";
import { call } from "../app/api";
import { t } from "../i18n";
import { dateTime, type TimeFormat } from "../app/time";
import { ConfirmDialog } from "../ui/dialogs";
import { Group, Row } from "./Controls";
import { ResourceHistory } from "./Resources";
import "./diagnostics.css";

function download(text: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  link.download = "w-code-report.txt";
  link.click();
  URL.revokeObjectURL(link.href);
}

/** What the report says is in English, as whoever gets it has to read it. */
export function AppHealth({ desktop, format, machine }: { desktop: boolean; format: TimeFormat; machine?: string }) {
  const [report, setReport] = useState<Diagnostics>();
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  const [asked, ask] = useState<ProcessInfo>();
  useEffect(() => {
    if (!busy) return;
    let active = true;
    (machine ? call("linkedMaintenance", machine, "diagnostics", []) as Promise<Diagnostics> : call("diagnostics"))
      .then((next) => active && setReport(next))
      .catch((error: Error) => active && setMessage(error.message))
      .finally(() => active && setBusy(false));
    return () => {
      active = false;
    };
  }, [busy]);
  function send(work: () => Promise<unknown>, done: string) {
    work().then(
      () => setMessage(done),
      (error: Error) => setMessage(error.message),
    );
  }
  const wait = busy ? t("Checking…") : t("Unavailable");
  return (
    <Group
      title={t("Report a problem")}
      action={
        <button
          data-tip
          aria-label={t("Refresh diagnostics")}
          disabled={busy}
          onClick={() => {
            setMessage("");
            setBusy(true);
          }}
        >
          <RefreshCw className={busy ? "spin" : ""} />
        </button>
      }
    >
      <Row
        id="report"
        title={t("Diagnostics report")}
        description={
          <>
            {t("Everything listed below, as text.")} {t(leftOut)} {t("Nothing is sent anywhere.")}
            {message && (
              <span role="status" className="diag-message">
                {message}
              </span>
            )}
          </>
        }
      >
        <button
          className="pref-action"
          disabled={!report}
          onClick={() =>
            send(() => navigator.clipboard.writeText(reportText(report!)), t("Copied the report."))
          }
        >
          <Copy />
          {t("Copy report")}
        </button>
        <button
          className="pref-action"
          disabled={!report}
          onClick={() =>
            send(
              async () => (desktop ? call("saveDiagnostics") : download(reportText(report!))),
              t("Saved the report."),
            )
          }
        >
          <Download />
          {t("Save report")}
        </button>
      </Row>
      <Row
        id="system"
        title={t("System")}
        description={
          report
            ? systemLines(report).map((line) => (
                <span key={line} translate="no">
                  {line}
                </span>
              ))
            : wait
        }
      />
      <ResourceHistory machine={machine} read={report} format={format} />
      <Row
        id="processes"
        title={t("Processes")}
        description={
          !report ? (
            wait
          ) : report.processes ? (
            <span translate="no">{processTotals(report.processes)}</span>
          ) : (
            t("The system did not list them.")
          )
        }
        below={
          report?.processes && (
            <div className="diag-scroll" tabIndex={0} role="region" aria-label={t("Process list")}>
              <table className="diag-table">
                <thead>
                  <tr>
                    <th>{t("Name")}</th>
                    <th translate="no">PID</th>
                    <th translate="no">CPU</th>
                    <th>{t("Memory")}</th>
                    <th aria-label={t("Stop")} />
                  </tr>
                </thead>
                <tbody translate="no">
                  {report.processes.map((process) => (
                    <tr key={process.pid}>
                      <td style={{ paddingLeft: process.depth * 16 }}>{process.name}</td>
                      <td>{process.pid}</td>
                      <td>{process.cpu.toFixed(1)}%</td>
                      <td>{formatBytes(process.memory)}</td>
                      <td>
                        {!machine && process.stoppable && (
                          <button
                            data-tip={t("Stop")}
                            aria-label={t("Stop {name} ({pid})", {
                              name: process.name,
                              pid: process.pid,
                            })}
                            onClick={() => ask(process)}
                          >
                            <CircleStop />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      />
      <Row
        id="events"
        title={t("Recent events")}
        description={
          report
            ? t("The app's own log, newest first. It stays on this computer and keeps no messages.")
            : wait
        }
        below={
          report && (
            <div className="diag-scroll" tabIndex={0} role="region" aria-label={t("Event list")}>
              <ol className="diag-events" translate="no">
                {report.events.map((event, index) => (
                  <li key={index}>
                    <time>{dateTime(event.time, format)}</time>
                    <span>
                      {eventText(event)}
                      {"problem" in event && event.problem && (
                        <small>{problemText(event.problem)}</small>
                      )}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )
        }
      />
      {asked && (
        <ConfirmDialog
          dialog={{
            title: t("Stop {name}?", { name: asked.name }),
            description: t(
              "This ends process {pid} at once, with everything it started. An agent or terminal that uses it stops or reports an error, and work it did not save is lost.",
              { pid: asked.pid },
            ),
            confirmLabel: t("Stop process"),
            destructive: true,
            initialFocus: "cancel",
            async onConfirm() {
              await call("endProcess", asked.pid, asked.started);
              setMessage("");
              setBusy(true);
            },
          }}
          close={() => ask(undefined)}
        />
      )}
    </Group>
  );
}
