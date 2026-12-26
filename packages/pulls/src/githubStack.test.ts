import { commandLayer } from "@w-code/forges/command";
import { expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import { githubEffects, type GitHub } from "@w-code/github";
import { linkStack, mergeStack, mergeStackEffect, readStack, rebaseStack } from "./githubStack";

const sha = (number: number) => String(number).repeat(40).slice(0, 40);
const raw = (number: number, patch = {}) => ({
  number,
  title: "Part " + number,
  draft: false,
  state: "open",
  merged_at: null as string | null,
  head: { ref: "part-" + number, sha: sha(number) },
  ...patch,
});
const stack = (...pull_requests: object[]) => [
  { number: 9, url: "https://api.github.com/x", base: { ref: "main" }, pull_requests },
];
const merged = raw(1, { state: "closed", merged_at: "2026-01-01" });
/** Answers reads by path and query, and records the writes. */
function github(reads: Record<string, unknown>, answer: unknown = { status: "merged" }) {
  const writes: unknown[][] = [];
  const client: GitHub = {
    repository: "example/orbit",
    async get<T>(path: string, query?: Record<string, string>) {
      const key = path + (query ? "?" + Object.values(query).join(" ") : "");
      if (!(key in reads)) throw Error("GitHub could not find this resource.");
      const found = reads[key];
      return (Array.isArray(found) && path.includes("merge-async") ? found.shift() : found) as T;
    },
    query: async () => {
      throw Error("unexpected query");
    },
    async write<T>(method: string, path: (string | number)[], data: object) {
      writes.push([method, path.join("/"), data]);
      return answer as T;
    },
    mutate: async () => {
      throw Error("unexpected mutation");
    },
  };
  return { client, writes };
}
const heads = (...numbers: number[]) => numbers.map((number) => ({ number, sha: sha(number) }));
const merge = { stack: 9, method: "squash" as const };

test("a stack is read from the bottom up, and a GitHub without stacks has none", async () => {
  const { client } = github({ "stacks?2": stack(merged, raw(2, { draft: true })), "stacks?3": [] });
  expect(await readStack(client, 2)).toEqual({
    number: 9,
    base: "main",
    layers: [
      { number: 1, title: "Part 1", head: "part-1", sha: sha(1), state: "merged", draft: false },
      { number: 2, title: "Part 2", head: "part-2", sha: sha(2), state: "open", draft: true },
    ],
  });
  expect(await readStack(client, 3)).toBeUndefined();
  expect(await readStack(client, 4)).toBeUndefined();
});

test("a merge lands the open layers up to the chosen one and waits for GitHub", async () => {
  const pending = { status: "pending", details: { uuid: "u-1" } };
  const { client, writes } = github(
    {
      "stacks?3": stack(merged, raw(2), raw(3), raw(4, { draft: true })),
      "pulls/3/merge-async/u-1": [pending, { status: "enqueued" }],
    },
    pending,
  );
  const pauses: number[] = [];
  await mergeStack(client, 3, { ...merge, heads: heads(2, 3) }, async (ms) => void pauses.push(ms));
  expect(writes).toEqual([
    ["PUT", "pulls/3/merge-async", { merge_method: "squash", merge_action: "default", sha: sha(3) }],
  ]);
  expect(pauses).toEqual([1000, 2000]);
});

test("a refused or endless merge says so", async () => {
  const reads = { "stacks?2": stack(raw(1), raw(2)) };
  const action = { ...merge, heads: heads(1, 2) };
  const refused = github(reads, { status: "failed", details: { message: "Check “build” is missing." } });
  await expect(mergeStack(refused.client, 2, action)).rejects.toThrow("Check “build” is missing.");
  const pending = { status: "pending", details: { uuid: "u" } };
  const endless = github({ ...reads, "pulls/2/merge-async/u": Array(99).fill(pending) }, pending);
  await expect(mergeStack(endless.client, 2, action, async () => {})).rejects.toThrow("still running");
});

test("nothing is written when the stack is not the one that was confirmed", async () => {
  const cases: [object[], ReturnType<typeof heads>, string][] = [
    [[raw(1), raw(2)], heads(2), "The stack changed"],
    [[raw(1), raw(2)], [...heads(1), { number: 2, sha: sha(7) }], "The stack changed"],
    [[raw(1, { draft: true }), raw(2)], heads(1, 2), "ready for review"],
    [[raw(1, { state: "closed" }), raw(2)], heads(1, 2), "is closed"],
  ];
  for (const [layers, confirmed, reason] of cases) {
    const { client, writes } = github({ "stacks?2": stack(...layers) });
    await expect(mergeStack(client, 2, { ...merge, heads: confirmed })).rejects.toThrow(reason);
    expect(writes).toEqual([]);
  }
  const { client } = github({ "stacks?2": stack(raw(1), raw(2)) });
  const other = { ...merge, stack: 8, heads: heads(1, 2) };
  await expect(mergeStack(client, 2, other)).rejects.toThrow("The stack changed");
});

test("a rebase covers every layer that is not merged, also those above", async () => {
  const { client } = github({ "stacks?2": stack(merged, raw(2), raw(3)) });
  const asked: unknown[] = [];
  await rebaseStack(client, 2, { stack: 9, heads: heads(2, 3) }, async (work) => void asked.push(work));
  expect(asked).toEqual([
    {
      base: "main",
      layers: [
        { number: 2, head: "part-2", sha: sha(2) },
        { number: 3, head: "part-3", sha: sha(3) },
      ],
      merged: sha(1),
    },
  ]);
});

const based = (number: number, ref: string) => ({
  number,
  base: { ref, repo: { default_branch: "main" } },
});
const headed = (branch: string) => `pulls?open example:${branch} 1`;
test("stacking follows the base branches down and joins a stack that is there", async () => {
  const chain = {
    "pulls/3": based(3, "part-2"),
    [headed("part-2")]: [based(2, "part-1")],
    [headed("part-1")]: [based(1, "main")],
  };
  const fresh = github(chain);
  await linkStack(fresh.client, 3);
  expect(fresh.writes).toEqual([["POST", "stacks", { pull_requests: [1, 2, 3] }]]);

  const joined = github({ ...chain, "stacks?2": stack(raw(1), raw(2)) });
  await linkStack(joined.client, 3);
  expect(joined.writes).toEqual([["POST", "stacks/9/add", { pull_requests: [3] }]]);

  const taken = github({ ...chain, "stacks?2": stack(raw(1), raw(2), raw(4)) });
  await expect(linkStack(taken.client, 3)).rejects.toThrow("#2 already has #4 above it");
  const alone = github({ "pulls/3": based(3, "release"), [headed("release")]: [] });
  await expect(linkStack(alone.client, 3)).rejects.toThrow("No open pull request merges release");
  expect([...taken.writes, ...alone.writes]).toEqual([]);
});

test("interrupting a pending stack merge stops polling and never repeats the write", async () => {
  const { client, writes } = github(
    { "stacks?2": stack(raw(1), raw(2)) },
    { status: "pending", details: { uuid: "pending" } },
  );
  const waiting = Promise.withResolvers<void>();
  const pause = Promise.withResolvers<void>();
  const reads: string[] = [];
  const original = client.get;
  client.get = <T>(path: string, query?: Record<string, string>) => {
    reads.push(path);
    return original<T>(path, query);
  };
  const mergeWork = mergeStackEffect(githubEffects(client), 2, { ...merge, heads: heads(1, 2) }, () => {
    waiting.resolve();
    return pause.promise;
  });
  const fiber = Effect.runFork(mergeWork.pipe(Effect.provide(commandLayer)));
  await waiting.promise;
  await Effect.runPromise(Fiber.interrupt(fiber));
  pause.resolve();
  await Promise.resolve();
  expect(reads).toEqual(["stacks"]);
  expect(writes).toHaveLength(1);
});
