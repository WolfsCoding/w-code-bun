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
  const wait = busy ? "Checking…" : "Unavailable";
  return (
    <Group
      title="Report a problem"
      action={
        <button
          data-tip
          aria-label="Refresh diagnostics"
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
        title="Diagnostics report"
        description={
          <>
            Everything listed below, as text. {leftOut} Nothing is sent anywhere.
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
            send(() => navigator.clipboard.writeText(reportText(report!)), "Copied the report.")
          }
        >
          <Copy />
          Copy report
        </button>
        <button
          className="pref-action"
          disabled={!report}
          onClick={() =>
            send(
              async () => (desktop ? call("saveDiagnostics") : download(reportText(report!))),
              "Saved the report.",
            )
          }
        >
          <Download />
          Save report
        </button>
      </Row>
      <Row
        id="system"
        title="System"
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
        title="Processes"
        description={
          !report ? (
            wait
          ) : report.processes ? (
            <span translate="no">{processTotals(report.processes)}</span>
          ) : (
            "The system did not list them."
          )
        }
        below={
          report?.processes && (
            <div className="diag-scroll" tabIndex={0} role="region" aria-label="Process list">
              <table className="diag-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th translate="no">PID</th>
                    <th translate="no">CPU</th>
                    <th>Memory</th>
                    <th aria-label="Stop" />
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
                            data-tip="Stop"
                            aria-label={`Stop ${process.name} (${process.pid})`}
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
        title="Recent events"
        description={
          report
            ? "The app's own log, newest first. It stays on this computer and keeps no messages."
            : wait
        }
        below={
          report && (
            <div className="diag-scroll" tabIndex={0} role="region" aria-label="Event list">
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
            title: `Stop ${asked.name}?`,
            description: `This ends process ${asked.pid} at once, with everything it started. An agent or terminal that uses it stops or reports an error, and work it did not save is lost.`,
            confirmLabel: "Stop process",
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
