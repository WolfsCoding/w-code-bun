import { expect, test } from "bun:test";
import type { Repo } from "../../../packages/protocol";
import { publish, type Work } from "./publishRun";

type Checkout = NonNullable<Repo["checkout"]>;
const checkout: Checkout = {
  revision: "r1",
  index: "i1",
  head: "h1",
  ahead: 0,
  behind: 0,
  staged: [],
  unstaged: [
    { path: "a.ts", status: "M" },
    { path: ".env", status: "?" },
  ],
};
const pull = { number: 7, title: "Trim the query" };

/** Runs a plan against answers instead of a host, and records what was asked of it. */
async function run(
  plan: Parameters<typeof publish>[1],
  answers: Record<string, (...args: any[]) => unknown> = {},
  work: Partial<Work> = {},
) {
  const calls: unknown[][] = [];
  const kept: string[] = [];
  let now = { branch: "work", checkout };
  const all: typeof answers = {
    git: () => now,
    generateCommitMessage: () => ({ message: "Trim the query", skipped: [".env"] }),
    branches: () => ({ local: [{ name: "work" }], remote: ["origin/feature/trim-the-query"] }),
    branchAction: ({ name }) => (now = { ...now, branch: name }),
    gitAction({ kind }) {
      const staged = kind === "stage" ? [{ path: "a.ts", status: "M" }] : [];
      now = { ...now, checkout: { ...checkout, revision: kind, head: kind, staged } };
    },
    push: () => true,
    pullDraft: () => ({ branch: now.branch, base: "main", head: "h2", commits: 1 }),
    generatePullText: () => ({ title: "Trim", body: "Why", skipped: [] }),
    createPull: () => pull,
    ...answers,
  };
  const call = async (name: string, ...args: unknown[]) => {
    calls.push([name, ...args]);
    return all[name](...args);
  };
  const result = await publish({ root: crypto.randomUUID(), call: call as never }, plan, {
    thread: { id: "t", provider: "codex", account: undefined },
    branch: "work",
    checkout,
    message: "",
    options: {},
    newBranch: false,
    dirty: () => false,
    refresh: async () => {},
    keep: (branch, message) => kept.push(branch + ": " + message),
    committed: () => {},
    link: () => {},
    ...work,
  });
  return {
    names: calls.map(([name]) => name).filter((name) => name !== "git"),
    calls,
    kept,
    problem: result?.problem,
    notes: result?.notes,
    steps: result?.steps.map((step) => `${step.state}: ${step.text}`),
  };
}
const everything = { commit: true, push: true, pull: true };

test("one press writes the message, commits, pushes and opens the pull request", async () => {
  const { calls, steps, problem, notes } = await run(everything);
  expect(problem).toBeUndefined();
  expect(steps).toEqual([
    "done: Wrote the message",
    "done: Committed “Trim the query”",
    "done: Pushed work",
    "done: Opened #7 Trim the query",
  ]);
  expect(calls).toContainEqual(["gitAction", { kind: "stage", paths: ["a.ts"], revision: "r1" }]);
  expect(calls).toContainEqual(["push", "commit"]);
  expect(notes).toEqual(["Not committed, because the name suggests secrets: .env"]);
});

test("a step that fails ends the run and keeps what was done", async () => {
  const { names, steps, problem } = await run(everything, {
    push() {
      throw Error("origin said no");
    },
  });
  expect(problem).toBe("origin said no");
  expect(steps?.slice(1)).toEqual([
    "done: Committed “Trim the query”",
    "failed: Push",
    "waiting: Open a pull request",
  ]);
  expect(names).not.toContain("pullDraft");
});

test("a new branch is free at origin too and gets the commit", async () => {
  const { calls, steps } = await run({ commit: true, push: true }, {}, { newBranch: true });
  expect(calls).toContainEqual(["branchAction", { kind: "create", name: "feature/trim-the-query-2" }]);
  expect(steps?.at(-1)).toBe("done: Pushed feature/trim-the-query-2");
});

test("files that changed while the message was written are not committed", async () => {
  const { names, kept, problem } = await run(everything, {
    git: () => ({ branch: "work", checkout: { ...checkout, revision: "r2" } }),
  });
  expect(problem).toStartWith("The files changed while the message was written.");
  expect(kept).toEqual(["work: Trim the query"]);
  expect(names).toEqual(["generateCommitMessage"]);
});

test("a staged commit does not mind edits on disk, only other staged content", async () => {
  const staged = { ...checkout, staged: [{ path: "a.ts", status: "M" }] };
  const at = (index: string) => ({
    git: () => ({ branch: "work", checkout: { ...staged, revision: "r2", index } }),
  });
  expect((await run({ commit: true }, at("i1"), { checkout: staged })).problem).toBeUndefined();
  expect((await run({ commit: true }, at("i2"), { checkout: staged })).problem).toStartWith("The files");
});

test("nothing is committed on a branch that was switched to meanwhile", async () => {
  const { names, problem } = await run(
    { commit: true },
    { git: () => ({ branch: "other", checkout }) },
    { message: "Trim" },
  );
  expect(problem).toBe("work is no longer checked out.");
  expect(names).toEqual([]);
});

test("an open pull request is linked instead of opening a second one", async () => {
  const linked: unknown[] = [];
  const { names, steps } = await run(
    { pull: true },
    { pullDraft: () => ({ existing: pull }) },
    { link: (found) => linked.push(found) },
  );
  expect(steps).toEqual(["done: #7 is open for this branch"]);
  expect(linked).toEqual([pull]);
  expect(names).toEqual(["pullDraft"]);
});
