import { useEffect, useRef, useState } from "react";
import { Gauge, Ticket, TrendingDown, TrendingUp, TriangleAlert } from "lucide-react";
import type { Provider, ProviderLimits, ResetOutcome, UsageWindow } from "../../../packages/protocol";
import { call } from "../api";
import { ConfirmDialog } from "../dialogs";
import { Popover } from "../popover";
import { clock, type TimeFormat } from "../time";
import { allowance, plural, providerNames, wait, type Pace } from "./model";

type Report = Extract<ProviderLimits, { windows: unknown }>;

const paces: Record<Pace, readonly [string, typeof Gauge]> = {
  ahead: ["Ahead of pace: spending faster than the window elapses", TrendingUp],
  on: ["On pace with the window", Gauge],
  under: ["Under pace: headroom left for the rest of the window", TrendingDown],
};
const outcomes: Record<ResetOutcome, string> = {
  reset: "Reset applied. Your windows have cleared.",
  nothingToReset: "Nothing to reset right now.",
  noCredit: "No reset credit left.",
  alreadyRedeemed: "That credit was already redeemed.",
};

export const Mark = ({ provider }: { provider: Provider }) => (
  <img className="provider" alt="" draggable={false} src={"/" + provider + ".svg"} />
);

function upcoming(time: number, now: number, format?: TimeFormat) {
  const at = clock(time, format);
  if (new Date(time).toDateString() === new Date(now).toDateString()) return at;
  return new Date(time).toLocaleDateString([], { month: "short", day: "numeric" }) + ", " + at;
}

function Details({
  report: { provider, resets },
  window,
  now,
  timeFormat,
  busy,
  redeem,
}: {
  report: Report;
  window: UsageWindow;
  now: number;
  timeFormat?: TimeFormat;
  busy: boolean;
  redeem: () => void;
}) {
  const { left, refill, timeLeft } = allowance(window, now);
  const expires = resets?.expiresAt && wait(resets.expiresAt, now);
  return (
    <>
      <p className="us-account row">
        <Mark provider={provider} />
        {providerNames[provider]}
      </p>
      <dl>
        <dt>Left</dt>
        <dd>{left}%</dd>
        {window.resetsAt !== undefined && (
          <>
            <dt>Resets</dt>
            <dd>
              {upcoming(window.resetsAt, now, timeFormat)} · {refill ? "in " + refill : "now"}
            </dd>
          </>
        )}
        {timeLeft !== undefined && (
          <>
            <dt>Even pace</dt>
            <dd>{timeLeft}% left by now</dd>
          </>
        )}
        {window.resetsAt !== undefined && left < 100 && (
          <>
            <dt>Restores</dt>
            <dd>+{100 - left}%</dd>
          </>
        )}
      </dl>
      {resets && (
        <div className="us-credits row">
          <span>
            {resets.count
              ? resets.count + " banked" + (expires ? " · expires in " + expires : "")
              : "No reset credits banked"}
          </span>
          {resets.count > 0 && (
            <button className="us-use" disabled={busy} onClick={redeem}>
              {busy ? "Using…" : "Use reset"}
            </button>
          )}
        </div>
      )}
    </>
  );
}

