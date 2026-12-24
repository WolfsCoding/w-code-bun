import type { MergeMethod } from "../pulls/model";
import { edited, newer, outdated, sendReview, type ServiceAction } from "./actions";
import { pullsAt, strategyFields, type Pull } from "./bitbucket";
import { path } from "./http";
import type { ServiceContext } from "./index";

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
  return async (number: number, action: ServiceAction) => {
    const pull = pulls + path`/${number}`;
    const read = () => api.get<Pull>(pull, { fields: strategyFields });
    const comment = (raw: string, more = {}) =>
      api.write("POST", pull + "/comments", { content: { raw }, ...more });

    switch (action.kind) {
      case "merge": {
        // The merge itself takes no commit, so this is as close as Bitbucket gets.
        const { source, destination } = await read();
        if (source.commit?.hash !== action.sha) throw newer();
        return api.write("POST", pull + "/merge", {
          merge_strategy: strategyOf(action.method, destination.branch),
        });
      }
      case "close":
        return api.write("POST", pull + "/decline", undefined);
      case "comment":
        return comment(action.body);
      case "reply":
        return comment(action.body, { parent: { id: Number(action.thread) } });
      case "resolve":
        return api.write(
          action.resolved ? "POST" : "DELETE",
          pull + path`/comments/${action.thread}` + "/resolve",
          undefined,
        );
      case "review": {
        const { source } = await read();
        if (source.commit?.hash !== action.sha) {
          if (action.verdict === "approve") throw outdated();
          if (action.comments.length)
            throw Error(
              "There are newer commits, and Bitbucket takes line comments on the newest one only. Refresh, remove your pending comments and write them again.",
            );
        }
        return sendReview("Bitbucket", action, {
          line: ({ path, line, side, body }) =>
            comment(body, { inline: { path, [side === "left" ? "from" : "to"]: line } }),
          summary: comment,
          verdict: (verdict) =>
            api.write(
              "POST",
              pull + (verdict === "approve" ? "/approve" : "/request-changes"),
              undefined,
            ),
        });
      }
      case "edit": {
        const current = await read();
        const { title, body } = edited("Bitbucket", action, {
          title: current.title,
          body: current.description ?? "",
        });
        if (title === undefined && body === undefined) return;
        return api.write("PUT", pull, {
          ...(title && { title }),
          ...(body !== undefined && { description: body }),
        });
      }
      default:
        throw Error("Bitbucket cannot do this here. Open the pull request there.");
    }
  };
}
