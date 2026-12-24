import { expect, test } from "bun:test";
import type { CliInfo } from "../../../packages/agents/clis";
import { firstAccount } from "../../../packages/agents/accounts";
import type { ShownAccount } from "./accounts";
import { cliNeed, failedAt } from "./cliNeed";

const account = (change: Partial<ShownAccount> = {}): ShownAccount => ({
  ...firstAccount("codex"),
  installed: true,
  ready: true,
  ...change,
});
const info = (change: Partial<CliInfo> = {}): CliInfo => ({ version: "1.0.0", actions: [], ...change });
const title = (...args: Parameters<typeof cliNeed>) => cliNeed(...args)?.title;

test("a CLI needs something when it is missing, signed out, or old after a failed turn", () => {
  expect(title(account({ ready: false }), undefined, undefined)).toBe("Codex is not installed");
  expect(title(account(), info({ signedIn: false, latest: "2.0.0" }), 5)).toBe("Codex is not signed in");
  expect(title(account(), info({ latest: "2.0.0" }), 5)).toBe("Codex 1.0.0 is outdated");
});

test("a CLI that works, or did not say, needs nothing", () => {
  expect(cliNeed(account(), undefined, 5)).toBeUndefined();
  expect(cliNeed(account(), info({ signedIn: true }), 5)).toBeUndefined();
  // Being a version behind is no trouble by itself.
  expect(cliNeed(account(), info({ latest: "2.0.0" }), undefined)).toBeUndefined();
  // The user turned it off, which has its own words.
  expect(cliNeed(account({ enabled: false, ready: false }), undefined, undefined)).toBeUndefined();
});

test("only a failure of the last turn itself counts", () => {
  const failure = { role: "error", text: "Exited with code 1", createdAt: 5 } as const;
  expect(failedAt([failure])).toBe(5);
  expect(failedAt([failure, { role: "user", text: "Again" }])).toBeUndefined();
  expect(failedAt([{ ...failure, stoppedByUser: true }])).toBeUndefined();
  expect(failedAt([{ ...failure, limit: {} }])).toBeUndefined();
});
