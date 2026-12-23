import { useEffect, useRef, useState } from "react";
import { Gauge, Ticket, TrendingDown, TrendingUp, TriangleAlert } from "lucide-react";
import type { Provider, ProviderLimits, ResetOutcome, UsageWindow } from "../../../packages/protocol";
import { accountId, type AccountRef } from "../../../packages/agents/accounts";
import { accountLabel, findAccount, useAccounts } from "../accounts";
import { call } from "../api";
import { ConfirmDialog } from "../dialogs";
import { Popover } from "../popover";
import { clock, type TimeFormat } from "../time";
import { allowance, plural, wait, type Pace } from "./model";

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

type Credit = AccountRef & { option?: string; description: string };
type Choice = { summary: string; action?: string; credit?: Credit };
function choices({ provider, account, resets }: Report, name: string, now: number): Choice[] {
  if (!resets) return [];
  if (resets === "unread")
    return [{ summary: name + " did not say which resets you have. Refresh in a minute." }];
  const line = (expiresAt: number | undefined, ...parts: string[]) => {
    const expires = expiresAt && wait(expiresAt, now);
    return [...parts, ...(expires ? ["expires in " + expires] : [])].join(" · ");
  };
  if (!resets.count) return [{ summary: "No reset credits banked" }];
  if (resets.options)
    return resets.options.map((option) => ({
      summary: line(option.expiresAt, option.label, option.count + " left"),
      action: "Use",
      credit: {
        provider,
        account,
        option: option.id,
        description: option.label + ": " + option.description + " This cannot be undone.",
      },
    }));
  return [
    {
      summary: line(resets.expiresAt, resets.count + " banked"),
      action: "Use reset",
      credit: {
        provider,
        account,
        description:
          "This redeems one credit on your " +
          name +
          " account and clears the current rate-limit windows. It cannot be undone.",
      },
    },
  ];
}

export const Mark = ({ provider }: { provider: Provider }) => (
  <img className="provider" alt="" draggable={false} src={"/" + provider + ".svg"} />
);

export function upcoming(time: number, now: number, format?: TimeFormat) {
  const at = clock(time, format);
  if (new Date(time).toDateString() === new Date(now).toDateString()) return at;
  return new Date(time).toLocaleDateString([], { month: "short", day: "numeric" }) + ", " + at;
}

function Details({
  report,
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
  redeem: (credit: Credit) => void;
}) {
  const { left, refill, timeLeft } = allowance(window, now);
  const { provider, resets } = report;
  const name = accountLabel(useAccounts(), report);
  return (
    <>
      <p className="us-account row">
        <Mark provider={provider} />
        {name}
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
        <div className="us-credits">
          {choices(report, name, now).map(({ summary, action, credit }) => (
            <p key={credit?.option ?? ""} className="row">
              {summary}
              {credit && (
                <button
                  className="us-use"
                  aria-label={credit.option && action + " " + summary}
                  disabled={busy}
                  onClick={() => redeem(credit)}
                >
                  {busy ? "Using…" : action}
                </button>
              )}
            </p>
          ))}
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
  const name = accountLabel(useAccounts(), report);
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
  const banked = !report.resets || report.resets === "unread" ? 0 : report.resets.count;
  const resets = window.resetsAt === undefined ? "" : refill ? "resets in " + refill : "resets now";
  const label = [
    window.label + ": " + left + "% left",
    resets,
    timeLeft !== undefined && timeLeft + "% of the window left",
    banked > 0 && plural(banked, "reset credit") + " banked",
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
        {(resets || banked > 0) && (
          <span className="us-chip row">
            {refill ? "↻ " + refill : resets}
            {banked > 0 && (
              <>
                {resets && <span>·</span>}
                <b className="row">
                  <Ticket />
                  {banked}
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
          label={name + " " + window.label}
          className="us-details"
          initialFocus={shown.focus}
          onClose={hide}
        >
          <div onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={leave}>
            <Details
              {...props}
              redeem={(credit) => {
                hide();
                redeem(credit);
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
  const [confirming, confirm] = useState<Credit>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ account: string; text: string }>();
  const accounts = useAccounts();
  async function redeem({ provider, account, option }: Credit) {
    const say = (text: string) => setStatus({ account: accountId({ provider, account }), text });
    setBusy(true);
    say("Using reset credit…");
    try {
      const outcome = await call("redeemReset", provider, option, account);
      const fresh = await readLimits(true).then(
        () => true,
        () => false,
      );
      say(outcomes[outcome] + (fresh ? "" : " Refresh to see your new limits."));
    } catch (error) {
      say(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  if (!limits) return <p className="us-note">Asking the installed CLIs…</p>;
  if (!limits.length) return <p className="us-note">No installed CLI reported its limits.</p>;
  // The last read can still hold an account that was removed or turned off since.
  const shown = limits.filter(
    (item) =>
      (!provider || item.provider === provider) && findAccount(accounts, item)?.enabled !== false,
  );
  const reports = shown.filter((item) => "windows" in item);
  const failed = shown.filter((item) => "error" in item);
  return (
    <div className="us-limits">
      {reports.map((report) => (
        <section key={accountId(report)} aria-label={accountLabel(accounts, report) + " limits"}>
          <h3 className="row">
            <Mark provider={report.provider} />
            {accountLabel(accounts, report)}
          </h3>
          {report.windows.map((window) => {
            const { left, pace } = allowance(window, now);
            const [hint, Icon] = paces[pace ?? "on"];
            return (
              <div key={window.label} className="us-card">
                <div>
                  <h4>{window.label}</h4>
                  <p className="us-left">
                    <b>{left}%</b>{" "}
                    <span className="row">
                      left
                      {pace && (
                        <span role="img" data-tip aria-label={hint}>
                          <Icon />
                        </span>
                      )}
                    </span>
                  </p>
                </div>
                <WindowBar {...{ report, window, now, timeFormat, busy }} redeem={confirm} />
              </div>
            );
          })}
          {status?.account === accountId(report) && (
            <p role="status" className="us-note">
              {status.text}
            </p>
          )}
        </section>
      ))}
      {failed.length > 0 && (
        <div className="us-alert">
          <TriangleAlert />
          <div>
            {failed.map((item) => (
              <p key={accountId(item)}>
                {accountLabel(accounts, item)}: {item.error}
              </p>
            ))}
          </div>
        </div>
      )}
      {confirming && (
        <ConfirmDialog
          dialog={{
            title: "Use a reset credit?",
            description: confirming.description,
            confirmLabel: "Use credit",
            onConfirm: () => void redeem(confirming),
          }}
          close={() => confirm(undefined)}
        />
      )}
    </div>
  );
}
