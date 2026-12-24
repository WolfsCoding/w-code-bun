import { expect, test } from "bun:test";
import type { ProviderLimits, SourceLimits } from "../../../../packages/protocol";
import { creditsOf, reportsOf } from "./usage";

const day = 86_400_000;
const windows = [{ label: "Weekly", usedPercent: 40 }];

test("accounts of the CLIs come with those of added sources, without the ones that are off", () => {
  const limits: ProviderLimits[] = [
    { provider: "codex", checkedAt: 0, windows },
    { provider: "claude", account: "work", checkedAt: 0, windows },
    { provider: "claude", checkedAt: 0, error: "Not signed in." },
  ];
  const accounts = [
    { id: "codex", provider: "codex", enabled: true, installed: true },
    { id: "work", provider: "claude", enabled: false, installed: true },
  ] as Parameters<typeof reportsOf>[2];
  const sources = [
    {
      id: "s",
      kind: "http",
      label: "Team",
      checkedAt: 0,
      accounts: [{ id: "1", label: "Kai", windows }],
    },
    { id: "x", kind: "http", label: "Other", checkedAt: 0, error: "No answer." },
  ] as SourceLimits[];
  expect(
    reportsOf(limits, sources, accounts).map(({ id, source, error }) => [id, source, error]),
  ).toEqual([
    ["codex", undefined, undefined],
    ["claude", undefined, "Not signed in."],
    ["s 1", "Team", undefined],
    ["x", undefined, "No answer."],
  ]);
});
test("a reset names what it does, and nothing is offered without one", () => {
  const report = { id: "codex", name: "Codex", windows, ref: { provider: "codex" as const } };
  expect(creditsOf(report, 0)).toEqual([]);
  expect(creditsOf({ ...report, resets: "unread" }, 0)).toEqual([]);
  expect(creditsOf({ ...report, resets: { count: 0 } }, 0)).toEqual([]);
  const [credit] = creditsOf({ ...report, resets: { count: 2, expiresAt: 3 * day } }, 0);
  expect(credit.title).toBe("2 resets banked · expires in 3d 0h");
  expect(credit.text).toContain("cannot be undone");
  const option = { id: "week", label: "Weekly", description: "Clears the week.", count: 1 };
  expect(creditsOf({ ...report, resets: { count: 1, options: [option] } }, 0)).toEqual([
    {
      ...{ ref: report.ref, option: "week", title: "Weekly · 1 left" },
      text: "Weekly: Clears the week. This cannot be undone.",
    },
  ]);
});