const HOVER = 300;
/** The bar of one window. Resting on it shows its details, and a click keeps them open. */
function WindowBar(props: Parameters<typeof Details>[0]) {
  const { report, window, now, redeem } = props;
  const { left, refill, timeLeft } = allowance(window, now);
  const [shown, show] = useState<{ anchor: HTMLElement; focus: "none" | "surface" }>();
  const pinned = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  function later(run: () => void) {
    clearTimeout(timer.current);
    timer.current = setTimeout(run, HOVER);
  }
  function hide() {
    clearTimeout(timer.current);
    pinned.current = false;
    show(undefined);
  }
  const leave = () => later(() => pinned.current || hide());
  const credits = report.resets?.count ?? 0;
  const resets = window.resetsAt === undefined ? "" : refill ? "resets in " + refill : "resets now";
  const label = [
    window.label + ": " + left + "% left",
    resets,
    timeLeft !== undefined && timeLeft + "% of the window left",
    credits > 0 && plural(credits, "reset credit") + " banked",
  ];
  return (
    <div className="us-pool">
      <button
        className="us-window-bar"
        data-provider={report.provider}
        aria-label={label.filter(Boolean).join(", ")}
        aria-haspopup="dialog"
        aria-expanded={!!shown}
        onPointerEnter={({ currentTarget: anchor, pointerType }) =>
          pointerType === "mouse" && later(() => show((open) => open ?? { anchor, focus: "none" }))
        }
        onPointerLeave={leave}
        onClick={({ currentTarget: anchor }) => {
          if (pinned.current) return hide();
          clearTimeout(timer.current);
          pinned.current = true;
          show((open) => open ?? { anchor, focus: "surface" });
        }}
      >
        <span className="us-track">
          <span className="us-fill" style={{ width: left + "%" }} />
          {resets && left < 100 && <span className="us-hatch" style={{ width: 100 - left + "%" }} />}
        </span>
        {timeLeft !== undefined && <span className="us-pace" style={{ left: timeLeft + "%" }} />}
        {(resets || credits > 0) && (
          <span className="us-chip row">
            {refill ? "↻ " + refill : resets}
            {credits > 0 && (
              <>
                {resets && <span>·</span>}
                <b className="row">
                  <Ticket />
                  {credits}
                </b>
              </>
            )}
          </span>
        )}
      </button>
      {shown && (
        <Popover
          anchor={shown.anchor}
          side="top"
          label={providerNames[report.provider] + " " + window.label}
          className="us-details"
          initialFocus={shown.focus}
          onClose={hide}
        >
          <div onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={leave}>
            <Details
              {...props}
              redeem={() => {
                hide();
                redeem();
              }}
            />
          </div>
        </Popover>
      )}
    </div>
  );
}

export function Limits({
  limits,
  provider,
  now,
  timeFormat,
  readLimits,
}: {
  limits?: ProviderLimits[];
  provider?: Provider;
  now: number;
  timeFormat?: TimeFormat;
  readLimits: (fresh?: boolean) => Promise<void>;
}) {
  const [confirming, confirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  async function redeem() {
    setBusy(true);
    setStatus("Using reset credit…");
    try {
      const outcome = await call("redeemReset");
      const fresh = await readLimits(true).then(
        () => true,
        () => false,
      );
      setStatus(outcomes[outcome] + (fresh ? "" : " Refresh to see your new limits."));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  if (!limits) return <p className="us-note">Asking the installed CLIs…</p>;
  if (!limits.length) return <p className="us-note">No installed CLI reported its limits.</p>;
  const shown = limits.filter((item) => !provider || item.provider === provider);
  const reports = shown.filter((item) => "windows" in item);
  const failed = shown.filter((item) => "error" in item);
  return (
    <div className="us-limits">
      {reports.map((report) => (
        <section key={report.provider} aria-label={providerNames[report.provider] + " limits"}>
          <h3 className="row">
            <Mark provider={report.provider} />
            {providerNames[report.provider]}
          </h3>
          {report.windows.map((window) => {
            const { left, pace } = allowance(window, now);
            const [hint, Icon] = paces[pace ?? "on"];
            return (
              <div key={window.label} className="us-card">
                <div>
                  <h4>{window.label}</h4>
                  <p className="us-left">
                    <b>{left}%</b> <span>left</span>
                    {pace && (
                      <span role="img" data-tip aria-label={hint}>
                        <Icon />
                      </span>
                    )}
                  </p>
                </div>
                <WindowBar {...{ report, window, now, timeFormat, busy }} redeem={() => confirm(true)} />
              </div>
            );
          })}
          {report.provider === "codex" && status && (
            <p role="status" className="us-note">
              {status}
            </p>
          )}
        </section>
      ))}
      {failed.length > 0 && (
        <div className="us-alert">
          <TriangleAlert />
          <div>
            {failed.map((item) => (
              <p key={item.provider}>
                {providerNames[item.provider]}: {item.error}
              </p>
            ))}
          </div>
        </div>
      )}
      {confirming && (
        <ConfirmDialog
          dialog={{
            title: "Use a reset credit?",
            description:
              "This redeems one credit on your Codex account and clears the current rate-limit windows. It cannot be undone.",
            confirmLabel: "Use credit",
            onConfirm: () => void redeem(),
          }}
          close={() => confirm(false)}
        />
      )}
    </div>
  );
}
