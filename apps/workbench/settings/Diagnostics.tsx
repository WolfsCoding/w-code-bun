import { useEffect, useState } from "react";
import { Copy, Download, RefreshCw } from "lucide-react";
import {
  eventText,
  formatBytes,
  leftOut,
  problemText,
  processTotals,
  reportText,
  systemLines,
  type Diagnostics,
} from "../../../packages/diagnostics";
import { call } from "../api";
import { dateTime, type TimeFormat } from "../time";
import { Group, Row } from "./Controls";
import "./diagnostics.css";

function download(text: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  link.download = "w-code-report.txt";
  link.click();
  URL.revokeObjectURL(link.href);
}

export function AppHealth({ desktop, format }: { desktop: boolean; format: TimeFormat }) {
  const [report, setReport] = useState<Diagnostics>();
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!busy) return;
    let active = true;
    call("diagnostics")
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
        description={report ? systemLines(report).map((line) => <span key={line}>{line}</span>) : wait}
      />
      <Row
        id="processes"
        title="Processes"
        description={
          !report
            ? wait
            : report.processes
              ? processTotals(report.processes)
              : "The system did not list them."
        }
        below={
          report?.processes && (
            <div className="diag-scroll" tabIndex={0} role="region" aria-label="Process list">
              <table className="diag-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>PID</th>
                    <th>CPU</th>
                    <th>Memory</th>
                  </tr>
                </thead>
                <tbody>
                  {report.processes.map((process) => (
                    <tr key={process.pid}>
                      <td style={{ paddingLeft: process.depth * 16 }}>{process.name}</td>
                      <td>{process.pid}</td>
                      <td>{process.cpu.toFixed(1)}%</td>
                      <td>{formatBytes(process.memory)}</td>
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
              <ol className="diag-events">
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
    </Group>
  );
}
