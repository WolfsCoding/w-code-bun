// A GitHub in memory for the pull request checks. A stand-in for gh takes the real one's place on
// PATH and hands each call to a loopback server here, so the app runs its own code up to the CLI
// and nothing can reach GitHub.
import assert from "node:assert/strict";
import { dirname, delimiter, join, resolve } from "node:path";
import * as Schema from "effect/Schema";
import { fakeIssues, type FakeIssue } from "./fakeIssues";

const decodeInvocation = Schema.decodeUnknownSync(
  Schema.Struct({ args: Schema.Array(Schema.String), input: Schema.String }),
);

export const repository = "northstar/orbit";
export const viewer = "maya";
const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
export const sha = (fill: string) => fill.repeat(40).slice(0, 40);
const nodes = <T>(items: T[]) => ({ nodes: items, totalCount: items.length });
const page = { hasNextPage: false, endCursor: null };

export type FakeCheck = {
  name: string;
  conclusion: string | null;
  required?: boolean;
  /** What its GitHub Actions job printed. */
  log?: string;
};
/** A pull request with the parts the checks change by name. */
export function fakePull(number: number, title: string, author = viewer) {
  return {
    number,
    title,
    author,
    body: "Search now matches **project names and tags** without regard to case.",
    state: "OPEN" as "OPEN" | "CLOSED" | "MERGED",
    isDraft: false,
    head: "feat/search-" + number,
    base: "main",
    sha: sha("a" + (number % 10)),
    status: "CLEAN",
    autoMerge: null as string | null,
    checks: [
      { name: "Unit tests", conclusion: "SUCCESS" },
      { name: "Build workbench", conclusion: "SUCCESS" },
    ] as FakeCheck[],
    updatedAt: ago(number % 60),
    comments: [] as FakeRemark[],
    reviews: [] as (FakeRemark & { state: string })[],
    threads: [] as FakeThread[],
    labels: [] as string[],
    assignees: [] as string[],
    /** A team has a slash in its name. */
    requested: [] as string[],
    viewed: {} as Record<string, "VIEWED" | "DISMISSED">,
    files: files as FakeFile[],
    /** The oldest first. */
    commits: [] as { sha: string; message: string; files: FakeFile[] }[],
    /** Commits of the base branch that are not in it yet. */
    behind: 0,
    fork: false,
    maintainerEdits: false,
    branchDeleted: false,
    /** Workflow runs that wait for approval. */
    waiting: [] as number[],
    /** Who reacted to what, by the ID of the comment, or "" for the description. */
    reactions: {} as Record<string, Record<string, string[]>>,
  };
}
const colors: Record<string, string> = { bug: "d73a4a", search: "0e8a16", "needs tests": "fbca04" };
export type FakeFile = { filename: string; additions: number; deletions: number; patch?: string };
export type FakeRemark = { author: string; body: string; minutes: number };
export type FakeThread = {
  path: string;
  line: number | null;
  side?: "LEFT" | "RIGHT";
  startLine?: number;
  startSide?: "LEFT" | "RIGHT";
  resolved?: boolean;
  comments: FakeRemark[];
};
export type FakePull = ReturnType<typeof fakePull>;
type Write = { name: string; input: any };
type Answer = { json?: unknown; text?: string; refused?: string; status?: number };

