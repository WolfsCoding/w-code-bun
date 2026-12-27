import { useEffect, useRef, useState } from "react";
import { Gauge, Ticket, TrendingDown, TrendingUp, TriangleAlert } from "@w-code/icons";
import type {
  ProviderLimits,
  ResetOutcome,
  SourceLimits,
  UsageAgent,
  UsageWindow,
} from "@w-code/contracts";
import { accountId, type AccountRef } from "@w-code/agents/accounts";
import { accountLabel, findAccount, useAccounts, type ShownAccount } from "../agents/accounts";
import { usePreferences } from "../settings/context";
import { call } from "../app/api";
import { ConfirmDialog } from "../ui/dialogs";
import { Popover } from "../ui/popover";
import { clock, type TimeFormat } from "../app/time";
import { allowance, plural, wait, type Pace } from "./model";
import { poolAllowance, poolsOf, type Member, type Report } from "./pools";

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
function choices({ provider, account, name, resets }: Report, now: number): Choice[] {
  if (!resets || !provider) return [];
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

export const Mark = ({ provider }: { provider: UsageAgent }) => (
  <img className="provider" alt="" draggable={false} src={"/" + provider + ".svg"} />
);

export function upcoming(time: number, now: number, format?: TimeFormat) {
  const at = clock(time, format);
  if (new Date(time).toDateString() === new Date(now).toDateString()) return at;
  return new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric" }) + ", " + at;
}

export function Credits({
  report,
  now,
  busy,
  redeem,
}: {
  report: Report;
  now: number;
  busy: boolean;
  redeem: (credit: Credit) => void;
}) {
  if (!report.resets) return null;
  return (
    <div className="us-credits">
      {choices(report, now).map(({ summary, action, credit }) => (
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
  );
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
  const { usageLimitsShowUsed: used } = usePreferences();
  const value = used ? 100 - left : left;
  const marker = timeLeft === undefined ? undefined : used ? 100 - timeLeft : timeLeft;
  const { provider, name } = report;
  return (
    <>
      <p className="us-account row">
        {provider && <Mark provider={provider} />}
        {name}
      </p>
      <dl>
        {report.source && (
          <>
            <dt>Via</dt>
            <dd>{report.source}</dd>
          </>
        )}
        {report.also && (
          <>
            <dt>Also in</dt>
            <dd>{report.also.join(", ")}</dd>
          </>
        )}
        <dt>{used ? "Used" : "Left"}</dt>
        <dd>{value}%</dd>
        {window.resetsAt !== undefined && (
          <>
            <dt>Resets</dt>
            <dd>
              {upcoming(window.resetsAt, now, timeFormat)} · {refill ? "in " + refill : "now"}
            </dd>
          </>
        )}
        {marker !== undefined && (
          <>
            <dt>Even pace</dt>
            <dd>
              {marker}% {used ? "used" : "left"} by now
            </dd>
          </>
        )}
        {window.resetsAt !== undefined && left < 100 && (
          <>
            <dt>Restores</dt>
            <dd>+{100 - left}%</dd>
          </>
        )}
      </dl>
      <Credits {...{ report, now, busy, redeem }} />
    </>
  );
}

const HOVER = 300;
/**
 * The bar of one account's window. Resting on it shows its details, and a click keeps them open.
 * One of several in a pool names its account.
 */
function WindowBar({ pooled, ...props }: Parameters<typeof Details>[0] & { pooled: boolean }) {
  const { report, window, now, redeem } = props;
  const { left, refill, timeLeft } = allowance(window, now);
  const { usageLimitsShowUsed: used } = usePreferences();
  const value = used ? 100 - left : left;
  const marker = timeLeft === undefined ? undefined : used ? 100 - timeLeft : timeLeft;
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
    (pooled ? report.name + ", " : "") + window.label + ": " + value + (used ? "% used" : "% left"),
    resets,
    timeLeft !== undefined && timeLeft + "% of the window left",
    banked > 0 && plural(banked, "reset credit") + " banked",
  ];
  return (
    <div className="us-pool">
      {pooled && (
        <p className="us-member row">
          <span className="clip">{report.name}</span>
          <b>{value}%</b>
        </p>
      )}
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
          <span className="us-fill" style={{ width: value + "%" }} />
          {resets && value < 100 && <span className="us-hatch" style={{ width: 100 - value + "%" }} />}
        </span>
        {marker !== undefined && <span className="us-pace" style={{ left: marker + "%" }} />}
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
          label={report.name + " " + window.label}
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

/** One window over every account of a pool, with a bar for each of them. */
function WindowCard({
  label,
  members,
  ...props
}: { label: string; members: Member[] } & Omit<Parameters<typeof Details>[0], keyof Member>) {
  const { left, pace, next } = poolAllowance(members, props.now);
  const { usageLimitsShowUsed: used } = usePreferences();
  const value = used ? 100 - left : left;
  const [hint, Icon] = paces[pace ?? "on"];
  return (
    <div className="us-card">
      <div>
        <h4>{label}</h4>
        <p className="us-left">
          <b>{value}%</b>{" "}
          <span className="row">
            {used ? "used" : "left"}
            {pace && (
              <span role="img" data-tip aria-label={hint}>
                <Icon />
              </span>
            )}
          </span>
        </p>
        {next && (
          <p className="us-next">
            <b>
              ↻ {used ? "-" : "+"}
              {next.restores}%
            </b>{" "}
            in {wait(next.at, props.now)}
          </p>
        )}
      </div>
      <div className="us-pools">
        {members.map((member) => (
          <WindowBar key={member.report.id} pooled={members.length > 1} {...member} {...props} />
        ))}
      </div>
    </div>
  );
}

type Failed = Omit<Report, "windows"> & { error: string };
export function reportsOf(
  accounts: readonly ShownAccount[],
  limits: ProviderLimits[],
  sources: SourceLimits[],
  provider?: UsageAgent,
) {
  const all: (Report | Failed)[] = [
    // The last read can still hold an account that was removed or turned off since.
    ...limits
      .filter((item) => {
        const account = findAccount(accounts, item);
        return account?.enabled !== false && account?.usageAccess !== false;
      })
      .map((item) => ({ ...item, id: accountId(item), name: accountLabel(accounts, item) })),
    ...sources.flatMap((source): (Report | Failed)[] =>
      "error" in source
        ? [{ id: source.id, name: source.label, error: source.error }]
        : source.accounts.map((account) => ({
            ...account,
            id: source.id + " " + account.id,
            name: account.label,
            source: source.label,
          })),
    ),
  ];
  const shown = all.filter((item) => !provider || item.provider === provider);
  return {
    reports: shown.filter((item) => "windows" in item),
    failed: shown.filter((item) => "error" in item),
  };
}

/** Spends a banked reset once `confirmation`, which has to be rendered, was answered. */
export function useRedeem(readLimits: (fresh?: boolean) => Promise<void>) {
  const [confirming, confirm] = useState<Credit>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ account: string; text: string }>();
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
  const confirmation = confirming && (
    <ConfirmDialog
      dialog={{
        title: "Use a reset credit?",
        description: confirming.description,
        confirmLabel: "Use credit",
        onConfirm: () => void redeem(confirming),
      }}
      close={() => confirm(undefined)}
    />
  );
  return { busy, status, confirm, confirmation };
}

export function Limits({
  limits,
  sources,
  provider,
  now,
  timeFormat,
  readLimits,
}: {
  limits?: ProviderLimits[];
  sources: SourceLimits[];
  provider?: UsageAgent;
  now: number;
  timeFormat?: TimeFormat;
  readLimits: (fresh?: boolean) => Promise<void>;
}) {
  const { busy, status, confirm, confirmation } = useRedeem(readLimits);
  const accounts = useAccounts();
  if (!limits) return <p className="us-note">Asking the installed CLIs…</p>;
  if (!limits.length && !sources.length)
    return <p className="us-note">No installed CLI reported its limits.</p>;
  const { reports, failed } = reportsOf(accounts, limits, sources, provider);
  return (
    <div className="us-limits">
      {poolsOf(reports).map((pool) => (
        <section key={pool.id} aria-label={pool.name + " limits"}>
          <h3 className="row">
            {pool.provider && <Mark provider={pool.provider} />}
            {pool.name}
            {pool.reports.length > 1 && <small>{pool.reports.length} accounts</small>}
            {pool.source && <small>{pool.source}</small>}
          </h3>
          {pool.windows.map((window) => (
            <WindowCard key={window.label} {...window} {...{ now, timeFormat, busy }} redeem={confirm} />
          ))}
          {pool.reports.map(
            ({ id, name }) =>
              status?.account === id && (
                <p key={id} role="status" className="us-note">
                  {pool.reports.length > 1 && name + ": "}
                  {status.text}
                </p>
              ),
          )}
        </section>
      ))}
      {failed.length > 0 && (
        <div className="us-alert">
          <TriangleAlert />
          <div>
            {failed.map((item) => (
              <p key={item.id}>
                {item.name}: {item.error}
              </p>
            ))}
          </div>
        </div>
      )}
      {!provider &&
        sources.map(
          (source) =>
            "skipped" in source &&
            source.skipped && (
              <p key={source.id} className="us-note">
                {source.label} also has accounts that can't be read here: {source.skipped.join(", ")}.
              </p>
            ),
        )}
      {confirmation}
    </div>
  );
}
