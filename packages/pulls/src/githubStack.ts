import { githubMethod, type GitHubEffects } from "@w-code/github";
import { Effect } from "effect";
import { refuse, pullIO } from "./effects";
import type { StackRebase } from "@w-code/workspace/restack";
import { stackThrough, type MergeMethod, type PullStack, type StackHead } from "./model";

// Adapted from T3 Code's githubStackActions.ts and githubStackLink.ts.
type RawStack = {
  number: number;
  url: string;
  html_url?: string | null;
  base: string | { ref: string };
  /** From the bottom up. */
  pull_requests: {
    number: number;
    title?: string;
    draft?: boolean;
    state?: string | null;
    merged_at?: string | null;
    head: { ref: string; sha?: string };
  }[];
};

/** The stack a pull request belongs to. A GitHub without stacks answers with 404. */
export const readStackEffect = Effect.fn("pulls.readStack")(function* (
  client: GitHubEffects,
  number: number,
) {
  const stacks = yield* client
    .get<RawStack[]>("stacks", { pull_request: String(number) })
    .pipe(
      Effect.catch((error) =>
        error.message.startsWith("GitHub could not find")
          ? Effect.succeed([] as RawStack[])
          : Effect.fail(error),
      ),
    );
  if (!Array.isArray(stacks) || (stacks[0] && !Array.isArray(stacks[0].pull_requests)))
    return yield* refuse("GitHub returned an unreadable stack.");
  const [stack] = stacks;
  if (!stack) return;
  const result: PullStack = {
    number: stack.number,
    base: typeof stack.base === "string" ? stack.base : stack.base.ref,
    layers: stack.pull_requests.map((layer) => ({
      number: layer.number,
      title: layer.title ?? "",
      head: layer.head.ref,
      sha: layer.head.sha,
      state:
        layer.merged_at || layer.state === "merged"
          ? "merged"
          : layer.state === "closed"
            ? "closed"
            : "open",
      draft: !!layer.draft,
    })),
  };
  return result;
});

/** Reads the stack again and makes sure that it still is the one the user confirmed. */
const confirmed = Effect.fn("pulls.confirmed")(function* (
  client: GitHubEffects,
  number: number,
  expected: { stack: number; heads: StackHead[] },
  part: (stack: PullStack) => PullStack["layers"],
) {
  const stack = yield* readStackEffect(client, number);
  const layers = stack ? part(stack) : [];
  const { heads } = expected;
  if (
    stack?.number !== expected.stack ||
    !Array.isArray(heads) ||
    heads.length !== layers.length ||
    !layers.every(
      (layer) =>
        layer.sha && heads.some((head) => head.number === layer.number && head.sha === layer.sha),
    )
  )
    return yield* refuse("The stack changed. Refresh it and try again.");
  if (!layers.length || layers.some((layer) => layer.state !== "open"))
    return yield* refuse(
      "A pull request in this stack is closed. Reopen it or take it out of the stack first.",
    );
  return { stack, layers };
});

type MergeAnswer = {
  status: "pending" | "merged" | "enqueued" | "failed";
  details?: { uuid?: string; message?: string };
};
const MERGE_WAIT = 5 * 60_000;

/** Merges a pull request with every open one below it, and waits until GitHub is done. */
export const mergeStackEffect = Effect.fn("pulls.mergeStack")(function* (
  client: GitHubEffects,
  number: number,
  action: { stack: number; heads: StackHead[]; method: MergeMethod },
  wait?: (ms: number) => Promise<void>,
) {
  const { layers } = yield* confirmed(client, number, action, (stack) => stackThrough(stack, number));
  if (layers.some((layer) => layer.draft))
    return yield* refuse("Every pull request that merges has to be ready for review.");
  const path = ["pulls", number, "merge-async"];
  let answer = yield* client.write<MergeAnswer>("PUT", path, {
    merge_method: action.method,
    merge_action: "default",
    sha: layers.at(-1)!.sha,
  });
  for (let waited = 0, pause = 1000; answer.status === "pending"; pause = Math.min(pause * 2, 10_000)) {
    const id = answer.details?.uuid;
    if (!id || waited >= MERGE_WAIT)
      return yield* refuse("The merge is still running on GitHub. Look there before you try again.");
    yield* wait ? pullIO("wait", () => wait(pause)) : Effect.sleep(pause);
    waited += pause;
    answer = yield* client.get<MergeAnswer>([...path, id].join("/"));
  }
  if (answer.status === "failed")
    return yield* refuse(
      answer.details?.message || "GitHub refused to merge the stack. Check its branch rules and checks.",
    );
});

/** GitHub has no call for this, and updating one branch after the other repeats old commits. */
export const rebaseStackEffect = Effect.fn("pulls.rebaseStack")(function* (
  client: GitHubEffects,
  number: number,
  action: { stack: number; heads: StackHead[] },
  rebase: StackRebase,
) {
  const { stack, layers } = yield* confirmed(client, number, action, ({ layers }) =>
    layers.filter((layer) => layer.state !== "merged"),
  );
  yield* pullIO("rebase", () =>
    rebase({
      base: stack.base,
      layers: layers.map(({ number, head, sha }) => ({ number, head, sha: sha! })),
      merged: stack.layers[stack.layers.indexOf(layers[0]) - 1]?.sha,
    }),
  );
});

type RawPull = { number: number; base: { ref: string; repo: { default_branch: string } } };
/** Well past any stack a person reviews. It only ends a circle of base branches. */
const MAX_LAYERS = 30;

/** Stacks a pull request on the open ones whose branches it is based on. */
export const linkStackEffect = Effect.fn("pulls.linkStack")(function* (
  client: GitHubEffects,
  number: number,
) {
  if (yield* readStackEffect(client, number))
    return yield* refuse("It is already part of a stack. Refresh to see it.");
  const [owner] = client.repository.split("/");
  const chain = [number];
  let { base } = yield* client.get<RawPull>("pulls/" + number);
  while (base.ref !== base.repo.default_branch) {
    const [below] = yield* client.get<RawPull[]>("pulls", {
      state: "open",
      head: `${owner}:${base.ref}`,
      per_page: "1",
    });
    if (!below) break;
    const stack = yield* readStackEffect(client, below.number);
    if (stack) {
      const top = stack.layers.at(-1)!.number;
      if (top !== below.number)
        return yield* refuse(
          `#${below.number} already has #${top} above it in its stack, so #${number} cannot join it.`,
        );
      yield* client.write("POST", ["stacks", stack.number, "add"], { pull_requests: chain });
      return;
    }
    if (chain.length === MAX_LAYERS)
      return yield* refuse(`#${number} sits on more than ${MAX_LAYERS} open pull requests.`);
    chain.unshift(below.number);
    base = below.base;
  }
  if (chain.length < 2)
    return yield* refuse(`No open pull request merges ${base.ref}, so there is nothing to stack on.`);
  yield* client.write("POST", ["stacks"], { pull_requests: chain });
});

export const readStack = githubMethod(readStackEffect);
export const mergeStack = githubMethod(mergeStackEffect);
export const rebaseStack = githubMethod(rebaseStackEffect);
export const linkStack = githubMethod(linkStackEffect);
