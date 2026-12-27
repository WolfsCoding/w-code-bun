import { githubMethod, type GitHubEffects } from "@w-code/github";
import { removeAgentCredits } from "./mergeMessage";
import { Effect } from "effect";
import { checked, problem, refuse } from "./effects";
import type { StackRebase } from "@w-code/workspace/restack";
import { target } from "./github";
import { approveRunsEffect, deleteBranchEffect, revertEffect } from "./githubBranch";
import { deleteRemarkEffect, editRemarkEffect, reactEffect } from "./githubRemarks";
import { linkStackEffect, mergeStackEffect, rebaseStackEffect } from "./githubStack";
import {
  mergeMethods,
  type LinePlace,
  type MergeMethod,
  type PullAction,
  type PullRef,
  type ReviewVerdict,
} from "./model";

// The mutations follow T3 Code's pullRequestMutations.graphql.
const mutation = (name: string, input: string) =>
  `mutation Workspace${name}($input: ${input}!) { ${name}(input: $input) { clientMutationId } }`;
const mutations = {
  merge: mutation("mergePullRequest", "MergePullRequestInput"),
  enqueue: mutation("enqueuePullRequest", "EnqueuePullRequestInput"),
  dequeue: mutation("dequeuePullRequest", "DequeuePullRequestInput"),
  autoMerge: mutation("enablePullRequestAutoMerge", "EnablePullRequestAutoMergeInput"),
  cancelAutoMerge: mutation("disablePullRequestAutoMerge", "DisablePullRequestAutoMergeInput"),
  close: mutation("closePullRequest", "ClosePullRequestInput"),
  reopen: mutation("reopenPullRequest", "ReopenPullRequestInput"),
  ready: mutation("markPullRequestReadyForReview", "MarkPullRequestReadyForReviewInput"),
  draft: mutation("convertPullRequestToDraft", "ConvertPullRequestToDraftInput"),
  comment: mutation("addComment", "AddCommentInput"),
  reply: mutation("addPullRequestReviewThreadReply", "AddPullRequestReviewThreadReplyInput"),
  resolve: mutation("resolveReviewThread", "ResolveReviewThreadInput"),
  unresolve: mutation("unresolveReviewThread", "UnresolveReviewThreadInput"),
  review: mutation("addPullRequestReview", "AddPullRequestReviewInput"),
  edit: mutation("updatePullRequest", "UpdatePullRequestInput"),
  update: mutation("updatePullRequestBranch", "UpdatePullRequestBranchInput"),
  viewed: mutation("markFileAsViewed", "MarkFileAsViewedInput"),
  unviewed: mutation("unmarkFileAsViewed", "UnmarkFileAsViewedInput"),
};
const targetQuery = `query WorkspacePullTarget($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id title body headRefOid isInMergeQueue isMergeQueueEnabled
    }
  }
}`;
const threadQuery = `query WorkspacePullThread($id: ID!) {
  node(id: $id) { ... on PullRequestReviewThread {
    pullRequest { number repository { nameWithOwner } }
  } }
}`;
type Target = {
  id: string;
  title: string;
  body: string;
  headRefOid: string;
  isInMergeQueue: boolean;
  isMergeQueueEnabled: boolean;
};
type Conversation = { pullRequest?: { number: number; repository: { nameWithOwner: string } } };
const events: Record<ReviewVerdict, string> = {
  comment: "COMMENT",
  approve: "APPROVE",
  "request changes": "REQUEST_CHANGES",
};
const commit = /^[0-9a-f]{40,64}$/;

function pinned({ method, sha }: { method: MergeMethod; sha: string }) {
  if (!mergeMethods.includes(method) || !commit.test(sha)) throw Error("Invalid merge request.");
  return { mergeMethod: method.toUpperCase(), expectedHeadOid: sha };
}
function names(picked: string[]) {
  if (
    !Array.isArray(picked) ||
    picked.length > 100 ||
    !picked.every((name) => typeof name === "string" && name.trim() && name.length <= 256)
  )
    throw Error("Invalid selection.");
  return picked;
}
function written(body: string) {
  if (typeof body !== "string" || !body.trim()) throw Error("Write a comment first.");
  if (body.length > 65536) throw Error("The comment is too long.");
  return body.trim();
}

