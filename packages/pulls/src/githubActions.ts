import type { GitHub } from "@w-code/github";
import type { StackRebase } from "@w-code/workspace/restack";
import { target } from "./github";
import { approveRuns, deleteBranch, revert } from "./githubBranch";
import { deleteRemark, editRemark, react } from "./githubRemarks";
import { linkStack, mergeStack, rebaseStack } from "./githubStack";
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

export async function act(
  client: GitHub,
  ref: PullRef,
  action: PullAction,
  rebase: StackRebase,
): Promise<PullRef | void> {
  const variables = target(client, ref);
  // The ID is read here, so a page can only name pull requests of this repository.
  async function find() {
    const { repository } = await client.query<{ repository: { pullRequest: Target | null } | null }>(
      targetQuery,
      variables,
    );
    if (!repository?.pullRequest)
      throw Error("Pull request unavailable. Check the number and repository access.");
    return repository.pullRequest;
  }
  /** Conversation IDs do come from the page, so check where one belongs before writing to it. */
  async function conversation(id: string) {
    if (typeof id !== "string" || !id) throw Error("Invalid conversation.");
    const { node } = await client.query<{ node: Conversation | null }>(threadQuery, { id });
    const pull = node?.pullRequest;
    if (
      pull?.number !== ref.number ||
      pull.repository.nameWithOwner.toLowerCase() !== client.repository.toLowerCase()
    )
      throw Error("This conversation is no longer on the pull request.");
    return id;
  }
  switch (action.kind) {
    case "merge": {
      const { mergeMethod, expectedHeadOid } = pinned(action);
      const { id, isMergeQueueEnabled } = await find();
      const input = { pullRequestId: id, expectedHeadOid };
      // A merge queue picks its own method.
      if (isMergeQueueEnabled) await client.mutate(mutations.enqueue, { input });
      else await client.mutate(mutations.merge, { input: { ...input, mergeMethod } });
      return;
    }
    case "autoMerge": {
      const merge = pinned(action);
      const { id } = await find();
      await client.mutate(mutations.autoMerge, { input: { pullRequestId: id, ...merge } });
      return;
    }
    case "mergeStack":
      if (!mergeMethods.includes(action.method)) throw Error("Invalid merge request.");
      return mergeStack(client, ref.number, action);
    case "rebaseStack":
      return rebaseStack(client, ref.number, action, rebase);
    case "stack":
      return linkStack(client, ref.number);
    case "cancelAutoMerge": {
      const { id, isInMergeQueue } = await find();
      if (isInMergeQueue) await client.mutate(mutations.dequeue, { input: { id } });
      else await client.mutate(mutations.cancelAutoMerge, { input: { pullRequestId: id } });
      return;
    }
    case "close":
    case "reopen": {
      const body = action.comment === undefined ? undefined : written(action.comment);
      const { id } = await find();
      if (body) await client.mutate(mutations.comment, { input: { subjectId: id, body } });
      try {
        await client.mutate(mutations[action.kind], { input: { pullRequestId: id } });
      } catch (error) {
        if (!body) throw error;
        throw Error(
          `Your comment was posted, but it could not ${action.kind}. ${(error as Error).message}`,
        );
      }
      return;
    }
    case "ready":
    case "draft":
      await client.mutate(mutations[action.kind], { input: { pullRequestId: (await find()).id } });
      return;
    case "update": {
      const { method, sha } = action;
      if (!["merge", "rebase"].includes(method) || !commit.test(sha)) throw Error("Invalid update.");
      const { id } = await find();
      await client.mutate(mutations.update, {
        input: { pullRequestId: id, expectedHeadOid: sha, updateMethod: method.toUpperCase() },
      });
      return;
    }
    case "deleteBranch":
      return deleteBranch(client, variables, action);
    case "revert":
      return revert(client, (await find()).id);
    case "approveRuns": {
      if ((await find()).headRefOid !== action.sha)
        throw Error("There are newer commits. Refresh the pull request to see them first.");
      return approveRuns(client, ref.number, action.sha);
    }
    case "maintainerEdits": {
      if (typeof action.allow !== "boolean") throw Error("Invalid choice.");
      const { id } = await find();
      await client.mutate(mutations.edit, {
        input: { pullRequestId: id, maintainerCanModify: action.allow },
      });
      return;
    }
    case "editComment":
      return editRemark(client, ref, action);
    case "deleteComment":
      return deleteRemark(client, ref, action.comment);
    case "react":
      return react(client, ref, action);
    case "comment": {
      const body = written(action.body);
      await client.mutate(mutations.comment, { input: { subjectId: (await find()).id, body } });
      return;
    }
    case "reply": {
      const body = written(action.body);
      const pullRequestReviewThreadId = await conversation(action.thread);
      await client.mutate(mutations.reply, { input: { pullRequestReviewThreadId, body } });
      return;
    }
    case "resolve": {
      const threadId = await conversation(action.thread);
      const document = action.resolved ? mutations.resolve : mutations.unresolve;
      await client.mutate(document, { input: { threadId } });
      return;
    }
    case "review": {
      const { sha, body, comments } = action;
      const event = Object.hasOwn(events, action.verdict) && events[action.verdict];
      if (!event || !commit.test(sha) || typeof body !== "string" || !Array.isArray(comments))
        throw Error("Invalid review.");
      const place = ({ line, side }: LinePlace) => {
        if (!Number.isSafeInteger(line) || line < 1) throw Error("Invalid line comment.");
        return { line, side: side === "left" ? "LEFT" : "RIGHT" };
      };
      const threads = comments.map(({ path, start, body, ...end }) => {
        if (typeof path !== "string" || !path) throw Error("Invalid line comment.");
        const from = start && place(start);
        return {
          path,
          ...place(end),
          ...(from && { startLine: from.line, startSide: from.side }),
          body: written(body),
        };
      });
      const summary = body.trim() && { body: written(body) };
      if (event !== "APPROVE" && !summary && !threads.length)
        throw Error("Write a summary or comment on a line first.");
      const { id } = await find();
      await client.mutate(mutations.review, {
        input: { pullRequestId: id, commitOID: sha, event, ...summary, threads },
      });
      return;
    }
    case "edit": {
      const { title, body, from } = action;
      if (typeof title !== "string" || !title.trim()) throw Error("Enter a title.");
      if (typeof body !== "string" || title.length > 256 || body.length > 65536)
        throw Error("The title or the description is too long.");
      const current = await find();
      if (current.title !== from?.title || current.body !== from.body)
        throw Error(
          "The title or description changed on GitHub since you opened it. Copy your text, refresh and edit again.",
        );
      const changes = {
        ...(title.trim() !== current.title && { title: title.trim() }),
        ...(body !== current.body && { body }),
      };
      if (Object.keys(changes).length)
        await client.mutate(mutations.edit, { input: { pullRequestId: current.id, ...changes } });
      return;
    }
    case "labels":
    case "assignees":
    case "reviewers": {
      const { kind } = action;
      const add = names(action.add);
      const remove = names(action.remove);
      // The REST API takes names. GraphQL would need the ID of each label, person and team.
      if (kind === "labels") {
        const path = ["issues", ref.number, "labels"];
        if (add.length) await client.write("POST", path, { labels: add });
        for (const name of remove) await client.write("DELETE", [...path, name], {});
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
        if (add.length) await client.write("POST", path, data(add));
        if (remove.length) await client.write("DELETE", path, data(remove));
      }
      return;
    }
    case "viewed": {
      const { path, viewed, sha } = action;
      if (typeof path !== "string" || !path) throw Error("Invalid file.");
      const { id, headRefOid } = await find();
      if (headRefOid !== sha)
        throw Error("There are newer commits. Refresh the pull request to see them first.");
      await client.mutate(viewed ? mutations.viewed : mutations.unviewed, {
        input: { pullRequestId: id, path },
      });
      return;
    }
    default:
      throw Error("Unknown pull request action.");
  }
}