export async function fakeGithub(profile: string, pulls: FakePull[], given: FakeIssue[] = []) {
  const issues = fakeIssues(repository, viewer, given);
  const writes: Write[] = [];
  const refusals = new Map<string, string>();
  const documents = new Map<string, string>();
  const rules = { methods: ["MERGE", "SQUASH", "REBASE"], queue: false, permission: "WRITE" };
  /** The pull requests of each stack from the bottom up. The first stack is number 1. */
  const stacks: number[][] = [];
  const find = (number: number) => pulls.find((pull) => pull.number === number);
  const byId = (id: string) => find(Number(id.replace("PR_", "")))!;

  function rollup(pull: FakePull) {
    if (!pull.checks.length) return null;
    const failed = pull.checks.some((check) => check.conclusion === "FAILURE");
    const pending = pull.checks.some((check) => check.conclusion === null);
    return {
      state: failed ? "FAILURE" : pending ? "PENDING" : "SUCCESS",
      contexts: nodes(
        pull.checks.map(({ name, conclusion, required }, i) => ({
          name,
          status: conclusion ? "COMPLETED" : "IN_PROGRESS",
          conclusion,
          detailsUrl: `https://github.com/${repository}/actions/runs/${pull.number}/job/${pull.number}${i}`,
          isRequired: !!required,
        })),
      ),
    };
  }
  const remark = ({ author, body, minutes }: FakeRemark, id: string) => ({
    id,
    author: { login: author },
    createdAt: ago(minutes),
    body,
    viewerCanUpdate: author === viewer,
    viewerCanDelete: author === viewer,
  });
  /** Where a comment is kept. The IDs of comments and reviews name their pull request. */
  function kept(id: string) {
    const [kind, number, index, reply] = id.split("_");
    const pull = find(Number(number));
    if (!pull) return;
    const [__typename, list] =
      kind === "C"
        ? (["IssueComment", pull.comments] as const)
        : kind === "R"
          ? (["PullRequestReview", pull.reviews] as const)
          : (["PullRequestReviewComment", pull.threads[Number(index)]?.comments ?? []] as const);
    const at = Number(reply ?? index);
    return list[at] && { __typename, pull, list, at };
  }
  const byThread = (id: string) => {
    const [, number, index] = id.split("_");
    return find(Number(number))!.threads[Number(index)];
  };
  const label = (name: string) => ({ name, color: colors[name] });
  const mine = (body: string): FakeRemark => ({ author: viewer, body, minutes: 0 });
  function raw(pull: FakePull) {
    const open = pull.state === "OPEN";
    return {
      id: "PR_" + pull.number,
      number: pull.number,
      title: pull.title,
      body: pull.body,
      repository: { nameWithOwner: repository },
      state: pull.state,
      isDraft: pull.isDraft,
      author: {
        __typename: pull.author.endsWith("[bot]") ? "Bot" : "User",
        login: pull.author.replace("[bot]", ""),
      },
      createdAt: pull.updatedAt,
      updatedAt: pull.updatedAt,
      additions: 86,
      deletions: 21,
      changedFiles: pull.files.length,
      mergeable: pull.status === "DIRTY" ? "CONFLICTING" : "MERGEABLE",
      mergeStateStatus: pull.isDraft ? "DRAFT" : pull.status,
      reviewDecision: null,
      labels: nodes(pull.labels.map(label)),
      headRefName: pull.head,
      baseRefName: pull.base,
      headRefOid: pull.sha,
      assignees: nodes(pull.assignees.map((login) => ({ login }))),
      reviewRequests: nodes(
        pull.requested.map((name) => ({
          requestedReviewer: name.includes("/") ? { combinedSlug: name } : { login: name },
        })),
      ),
      locked: false,
      viewerDidAuthor: pull.author === viewer,
      isCrossRepository: pull.fork,
      maintainerCanModify: pull.maintainerEdits,
      viewerCanUpdateBranch: open && pull.behind > 0,
      headRef: pull.branchDeleted ? null : { target: { oid: pull.sha } },
      headRepository: {
        id: "REPO",
        nameWithOwner: pull.fork ? pull.author + "/orbit" : repository,
        viewerPermission: pull.fork ? "READ" : rules.permission,
        defaultBranchRef: { name: "main" },
      },
      reviews: nodes(
        pull.reviews.map((item, i) => ({
          ...remark(item, `R_${pull.number}_${i}`),
          state: item.state,
        })),
      ),
      comments: nodes(pull.comments.map((item, i) => remark(item, `C_${pull.number}_${i}`))),
      reviewThreads: nodes(
        pull.threads.map((thread, i) => ({
          id: `T_${pull.number}_${i}`,
          path: thread.path,
          line: thread.line,
          diffSide: thread.side ?? "RIGHT",
          startLine: thread.startLine ?? null,
          startDiffSide: thread.startSide ?? null,
          isResolved: !!thread.resolved,
          isOutdated: thread.line === null,
          viewerCanReply: true,
          viewerCanResolve: !thread.resolved,
          viewerCanUnresolve: !!thread.resolved,
          comments: nodes(thread.comments.map((item, j) => remark(item, `L_${pull.number}_${i}_${j}`))),
        })),
      ),
      commits: { nodes: [{ commit: { statusCheckRollup: rollup(pull) } }] },
      isInMergeQueue: false,
      isMergeQueueEnabled: rules.queue,
      autoMergeRequest: pull.autoMerge && { mergeMethod: pull.autoMerge },
      viewerCanUpdate: true,
      viewerCanClose: open,
      viewerCanReopen: pull.state === "CLOSED",
      viewerCanEnableAutoMerge: open && !pull.autoMerge && pull.status !== "CLEAN",
      viewerCanDisableAutoMerge: open && !!pull.autoMerge,
      baseRef: {
        refUpdateRule: null,
        rules: nodes([{ type: "PULL_REQUEST", parameters: { allowedMergeMethods: rules.methods } }]),
      },
    };
  }

  const rewrite = (id: string, body: string) => {
    const { list, at } = kept(id)!;
    list[at].body = body;
  };
  const remove = ({ id }: { id: string }) => {
    const { list, at } = kept(id)!;
    list.splice(at, 1);
  };
  const people = (id: string, content: string) => {
    const pull = id.startsWith("PR_") ? byId(id) : kept(id)!.pull;
    const given = (pull.reactions[id.startsWith("PR_") ? "" : id] ??= {});
    return (given[content] ??= []);
  };
  const mutations: Record<string, (input: any) => string | object | void> = {
    updatePullRequestBranch({ pullRequestId, expectedHeadOid }) {
      const pull = byId(pullRequestId);
      if (expectedHeadOid !== pull.sha) return "The head branch was modified.";
      Object.assign(pull, { behind: 0, sha: sha("c") });
    },
    updateRefs({ refUpdates: [{ name }] }) {
      pulls.find((pull) => "refs/heads/" + pull.head === name)!.branchDeleted = true;
    },
    revertPullRequest({ pullRequestId }) {
      const { number, title } = byId(pullRequestId);
      const opened = fakePull(900 + (number % 100), `Revert "${title}"`);
      pulls.unshift(opened);
      return { revertPullRequest: { number: opened.number } };
    },
    updateIssueComment: ({ id, body }) => rewrite(id, body),
    updatePullRequestReview: ({ pullRequestReviewId, body }) => rewrite(pullRequestReviewId, body),
    updatePullRequestReviewComment: ({ pullRequestReviewCommentId, body }) =>
      rewrite(pullRequestReviewCommentId, body),
    deleteIssueComment: remove,
    deletePullRequestReviewComment: remove,
    addReaction({ subjectId, content }) {
      people(subjectId, content).push(viewer);
    },
    removeReaction({ subjectId, content }) {
      const given = people(subjectId, content);
      given.splice(given.indexOf(viewer), 1);
    },
    mergePullRequest({ pullRequestId, expectedHeadOid }) {
      const pull = byId(pullRequestId);
      if (expectedHeadOid !== pull.sha)
        return "Head branch was modified. Review and try the merge again.";
      if (pull.status === "BLOCKED") return 'Required status check "Build workbench" is failing.';
      pull.state = "MERGED";
    },
    enablePullRequestAutoMerge({ pullRequestId, mergeMethod }) {
      byId(pullRequestId).autoMerge = mergeMethod;
    },
    disablePullRequestAutoMerge({ pullRequestId }) {
      byId(pullRequestId).autoMerge = null;
    },
    closePullRequest({ pullRequestId }) {
      byId(pullRequestId).state = "CLOSED";
    },
    reopenPullRequest({ pullRequestId }) {
      byId(pullRequestId).state = "OPEN";
    },
    markPullRequestReadyForReview({ pullRequestId }) {
      byId(pullRequestId).isDraft = false;
    },
    convertPullRequestToDraft({ pullRequestId }) {
      byId(pullRequestId).isDraft = true;
    },
    updatePullRequest({ pullRequestId, maintainerCanModify, ...changes }) {
      const pull = Object.assign(byId(pullRequestId), changes);
      if (maintainerCanModify !== undefined) pull.maintainerEdits = maintainerCanModify;
    },
    markFileAsViewed({ pullRequestId, path }) {
      byId(pullRequestId).viewed[path] = "VIEWED";
    },
    unmarkFileAsViewed({ pullRequestId, path }) {
      delete byId(pullRequestId).viewed[path];
    },
    addComment({ subjectId, body }) {
      byId(subjectId).comments.push(mine(body));
    },
    addPullRequestReviewThreadReply({ pullRequestReviewThreadId, body }) {
      byThread(pullRequestReviewThreadId).comments.push(mine(body));
    },
    resolveReviewThread({ threadId }) {
      byThread(threadId).resolved = true;
    },
    unresolveReviewThread({ threadId }) {
      byThread(threadId).resolved = false;
    },
    addPullRequestReview({ pullRequestId, event, body = "", threads }) {
      const pull = byId(pullRequestId);
      if (event !== "COMMENT" && pull.author === viewer) return "Can not approve your own pull request";
      const state = { COMMENT: "COMMENTED", APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED" };
      pull.reviews.push({ ...mine(body), state: state[event as keyof typeof state] });
      for (const { body, ...thread } of threads)
        pull.threads.push({ ...thread, comments: [mine(body)] });
    },
  };
  /** Where a pull request of a list sits in its stack, when the list asked for it. */
  function layer(number: number, query: string) {
    if (!query.includes("stackEntry")) return {};
    const stack = stacks.find((stack) => stack.includes(number));
    return {
      commits: undefined,
      statusCheckRollup: rollup(find(number)!),
      stack: stack ? { size: stack.length } : null,
      stackEntry: stack ? { position: stack.indexOf(number) + 1 } : null,
    };
  }
  function graphql({ query, variables }: { query: string; variables: any }): Answer {
    const name = /^\s*(?:query|mutation)\s+(\w+)/.exec(query)![1];
    documents.set(name, query);
    if (/^\s*mutation/.test(query)) {
      const field = name.replace("Workspace", "");
      assert(mutations[field], "Unexpected mutation " + name);
      const answer = refusals.get(field) ?? mutations[field](variables.input);
      if (typeof answer === "string") return { refused: answer };
      writes.push({ name: field, input: variables.input });
      return { json: { data: { [field]: { clientMutationId: null, ...answer } } } };
    }
    if (name === "WorkspacePullRemark") {
      const found = kept(variables.id);
      const owner = (number: number) => ({ number, repository: { nameWithOwner: repository } });
      const node = variables.id.startsWith("PR_")
        ? { __typename: "PullRequest", ...owner(byId(variables.id).number) }
        : found && {
            __typename: found.__typename,
            body: found.list[found.at].body,
            [found.__typename === "IssueComment" ? "commented" : "pullRequest"]: owner(
              found.pull.number,
            ),
          };
      return { json: { data: { node: node ?? null } } };
    }
    if (name === "WorkspacePullReactions") {
      const listed = (variables.ids as string[]).map((id) => {
        const pull = id.startsWith("PR_") ? byId(id) : kept(id)?.pull;
        const given = pull?.reactions[id.startsWith("PR_") ? "" : id] ?? {};
        return {
          id,
          viewerCanReact: true,
          reactionGroups: Object.entries(given).map(([content, logins]) => ({
            content,
            viewerHasReacted: logins.includes(viewer),
            reactors: nodes(logins.map((login) => ({ login }))),
          })),
        };
      });
      return { json: { data: { nodes: listed } } };
    }
    if (name === "WorkspacePullLinks") {
      const listed = [...query.matchAll(/p(\d+): /g)].map(([, text]) => {
        const pull = find(Number(text));
        return ["p" + text, pull ? raw(pull) : null] as const;
      });
      if (listed.some(([, pull]) => !pull)) return { refused: "Could not resolve to a PullRequest" };
      return { json: { data: { repository: Object.fromEntries(listed) } } };
    }
    const issueData = issues.query(name, variables);
    if (issueData) return { json: { data: issueData } };
    if (name === "WorkspacePulls") {
      const refused = query.includes("stackEntry") && refusals.get("layers");
      if (refused) return { refused };
      const { q } = variables as { q: string };
      const wanted = (name: string) => new RegExp(` ${name}:"?([^" ]+)`).exec(q)?.[1];
      const state = (pull: FakePull) => rollup(pull)?.state.toLowerCase();
      const listed = pulls.filter(
        (pull) =>
          [undefined, pull.author.replace(/^(.+)\[bot\]$/, "app/$1")].includes(wanted("author")) &&
          (!wanted("label") || pull.labels.includes(wanted("label")!)) &&
          [undefined, String(pull.isDraft)].includes(wanted("draft")) &&
          [undefined, state(pull)].includes(wanted("status")) &&
          (!q.includes("is:open") || pull.state === "OPEN") &&
          (!q.includes("is:merged") || pull.state === "MERGED") &&
          (!q.includes("is:closed") || pull.state === "CLOSED"),
      );
      return {
        json: {
          data: {
            search: {
              issueCount: listed.length,
              pageInfo: page,
              nodes: listed.map((pull) => ({ ...raw(pull), ...layer(pull.number, query) })),
            },
          },
        },
      };
    }
    if (name === "WorkspacePullOptions") {
      const matching = (names: string[]) => names.filter((n) => n.includes(variables.search ?? ""));
      const people = matching(["maya", "kai", "lena", "tomas"]);
      const repository = {
        labels: { ...nodes(matching(Object.keys(colors)).map(label)), pageInfo: page },
        // A long list answers only a search in full.
        assignableUsers: {
          ...nodes((variables.search ? people : people.slice(0, 3)).map((login) => ({ login }))),
          pageInfo: { ...page, hasNextPage: !variables.search },
        },
      };
      return { json: { data: { repository } } };
    }
    if (name === "WorkspacePullThread") {
      const number = Number(variables.id.split("_")[1]);
      const pullRequest = { number, repository: { nameWithOwner: repository } };
      return { json: { data: { node: byThread(variables.id) ? { pullRequest } : null } } };
    }
    const pull = find(variables.number);
    if (name === "WorkspacePullStanding") {
      const baseRef = { compare: { behindBy: pull?.behind } };
      const pullRequest = pull ? { ...raw(pull), baseRef } : null;
      return { json: { data: { repository: { pullRequest } } } };
    }
    if (name === "WorkspacePullBranch") {
      const above = pulls.filter((one) => one.base === variables.head && one.state === "OPEN");
      const repository = { pullRequest: raw(pull!), pullRequests: nodes(above) };
      return { json: { data: { repository } } };
    }
    if (name === "WorkspacePullViewed") {
      const listed = pull!.files.map(({ filename }) => ({
        path: filename,
        viewerViewedState: pull!.viewed[filename] ?? "UNVIEWED",
      }));
      const pullRequest = { files: { nodes: listed, pageInfo: page } };
      return { json: { data: { repository: { pullRequest } } } };
    }
    return {
      json: {
        data: {
          viewer: { login: viewer },
          repository: {
            mergeCommitAllowed: true,
            squashMergeAllowed: true,
            rebaseMergeAllowed: true,
            viewerDefaultMergeMethod: "SQUASH",
            viewerPermission: rules.permission,
            defaultBranchRef: { name: "main" },
            pullRequest: pull ? raw(pull) : null,
          },
        },
      },
    };
  }
  const stackJson = (index: number) => ({
    number: index + 1,
    url: `https://api.github.com/repos/${repository}/stacks/${index + 1}`,
    base: { ref: "main" },
    pull_requests: stacks[index].map(find).map((pull) => ({
      number: pull!.number,
      title: pull!.title,
      draft: pull!.isDraft,
      state: pull!.state === "OPEN" ? "open" : "closed",
      merged_at: pull!.state === "MERGED" ? pull!.updatedAt : null,
      head: { ref: pull!.head, sha: pull!.sha },
    })),
  });
  const restPull = (pull: FakePull) => ({
    number: pull.number,
    base: { ref: pull.base, repo: { default_branch: "main" } },
  });
  /** Stacks and their merge, which answers at once and is asked for again until it is done. */
  function stackRest(method: string, url: URL, body: any): Answer | undefined {
    const path = url.pathname.replace(`/repos/${repository}/`, "");
    const [, number, id] = /^pulls\/(\d+)\/merge-async(?:\/(.+))?$/.exec(path) ?? [];
    const refused = refusals.get(method + " " + path.split("/")[0]);
    if (method === "GET") {
      if (path === "stacks") {
        const member = Number(url.searchParams.get("pull_request"));
        const index = stacks.findIndex((stack) => stack.includes(member));
        return { json: index < 0 ? [] : [stackJson(index)] };
      }
      if (path === "pulls") {
        const head = url.searchParams.get("head")!.split(":")[1];
        return {
          json: pulls.filter((pull) => pull.head === head && pull.state === "OPEN").map(restPull),
        };
      }
      if (id) {
        const message = refusals.get("merge-async");
        if (message) return { json: { status: "failed", details: { message } } };
        const stack = stacks.find((stack) => stack.includes(Number(number)))!;
        for (const member of stack.slice(0, stack.indexOf(Number(number)) + 1))
          find(member)!.state = "MERGED";
        return { json: { status: "merged", details: {} } };
      }
      const plain = /^pulls\/(\d+)$/.exec(path);
      return plain ? { json: restPull(find(Number(plain[1]))!) } : undefined;
    }
    const add = /^stacks\/(\d+)\/add$/.exec(path);
    if (!number && !add && path !== "stacks") return;
    if (refused) return { refused, status: 422 };
    writes.push({ name: method + " " + path, input: body });
    if (number) return { json: { status: "pending", details: { uuid: "m-1" } } };
    if (add) stacks[Number(add[1]) - 1].push(...body.pull_requests);
    else stacks.push(body.pull_requests);
    return { json: stackJson(add ? Number(add[1]) - 1 : stacks.length - 1) };
  }
  /** The run of a pull request has its number, and a job adds the place of its check. */
  function actionsRest(method: string, path: string): Answer | undefined {
    const [, kind, id, call] = /\/actions\/(jobs|runs)\/(\d+)\/([a-z-]+)$/.exec(path) ?? [];
    if (!kind || call === "approve") return;
    const pull = find(Number(kind === "jobs" ? id.slice(0, -1) : id));
    const check = kind === "jobs" ? pull?.checks[Number(id.at(-1))] : undefined;
    if (call === "logs") return check?.log ? { text: check.log } : { refused: "Not Found", status: 404 };
    writes.push({ name: method + " " + path.replace(`repos/${repository}/`, ""), input: {} });
    for (const one of check ? [check] : (pull?.checks ?? []))
      if (check || one.conclusion === "FAILURE") one.conclusion = null;
    return {};
  }
  function rest(method: string, path: string, body: any): Answer {
    const action = actionsRest(method, path);
    if (action) return action;
    const stacked = stackRest(method, new URL(path, "https://api.github.com/"), body);
    if (stacked) return stacked;
    const name = method + " " + path.replace(`repos/${repository}/`, "");
    if (name.startsWith("GET actions/runs?")) {
      const wanted = new URLSearchParams(name.split("?")[1]).get("head_sha");
      const runs = pulls
        .filter((pull) => pull.sha === wanted)
        .flatMap((pull) => pull.waiting.map((id) => ({ id, head_sha: pull.sha, pull_requests: [] })));
      return { json: { total_count: runs.length, workflow_runs: runs } };
    }
    if (method === "GET") {
      const [, number, part, commit] =
        /\/(?:pulls\/(\d+)\/(files|commits)|commits\/(\w+))\?/.exec(path) ?? [];
      if (part === "files") return { json: find(Number(number))!.files };
      if (part)
        return {
          json: find(Number(number))!.commits.map(({ sha, message }) => ({ sha, commit: { message } })),
        };
      const found = pulls.flatMap((pull) => pull.commits).find(({ sha }) => sha === commit);
      return found
        ? { json: { sha: found.sha, files: found.files } }
        : { refused: "Not Found", status: 404 };
    }
    const run = Number(/^POST actions\/runs\/(\d+)\/approve$/.exec(name)?.[1]);
    if (run) {
      writes.push({ name, input: body });
      for (const pull of pulls) pull.waiting = pull.waiting.filter((id) => id !== run);
      return {};
    }
    const issueWrite = refusals.has(name)
      ? { refused: refusals.get(name), status: 422 }
      : issues.write(method, path.replace(`repos/${repository}/`, ""), body);
    if (issueWrite) {
      if (!issueWrite.refused) writes.push({ name, input: body });
      return issueWrite;
    }
    const [, number, list, entry] =
      /^(?:POST|DELETE) (?:issues|pulls)\/(\d+)\/(labels|assignees|requested_reviewers)(?:\/(.+))?$/.exec(
        name,
      ) ?? [];
    const refused = refusals.get(method + " " + list);
    if (refused) return { refused, status: 422 };
    writes.push({ name, input: body });
    const pull = list && find(Number(number));
    if (!pull) return { refused: "Not Found", status: 404 };
    const names: string[] = entry
      ? [decodeURIComponent(entry)]
      : list === "requested_reviewers"
        ? [...body.reviewers, ...body.team_reviewers.map((slug: string) => "northstar/" + slug)]
        : body[list];
    const key = list === "requested_reviewers" ? "requested" : (list as "labels" | "assignees");
    pull[key] = pull[key].filter((one) => !names.includes(one));
    if (method === "POST") pull[key].push(...names);
    return {};
  }

  /** An upload to a private repository gets an address that is signed for a while. */
  const rendered = (text: string) => {
    const id = /assets\/([\w-]+)/.exec(text)![1];
    const signed = `https://private-user-images.githubusercontent.com/1/${id}.png?a=1&amp;jwt=token`;
    return `<p dir="auto"><a href="${signed}"><img src="${signed}" alt="" /></a></p>`;
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      // The host looks at every local port for dev servers.
      if (request.method !== "POST") return new Response(null, { status: 404 });
      const { args, input } = decodeInvocation(await request.json());
      if (args[0] !== "api")
        return Response.json({ stdout: "github.com account " + viewer, stderr: "", code: 0 });
      // api --hostname github.com graphql …, or api --hostname github.com --method GET path …
      // A log is asked for without a method.
      const [, , , first, method, path] =
        args.length === 4 ? [...args.slice(0, 3), "", "GET", args[3]] : args;
      let answer: Answer;
      try {
        if (path === "markdown")
          return Response.json({ stdout: rendered(JSON.parse(input).text), stderr: "", code: 0 });
        answer =
          first === "graphql"
            ? graphql(JSON.parse(input))
            : rest(method, path, input ? JSON.parse(input) : undefined);
      } catch (error) {
        console.error(error);
        answer = { refused: "The fake GitHub failed: " + error, status: 500 };
      }
      const { json, text, refused, status } = answer;
      // gh prints the answer on a failure too, and the message on its own on stderr.
      return Response.json(
        refused
          ? {
              stdout: JSON.stringify(
                status ? { message: refused } : { data: null, errors: [{ message: refused }] },
              ),
              stderr: `gh: ${refused}${status ? ` (HTTP ${status})` : ""}`,
              code: 1,
            }
          : { stdout: text ?? (json === undefined ? "" : JSON.stringify(json)), stderr: "", code: 0 },
      );
    },
  });

  const bin = join(profile, "bin");
  await Bun.write(
    join(bin, "gh.ts"),
    `const input = process.argv.includes("--input") ? await Bun.stdin.text() : "";
const answer = await (await fetch(${JSON.stringify(server.url.href)}, {
  method: "POST",
  body: JSON.stringify({ args: process.argv.slice(2), input }),
})).json();
process.stdout.write(answer.stdout);
process.stderr.write(answer.stderr);
process.exitCode = answer.code;
`,
  );
  const compiled = Bun.spawnSync([
    process.execPath,
    "build",
    "--compile",
    join(bin, "gh.ts"),
    "--outfile",
    join(bin, "gh"),
  ]);
  assert.equal(compiled.exitCode, 0, compiled.stderr.toString());
  process.env.PATH = bin + delimiter + process.env.PATH;
  const gh = Bun.which("gh", { PATH: process.env.PATH });
  assert.equal(gh && dirname(resolve(gh)), resolve(bin), "The stand-in for gh is not in use.");

  return {
    issues,
    pulls,
    find: (number: number) => find(number)!,
    writes,
    stacks,
    rules,
    /** Every GraphQL document the app sent, by name. */
    documents,
    /** Makes GitHub refuse a mutation with these words until it is called with none. */
    refuse(mutation: string, message?: string) {
      if (message) refusals.set(mutation, message);
      else refusals.delete(mutation);
    },
    close: () => server.stop(true),
  };
}

const files = [
  {
    filename: "src/search.ts",
    additions: 21,
    deletions: 13,
    patch:
      "@@ -10,4 +10,5 @@ function matches(project, term) {\n-  return project.name.includes(term);\n+  return project.name.toLowerCase().includes(term)\n+    || project.tags.some(tag => tag.toLowerCase().includes(term));\n }\n \n export const limit = 10;",
  },
  {
    filename: "src/search.test.ts",
    additions: 65,
    deletions: 8,
    patch:
      "@@ -32,1 +32,4 @@\n+test('matches project tags', () => {\n+  expect(searchProjects(projects, {query: 'MAPS'})).toContain(atlas);\n+});\n // end",
  },
];
