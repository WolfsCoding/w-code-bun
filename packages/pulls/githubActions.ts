import type { GitHub } from "../github";
import { target } from "./github";
import { mergeMethods, type MergeMethod, type PullAction, type PullRef } from "./model";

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
};
const targetQuery = `query WorkspacePullTarget($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { id isInMergeQueue isMergeQueueEnabled }
  }
}`;
type Target = { id: string; isInMergeQueue: boolean; isMergeQueueEnabled: boolean };

function pinned({ method, sha }: { method: MergeMethod; sha: string }) {
  if (!mergeMethods.includes(method) || !/^[0-9a-f]{40,64}$/.test(sha))
    throw Error("Invalid merge request.");
  return { mergeMethod: method.toUpperCase(), expectedHeadOid: sha };
}

export async function act(client: GitHub, ref: PullRef, action: PullAction): Promise<void> {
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
    case "cancelAutoMerge": {
      const { id, isInMergeQueue } = await find();
      if (isInMergeQueue) await client.mutate(mutations.dequeue, { input: { id } });
      else await client.mutate(mutations.cancelAutoMerge, { input: { pullRequestId: id } });
      return;
    }
    case "close":
    case "reopen":
    case "ready":
    case "draft":
      await client.mutate(mutations[action.kind], { input: { pullRequestId: (await find()).id } });
      return;
    default:
      throw Error("Unknown pull request action.");
  }
}
