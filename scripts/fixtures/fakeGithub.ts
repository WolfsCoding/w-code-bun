// A GitHub in memory for the pull request checks. A stand-in for gh takes the real one's place on
// PATH and hands each call to a loopback server here, so the app runs its own code up to the CLI
// and nothing can reach GitHub.
import assert from "node:assert/strict";
import { dirname, delimiter, join, resolve } from "node:path";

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

export async function fakeGithub(profile: string, pulls: FakePull[]) {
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
  });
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
      author: { login: pull.author },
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
      reviews: nodes(pull.reviews.map((item, i) => ({ ...remark(item, "R" + i), state: item.state }))),
      comments: nodes(pull.comments.map((item, i) => remark(item, "C" + i))),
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
          comments: nodes(thread.comments.map((item, j) => remark(item, `T${i}_${j}`))),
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

  const mutations: Record<string, (input: any) => string | void> = {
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
    updatePullRequest({ pullRequestId, ...changes }) {
      Object.assign(byId(pullRequestId), changes);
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
  function graphql({ query, variables }: { query: string; variables: any }): Answer {
    const name = /^\s*(?:query|mutation)\s+(\w+)/.exec(query)![1];
    documents.set(name, query);
    if (/^\s*mutation/.test(query)) {
      const field = name.replace("Workspace", "");
      assert(mutations[field], "Unexpected mutation " + name);
      const refused = refusals.get(field) ?? mutations[field](variables.input);
      if (refused) return { refused };
      writes.push({ name: field, input: variables.input });
      return { json: { data: { [field]: { clientMutationId: null } } } };
    }
    if (name === "WorkspacePulls") {
      const { q } = variables as { q: string };
      const listed = pulls.filter(
        (pull) =>
          (!q.includes("is:open") || pull.state === "OPEN") &&
          (!q.includes("is:merged") || pull.state === "MERGED") &&
          (!q.includes("is:closed") || pull.state === "CLOSED"),
      );
      return {
        json: {
          data: { search: { issueCount: listed.length, pageInfo: page, nodes: listed.map(raw) } },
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
    if (!kind) return;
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
    const name = method + " " + path.replace(`repos/${repository}/`, "");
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

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { args, input } = (await request.json()) as { args: string[]; input: string };
      if (args[0] !== "api")
        return Response.json({ stdout: "github.com account " + viewer, stderr: "", code: 0 });
      // api --hostname github.com graphql …, or api --hostname github.com --method GET path …
      // A log is asked for without a method.
      const [, , , first, method, path] =
        args.length === 4 ? [...args.slice(0, 3), "", "GET", args[3]] : args;
      let answer: Answer;
      try {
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
