import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "@w-code/icons";
import type { Provider, SourceLimits, UsageWindow } from "@w-code/contracts";
import { usageNames } from "@w-code/agents/usageAgents";
import { useAccounts } from "../agents/accounts";
import { usePreferences } from "../settings/context";
import { call } from "../app/api";
import type { LimitsState } from "./limits";
import { Credits, Mark, reportsOf, useRedeem } from "./LimitsTab";
import { allowance } from "./model";
import { poolsOf } from "./pools";
import "./usage.css";

function Meter({ window, now }: { window: UsageWindow; now: number }) {
  const { left, refill } = allowance(window, now);
  const { usageLimitsShowUsed: used } = usePreferences();
  const value = used ? 100 - left : left;
  const text = value + (used ? "% used" : "% left");
  return (
    <div className="us-meter">
      <span>
        {window.label}{" "}
        {window.resetsAt !== undefined && <small>{refill ? "resets in " + refill : "resets now"}</small>}
      </span>
      <span>{text}</span>
      <div
        role="meter"
        aria-label={window.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        aria-valuetext={text}
      >
        <span style={{ width: value + "%" }} />
      </div>
    </div>
  );
}

/** What the composer's ring opens: every limit of the thread's provider, and its banked resets. */
export function ProviderLimits({ provider, limits, read }: { provider: Provider } & LimitsState) {
  const accounts = useAccounts();
  const [sources, setSources] = useState<SourceLimits[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [problem, setProblem] = useState("");
  const { busy, status, confirm, confirmation } = useRedeem(read);
  const surface = useRef<HTMLDivElement>(null);
  function load(fresh = false) {
    setRefreshing(true);
    setProblem("");
    Promise.all([read(fresh), call("sourceLimits", fresh).then(setSources)])
      .catch((error) => setProblem(error instanceof Error ? error.message : String(error)))
      .finally(() => setRefreshing(false));
  }
  useEffect(() => {
    surface.current!.focus();
    load();
  }, []);
  const now = limits?.now ?? 0;
  const { reports, failed } = reportsOf(accounts, limits?.list ?? [], sources, provider);
  const shown = poolsOf(reports).flatMap((pool) => pool.reports);
  return (
    <div
      ref={surface}
      className="popup us-quick"
      role="dialog"
      aria-label={usageNames[provider] + " limits"}
      tabIndex={-1}
    >
      <header className="row">
        <Mark provider={provider} />
        <h3 className="fill">{usageNames[provider]} limits</h3>
        <button
          data-tip
          aria-label="Refresh limits"
          aria-busy={refreshing}
          disabled={refreshing}
          onClick={() => load(true)}
        >
          <RefreshCw />
        </button>
      </header>
      {shown.map((report) => (
        <section key={report.id} aria-label={report.name}>
          {shown.length > 1 && (
            <h4>
              {report.name} {report.source && <small>{report.source}</small>}
            </h4>
          )}
          {report.windows.map((window) => (
            <Meter key={window.label} {...{ window, now }} />
          ))}
          <Credits {...{ report, now, busy }} redeem={confirm} />
          {status?.account === report.id && (
            <p role="status" className="us-note">
              {status.text}
            </p>
          )}
        </section>
      ))}
      {failed.map(({ id, name, error }) => (
        <p key={id} className="us-note">
          {name}: {error}
        </p>
      ))}
      {problem && <p role="alert">{problem}</p>}
      {confirmation}
    </div>
  );
}
