import type { GitHub } from "@w-code/github";
import { reactions, type PullReactions, type PullRef, type Reaction } from "./model";

// Adapted from T3 Code's pullRequestReviews.graphql and pullRequestMutations.graphql.
const mutation = (name: string, input: string) =>
  `mutation Workspace${name}($input: ${input}!) { ${name}(input: $input) { clientMutationId } }`;
const mutations = {
  react: mutation("addReaction", "AddReactionInput"),
  unreact: mutation("removeReaction", "RemoveReactionInput"),
};
/** A review stays once it was submitted, so it can only be edited. */
const kinds = {
  IssueComment: {
    key: "id",
    edit: mutation("updateIssueComment", "UpdateIssueCommentInput"),
    remove: mutation("deleteIssueComment", "DeleteIssueCommentInput"),
  },
  PullRequestReviewComment: {
    key: "pullRequestReviewCommentId",
    edit: mutation("updatePullRequestReviewComment", "UpdatePullRequestReviewCommentInput"),
    remove: mutation("deletePullRequestReviewComment", "DeletePullRequestReviewCommentInput"),
  },
  PullRequestReview: {
    key: "pullRequestReviewId",
    edit: mutation("updatePullRequestReview", "UpdatePullRequestReviewInput"),
    remove: undefined,
  },
};
const owner = "pullRequest { number repository { nameWithOwner } }";
// Only a comment can be on something else, and GraphQL wants another name for a field that may be null.
const remarkQuery = `query WorkspacePullRemark($id: ID!) {
  node(id: $id) {
    __typename
    ... on PullRequest { number repository { nameWithOwner } }
    ... on IssueComment { body commented: ${owner} }
    ... on PullRequestReviewComment { body ${owner} }
    ... on PullRequestReview { body ${owner} }
  }
}`;
type Owner = { number: number; repository: { nameWithOwner: string } };
type Remark =
  | { __typename: "IssueComment"; body: string; commented: Owner | null }
  | { __typename: Exclude<keyof typeof kinds, "IssueComment">; body: string; pullRequest: Owner }
  | ({ __typename: "PullRequest" } & Owner);
const ownerOf = (node: Remark) =>
  node.__typename === "IssueComment"
    ? node.commented
    : node.__typename === "PullRequest"
      ? node
      : node.pullRequest;

/** The ID comes from the page, so check where it belongs before writing to it. */
async function find(client: GitHub, ref: PullRef, id: string) {
  if (typeof id !== "string" || !id) throw Error("Invalid comment.");
  const { node } = await client.query<{ node: Remark | null }>(remarkQuery, { id });
  // Any other kind of thing on GitHub comes back with its type alone.
  const pull = node && ownerOf(node);
  if (
    !node ||
    pull?.number !== ref.number ||
    pull.repository.nameWithOwner.toLowerCase() !== client.repository.toLowerCase()
  )
    throw Error("This comment is no longer on the pull request.");
  return node;
}
async function findRemark(client: GitHub, ref: PullRef, id: string) {
  const node = await find(client, ref, id);
  if (node.__typename === "PullRequest") throw Error("Invalid comment.");
  return { ...node, kind: kinds[node.__typename] };
}

export async function editRemark(
  client: GitHub,
  ref: PullRef,
  { comment, body, from }: { comment: string; body: string; from: string },
) {
  if (typeof body !== "string" || !body.trim()) throw Error("Write a comment first.");
  if (body.length > 65536) throw Error("The comment is too long.");
  const { kind, body: current } = await findRemark(client, ref, comment);
  if (current !== from)
    throw Error(
      "This comment changed on GitHub since you opened it. Copy your text, refresh and edit again.",
    );
  await client.mutate(kind.edit, { input: { [kind.key]: comment, body: body.trim() } });
}
export async function deleteRemark(client: GitHub, ref: PullRef, comment: string) {
  const { kind } = await findRemark(client, ref, comment);
  if (!kind.remove) throw Error("GitHub keeps submitted reviews.");
  await client.mutate(kind.remove, { input: { id: comment } });
}

const contentOf = (reaction: Reaction) => reaction.toUpperCase().replace(" ", "_");
export async function react(
  client: GitHub,
  ref: PullRef,
  { subject, reaction, on }: { subject: string; reaction: Reaction; on: boolean },
) {
  if (!reactions.includes(reaction)) throw Error("Unknown reaction.");
  await find(client, ref, subject);
  await client.mutate(on ? mutations.react : mutations.unreact, {
    input: { subjectId: subject, content: contentOf(reaction) },
  });
}

const reactionsQuery = `query WorkspacePullReactions($ids: [ID!]!) {
  nodes(ids: $ids) { ... on Reactable {
    id viewerCanReact
    reactionGroups {
      content viewerHasReacted
      reactors(first: 10) { totalCount nodes {
        ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Organization { login }
      } }
    }
  } }
}`;
type Reactable = {
  id: string;
  viewerCanReact: boolean;
  reactionGroups:
    | {
        content: string;
        viewerHasReacted: boolean;
        reactors: { totalCount: number; nodes: ({ login?: string } | null)[] };
      }[]
    | null;
};
/**
 * Apart from the pull request, because GitHub counts every list a query could return. Asking for the
 * reactions of each comment it might have costs fifty times as much as asking for those it has.
 */
export async function readReactions(client: GitHub, ids: string[]): Promise<PullReactions> {
  if (!Array.isArray(ids) || ids.length > 1000 || !ids.every((id) => typeof id === "string" && id))
    throw Error("Invalid comments.");
  const parts = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) =>
    ids.slice(i * 100, (i + 1) * 100),
  );
  const found = await Promise.all(
    parts.map((ids) => client.query<{ nodes: (Reactable | null)[] }>(reactionsQuery, { ids })),
  );
  return Object.fromEntries(
    found
      .flatMap(({ nodes }) => nodes)
      .flatMap((node) => {
        if (!node?.id) return [];
        const given = reactions.flatMap((name) => {
          const group = node.reactionGroups?.find(({ content }) => content === contentOf(name));
          if (!group?.reactors.totalCount) return [];
          const people = group.reactors.nodes.flatMap((person) => person?.login ?? []);
          return { name, count: group.reactors.totalCount, mine: group.viewerHasReacted, people };
        });
        return [[node.id, { can: node.viewerCanReact, given }]];
      }),
  );
}