export const actEffect = Effect.fn("pulls.act")(function* (
  client: GitHubEffects,
  ref: PullRef,
  action: PullAction,
  rebase: StackRebase,
  removeCredits = false,
) {
  const variables = yield* checked(() => target(client, ref));
  // The ID is read here, so a page can only name pull requests of this repository.
  const find = Effect.gen(function* () {
    const { repository } = yield* client.query<{ repository: { pullRequest: Target | null } | null }>(
      targetQuery,
      variables,
    );
    if (!repository?.pullRequest)
      return yield* refuse("Pull request unavailable. Check the number and repository access.");
    return repository.pullRequest;
  });
  /** Conversation IDs do come from the page, so check where one belongs before writing to it. */
  const conversation = (id: string) =>
    Effect.gen(function* () {
      if (typeof id !== "string" || !id) return yield* refuse("Invalid conversation.");
      const { node } = yield* client.query<{ node: Conversation | null }>(threadQuery, { id });
      const pull = node?.pullRequest;
      if (
        pull?.number !== ref.number ||
        pull.repository.nameWithOwner.toLowerCase() !== client.repository.toLowerCase()
      )
        return yield* refuse("This conversation is no longer on the pull request.");
      return id;
    });
  switch (action.kind) {
    case "merge":
    case "autoMerge": {
      const merge = yield* checked(() => pinned(action));
      const { id, isMergeQueueEnabled } = yield* find;
      if (isMergeQueueEnabled && action.kind === "merge") {
        yield* client.mutate(mutations.enqueue, {
          input: { pullRequestId: id, expectedHeadOid: action.sha },
        });
        return;
      }
      const input: { pullRequestId: string; commitBody?: string } = { pullRequestId: id, ...merge };
      if (removeCredits && !isMergeQueueEnabled && action.method !== "rebase") {
        const { repository } = yield* client.query<{
          repository: { pullRequest: { viewerMergeBodyText: string; headRefOid: string } };
        }>(
          `query WorkspaceMergeMessage($owner:String!, $name:String!, $number:Int!, $method:PullRequestMergeMethod!) {
            repository(owner:$owner, name:$name) { pullRequest(number:$number) {
              headRefOid viewerMergeBodyText(mergeType:$method)
            } }
          }`,
          { ...variables, method: merge.mergeMethod },
        );
        const message = repository?.pullRequest;
        if (message?.headRefOid !== action.sha)
          return yield* refuse("The pull request changed. Reload it before merging.");
        const cleaned = removeAgentCredits(message.viewerMergeBodyText);
        if (cleaned !== message.viewerMergeBodyText) input.commitBody = cleaned;
      }
      yield* client.mutate(mutations[action.kind], { input });
      return;
    }
    case "mergeStack":
      if (!mergeMethods.includes(action.method)) return yield* refuse("Invalid merge request.");
      return yield* mergeStackEffect(client, ref.number, action);
    case "rebaseStack":
      return yield* rebaseStackEffect(client, ref.number, action, rebase);
    case "stack":
      return yield* linkStackEffect(client, ref.number);
    case "cancelAutoMerge": {
      const { id, isInMergeQueue } = yield* find;
      if (isInMergeQueue) yield* client.mutate(mutations.dequeue, { input: { id } });
      else yield* client.mutate(mutations.cancelAutoMerge, { input: { pullRequestId: id } });
      return;
    }
    case "close":
    case "reopen": {
      const body =
        action.comment === undefined ? undefined : yield* checked(() => written(action.comment!));
      const { id } = yield* find;
      if (body) yield* client.mutate(mutations.comment, { input: { subjectId: id, body } });
      yield* client
        .mutate(mutations[action.kind], { input: { pullRequestId: id } })
        .pipe(
          Effect.mapError((error) =>
            body
              ? problem(
                  action.kind,
                  `Your comment was posted, but it could not ${action.kind}. ${error.message}`,
                )
              : error,
          ),
        );
      return;
    }
    case "ready":
    case "draft":
      yield* client.mutate(mutations[action.kind], { input: { pullRequestId: (yield* find).id } });
      return;
    case "update": {
      const { method, sha } = action;
      if (!["merge", "rebase"].includes(method) || !commit.test(sha))
        return yield* refuse("Invalid update.");
      const { id } = yield* find;
      yield* client.mutate(mutations.update, {
        input: { pullRequestId: id, expectedHeadOid: sha, updateMethod: method.toUpperCase() },
      });
      return;
    }
    case "deleteBranch":
      return yield* deleteBranchEffect(client, variables, action);
    case "revert":
      return yield* revertEffect(client, (yield* find).id);
    case "approveRuns": {
      if ((yield* find).headRefOid !== action.sha)
        return yield* refuse("There are newer commits. Refresh the pull request to see them first.");
      return yield* approveRunsEffect(client, ref.number, action.sha);
    }
    case "maintainerEdits": {
      if (typeof action.allow !== "boolean") return yield* refuse("Invalid choice.");
      const { id } = yield* find;
      yield* client.mutate(mutations.edit, {
        input: { pullRequestId: id, maintainerCanModify: action.allow },
      });
      return;
    }
    case "editComment":
      return yield* editRemarkEffect(client, ref, action);
    case "deleteComment":
      return yield* deleteRemarkEffect(client, ref, action.comment);
    case "react":
      return yield* reactEffect(client, ref, action);
    case "comment": {
      const body = yield* checked(() => written(action.body));
      yield* client.mutate(mutations.comment, { input: { subjectId: (yield* find).id, body } });
      return;
    }
    case "reply": {
      const body = yield* checked(() => written(action.body));
      const pullRequestReviewThreadId = yield* conversation(action.thread);
      yield* client.mutate(mutations.reply, { input: { pullRequestReviewThreadId, body } });
      return;
    }
    case "resolve": {
      const threadId = yield* conversation(action.thread);
      const document = action.resolved ? mutations.resolve : mutations.unresolve;
      yield* client.mutate(document, { input: { threadId } });
      return;
    }
    case "review": {
      const { sha, body, comments } = action;
      const event = Object.hasOwn(events, action.verdict) && events[action.verdict];
      if (!event || !commit.test(sha) || typeof body !== "string" || !Array.isArray(comments))
        return yield* refuse("Invalid review.");
      const place = ({ line, side }: LinePlace) => {
        if (!Number.isSafeInteger(line) || line < 1) throw Error("Invalid line comment.");
        return { line, side: side === "left" ? "LEFT" : "RIGHT" };
      };
      const threads = yield* checked(() =>
        comments.map(({ path, start, body, ...end }) => {
          if (typeof path !== "string" || !path) throw Error("Invalid line comment.");
          const from = start && place(start);
          return {
            path,
            ...place(end),
            ...(from && { startLine: from.line, startSide: from.side }),
            body: written(body),
          };
        }),
      );
      const summary = body.trim() && { body: yield* checked(() => written(body)) };
      if (event !== "APPROVE" && !summary && !threads.length)
        return yield* refuse("Write a summary or comment on a line first.");
      const { id } = yield* find;
      yield* client.mutate(mutations.review, {
        input: { pullRequestId: id, commitOID: sha, event, ...summary, threads },
      });
      return;
    }
    case "edit": {
      const { title, body, from } = action;
      if (typeof title !== "string" || !title.trim()) return yield* refuse("Enter a title.");
      if (typeof body !== "string" || title.length > 256 || body.length > 65536)
        return yield* refuse("The title or the description is too long.");
      const current = yield* find;
      if (current.title !== from?.title || current.body !== from.body)
        return yield* refuse(
          "The title or description changed on GitHub since you opened it. Copy your text, refresh and edit again.",
        );
      const changes = {
        ...(title.trim() !== current.title && { title: title.trim() }),
        ...(body !== current.body && { body }),
      };
      if (Object.keys(changes).length)
        yield* client.mutate(mutations.edit, { input: { pullRequestId: current.id, ...changes } });
      return;
    }
    case "labels":
    case "assignees":
    case "reviewers": {
      const { kind } = action;
      const add = yield* checked(() => names(action.add));
      const remove = yield* checked(() => names(action.remove));
      // The REST API takes names. GraphQL would need the ID of each label, person and team.
      if (kind === "labels") {
        const path = ["issues", ref.number, "labels"];
        if (add.length) yield* client.write("POST", path, { labels: add });
        for (const name of remove) yield* client.write("DELETE", [...path, name], {});
      } else {
        const path =
          kind === "assignees"
            ? ["issues", ref.number, "assignees"]
            : ["pulls", ref.number, "requested_reviewers"];
        const data = (picked: string[]) =>
          kind === "assignees"
            ? { assignees: picked }
            : {
                reviewers: picked.filter((name) => !name.includes("/")),
                team_reviewers: picked.flatMap((name) => name.split("/")[1] ?? []),
              };
        if (add.length) yield* client.write("POST", path, data(add));
        if (remove.length) yield* client.write("DELETE", path, data(remove));
      }
      return;
    }
    case "viewed": {
      const { path, viewed, sha } = action;
      if (typeof path !== "string" || !path) return yield* refuse("Invalid file.");
      const { id, headRefOid } = yield* find;
      if (headRefOid !== sha)
        return yield* refuse("There are newer commits. Refresh the pull request to see them first.");
      yield* client.mutate(viewed ? mutations.viewed : mutations.unviewed, {
        input: { pullRequestId: id, path },
      });
      return;
    }
    default:
      return yield* refuse("Unknown pull request action.");
  }
});

export const act = githubMethod(actEffect);
