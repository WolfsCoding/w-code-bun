import { expect, test } from "bun:test";
import type { Thread, Worktree } from "../../../packages/protocol";
import type { callIn } from "../app/api";
import { createThread } from "../app/state";
import { baseOf, branchFor, sendToModels } from "./severalModels";

const tree = (branch: string, current: boolean): Worktree => ({
  path: "/" + branch,
  head: "",
  branch,
  current,
  locked: false,
  unavailable: false,
  status: "Clean",
});
const bases = [
  { ref: "main", commit: "1" },
  { ref: "topic", commit: "2" },
];

test("branches are named after the prompt and the model, and never taken twice", () => {
  const prompt = "Écris des tests: search & tags\n\nDetails follow";
  const first = branchFor("w/", prompt, "gpt-6.3-astra", ["main"]);
  expect(first).toMatch(/^w\/ecris-des-tests-search-tags[a-z-]*-gpt-6-3-astra$/);
  expect(branchFor("w", prompt, "gpt-6.3-astra", ["main", first.toUpperCase()])).toBe(first + "-2");
  expect(branchFor("", "🎉", "claude-opus-5-5", [])).toBe("claude-opus-5-5");
});

test("worktrees start from the branch the thread is on", () => {
  expect(baseOf({ trees: [tree("main", false), tree("topic", true)], bases })).toBe(bases[1]);
  expect(() => baseOf({ trees: [tree("", true)], bases })).toThrow("Check out a branch");
  expect(() => baseOf({ trees: [tree("main", true)], bases: [] })).toThrow("Make a first commit");
});

const source: Thread = {
  ...createThread("codex", { project: "orbit" }),
  model: "gpt-6.3-astra",
  effort: "high",
  access: "auto",
  draft: "Add tests",
  group: { id: "g", name: "Search" },
};
const picks = [
  { provider: "codex" as const, model: "gpt-6.3-astra" },
  { provider: "claude" as const, model: "claude-opus-5-5" },
];
function sendWith(host: Record<string, (...args: never[]) => unknown>) {
  const sent: Thread[] = [];
  const call = (async (_root: string, name: string, ...args: never[]) =>
    host[name](...args)) as typeof callIn;
  const input = { source, picks, root: "/orbit", branchPrefix: "", call };
  return sendToModels({ ...input, send: (thread) => void sent.push(thread) }).then((result) => ({
    ...result,
    sent,
  }));
}

test("each model gets a thread and a worktree, and one that fails does not stop the others", async () => {
  const { sent, failed, error } = await sendWith({
    git: () => ({ branch: "topic", changes: [], checkout: {} }),
    worktrees: () => ({ trees: [tree("topic", true)], bases }),
    openWorktree(request: { branch: string; ref: string; commit: string }) {
      expect(request).toMatchObject({ kind: "create", ref: "topic", commit: "2" });
      if (request.branch.includes("gpt")) throw Error("Disk is full");
      return { root: "/trees/" + request.branch };
    },
  });
  expect(failed).toEqual([picks[0]]);
  expect(error).toEqual(Error("Disk is full"));
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    ...picks[1],
    project: "orbit",
    worktree: "/trees/add-tests-claude-opus-5-5",
    draft: "Add tests",
    effort: "high",
    access: "auto",
    group: source.group,
  });
  expect(sent[0].id).not.toBe(source.id);
});

test("without Git the threads share the project folder", async () => {
  const { sent, failed } = await sendWith({ git: () => ({ branch: "", changes: [] }) });
  expect(failed).toEqual([]);
  expect(sent.map(({ model, worktree }) => [model, worktree])).toEqual([
    ["gpt-6.3-astra", undefined],
    ["claude-opus-5-5", undefined],
  ]);
});
