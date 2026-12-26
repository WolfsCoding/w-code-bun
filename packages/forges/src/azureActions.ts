import { Effect } from "effect";
import type { LineComment, MergeMethod } from "@w-code/pulls/model";
import { actionError, edited, newer, outdated, reviewEffect, type ServiceAction } from "./actions";
import { azureReads, version, type Pull } from "./azure";
import type { ServiceContext } from ".";
import { path } from "./http";

/** Azure's strategies, as the methods the page names. The first one that is allowed is used. */
export const strategies: Record<MergeMethod, string[]> = {
  merge: ["noFastForward"],
  squash: ["squash"],
  rebase: ["rebase", "rebaseMerge"],
};
const nobody = "00000000-0000-0000-0000-000000000000";
/** Whoever turned on auto-complete, if anyone did. */
export const completer = ({ autoCompleteSetBy }: Pull) =>
  autoCompleteSetBy?.id && autoCompleteSetBy.id !== nobody ? autoCompleteSetBy : undefined;

export function azureActions(context: ServiceContext) {
  const { api, user = "" } = context;
  const {
    pulls,
    effects: { latest, diff, policies },
  } = azureReads(context);
  const run = Effect.fn("azure.action")(function* (number: number, action: ServiceAction) {
    const { get, write } = api.effects;
    const pull = pulls + path`/${number}`;
    const query = version;
    const read = () => get<Pull>(pull, query);
    const change = (body: object) => write("PATCH", pull, body, { query });
    const comment = (content: string, more = {}) =>
      write(
        "POST",
        pull + "/threads",
        { comments: [{ parentCommentId: 0, content, commentType: 1 }], status: "active", ...more },
        { query },
      );
    /** Azure completes a pull request in the background, and says there why it did not. */
    function* completed() {
      for (let tries = 0; tries < 30; tries++) {
        const now = yield* read();
        if (now.status === "completed") return;
        if (/^(conflicts|failure|rejectedByPolicy)$/.test(now.mergeStatus ?? ""))
          return yield* Effect.fail(
            actionError(
              now.mergeStatus === "conflicts"
                ? "It has conflicts with the base branch."
                : now.mergeFailureMessage ||
                    "Azure DevOps did not complete it. Open it there to see what is in the way.",
            ),
          );
        yield* Effect.sleep(1000);
      }
      return yield* Effect.fail(actionError("Azure DevOps is still merging it. Refresh in a moment."));
    }
    /** Where a comment goes, in the iteration that was reviewed. */
    function* places(sha: string, comments: LineComment[]) {
      const iteration = yield* latest(number);
      if (iteration?.sourceRefCommit?.commitId !== sha)
        return yield* Effect.fail(
          actionError(
            "There are newer commits, and Azure DevOps takes line comments on the newest one only here. Refresh, remove your pending comments and write them again.",
          ),
        );
      const { changeEntries = [] } = yield* diff(number, iteration.id, 2000, 0);
      return yield* Effect.try({
        try: () =>
          comments.map(({ path: name, line, side }) => {
            const file = changeEntries.find(
              ({ item, originalPath, sourceServerItem }) =>
                (item?.path ?? sourceServerItem ?? originalPath) === "/" + name,
            );
            if (!file) throw Error(`${name} is not part of this pull request any more.`);
            const at = { line, offset: 1 };
            return {
              threadContext: {
                filePath: "/" + name,
                ...(side === "left"
                  ? { leftFileStart: at, leftFileEnd: at }
                  : { rightFileStart: at, rightFileEnd: at }),
              },
              pullRequestThreadContext: {
                changeTrackingId: file.changeTrackingId ?? 0,
                // The same one twice stands for all of its changes to the base.
                iterationContext: {
                  firstComparingIteration: iteration.id,
                  secondComparingIteration: iteration.id,
                },
              },
            };
          }),
        catch: actionError,
      });
    }

    switch (action.kind) {
      case "merge":
      case "autoMerge": {
        const { kind, method, sha } = action;
        const [current, iteration] = yield* Effect.all([read(), latest(number)], {
          concurrency: "unbounded",
        });
        if ((iteration?.sourceRefCommit ?? current.lastMergeSourceCommit)?.commitId !== sha)
          return yield* Effect.fail(actionError(newer()));
        const { allowed } = yield* policies(current);
        // What its author chose, such as deleting the branch, is kept.
        const completionOptions = {
          ...current.completionOptions,
          bypassPolicy: false,
          mergeStrategy: strategies[method].find(allowed) ?? strategies[method][0],
        };
        if (kind === "autoMerge")
          return yield* change({ autoCompleteSetBy: { id: user }, completionOptions });
        yield* change({
          status: "completed",
          lastMergeSourceCommit: { commitId: sha },
          completionOptions,
        });
        return yield* completed();
      }
      case "cancelAutoMerge":
        return yield* change({ autoCompleteSetBy: { id: nobody } });
      case "close":
      case "reopen":
        return yield* change({ status: action.kind === "close" ? "abandoned" : "active" });
      case "ready":
      case "draft":
        return yield* change({ isDraft: action.kind === "draft" });
      case "comment":
        return yield* comment(action.body);
      case "reply":
        return yield* write(
          "POST",
          pull + path`/threads/${action.thread}` + "/comments",
          { parentCommentId: 1, content: action.body, commentType: 1 },
          { query },
        );
      case "resolve":
        return yield* write(
          "PATCH",
          pull + path`/threads/${action.thread}`,
          { status: action.resolved ? "fixed" : "active" },
          { query },
        );
      case "review": {
        const { sha, verdict, comments } = action;
        if (verdict === "approve" && (yield* latest(number))?.sourceRefCommit?.commitId !== sha)
          return yield* Effect.fail(actionError(outdated()));
        const placed = comments.length ? yield* places(sha, comments) : [];
        return yield* reviewEffect("Azure DevOps", action, {
          line: ({ body }, at) => comment(body, placed[at]),
          summary: comment,
          verdict: (verdict) =>
            // Approved, or waiting for the author.
            write(
              "PUT",
              pull + path`/reviewers/${user}`,
              { id: user, vote: verdict === "approve" ? 10 : -5 },
              { query },
            ),
        });
      }
      case "edit": {
        const current = yield* read();
        const { title, body } = yield* Effect.try({
          try: () =>
            edited("Azure DevOps", action, {
              title: current.title,
              body: current.description ?? "",
            }),
          catch: actionError,
        });
        if (title === undefined && body === undefined) return;
        return yield* change({
          ...(title && { title }),
          ...(body !== undefined && { description: body }),
        });
      }
      default:
        return yield* Effect.fail(
          actionError("Azure DevOps cannot do this here. Open the pull request there."),
        );
    }
  });
  return (number: number, action: ServiceAction, signal?: AbortSignal) =>
    api.run(run(number, action), { signal });
}
