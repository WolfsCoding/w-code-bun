import { expect, test } from "bun:test";
import { poolAllowance, poolsOf, type Report } from "./pools";

const now = Date.UTC(2026, 11, 24, 12);
const hour = 3600000;
const session = (usedPercent: number, hours?: number) => ({
  label: "Session",
  usedPercent,
  minutes: 300,
  ...(hours !== undefined && { resetsAt: now + hours * hour }),
});
const weekly = (usedPercent: number, hours: number) => ({
  label: "Weekly",
  usedPercent,
  minutes: 10080,
  resetsAt: now + hours * hour,
});
const report = (id: string, patch: Partial<Report> = {}): Report => ({
  id,
  name: id,
  provider: "codex",
  windows: [session(20, 2), weekly(50, 48)],
  ...patch,
});

test("accounts of one provider share a card, and one alone keeps its name", () => {
  const pools = poolsOf([
    report("Home"),
    report("Work", { windows: [session(60, 1), weekly(90, 24)] }),
    report("Claude Code", { provider: "claude", source: "Team hub" }),
    report("My plan", { provider: undefined, source: "Quotas" }),
    report("Other plan", { provider: undefined, source: "Quotas" }),
  ]);
  expect(pools.map(({ name, source, reports }) => [name, source, reports.length])).toEqual([
    ["Codex", undefined, 2],
    ["Claude Code", "Team hub", 1],
    ["My plan", "Quotas", 1],
    ["Other plan", "Quotas", 1],
  ]);
  const [first, second] = pools[0].windows;
  // 20 and 60 used are 60 left. The second account's reset comes first and gives back half of its 60.
  expect(poolAllowance(first.members, now)).toEqual({
    left: 60,
    pace: "under",
    next: { restores: 30, at: now + hour },
  });
  expect(poolAllowance(second.members, now)).toMatchObject({ left: 30, next: { restores: 45 } });
});

test("the same sign-in counts once, and another plan of the same address on its own", () => {
  const cli = report("Codex", { person: "p1", resets: { count: 1 } });
  const hub = report("sam@example.com", {
    person: "p1",
    source: "Team hub",
    windows: [session(21), { ...weekly(50, 48), resetsAt: now + 48 * hour + 900 }],
  });
  const [once, ...none] = poolsOf([cli, hub]);
  expect(none).toEqual([]);
  expect(once.reports).toMatchObject([{ id: "Codex", also: ["Team hub"], resets: { count: 1 } }]);
  const team = { ...hub, windows: [session(21), weekly(50, 100)] };
  expect(poolsOf([cli, team])[0].reports).toHaveLength(2);
  // Without a known person nothing is assumed.
  expect(poolsOf([report("a"), report("b")])[0].reports).toHaveLength(2);
});

test("an account whose week is spent adds nothing to the session", () => {
  const spent = report("Work", { windows: [session(0, 3), weekly(100, 30)] });
  const [pool] = poolsOf([report("Home"), spent]);
  expect(poolAllowance(pool.windows[0].members, now)).toMatchObject({
    left: 40,
    next: { restores: 10, at: now + 2 * hour },
  });
  expect(pool.windows[0].members[1].window).toMatchObject({ resetsAt: now + 30 * hour });
  // On its own card the account shows what it reported.
  expect(poolsOf([spent])[0].windows[0].members[0].window.usedPercent).toBe(0);
});
