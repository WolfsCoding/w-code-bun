import { proposals } from "./proposal";
import {
  githubMethod,
  type GitHubEffects,
  type GitHub,
  type GitHubError,
  type GitHubRequirements,
} from "@w-code/github";
import { Effect } from "effect";
import { checked, refuse } from "./effects";
import type { Branch } from "./provider";
import type {
  MergeMethod,
  MergeState,
  NewPull,
  PullAction,
  PullComment,
  PullCommit,
  PullDetail,
  PullDraft,
  PullFile,
  PullFilters,
  PullLink,
  PullOptions,
  PullPage,
  PullRef,
  PullRow,
  PullStack,
  PullThread,
  StackLayer,
  ViewedFiles,
} from "./model";
import { mergeMethods, stackThrough, verdicts } from "./model";
import { checkFilters, qualifiers } from "./filters";
import { waitingRunsEffect } from "./githubBranch";
import { readStackEffect } from "./githubStack";

// W Code desktop github.ts listing fields, plus T3's per-context checks on the head commit.
const common = `
  repository { nameWithOwner }
  number title state isDraft updatedAt author { __typename login }
  additions deletions mergeable reviewDecision labels(first: 100) { nodes { name color } }
`;
/** An Enterprise server may lack `fields` of github.com, and refuses a query that names one. */
const listing = (fields: string) => `query WorkspacePulls($q: String!, $after: String) {
  search(query: $q, type: ISSUE, first: 30, after: $after) {
    issueCount pageInfo { endCursor hasNextPage }
    nodes { ... on PullRequest {
      ${common} createdAt comments { totalCount } ${fields}
    } }
  }
}`;
const plainListing = listing("commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }");
const fullListing = listing("statusCheckRollup { state } stack { size } stackEntry { position }");
const detail = (rules: string) => `query WorkspacePull($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
    viewerDefaultMergeMethod viewerPermission defaultBranchRef { name }
    pullRequest(number: $number) {
      ${common}
      isInMergeQueue isMergeQueueEnabled autoMergeRequest { mergeMethod }
      id isCrossRepository maintainerCanModify
      headRepository { viewerPermission defaultBranchRef { name } }
      viewerCanUpdate viewerCanClose viewerCanReopen
      viewerCanEnableAutoMerge viewerCanDisableAutoMerge
      ${rules}
      body headRefName baseRefName changedFiles
      assignees(first: 20) { nodes { login } }
      reviewRequests(first: 100) { nodes { requestedReviewer {
        ... on User { login } ... on Bot { login } ... on Team { combinedSlug }
      } } }
      locked viewerDidAuthor
      reviews(last: 50) { totalCount nodes { id author { login } createdAt body viewerCanUpdate state } }
      comments(last: 50) { totalCount nodes {
        id author { __typename login } createdAt body viewerCanUpdate viewerCanDelete
      } }
      reviewThreads(last: 100) { totalCount nodes {
        id path line diffSide startLine startDiffSide
        isResolved isOutdated viewerCanReply viewerCanResolve viewerCanUnresolve
        comments(last: 50) { totalCount nodes {
          id author { login } createdAt body viewerCanUpdate viewerCanDelete
        } }
      } }
    }
  }
}`;
const branchRules = `baseRef {
        refUpdateRule { requiresLinearHistory }
        rules(first: 100) { nodes {
          type parameters { ... on PullRequestParameters { allowedMergeMethods } }
        } }
      }`;
