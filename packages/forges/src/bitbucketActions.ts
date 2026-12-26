import { Effect } from "effect";
import type { MergeMethod } from "@w-code/pulls/model";
import { actionError, edited, newer, outdated, reviewEffect, type ServiceAction } from "./actions";
import { pullsAt, strategyFields, type Pull } from "./bitbucket";
import { path } from "./http";
import type { ServiceContext } from ".";

/** Bitbucket's strategies, as the methods the page names. The first one the branch allows is used. */
const strategies: Record<MergeMethod, string[]> = {
  merge: ["merge_commit"],
  squash: ["squash", "squash_fast_forward"],
  rebase: ["rebase_fast_forward", "rebase_merge", "fast_forward"],
};
export function strategyOf(method: MergeMethod, { merge_strategies, default_merge_strategy }: Branch) {
  const known = strategies[method].filter((name) => merge_strategies?.includes(name) ?? true);
  return known.find((name) => name === default_merge_strategy) ?? known[0];
}
type Branch = Pull["destination"]["branch"];

export function bitbucketActions({ api, repository }: ServiceContext) {
  const pulls = pullsAt(repository);
  const run = Effect.fn("bitbucket.action")(function* (number: number, action: ServiceAction) {
    const { get, write } = api.effects;
    const pull = pulls + path`/${number}`;
    const read = () => get<Pull>(pull, { fields: strategyFields });
    const comment = (raw: string, more = {}) =>
      write("POST", pull + "/comments", { content: { raw }, ...more });

    switch (action.kind) {
      case "merge": {
        // The merge itself takes no commit, so this is as close as Bitbucket gets.
        const { source, destination } = yield* read();
        if (source.commit?.hash !== action.sha) return yield* Effect.fail(actionError(newer()));
        return yield* write("POST", pull + "/merge", {
          merge_strategy: strategyOf(action.method, destination.branch),
        });
      }
      case "close":
        return yield* write("POST", pull + "/decline", undefined);
      case "comment":
        return yield* comment(action.body);
      case "reply":
        return yield* comment(action.body, { parent: { id: Number(action.thread) } });
      case "resolve":
        return yield* write(
          action.resolved ? "POST" : "DELETE",
          pull + path`/comments/${action.thread}` + "/resolve",
          undefined,
        );
      case "review": {
        const { source } = yield* read();
        if (source.commit?.hash !== action.sha) {
          if (action.verdict === "approve") return yield* Effect.fail(actionError(outdated()));
          if (action.comments.length)
            return yield* Effect.fail(
              actionError(
                "There are newer commits, and Bitbucket takes line comments on the newest one only. Refresh, remove your pending comments and write them again.",
              ),
            );
        }
        return yield* reviewEffect("Bitbucket", action, {
          line: ({ path, line, side, body }) =>
            comment(body, { inline: { path, [side === "left" ? "from" : "to"]: line } }),
          summary: comment,
          verdict: (verdict) =>
            write("POST", pull + (verdict === "approve" ? "/approve" : "/request-changes"), undefined),
        });
      }
      case "edit": {
        const current = yield* read();
        const { title, body } = yield* Effect.try({
          try: () =>
            edited("Bitbucket", action, {
              title: current.title,
              body: current.description ?? "",
            }),
          catch: actionError,
        });
        if (title === undefined && body === undefined) return;
        return yield* write("PUT", pull, {
          ...(title && { title }),
          ...(body !== undefined && { description: body }),
        });
      }
      default:
        return yield* Effect.fail(
          actionError("Bitbucket cannot do this here. Open the pull request there."),
        );
    }
  });
  return (number: number, action: ServiceAction, signal?: AbortSignal) =>
    api.run(run(number, action), { signal });
}
