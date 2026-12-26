import { githubMethod, type GitHubEffects } from "@w-code/github";
import { Effect } from "effect";
import { refuse } from "./effects";
import { reactions, type PullRef, type Reaction } from "./model";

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
const find = Effect.fn("pulls.find")(function* (client: GitHubEffects, ref: PullRef, id: string) {
  if (typeof id !== "string" || !id) return yield* refuse("Invalid comment.");
  const { node } = yield* client.query<{ node: Remark | null }>(remarkQuery, { id });
  // Any other kind of thing on GitHub comes back with its type alone.
  const pull = node && ownerOf(node);
  if (
    !node ||
    pull?.number !== ref.number ||
    pull.repository.nameWithOwner.toLowerCase() !== client.repository.toLowerCase()
  )
    return yield* refuse("This comment is no longer on the pull request.");
  return node;
});
const findRemark = Effect.fn("pulls.findRemark")(function* (
  client: GitHubEffects,
  ref: PullRef,
  id: string,
) {
  const node = yield* find(client, ref, id);
  if (node.__typename === "PullRequest") return yield* refuse("Invalid comment.");
  return { ...node, kind: kinds[node.__typename] };
});

export const editRemarkEffect = Effect.fn("pulls.editRemark")(function* (
  client: GitHubEffects,
  ref: PullRef,
  { comment, body, from }: { comment: string; body: string; from: string },
) {
  if (typeof body !== "string" || !body.trim()) return yield* refuse("Write a comment first.");
  if (body.length > 65536) return yield* refuse("The comment is too long.");
  const { kind, body: current } = yield* findRemark(client, ref, comment);
  if (current !== from)
    return yield* refuse(
      "This comment changed on GitHub since you opened it. Copy your text, refresh and edit again.",
    );
  yield* client.mutate(kind.edit, { input: { [kind.key]: comment, body: body.trim() } });
});
export const deleteRemarkEffect = Effect.fn("pulls.deleteRemark")(function* (
  client: GitHubEffects,
  ref: PullRef,
  comment: string,
) {
  const { kind } = yield* findRemark(client, ref, comment);
  if (!kind.remove) return yield* refuse("GitHub keeps submitted reviews.");
  yield* client.mutate(kind.remove, { input: { id: comment } });
});

const contentOf = (reaction: Reaction) => reaction.toUpperCase().replace(" ", "_");
export const reactEffect = Effect.fn("pulls.react")(function* (
  client: GitHubEffects,
  ref: PullRef,
  { subject, reaction, on }: { subject: string; reaction: Reaction; on: boolean },
) {
  if (!reactions.includes(reaction)) return yield* refuse("Unknown reaction.");
  yield* find(client, ref, subject);
  yield* client.mutate(on ? mutations.react : mutations.unreact, {
    input: { subjectId: subject, content: contentOf(reaction) },
  });
});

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
export const readReactionsEffect = Effect.fn("pulls.readReactions")(function* (
  client: GitHubEffects,
  ids: string[],
) {
  if (!Array.isArray(ids) || ids.length > 1000 || !ids.every((id) => typeof id === "string" && id))
    return yield* refuse("Invalid comments.");
  const parts = Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) =>
    ids.slice(i * 100, (i + 1) * 100),
  );
  const found = yield* Effect.forEach(
    parts,
    (ids) => client.query<{ nodes: (Reactable | null)[] }>(reactionsQuery, { ids }),
    { concurrency: 4 },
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
});

export const editRemark = githubMethod(editRemarkEffect);
export const deleteRemark = githubMethod(deleteRemarkEffect);
export const react = githubMethod(reactEffect);
export const readReactions = githubMethod(readReactionsEffect);