// GitHub works these out one after the other, so they are read next to the rest. They all are
// about the same commit. The comparison is refused when GitHub no longer has one of its ends, and
// the single checks to a fine-grained token that may only read the state of all of them.
const standing = (
  comparison: string,
  contexts: string,
) => `query WorkspacePullStanding($owner: String!, $name: String!, $number: Int!${comparison && ", $head: String!"}) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    headRefOid headRef { target { oid } } mergeStateStatus viewerCanUpdateBranch ${comparison}
    commits(last: 1) { nodes { commit { statusCheckRollup {
      state ${contexts}
    } } } }
  } }
}`;
const behind = "baseRef { compare(headRef: $head) { behindBy } }";
const everyCheck = `contexts(first: 100) {
        totalCount nodes {
          ... on CheckRun { name status conclusion detailsUrl isRequired(pullRequestNumber: $number) }
          ... on StatusContext { context state targetUrl isRequired(pullRequestNumber: $number) }
        }
      }`;

type Nodes<T> = { nodes: T[] };
type Page<T> = Nodes<T> & { totalCount: number };
type Actor = { login: string; __typename?: string };
type Context = { isRequired: boolean } & (
  | { name: string; status: string; conclusion: string | null; detailsUrl: string | null }
  | { context: string; state: string; targetUrl: string | null }
);
type Rollup = { state: string };
type Checked<T> = { commits: Nodes<{ commit: { statusCheckRollup: T | null } }> };
type Row = {
  repository: { nameWithOwner: string };
  number: number;
  title: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  isDraft: boolean;
  author: Actor | null;
  updatedAt: string;
  createdAt?: string;
  comments?: { totalCount: number };
  additions: number;
  deletions: number;
  reviewDecision: string | null;
  mergeable: string;
  labels: Nodes<PullRow["labels"][number]>;
};
type Listed = Row &
  Partial<Checked<Rollup>> & {
    statusCheckRollup?: Rollup | null;
    stack?: { size: number } | null;
    stackEntry?: { position: number } | null;
  };
type Comment = {
  id: string;
  author: Actor | null;
  createdAt: string;
  body: string;
  viewerCanUpdate?: boolean;
  viewerCanDelete?: boolean;
};
type Thread = {
  id: string;
  path: string;
  line: number | null;
  diffSide: "LEFT" | "RIGHT";
  /** Null when the conversation is on one line. */
  startLine?: number | null;
  startDiffSide?: "LEFT" | "RIGHT" | null;
  isResolved: boolean;
  isOutdated: boolean;
  viewerCanReply: boolean;
  viewerCanResolve: boolean;
  viewerCanUnresolve: boolean;
  comments: Page<Comment>;
};
type GitHubMethod = "MERGE" | "SQUASH" | "REBASE";
type Rule = { type: string; parameters: { allowedMergeMethods?: GitHubMethod[] | null } | null };
type RepositoryRules = {
  mergeCommitAllowed: boolean;
  squashMergeAllowed: boolean;
  rebaseMergeAllowed: boolean;
  viewerDefaultMergeMethod: GitHubMethod;
  viewerPermission: string | null;
  defaultBranchRef: { name: string } | null;
};
type Standing = Checked<Rollup & { contexts?: Page<Context> }> & {
  headRefOid: string;
  headRef: { target: { oid: string } | null } | null;
  mergeStateStatus: string;
  viewerCanUpdateBranch: boolean;
  baseRef?: { compare: { behindBy: number } | null } | null;
};
type Mergeable = {
  isInMergeQueue: boolean;
  isMergeQueueEnabled: boolean;
  autoMergeRequest: { mergeMethod: GitHubMethod } | null;
  viewerCanUpdate: boolean;
  viewerCanClose: boolean;
  viewerCanReopen: boolean;
  viewerCanEnableAutoMerge: boolean;
  viewerCanDisableAutoMerge: boolean;
  baseRef?: {
    refUpdateRule: { requiresLinearHistory: boolean } | null;
    rules: Nodes<Rule | null> | null;
  } | null;
};
type Detail = Mergeable &
  Row & {
    id: string;
    isCrossRepository: boolean;
    maintainerCanModify: boolean;
    /** Null once a fork was deleted. */
    headRepository: Pick<RepositoryRules, "viewerPermission" | "defaultBranchRef"> | null;
    body: string;
    headRefName: string;
    baseRefName: string;
    changedFiles: number;
    assignees: Nodes<Actor>;
    reviewRequests: Nodes<{ requestedReviewer: { login?: string; combinedSlug?: string } | null }>;
    locked: boolean;
    viewerDidAuthor: boolean;
    reviews: Page<Comment & { state: string }>;
    comments: Page<Comment>;
    reviewThreads: Page<Thread>;
  };

