import type { GitHub } from "@w-code/github";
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
export async function readStack(client: GitHub, number: number): Promise<PullStack | undefined> {
  const [stack] = await client
    .get<RawStack[]>("stacks", { pull_request: String(number) })
    .catch((error: Error) => {
      if (error.message.startsWith("GitHub could not find")) return [];
      throw error;
    });
  return (
    stack && {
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
    }
  );
}

/** Where the pull requests of a list sit in their stacks, read apart so it can fail on its own. */
export async function readLayers(client: GitHub, numbers: number[]) {
  const layers = new Map<number, { position: number; size: number }>();
  if (!numbers.length) return layers;
  const [owner, name] = client.repository.split("/");
  const { repository } = await client.query<{
    repository: Record<
      string,
      { number: number; stack: { size: number } | null; stackEntry: { position: number } | null } | null
    > | null;
  }>(
    `query WorkspacePullLayers($owner: String!, $name: String!) {
      repository(owner: $owner, name: $name) {
        ${numbers.map((number) => `p${number}: pullRequest(number: ${number}) { ...Layer }`).join("\n        ")}
      }
    }
    fragment Layer on PullRequest { number stack { size } stackEntry { position } }`,
    { owner, name },
  );
  for (const item of Object.values(repository ?? {}))
    if (item?.stack && item.stackEntry)
      layers.set(item.number, { position: item.stackEntry.position, size: item.stack.size });
  return layers;
}

/** Reads the stack again and makes sure that it still is the one the user confirmed. */
async function confirmed(
  client: GitHub,
  number: number,
  expected: { stack: number; heads: StackHead[] },
  part: (stack: PullStack) => PullStack["layers"],
) {
  const stack = await readStack(client, number);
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
    throw Error("The stack changed. Refresh it and try again.");
  if (!layers.length || layers.some((layer) => layer.state !== "open"))
    throw Error("A pull request in this stack is closed. Reopen it or take it out of the stack first.");
  return { stack, layers };
}

type MergeAnswer = {
  status: "pending" | "merged" | "enqueued" | "failed";
  details?: { uuid?: string; message?: string };
};
const MERGE_WAIT = 5 * 60_000;

/** Merges a pull request with every open one below it, and waits until GitHub is done. */
export async function mergeStack(
  client: GitHub,
  number: number,
  action: { stack: number; heads: StackHead[]; method: MergeMethod },
  wait: (ms: number) => Promise<void> = Bun.sleep,
) {
  const { layers } = await confirmed(client, number, action, (stack) => stackThrough(stack, number));
  if (layers.some((layer) => layer.draft))
    throw Error("Every pull request that merges has to be ready for review.");
  const path = ["pulls", number, "merge-async"];
  let answer = await client.write<MergeAnswer>("PUT", path, {
    merge_method: action.method,
    merge_action: "default",
    sha: layers.at(-1)!.sha,
  });
  for (let waited = 0, pause = 1000; answer.status === "pending"; pause = Math.min(pause * 2, 10_000)) {
    const id = answer.details?.uuid;
    if (!id || waited >= MERGE_WAIT)
      throw Error("The merge is still running on GitHub. Look there before you try again.");
    await wait(pause);
    waited += pause;
    answer = await client.get<MergeAnswer>([...path, id].join("/"));
  }
  if (answer.status === "failed")
    throw Error(
      answer.details?.message || "GitHub refused to merge the stack. Check its branch rules and checks.",
    );
}

/** GitHub has no call for this, and updating one branch after the other repeats old commits. */
export async function rebaseStack(
  client: GitHub,
  number: number,
  action: { stack: number; heads: StackHead[] },
  rebase: StackRebase,
) {
  const { stack, layers } = await confirmed(client, number, action, ({ layers }) =>
    layers.filter((layer) => layer.state !== "merged"),
  );
  await rebase({
    base: stack.base,
    layers: layers.map(({ number, head, sha }) => ({ number, head, sha: sha! })),
    merged: stack.layers[stack.layers.indexOf(layers[0]) - 1]?.sha,
  });
}

type RawPull = { number: number; base: { ref: string; repo: { default_branch: string } } };
/** Well past any stack a person reviews. It only ends a circle of base branches. */
const MAX_LAYERS = 30;

/** Stacks a pull request on the open ones whose branches it is based on. */
export async function linkStack(client: GitHub, number: number) {
  if (await readStack(client, number)) throw Error("It is already part of a stack. Refresh to see it.");
  const [owner] = client.repository.split("/");
  const chain = [number];
  let { base } = await client.get<RawPull>("pulls/" + number);
  while (base.ref !== base.repo.default_branch) {
    const [below] = await client.get<RawPull[]>("pulls", {
      state: "open",
      head: `${owner}:${base.ref}`,
      per_page: "1",
    });
    if (!below) break;
    const stack = await readStack(client, below.number);
    if (stack) {
      const top = stack.layers.at(-1)!.number;
      if (top !== below.number)
        throw Error(
          `#${below.number} already has #${top} above it in its stack, so #${number} cannot join it.`,
        );
      await client.write("POST", ["stacks", stack.number, "add"], { pull_requests: chain });
      return;
    }
    if (chain.length === MAX_LAYERS)
      throw Error(`#${number} sits on more than ${MAX_LAYERS} open pull requests.`);
    chain.unshift(below.number);
    base = below.base;
  }
  if (chain.length < 2)
    throw Error(`No open pull request merges ${base.ref}, so there is nothing to stack on.`);
  await client.write("POST", ["stacks"], { pull_requests: chain });
}
