import { expect, test } from "bun:test";
import type { Thread } from "../../../packages/protocol";
import type { callIn } from "../app/api";
import { createThread } from "../app/state";
import { branchFor, sendToModels } from "./severalModels";

const bases = [
  { ref: "main", commit: "1" },
  { ref: "topic", commit: "2" },
];
const worktreeStart = () => ({ bases, base: "topic", trees: [] });

test("branches are named after the prompt and the model, and never taken twice", () => {
  const prompt = "Écris des tests: search & tags\n\nDetails follow";
  const first = branchFor("w/", prompt, "gpt-6.3-astra", ["main"]);
  expect(first).toMatch(/^w\/ecris-des-tests-search-tags[a-z-]*-gpt-6-3-astra$/);
  expect(branchFor("w", prompt, "gpt-6.3-astra", ["main", first.toUpperCase()])).toBe(first + "-2");
  expect(branchFor("", "🎉", "claude-opus-5-5", [])).toBe("claude-opus-5-5");
  expect(branchFor("w", "🎉", "", [])).toBe("w/thread");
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
function sendWith(host: Record<string, (...args: never[]) => unknown>, from = source) {
  const sent: Thread[] = [];
  const call = (async (_root: string, name: string, ...args: never[]) =>
    host[name](...args)) as typeof callIn;
  const input = { source: from, picks, root: "/orbit", branchPrefix: "", call };
  return sendToModels({ ...input, send: (thread) => void sent.push(thread) }).then((result) => ({
    ...result,
    sent,
  }));
}

test("each model gets a thread and a worktree, and one that fails does not stop the others", async () => {
  const { sent, failed, error } = await sendWith({
    git: () => ({ branch: "topic", changes: [], checkout: {} }),
    worktreeStart,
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

test("the worktrees start from the branch picked at the message box", async () => {
  const git = () => ({ branch: "topic", changes: [], checkout: {} });
  const refs: string[] = [];
  const openWorktree = ({ ref }: { ref: string }) => ({ root: "/trees/" + refs.push(ref) });
  const from: Thread = { ...source, start: { kind: "worktree", base: "main" } };
  const { sent } = await sendWith({ git, worktreeStart, openWorktree }, from);
  expect(refs).toEqual(["main", "main"]);
  expect(sent[0].start).toBeUndefined();
  const { failed, error } = await sendWith({ git, worktreeStart: () => null });
  expect(failed).toEqual(picks);
  expect(String(error)).toContain("make a first commit");
});

test("without Git the threads share the project folder", async () => {
  const { sent, failed } = await sendWith({ git: () => ({ branch: "", changes: [] }) });
  expect(failed).toEqual([]);
  expect(sent.map(({ model, worktree }) => [model, worktree])).toEqual([
    ["gpt-6.3-astra", undefined],
    ["claude-opus-5-5", undefined],
  ]);
});