const pullUrl = (repository: string, number: number) =>
  "https://github.com/" + repository + "/pull/" + number;
const stateOf = ({ state, isDraft }: Pick<Row, "state" | "isDraft">) => ({
  state:
    state === "MERGED"
      ? ("merged" as const)
      : state === "CLOSED"
        ? ("closed" as const)
        : ("open" as const),
  draft: isDraft && state === "OPEN",
});
function row(item: Row, checks: Rollup | null | undefined): PullRow {
  const repository = item.repository.nameWithOwner;
  return {
    repository,
    number: item.number,
    title: item.title,
    url: pullUrl(repository, item.number),
    ...stateOf(item),
    author: item.author?.login
      ? item.author.login + (item.author.__typename === "Bot" ? "[bot]" : "")
      : "Deleted user",
    updatedAt: item.updatedAt,
    ...(item.createdAt && { createdAt: item.createdAt, comments: item.comments?.totalCount }),
    labels: item.labels.nodes,
    additions: item.additions,
    deletions: item.deletions,
    review: item.reviewDecision,
    conflicts: item.mergeable === "CONFLICTING",
    checks: checks?.state ?? null,
  };
}
const rollup = <T>(item: Checked<T>) => item.commits.nodes[0]?.commit.statusCheckRollup;
/** Reads again without what GitHub refused, so the rest of the page works. */
type GitHubRead<T> = Effect.Effect<T, GitHubError, GitHubRequirements>;
function readOr<T>(first: GitHubRead<T>, plain: (error: GitHubError) => GitHubRead<T>) {
  return first.pipe(
    Effect.catch((error) => {
      if (/^GitHub (?:could not find|request failed|denied access)/.test(error.message))
        return plain(error);
      return Effect.fail(error);
    }),
  );
}
const states = { open: "is:open", closed: "is:closed is:unmerged", merged: "is:merged", all: "" };
const involvement = { all: "", authored: "author:@me", reviewing: "review-requested:@me" };
const sort = {
  updated: "updated-desc",
  newest: "created-desc",
  oldest: "created-asc",
  comments: "comments-desc",
};

