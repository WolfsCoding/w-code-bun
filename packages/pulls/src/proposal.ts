import { problem, pullIO } from "./effects";
import { runProvider } from "@w-code/forges/operation";
import { Context, Effect, Layer } from "effect";
import type { Branch } from "./provider";
import type { NewPull, PullLink } from "./model";

type Remote = {
  name: string;
  repository: string;
  stacked?: boolean;
  defaultBranch(): Promise<string>;
  openFor(head: string): Promise<PullLink | undefined>;
  create(request: Omit<NewPull, "branch">): Promise<PullLink>;
};

export class PullRemote extends Context.Service<PullRemote, Remote>()("w-code/pulls/Remote") {}
/** The text comes from the commits alone. Nothing from the chat reaches the service. */
export const draft = Effect.fn("pulls.draft")(function* (work: Branch, base?: string) {
  const remote = yield* PullRemote;
  const [bases, main] = yield* Effect.all(
    [
      pullIO("branches", () => work.remoteBranches()),
      pullIO("default branch", () => remote.defaultBranch()),
    ],
    { concurrency: "unbounded" },
  );
  const target = base ?? (bases.includes(main) ? main : bases[0]);
  if (!target)
    return yield* Effect.fail(
      problem("branches", "Fetch origin first. It has no branches here to open a pull request against."),
    );
  const { commits, ...compared } = yield* pullIO("compare", () => work.comparison(target));
  const open = (head?: string) =>
    head ? pullIO("open", () => remote.openFor(head)) : Effect.succeed(undefined);
  const [existing, below] = yield* Effect.all(
    [open(compared.branch), open(remote.stacked && target !== main ? target : undefined)],
    { concurrency: "unbounded" },
  );
  return {
    ...compared,
    repository: remote.repository,
    base: target,
    bases,
    commits: commits.length,
    title: commits[0]?.subject ?? "",
    body:
      commits.length > 1
        ? commits.map(({ subject }) => "- " + subject).join("\n")
        : (commits[0]?.body ?? ""),
    existing,
    ...(remote.stacked && { below }),
  };
});

export const create = Effect.fn("pulls.create")(function* (work: Branch, pull: NewPull) {
  const remote = yield* PullRemote;
  const { head, branch, base, title, body, draft } = pull;
  const invalid = (message: string) => Effect.fail(problem("validate", message));
  if (
    [head, branch, base, title, body].some((value) => typeof value !== "string") ||
    typeof draft !== "boolean" ||
    title.length > 256 ||
    body.length > 65536
  )
    return yield* invalid("Invalid pull request.");
  if (!title.trim()) return yield* invalid("Enter a title.");
  if (branch === base) return yield* invalid("Choose a branch other than " + base + ".");
  const comparison = yield* pullIO("compare", () => work.comparison(base));
  if (!comparison.commits.length)
    return yield* invalid("There are no commits to propose. Commit your changes first.");
  yield* pullIO("push", () => work.push(head, branch));
  const result = yield* pullIO("create", () =>
    remote.create({
      title: title.trim(),
      body: body.trim(),
      head: branch,
      base,
      draft,
    }),
  );
  if (!Number.isSafeInteger(result.number) || result.number < 1)
    return yield* Effect.fail(
      problem(
        "create",
        `${remote.name} gave no pull request number. Check ${remote.name} before you retry.`,
      ),
    );
  return result;
});

export function proposals(remote: Remote) {
  const layer = Layer.succeed(PullRemote, remote);
  return {
    draft: (work: Branch, base?: string) => runProvider(Effect.provide(draft(work, base), layer)),
    create: (work: Branch, input: NewPull) => runProvider(Effect.provide(create(work, input), layer)),
  };
}
