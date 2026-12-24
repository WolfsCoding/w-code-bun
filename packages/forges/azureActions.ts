import type { LineComment, MergeMethod } from "../pulls/model";
import { edited, newer, outdated, sendReview, type ServiceAction } from "./actions";
import { azureReads, version, type Pull } from "./azure";
import type { ServiceContext } from "./index";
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
  const { pulls, lastIteration, changes, rulesOf } = azureReads(context);
  return async (number: number, action: ServiceAction) => {
    const pull = pulls + path`/${number}`;
    const query = version;
    const read = () => api.get<Pull>(pull, query);
    const change = (body: object) => api.write("PATCH", pull, body, { query });
    const comment = (content: string, more = {}) =>
      api.write(
        "POST",
        pull + "/threads",
        { comments: [{ parentCommentId: 0, content, commentType: 1 }], status: "active", ...more },
        { query },
      );
    /** Azure completes a pull request in the background, and says there why it did not. */
    async function completed() {
      for (let tries = 0; tries < 30; tries++) {
        const now = await read();
        if (now.status === "completed") return;
        if (/^(conflicts|failure|rejectedByPolicy)$/.test(now.mergeStatus ?? ""))
          throw Error(
            now.mergeStatus === "conflicts"
              ? "It has conflicts with the base branch."
              : now.mergeFailureMessage ||
                  "Azure DevOps did not complete it. Open it there to see what is in the way.",
          );
        await Bun.sleep(1000);
      }
      throw Error("Azure DevOps is still merging it. Refresh in a moment.");
    }
    /** Where a comment goes, in the iteration that was reviewed. */
    async function places(sha: string, comments: LineComment[]) {
      const iteration = await lastIteration(number);
      if (iteration?.sourceRefCommit?.commitId !== sha)
        throw Error(
          "There are newer commits, and Azure DevOps takes line comments on the newest one only here. Refresh, remove your pending comments and write them again.",
        );
      const { changeEntries = [] } = await changes(number, iteration.id, 2000, 0);
      return comments.map(({ path: name, line, side }) => {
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
      });
    }

    switch (action.kind) {
      case "merge":
      case "autoMerge": {
        const { kind, method, sha } = action;
        const [current, iteration] = await Promise.all([read(), lastIteration(number)]);
        if ((iteration?.sourceRefCommit ?? current.lastMergeSourceCommit)?.commitId !== sha)
          throw newer();
        const { allowed } = await rulesOf(current);
        // What its author chose, such as deleting the branch, is kept.
        const completionOptions = {
          ...current.completionOptions,
          bypassPolicy: false,
          mergeStrategy: strategies[method].find(allowed) ?? strategies[method][0],
        };
        if (kind === "autoMerge") return change({ autoCompleteSetBy: { id: user }, completionOptions });
        await change({
          status: "completed",
          lastMergeSourceCommit: { commitId: sha },
          completionOptions,
        });
        return completed();
      }
      case "cancelAutoMerge":
        return change({ autoCompleteSetBy: { id: nobody } });
      case "close":
      case "reopen":
        return change({ status: action.kind === "close" ? "abandoned" : "active" });
      case "ready":
      case "draft":
        return change({ isDraft: action.kind === "draft" });
      case "comment":
        return comment(action.body);
      case "reply":
        return api.write(
          "POST",
          pull + path`/threads/${action.thread}` + "/comments",
          { parentCommentId: 1, content: action.body, commentType: 1 },
          { query },
        );
      case "resolve":
        return api.write(
          "PATCH",
          pull + path`/threads/${action.thread}`,
          { status: action.resolved ? "fixed" : "active" },
          { query },
        );
      case "review": {
        const { sha, verdict, comments } = action;
        if (verdict === "approve" && (await lastIteration(number))?.sourceRefCommit?.commitId !== sha)
          throw outdated();
        const placed = comments.length ? await places(sha, comments) : [];
        return sendReview("Azure DevOps", action, {
          line: ({ body }, at) => comment(body, placed[at]),
          summary: comment,
          verdict: (verdict) =>
            // Approved, or waiting for the author.
            api.write(
              "PUT",
              pull + path`/reviewers/${user}`,
              { id: user, vote: verdict === "approve" ? 10 : -5 },
              { query },
            ),
        });
      }
      case "edit": {
        const current = await read();
        const { title, body } = edited("Azure DevOps", action, {
          title: current.title,
          body: current.description ?? "",
        });
        if (title === undefined && body === undefined) return;
        return change({ ...(title && { title }), ...(body !== undefined && { description: body }) });
      }
      default:
        throw Error("Azure DevOps cannot do this here. Open the pull request there.");
    }
  };
}
