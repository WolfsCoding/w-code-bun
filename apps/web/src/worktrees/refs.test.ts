import { expect, test } from "bun:test";
import type { LocalBranch } from "@w-code/contracts";
import { refChoices } from "./refs";

const local = (name: string, more: Partial<LocalBranch> = {}): LocalBranch => ({
  ...{ name, ahead: 0, behind: 0 },
  ...more,
});

test("the current and the default branch lead, and remote ones with a local branch are left out", () => {
  const branches = {
    local: [
      local("newest"),
      local("busy", { elsewhere: "/trees/busy" }),
      local("main", { upstream: "origin/main" }),
      local("topic", { upstream: "fork/other-name" }),
      local("here"),
    ],
    remote: ["origin/main", "origin/newest", "fork/other-name", "origin/colleague"],
    ...{ tags: ["v1"], recent: [], default: "main" },
  };
  expect(refChoices(branches, "here").map(({ name, badge }) => [name, badge])).toEqual([
    ["here", "current"],
    ["main", "default"],
    ["newest", undefined],
    ["busy", "worktree"],
    ["topic", undefined],
    ["origin/colleague", "remote"],
  ]);
});
