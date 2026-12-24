import type { Provider, ResetCredits, UsageWindow } from "../../../packages/protocol";
import { usageNames } from "../../../packages/agents/usageAgents";
import { allowance, paceOf, shareLeft, type Pace } from "./model";

/** An account's windows, from its CLI or from a source the user added. Only a CLI's has resets. */
export type Report = {
  id: string;
  name: string;
  source?: string;
  provider?: Provider;
  account?: string;
  /** Two reports with the same one are of the same sign-in. */
  person?: string;
  windows: UsageWindow[];
  resets?: ResetCredits | "unread";
  /** Where else the same account was found. */
  also?: string[];
};
export type Member = { report: Report; window: UsageWindow };
/** The accounts of one provider, or a single account of a source that names no provider. */
export type Pool = {
  id: string;
  name: string;
  provider?: Provider;
  source?: string;
  reports: Report[];
  windows: { label: string; members: Member[] }[];
};

const NEAR = 2 * 60000;
/**
 * The same address can hold a personal and a team plan, which reset at different times. A window
 * that has not started has no such time and settles nothing.
 */
const sameAccount = (a: Report, b: Report) =>
  a.person !== undefined &&
  a.person === b.person &&
  a.windows.every((window) => {
    const other = b.windows.find(({ label }) => label === window.label);
    return (
      window.resetsAt === undefined ||
      other?.resetsAt === undefined ||
      Math.abs(window.resetsAt - other.resetsAt) <= NEAR
    );
  });

/** An account whose week is spent has nothing left of its session either, until the week resets. */
function usable({ windows }: Report, window: UsageWindow): UsageWindow {
  const week = windows.find(({ label }) => label === "Weekly");
  if (window.label !== "Session" || !week || week.usedPercent < 100) return window;
  return { label: window.label, usedPercent: 100, resetsAt: week.resetsAt };
}

export function poolsOf(reports: Report[]): Pool[] {
  const accounts: Report[] = [];
  for (const report of reports) {
    const known = accounts.find((other) => sameAccount(other, report));
    if (known) known.also = [...(known.also ?? []), report.source ?? report.name];
    else accounts.push({ ...report });
  }
  const groups = Map.groupBy(accounts, ({ provider, id }) => provider ?? id);
  return [...groups].map(([id, reports]): Pool => {
    const [first] = reports;
    const alone = reports.length === 1;
    const members = reports.flatMap((report) =>
      report.windows.map((window) => ({ report, window: alone ? window : usable(report, window) })),
    );
    return {
      id,
      name: alone || !first.provider ? first.name : usageNames[first.provider],
      provider: first.provider,
      source: alone ? first.source : undefined,
      reports,
      windows: [...Map.groupBy(members, ({ window }) => window.label)].map(([label, members]) => ({
        label,
        members,
      })),
    };
  });
}

/**
 * What is left of a window over all accounts. No plan is known here, so each account counts the
 * same. `next` is the first reset that gives something back.
 */
export function poolAllowance(
  members: Member[],
  now: number,
): { left: number; pace?: Pace; next?: { restores: number; at: number } } {
  if (members.length === 1) {
    const { left, pace } = allowance(members[0].window, now);
    return { left, pace };
  }
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const timed = members.flatMap(({ window }) => {
    const share = shareLeft(window, now);
    return share === undefined ? [] : [{ used: window.usedPercent, share }];
  });
  const [next] = members
    .flatMap(({ window: { resetsAt, usedPercent } }) => {
      const restores = Math.round(usedPercent / members.length);
      return resetsAt !== undefined && resetsAt > now && restores ? [{ restores, at: resetsAt }] : [];
    })
    .sort((a, b) => a.at - b.at);
  return {
    left: Math.round(100 - mean(members.map(({ window }) => window.usedPercent))),
    pace: timed.length
      ? paceOf(mean(timed.map(({ used }) => used)), mean(timed.map(({ share }) => share)))
      : undefined,
    next,
  };
}