export const pullsEffect = Effect.fn("pulls.pulls")(function* (
  client: GitHubEffects,
  filters: PullFilters,
  after: string | null,
) {
  yield* checked(() => checkFilters(filters));
  if (after !== null && (typeof after !== "string" || after.length > 1024))
    return yield* refuse("Invalid pull request filters.");
  const search = filters.search.trim().replace(/^#(?=\d+$)/, "");
  if (
    /(?:^|[\s(])(?:-?(?:repo|org|user|type|sort):|is:issue\b)/i.test(search) ||
    /(?:^|[\s(])OR\b/.test(search)
  )
    return yield* refuse(
      "Search within the current repository. Use Filters and Sort to change the scope.",
    );
  const q = [
    "repo:" + client.repository,
    "is:pr",
    states[filters.state],
    involvement[filters.involvement],
    ...qualifiers(filters),
    "sort:" + sort[filters.sort],
    search,
  ]
    .filter(Boolean)
    .join(" ");
  const read = (document: string) =>
    client.query<{
      search: Nodes<Listed | null> & {
        issueCount: number;
        pageInfo: { endCursor: string | null; hasNextPage: boolean };
      };
    }>(document, { q, after });
  const { search: page } = yield* client.host
    ? read(plainListing)
    : readOr(read(fullListing), () => read(plainListing));
  return {
    service: "GitHub",
    repository: client.repository,
    total: page.issueCount,
    rows: page.nodes.flatMap((item) => {
      if (item?.repository?.nameWithOwner.toLowerCase() !== client.repository.toLowerCase()) return [];
      const { stack, stackEntry, commits } = item;
      const listed = row(item, commits ? rollup({ commits }) : item.statusCheckRollup);
      return stack && stackEntry
        ? { ...listed, layer: { position: stackEntry.position, size: stack.size } }
        : listed;
    }),
    next: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
  };
});

function validate(client: Pick<GitHub, "repository" | "host">, ref: PullRef) {
  if (
    typeof ref?.repository !== "string" ||
    ref.host !== client.host ||
    ref.repository.toLowerCase() !== client.repository.toLowerCase()
  )
    throw Error("This pull request belongs to a different repository.");
  if (!Number.isSafeInteger(ref.number) || ref.number < 1 || ref.number > 2147483647)
    throw Error("Invalid pull request number.");
}

/** The variables that name a pull request of this repository. */
export function target(client: Pick<GitHub, "repository" | "host">, ref: PullRef) {
  validate(client, ref);
  const [owner, name] = client.repository.split("/");
  return { owner, name, number: ref.number };
}

const blocked: Record<string, string> = {
  BEHIND: "The branch is behind its base branch and must be updated first.",
  BLOCKED: "Required reviews or checks are missing.",
  DIRTY: "The branch has conflicts with its base branch.",
  DRAFT: "This pull request is a draft.",
};
function mergeState(
  repository: RepositoryRules,
  item: Mergeable,
  { mergeStateStatus }: Standing,
): MergeState {
  const lower = (method: GitHubMethod) => method.toLowerCase() as MergeMethod;
  const rules = (item.baseRef?.rules?.nodes ?? []).filter((rule) => !!rule);
  const linear =
    item.baseRef?.refUpdateRule?.requiresLinearHistory ||
    rules.some((rule) => rule.type === "REQUIRED_LINEAR_HISTORY");
  const allowed: Record<MergeMethod, boolean> = {
    merge: repository.mergeCommitAllowed && !linear,
    squash: repository.squashMergeAllowed,
    rebase: repository.rebaseMergeAllowed,
  };
  for (const { parameters } of rules) {
    const listed = parameters?.allowedMergeMethods?.map(lower);
    if (listed) for (const method of mergeMethods) allowed[method] &&= listed.includes(method);
  }
  const methods = mergeMethods.filter((method) => allowed[method]);
  const preferred = lower(repository.viewerDefaultMergeMethod);
  const waiting = item.isInMergeQueue
    ? "queue"
    : item.autoMergeRequest && lower(item.autoMergeRequest.mergeMethod);
  return {
    methods,
    preferred: methods.includes(preferred) ? preferred : methods[0],
    queue: item.isMergeQueueEnabled,
    ...(waiting && { waiting }),
    ...(blocked[mergeStateStatus] && { blocked: blocked[mergeStateStatus] }),
  };
}
function allowedActions(
  repository: RepositoryRules,
  item: Detail,
  now: Standing,
  merge: MergeState,
  stack?: PullStack | null,
) {
  const open = item.state === "OPEN";
  const landing = stack ? stackThrough(stack, item.number) : [];
  const whole = (layers: StackLayer[]) =>
    !!layers.length && layers.every((layer) => layer.state === "open" && layer.sha);
  const writer = canWrite(repository);
  const triager = writer || repository.viewerPermission === "TRIAGE";
  const speaker = !item.locked || writer;
  const mergeable = open && writer && !item.isDraft && !merge.waiting && !!merge.methods.length;
  const offers: Record<PullAction["kind"], boolean> = {
    // On its own, a layer would only merge into the branch below it.
    merge: mergeable && !stack,
    mergeStack: mergeable && whole(landing) && !landing.some((layer) => layer.draft),
    rebaseStack: writer && !!stack && whole(stack.layers.filter(({ state }) => state !== "merged")),
    stack:
      open && writer && stack === undefined && item.baseRefName !== repository.defaultBranchRef?.name,
    autoMerge: open && item.viewerCanEnableAutoMerge && !merge.waiting && !!merge.methods.length,
    cancelAutoMerge: open && !!merge.waiting && (item.viewerCanDisableAutoMerge || writer),
    close: open && item.viewerCanClose,
    reopen: item.state === "CLOSED" && item.viewerCanReopen,
    ready: open && item.isDraft && item.viewerCanUpdate,
    draft: open && !item.isDraft && item.viewerCanUpdate,
    // In a stack this would pull its layers apart. Rebasing the stack does it for all of them.
    update: open && now.viewerCanUpdateBranch && item.mergeable !== "CONFLICTING" && stack === undefined,
    deleteBranch:
      !open &&
      stack === undefined &&
      canWrite(item.headRepository) &&
      now.headRef?.target?.oid === now.headRefOid &&
      item.headRefName !== item.baseRefName &&
      item.headRefName !== item.headRepository?.defaultBranchRef?.name,
    revert: item.state === "MERGED" && writer,
    approveRuns: mayWait(item) && writer,
    maintainerEdits: open && item.isCrossRepository && item.viewerDidAuthor,
    comment: speaker,
    editComment: true,
    deleteComment: true,
    react: true,
    review: speaker,
    reply: item.reviewThreads.nodes.some((thread) => thread.viewerCanReply),
    resolve: item.reviewThreads.nodes.some(resolvable),
    edit: item.viewerCanUpdate,
    labels: triager,
    assignees: triager,
    reviewers: triager && open,
    viewed: true,
  };
  return (Object.keys(offers) as PullAction["kind"][]).filter((kind) => offers[kind]);
}
const canWrite = (repository: Pick<RepositoryRules, "viewerPermission"> | null) =>
  ["ADMIN", "MAINTAIN", "WRITE"].includes(repository?.viewerPermission ?? "");
/** GitHub holds back workflows for code of a fork and of some apps. */
const mayWait = (item: Detail) =>
  item.state === "OPEN" && (item.isCrossRepository || item.author?.__typename === "Bot");
const resolvable = (thread: Thread) =>
  thread.isResolved ? thread.viewerCanUnresolve : thread.viewerCanResolve;
const remark = (comment: Comment): PullComment => ({
  id: comment.id,
  author: comment.author?.login ?? "Deleted user",
  date: comment.createdAt,
  body: comment.body,
  ...(comment.author?.__typename === "Bot" && { bot: true }),
  ...(comment.viewerCanUpdate && { canEdit: true }),
  ...(comment.viewerCanDelete && { canDelete: true }),
});
const newest = (a: PullComment, b: PullComment) => b.date.localeCompare(a.date);

export const pullEffect = Effect.fn("pulls.pull")(function* (client: GitHubEffects, ref: PullRef) {
  const variables = yield* checked(() => target(client, ref));
  type Stands = { repository: { pullRequest: Standing | null } | null };
  const [result, stands, stack] = yield* Effect.all(
    [
      client.query<{
        viewer: Actor;
        repository: (RepositoryRules & { pullRequest: Detail | null }) | null;
      }>(detail(client.host ? "" : branchRules), variables),
      readOr(
        client.query<Stands>(standing(behind, everyCheck), {
          ...variables,
          head: `refs/pull/${ref.number}/head`,
        }),
        ({ message }) =>
          client.query<Stands>(standing("", message.includes("denied") ? "" : everyCheck), variables),
      ),
      // Some accounts may not read stacks. The rest of the page works without them.
      readStackEffect(client, ref.number).pipe(Effect.catch(() => Effect.succeed(null))),
    ],
    { concurrency: "unbounded" },
  );
  const item = result.repository?.pullRequest;
  const now = stands.repository?.pullRequest;
  if (
    !item ||
    !now ||
    item.number !== ref.number ||
    item.repository.nameWithOwner.toLowerCase() !== client.repository.toLowerCase()
  )
    return yield* refuse("Pull request unavailable. Check the number and repository access.");
  const repository = result.repository!;
  const merge = mergeState(repository, item, now);
  const allowed = allowedActions(repository, item, now, merge, stack);
  const behindBy = allowed.includes("update") && now.baseRef?.compare?.behindBy;
  // Few pull requests need this. The page works without it.
  const waiting = allowed.includes("approveRuns")
    ? yield* waitingRunsEffect(client, ref.number, now.headRefOid).pipe(
        Effect.catch(() => Effect.succeed([])),
      )
    : [];
  const checks = rollup(now);
  const contexts = checks?.contexts;
  const events = [
    // The account's own review that it has not submitted yet stays on GitHub.
    ...item.reviews.nodes
      .filter((review) => review.state !== "PENDING")
      .map((review) => ({ ...remark(review), state: review.state })),
    ...item.comments.nodes.map(remark),
  ].sort(newest);
  const threads = item.reviewThreads.nodes
    .map((thread): PullThread => ({
      id: thread.id,
      path: thread.path,
      side: thread.diffSide === "LEFT" ? "left" : "right",
      ...(thread.line && { line: thread.line }),
      ...(thread.line &&
        thread.startLine && {
          start: { line: thread.startLine, side: thread.startDiffSide === "LEFT" ? "left" : "right" },
        }),
      resolved: thread.isResolved,
      outdated: thread.isOutdated,
      canReply: thread.viewerCanReply,
      canResolve: resolvable(thread),
      comments: thread.comments.nodes.map(remark),
      partial: thread.comments.totalCount > thread.comments.nodes.length,
    }))
    .filter((thread) => thread.comments.length)
    .sort((a, b) => newest(a.comments.at(-1)!, b.comments.at(-1)!));
  return {
    ...row(item, checks),
    service: "GitHub",
    viewer: result.viewer.login,
    id: item.id,
    can: allowed.filter((kind) => kind !== "approveRuns" || waiting.length),
    ...(behindBy && { behind: behindBy }),
    ...(waiting.length && { waitingRuns: waiting.length }),
    ...(allowed.includes("maintainerEdits") && { maintainerEdits: item.maintainerCanModify }),
    merge,
    stack,
    body: item.body,
    base: item.baseRefName,
    head: item.headRefName,
    sha: now.headRefOid,
    changedFiles: item.changedFiles,
    assignees: item.assignees.nodes.map((person) => person.login),
    requested: item.reviewRequests.nodes.flatMap(
      ({ requestedReviewer: r }) => r?.login || r?.combinedSlug || [],
    ),
    // Nobody can approve or refuse their own pull request, or one that is no longer open.
    verdicts: item.state === "OPEN" && !item.viewerDidAuthor ? [...verdicts] : ["comment"],
    events,
    threads,
    partial:
      [item.reviews, item.comments, item.reviewThreads].some(
        (page) => page.totalCount > page.nodes.length,
      ) || threads.some((thread) => thread.partial),
    partialChecks: !!contexts && contexts.totalCount > contexts.nodes.length,
    runs:
      checks && !contexts
        ? [
            {
              name: "All checks",
              state: checks.state,
              url: `${pullUrl(client.repository, ref.number)}/checks`,
            },
          ]
        : (contexts?.nodes ?? []).map((run) => {
            const url = "name" in run ? run.detailsUrl : run.targetUrl;
            return {
              name: "name" in run ? run.name : run.context,
              state: "name" in run ? (run.conclusion ?? run.status) : run.state,
              url: url?.startsWith("https://") ? url : undefined,
              required: run.isRequired,
            };
          }),
  } satisfies PullDetail;
});

/** What a thread shows of its pull requests, in one request. Those that are not here are left out. */
export const pullLinksEffect = Effect.fn("pulls.pullLinks")(function* (
  client: GitHubEffects,
  refs: PullRef[],
) {
  const numbers = refs.flatMap((ref) => {
    try {
      return target(client, ref).number;
    } catch {
      return [];
    }
  });
  if (!numbers.length) return [];
  return yield* readLinks(client, [...new Set(numbers)]);
});
function readLinks(client: GitHubEffects, numbers: number[]): GitHubRead<PullLink[]> {
  const [owner, name] = client.repository.split("/");
  type Found = Pick<Row, "number" | "title" | "state" | "isDraft"> & { headRefName: string };
  return client
    .query<{ repository: Record<string, Found | null> | null }>(
      `query WorkspacePullLinks($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    ${numbers.map((number) => `p${number}: pullRequest(number: ${number}) { ...Link }`).join("\n    ")}
  }
}
fragment Link on PullRequest { number title state isDraft headRefName }`,
      { owner, name },
    )
    .pipe(
      Effect.map(({ repository }) =>
        Object.values(repository ?? {}).flatMap((item) =>
          item
            ? {
                repository: client.repository,
                number: item.number,
                title: item.title,
                url: pullUrl(client.repository, item.number),
                ...stateOf(item),
                head: item.headRefName,
              }
            : [],
        ),
      ),
      Effect.catch((error) => {
        if (!error.message.startsWith("GitHub could not find")) return Effect.fail(error);
        if (numbers.length === 1) return Effect.succeed([]);
        // One unknown number refuses the whole query.
        return Effect.forEach(numbers, (number) => readLinks(client, [number]), { concurrency: 4 }).pipe(
          Effect.map((batches) => batches.flat()),
        );
      }),
    );
}

export const pullCommitsEffect = Effect.fn("pulls.pullCommits")(function* (
  client: GitHubEffects,
  ref: PullRef,
) {
  yield* checked(() => validate(client, ref));
  const commits: PullCommit[] = [];
  // GitHub lists at most 250 commits of a pull request.
  for (let page = 1; page <= 3; page++) {
    const found = yield* client.get<{ sha: string; commit: { message: string } }[]>(
      "pulls/" + ref.number + "/commits",
      { per_page: "100", page: String(page) },
    );
    for (const { sha, commit } of found) commits.push({ sha, title: commit.message.split("\n")[0] });
    if (found.length < 100) break;
  }
  return commits;
});

/** The files of the whole pull request, or of one of its commits. */
export const pullFilesEffect = Effect.fn("pulls.pullFiles")(function* (
  client: GitHubEffects,
  ref: PullRef,
  page: number,
  commit?: string,
) {
  yield* checked(() => validate(client, ref));
  if (!Number.isInteger(page) || page < 1 || page > 100) return yield* refuse("Invalid file page.");
  if (commit && !/^[0-9a-f]{40}$/.test(commit)) return yield* refuse("Invalid commit.");
  type Files = (PullFile & { previous_filename?: string })[];
  const query = { per_page: "30", page: String(page) };
  const files = commit
    ? ((yield* client.get<{ files?: Files }>("commits/" + commit, query)).files ?? [])
    : yield* client.get<Files>("pulls/" + ref.number + "/files", query);
  return files.map(({ filename, additions, deletions, patch, previous_filename: from }) => ({
    filename,
    additions,
    deletions,
    patch,
    from,
  }));
});

const viewedQuery = `query WorkspacePullViewed($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    files(first: 100, after: $after) {
      nodes { path viewerViewedState } pageInfo { endCursor hasNextPage }
    }
  } }
}`;
type Viewed = { path: string; viewerViewedState: "DISMISSED" | "UNVIEWED" | "VIEWED" };
type ViewedList = Nodes<Viewed> & { pageInfo: { endCursor: string | null; hasNextPage: boolean } };
type ViewedPage = { repository: { pullRequest: { files: ViewedList | null } | null } | null };
export const viewedFilesEffect = Effect.fn("pulls.viewedFiles")(function* (
  client: GitHubEffects,
  ref: PullRef,
) {
  const variables = yield* checked(() => target(client, ref));
  const marked: ViewedFiles = {};
  let after: string | null = null;
  // GitHub lists at most 3000 files of a pull request.
  for (let page = 0; page < 30; page++) {
    const found: ViewedPage = yield* client.query<ViewedPage>(viewedQuery, { ...variables, after });
    const files: ViewedList | null | undefined = found.repository?.pullRequest?.files;
    for (const file of files?.nodes ?? [])
      if (file.viewerViewedState !== "UNVIEWED")
        marked[file.path] = file.viewerViewedState === "VIEWED" ? "viewed" : "changed";
    if (!files?.pageInfo.hasNextPage) break;
    after = files.pageInfo.endCursor;
  }
  return marked;
});

// Everyone with access, as in GitHub's own picker for reviewers.
const optionsQuery = `query WorkspacePullOptions($owner: String!, $name: String!, $search: String) {
  repository(owner: $owner, name: $name) {
    labels(first: 100, query: $search) { nodes { name color } pageInfo { hasNextPage } }
    assignableUsers(first: 100, query: $search) { nodes { login } pageInfo { hasNextPage } }
  }
}`;
type Options<T> = Nodes<T> & { pageInfo: { hasNextPage: boolean } };
export const pullOptionsEffect = Effect.fn("pulls.pullOptions")(function* (
  client: GitHubEffects,
  search: string,
) {
  if (typeof search !== "string" || search.length > 256) return yield* refuse("Invalid search.");
  const [owner, name] = client.repository.split("/");
  const { repository } = yield* client.query<{
    repository: {
      labels: Options<PullOptions["labels"][number]>;
      assignableUsers: Options<Actor>;
    } | null;
  }>(optionsQuery, { owner, name, search: search.trim() || null });
  if (!repository) return yield* refuse("GitHub could not find this repository.");
  const { labels, assignableUsers } = repository;
  return {
    labels: labels.nodes,
    people: assignableUsers.nodes.map(({ login }) => login),
    more: { labels: labels.pageInfo.hasNextPage, people: assignableUsers.pageInfo.hasNextPage },
  };
});

type RestPull = { number: number; title: string; draft?: boolean };
const linkTo = (client: GitHub, { number, title, draft }: RestPull, head: string): PullLink => ({
  repository: client.repository,
  number,
  title,
  url: pullUrl(client.repository, number),
  state: "open",
  draft: !!draft,
  head,
});

function githubProposals(client: GitHub) {
  return proposals({
    name: "GitHub",
    repository: client.repository,
    stacked: true,
    defaultBranch: async () => (await client.get<{ default_branch: string }>("")).default_branch,
    async openFor(head) {
      const [found] = await client.get<RestPull[]>("pulls", {
        head: client.repository.split("/")[0] + ":" + head,
        state: "open",
        per_page: "1",
      });
      return found && linkTo(client, found, head);
    },
    async create(request) {
      const created = await client.write<RestPull>("POST", ["pulls"], request);
      return linkTo(client, created, request.head);
    },
  });
}

export const pullDraft = (client: GitHub, work: Branch, base?: string): Promise<PullDraft> =>
  githubProposals(client).draft(work, base);

export const createPull = (client: GitHub, work: Branch, pull: NewPull): Promise<PullLink> =>
  githubProposals(client).create(work, pull);

export const pulls = githubMethod(pullsEffect);
export const pull = githubMethod(pullEffect);
export const pullLinks = githubMethod(pullLinksEffect);
export const pullCommits = githubMethod(pullCommitsEffect);
export const pullFiles = githubMethod(pullFilesEffect);
export const viewedFiles = githubMethod(viewedFilesEffect);
export const pullOptions = githubMethod(pullOptionsEffect);
