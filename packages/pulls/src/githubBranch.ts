import type { GitHub } from "@w-code/github";
import type { PullRef } from "./model";

// Adapted from T3 Code's GitHubPullRequestApi.ts and pullRequestMutations.graphql.
const behindQuery = `query WorkspacePullBehind($owner: String!, $name: String!, $number: Int!, $head: String!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    baseRef { compare(headRef: $head) { behindBy } }
  } }
}`;
type Behind = {
  repository: {
    pullRequest: { baseRef: { compare: { behindBy: number } | null } | null } | null;
  } | null;
};
type Named = { owner: string; name: string; number: number };
export async function readBehind(client: GitHub, variables: Named) {
  const head = `refs/pull/${variables.number}/head`;
  const { repository } = await client.query<Behind>(behindQuery, { ...variables, head });
  return repository?.pullRequest?.baseRef?.compare?.behindBy;
}

type Run = { id: number; head_sha: string; pull_requests?: { number: number }[] };
/** The workflow runs on this commit that wait until someone lets them start. */
export async function waitingRuns(client: GitHub, number: number, sha: string) {
  const { workflow_runs: runs } = await client.get<{ workflow_runs: Run[] }>("actions/runs", {
    head_sha: sha,
    event: "pull_request",
    status: "action_required",
    per_page: "100",
  });
  // GitHub names no pull request for a run of a fork. The commit still is the one that was asked for.
  return runs.filter(
    ({ head_sha, pull_requests: pulls }) =>
      head_sha === sha && (!pulls?.length || pulls.some((pull) => pull.number === number)),
  );
}
export async function approveRuns(client: GitHub, number: number, sha: string) {
  const runs = await waitingRuns(client, number, sha);
  if (!runs.length) throw Error("No workflow is waiting any more. Refresh to see where it stands.");
  for (const { id } of runs) await client.write("POST", ["actions", "runs", id, "approve"], {});
}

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
export async function deleteBranch(
  client: GitHub,
  variables: Named,
  { branch, sha }: { branch: string; sha: string },
) {
  if (typeof branch !== "string" || !branch) throw Error("Invalid branch.");
  const { repository } = await client.query<BranchRead>(branchQuery, { ...variables, head: branch });
  const pull = repository?.pullRequest;
  if (!pull || pull.headRefName !== branch || pull.headRefOid !== sha)
    throw Error("The pull request changed. Refresh it and try again.");
  if (pull.state === "OPEN") throw Error("The pull request is open again, so its branch stays.");
  const source = pull.headRepository;
  if (!source || !pull.headRef) throw Error("The branch is already gone.");
  if (branch === pull.baseRefName || branch === source.defaultBranchRef?.name)
    throw Error(`${branch} is a main branch, so it stays.`);
  if (pull.headRef.target?.oid !== sha)
    throw Error("The branch has newer commits, so it stays. Look at them on GitHub first.");
  const [above] = repository.pullRequests.nodes;
  if (above && source.nameWithOwner.toLowerCase() === client.repository.toLowerCase())
    throw Error(`#${above.number} is based on this branch. Merge it or change its base first.`);
  const update = { name: "refs/heads/" + branch, beforeOid: sha, afterOid: "0".repeat(40) };
  await client.mutate(deleteBranchMutation, {
    input: { repositoryId: source.id, refUpdates: [update] },
  });
}

const revertMutation = `mutation WorkspacerevertPullRequest($input: RevertPullRequestInput!) {
  revertPullRequest(input: $input) { revertPullRequest { number } }
}`;
/** Opens a pull request that takes the merged changes back. */
export async function revert(client: GitHub, pullRequestId: string): Promise<PullRef> {
  const { revertPullRequest } = await client.mutate<{
    revertPullRequest: { revertPullRequest: { number: number } | null } | null;
  }>(revertMutation, { input: { pullRequestId } });
  const number = revertPullRequest?.revertPullRequest?.number;
  if (!number) throw Error("GitHub gave no pull request number. Check GitHub before you retry.");
  return { repository: client.repository, number };
}
