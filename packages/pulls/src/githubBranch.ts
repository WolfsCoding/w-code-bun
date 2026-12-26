import { githubMethod, type GitHubEffects } from "@w-code/github";
import { Effect } from "effect";
import { refuse } from "./effects";

// Adapted from T3 Code's GitHubPullRequestApi.ts and pullRequestMutations.graphql.
type Named = { owner: string; name: string; number: number };

type Run = { id: number; head_sha: string; pull_requests?: { number: number }[] };
/** The workflow runs on this commit that wait until someone lets them start. */
export const waitingRunsEffect = Effect.fn("pulls.waitingRuns")(function* (
  client: GitHubEffects,
  number: number,
  sha: string,
) {
  const { workflow_runs: runs } = yield* client.get<{ workflow_runs: Run[] }>("actions/runs", {
    head_sha: sha,
    event: "pull_request",
    status: "action_required",
    per_page: "100",
  });
  if (!Array.isArray(runs)) return yield* refuse("GitHub returned unreadable workflow runs.");
  // GitHub names no pull request for a run of a fork. The commit still is the one that was asked for.
  return runs.filter(
    ({ head_sha, pull_requests: pulls }) =>
      head_sha === sha && (!pulls?.length || pulls.some((pull) => pull.number === number)),
  );
});
export const approveRunsEffect = Effect.fn("pulls.approveRuns")(function* (
  client: GitHubEffects,
  number: number,
  sha: string,
) {
  const runs = yield* waitingRunsEffect(client, number, sha);
  if (!runs.length)
    return yield* refuse("No workflow is waiting any more. Refresh to see where it stands.");
  for (const { id } of runs) yield* client.write("POST", ["actions", "runs", id, "approve"], {});
});

const branchQuery = `query WorkspacePullBranch($owner: String!, $name: String!, $number: Int!, $head: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      state headRefName headRefOid baseRefName
      headRef { target { oid } }
      headRepository { id nameWithOwner defaultBranchRef { name } }
    }
    pullRequests(first: 1, baseRefName: $head, states: [OPEN]) { nodes { number } }
  }
}`;
const deleteBranchMutation = `mutation WorkspaceupdateRefs($input: UpdateRefsInput!) {
  updateRefs(input: $input) { clientMutationId }
}`;
type BranchRead = {
  repository: {
    pullRequest: {
      state: string;
      headRefName: string;
      headRefOid: string;
      baseRefName: string;
      headRef: { target: { oid: string } | null } | null;
      headRepository: {
        id: string;
        nameWithOwner: string;
        defaultBranchRef: { name: string } | null;
      } | null;
    } | null;
    pullRequests: { nodes: { number: number }[] };
  } | null;
};
/** Deletes the branch only while it is still at the commit that was merged or closed. */
export const deleteBranchEffect = Effect.fn("pulls.deleteBranch")(function* (
  client: GitHubEffects,
  variables: Named,
  { branch, sha }: { branch: string; sha: string },
) {
  if (typeof branch !== "string" || !branch) return yield* refuse("Invalid branch.");
  const { repository } = yield* client.query<BranchRead>(branchQuery, { ...variables, head: branch });
  const pull = repository?.pullRequest;
  if (!pull || pull.headRefName !== branch || pull.headRefOid !== sha)
    return yield* refuse("The pull request changed. Refresh it and try again.");
  if (pull.state === "OPEN")
    return yield* refuse("The pull request is open again, so its branch stays.");
  const source = pull.headRepository;
  if (!source || !pull.headRef) return yield* refuse("The branch is already gone.");
  if (branch === pull.baseRefName || branch === source.defaultBranchRef?.name)
    return yield* refuse(`${branch} is a main branch, so it stays.`);
  if (pull.headRef.target?.oid !== sha)
    return yield* refuse("The branch has newer commits, so it stays. Look at them on GitHub first.");
  const [above] = repository.pullRequests.nodes;
  if (above && source.nameWithOwner.toLowerCase() === client.repository.toLowerCase())
    return yield* refuse(`#${above.number} is based on this branch. Merge it or change its base first.`);
  const update = { name: "refs/heads/" + branch, beforeOid: sha, afterOid: "0".repeat(40) };
  yield* client.mutate(deleteBranchMutation, {
    input: { repositoryId: source.id, refUpdates: [update] },
  });
});

const revertMutation = `mutation WorkspacerevertPullRequest($input: RevertPullRequestInput!) {
  revertPullRequest(input: $input) { revertPullRequest { number } }
}`;
/** Opens a pull request that takes the merged changes back. */
export const revertEffect = Effect.fn("pulls.revert")(function* (
  client: GitHubEffects,
  pullRequestId: string,
) {
  const { revertPullRequest } = yield* client.mutate<{
    revertPullRequest: { revertPullRequest: { number: number } | null } | null;
  }>(revertMutation, { input: { pullRequestId } });
  const number = revertPullRequest?.revertPullRequest?.number;
  if (!number)
    return yield* refuse("GitHub gave no pull request number. Check GitHub before you retry.");
  return { repository: client.repository, number };
});

export const waitingRuns = githubMethod(waitingRunsEffect);
export const approveRuns = githubMethod(approveRunsEffect);
export const deleteBranch = githubMethod(deleteBranchEffect);
export const revert = githubMethod(revertEffect);
