import type { Fake } from ".";

// Answers follow https://docs.gitlab.com/api and gitlab.com's own GraphQL schema, which was read
// to pick the fields. A merge request opened here is listed afterwards.
type Variables = Record<string, string | string[] | null | undefined>;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const nodes = <T>(...items: T[]) => ({ nodes: items });
const page = { hasNextPage: false, hasPreviousPage: false, startCursor: null, endCursor: null };
const label = (title: string, color: string) => ({ title, color });

const patch = `@@ -7,3 +7,4 @@ export function search(query: string) {
-  const term = query.toLowerCase();
+  const term = query.trim().toLowerCase();
+  if (!term) return projects.slice(0, limit);
   return projects;
 }
`;

/** The lines of the patch as "old:new", which is how a position has to name them. */
const lines = ["7:", ":7", ":8", "8:9", "9:10"];
const rights = {
  canMerge: true,
  createNote: true,
  updateMergeRequest: true,
  adminMergeRequest: true,
};

type Input = Record<string, unknown> & { position?: Record<string, unknown> };
/** `pull` and `project` change the first merge request and the rules of the project. `size` is that of a page. */
export function fakeGitlab(
  repository: string,
  site = "https://git.acme.com",
  { pull = {}, project = {}, size = 30 }: { pull?: object; project?: object; size?: number } = {},
) {
  const web = `${site}/${repository}/-`;
  const mergeRequest = (iid: number, title: string, more: object = {}) => ({
    iid: String(iid),
    title,
    state: "opened",
    draft: false,
    updatedAt: ago(iid === 41 ? 6 : 300 - iid),
    webUrl: `${web}/merge_requests/${iid}`,
    conflicts: false,
    author: { username: "maya" },
    labels: nodes(label("search", "#428BCA")),
    approvedBy: nodes<{ username: string }>(),
    reviewers: nodes<object>(),
    diffStatsSummary: { additions: 34, deletions: 9, fileCount: 2 },
    headPipeline: { status: "SUCCESS" },
    description: "Search now trims extra spaces and matches **tags** too.",
    sourceBranch: "search-tags",
    targetBranch: "main",
    diffHeadSha: "8c29a6c1",
    assignees: nodes({ username: "maya" }),
    userPermissions: rights,
    detailedMergeStatus: "MERGEABLE",
    squashOnMerge: false,
    autoMergeEnabled: false,
    availableAutoMergeStrategies: [] as string[],
    ...more,
  });
  const requests = [
    mergeRequest(41, "Match tags in project search", {
      approvedBy: nodes({ username: "kai" }),
      reviewers: nodes({
        username: "kai",
        mergeRequestInteraction: { reviewState: "APPROVED" },
      }),
      headPipeline: { status: "FAILED" },
      ...pull,
    }),
    mergeRequest(40, "Draft: Keep filters between projects", {
      draft: true,
      author: { username: "sam" },
      headPipeline: { status: "RUNNING" },
      detailedMergeStatus: "DRAFT_STATUS",
      availableAutoMergeStrategies: ["merge_when_checks_pass"],
    }),
    mergeRequest(38, "Rename the activity feed", {
      reviewers: nodes(
        { username: "kai", mergeRequestInteraction: { reviewState: "REQUESTED_CHANGES" } },
        { username: "sam", mergeRequestInteraction: { reviewState: "UNREVIEWED" } },
      ),
      conflicts: true,
      detailedMergeStatus: "CONFLICT",
      headPipeline: null,
    }),
    mergeRequest(35, "Drop the old search index", { state: "merged", author: null }),
  ];
  const note = (author: string, minutes: number, body: string, more: object = {}) => ({
    id: `gid://gitlab/Note/${minutes}`,
    author: { username: author },
    createdAt: ago(minutes),
    body,
    system: false,
    url: `${web}/issues/12#note_${minutes}`,
    position: null,
    ...more,
  });
  const discussion = (id: string, first: ReturnType<typeof note>, more: object = {}) => ({
    id: `gid://gitlab/Discussion/${id}`,
    resolvable: false,
    resolved: false,
    userPermissions: { resolveNote: true },
    notes: { pageInfo: page, ...nodes(first) },
    ...more,
  });
  const discussions = nodes(
    discussion("a1", note("kai", 9, "approved this merge request", { system: true })),
    discussion("a0", note("maya", 20, "unapproved this merge request", { system: true })),
    discussion("a2", note("maya", 50, "added 2 commits", { system: true })),
    discussion(
      "a3",
      note("kai", 40, "Can we also cover empty input?", {
        position: {
          newPath: "src/search.ts",
          oldPath: "src/search.ts",
          newLine: 8,
          oldLine: null,
        },
      }),
      { resolvable: true, resolved: true },
    ),
  );
  let latest = 100;
  const say = (body: unknown, more: object = {}, resolvable = false) =>
    discussions.nodes.push(
      discussion(
        `b${++latest}`,
        note("sam", 0, String(body), { id: `gid://gitlab/Note/${latest}`, ...more }),
        { resolvable },
      ),
    );
  const refuse = (status: number, message: unknown) => Response.json({ message }, { status });

  /** What the REST API does to one merge request. */
  function change(item: (typeof requests)[number], route: string, input: Input) {
    const { position, sha, body } = input;
    const talk = /^(\w+) \/discussions\/(\w+)(\/notes)?$/.exec(route);
    const found = talk && discussions.nodes.find(({ id }) => id.endsWith("/" + talk[2]));
    if (talk && !found) return;
    if (found && talk[1] === "PUT") {
      found.resolved = input.resolved === true;
      return {};
    }
    if (found && talk[1] === "POST" && talk[3]) {
      const [{ position }] = found.notes.nodes;
      found.notes.nodes.push(note("sam", 0, String(body), { position }));
      return {};
    }
    switch (route) {
      case "GET ":
        return {
          title: item.title,
          description: item.description,
          draft: item.draft,
          sha: item.diffHeadSha,
          squash: item.squashOnMerge,
          detailed_merge_status: item.detailedMergeStatus.toLowerCase(),
          rebase_in_progress: false,
          merge_error: null,
        };
      case "PUT ": {
        const { state_event, title, description, squash, add_labels, remove_labels } = input;
        if (state_event) item.state = state_event === "close" ? "closed" : "opened";
        if (title) {
          item.title = String(title);
          item.draft = item.title.startsWith("Draft: ");
        }
        if (typeof description === "string") item.description = description;
        if (typeof squash === "boolean") item.squashOnMerge = squash;
        const names = (value: unknown) => (value ? String(value).split(",") : []);
        item.labels.nodes = [
          ...item.labels.nodes.filter((other) => !names(remove_labels).includes(other.title)),
          ...labels.nodes.filter((other) => names(add_labels).includes(other.title)),
        ];
        return {};
      }
      case "PUT /rebase":
        item.diffHeadSha = "5e1fbad0";
        item.detailedMergeStatus = "MERGEABLE";
        return Response.json({ rebase_in_progress: true }, { status: 202 });
      case "PUT /merge":
        if (!item.userPermissions.canMerge) return refuse(401, "401 Unauthorized");
        if (sha !== item.diffHeadSha) return refuse(409, "SHA does not match HEAD of source branch");
        if (input.auto_merge) {
          item.autoMergeEnabled = true;
          item.squashOnMerge ||= input.squash === true;
          return {};
        }
        if (item.detailedMergeStatus !== "MERGEABLE") return refuse(405, "405 Method Not Allowed");
        item.state = "merged";
        item.squashOnMerge ||= input.squash === true;
        return {};
      case "POST /cancel_merge_when_pipeline_succeeds":
        item.autoMergeEnabled = false;
        return Response.json({}, { status: 201 });
      case "POST /notes":
        say(body);
        return Response.json({}, { status: 201 });
      case "GET /versions":
        return [
          {
            id: 2,
            head_commit_sha: item.diffHeadSha,
            base_commit_sha: "b0",
            start_commit_sha: "b1",
          },
        ];
      case "GET /versions/2":
        return {
          diffs: [
            { old_path: "src/search.ts", new_path: "src/search.ts", deleted_file: false, diff: patch },
          ],
        };
      case "POST /discussions": {
        const { old_line, new_line, old_path, new_path, head_sha, base_sha, start_sha } = position ?? {};
        if (
          !lines.includes(`${old_line ?? ""}:${new_line ?? ""}`) ||
          [head_sha, base_sha, start_sha].join() !== [item.diffHeadSha, "b0", "b1"].join()
        )
          return refuse(400, '400 Bad request - Note {:line_code=>["can\'t be blank"]}');
        say(
          body,
          {
            position: {
              newPath: new_path,
              oldPath: old_path,
              newLine: new_line ?? null,
              oldLine: old_line ?? null,
            },
          },
          true,
        );
        return Response.json({}, { status: 201 });
      }
      case "POST /approve":
        if (sha !== item.diffHeadSha) return refuse(409, "SHA does not match HEAD of source branch");
        if (item.approvedBy.nodes.some(({ username }) => username === "sam"))
          return refuse(401, "401 Unauthorized");
        item.approvedBy.nodes.push({ username: "sam" });
        say("approved this merge request", { system: true });
        return Response.json({}, { status: 201 });
    }
  }
  /** What a GraphQL mutation does to one merge request. */
  function mutate(name: string, input: Record<string, unknown>) {
    const item = requests.find(({ iid }) => iid === input.iid);
    if (!item || input.projectPath !== repository)
      return { errors: [{ message: "The resource that you are attempting to access does not exist" }] };
    const people = { mergeRequestSetReviewers: "reviewers", mergeRequestSetAssignees: "assignees" }[
      name
    ] as "reviewers" | undefined;
    if (people) {
      const names = (input.reviewerUsernames ?? input.assigneeUsernames) as string[];
      const kept = (item[people].nodes as { username: string }[]).filter(
        ({ username }) => !names.includes(username),
      );
      const added = input.operationMode === "APPEND" ? names : [];
      item[people].nodes = [
        ...kept,
        ...added.map((username) => ({ username, mergeRequestInteraction: { reviewState: null } })),
      ];
    } else if (name === "mergeRequestSetDraft") {
      item.draft = input.draft === true;
      item.title = (item.draft ? "Draft: " : "") + item.title.replace(/^Draft: /, "");
    } else if (name === "mergeRequestRequestChanges") {
      for (const person of item.reviewers.nodes as { username: string }[])
        if (person.username === "sam")
          Object.assign(person, { mergeRequestInteraction: { reviewState: "REQUESTED_CHANGES" } });
      say("requested changes", { system: true });
    } else return { errors: [{ message: `Field '${name}' doesn't exist on type 'Mutation'` }] };
    return {
      data: { change: { errors: [], mergeRequest: { people: people && item[people] } } },
    };
  }
  const issue = (iid: number, title: string, more: object = {}) => ({
    iid: String(iid),
    title,
    state: "opened",
    createdAt: ago(5000 - iid),
    updatedAt: ago(400 - iid * 10),
    closedAt: null,
    webUrl: `${web}/issues/${iid}`,
    author: { username: "kai" },
    labels: nodes(label("bug", "#D9534F")),
    assignees: nodes({ username: "sam" }),
    userNotesCount: 1,
    upvotes: 2,
    downvotes: 0,
    description: "Clearing the query leaves the keyboard **without a focus target**.",
    userPermissions: { adminIssue: true, updateIssue: true, reopenIssue: true, createNote: true },
    ...more,
  });
  const added: ReturnType<typeof note>[] = [];
  const issues = [
    issue(12, "Focus gets lost after clearing search"),
    issue(9, "Document the search syntax", {
      labels: nodes(label("docs", "#5CB85C")),
      assignees: nodes(),
      userPermissions: { adminIssue: false, updateIssue: false, reopenIssue: false, createNote: true },
    }),
    issue(4, "Links break with spaces", { state: "closed", closedAt: ago(90) }),
  ];
  const labels = nodes(label("bug", "#D9534F"), label("docs", "#5CB85C"), label("search", "#428BCA"));

  const matches = (
    item: {
      iid: string;
      title: string;
      state: string;
      labels: ReturnType<typeof nodes<{ title: string }>>;
      author: { username: string } | null;
    },
    v: Variables,
  ) =>
    (v.state === "all" || !v.state || item.state === v.state) &&
    (!v.iids || v.iids.includes(item.iid)) &&
    (!v.search || item.title.toLowerCase().includes(String(v.search).toLowerCase())) &&
    (!v.author || item.author?.username === v.author) &&
    [...(v.labels ?? [])].every((name) => item.labels.nodes.some((other) => other.title === name));

  const answer: Fake = async (request, url) => {
    const api = `/api/v4/projects/${encodeURIComponent(repository)}`;
    const route = `${request.method} ${url.pathname}`;
    if (route === "GET /api/v4/user") return { username: "sam" };
    if (route === "POST /api/graphql") {
      const { query, variables: v } = (await request.json()) as { query: string; variables: Variables };
      const mutation = /change: (\w+)\(/.exec(query)?.[1];
      if (mutation) return mutate(mutation, v.input as unknown as Record<string, unknown>);
      if (v.path !== repository) return { data: { project: null } };
      if (query.includes("mergeRequests(")) {
        const found = requests.filter(
          (item) =>
            matches(item, v) &&
            (!v.reviewer || JSON.stringify(item.reviewers).includes(`"${v.reviewer}"`)),
        );
        const from = Number(v.after ?? 0);
        const next = from + size < found.length ? String(from + size) : null;
        return {
          data: {
            project: {
              mergeRequests: {
                count: found.length,
                pageInfo: { hasNextPage: !!next, endCursor: next },
                ...nodes(...found.slice(from, from + size)),
              },
            },
          },
        };
      }
      if (query.includes("mergeRequest(")) {
        const found = requests.find((item) => item.iid === v.iid);
        const jobs = {
          pageInfo: page,
          ...nodes(
            { name: "typecheck", status: "SUCCESS", webPath: `/${repository}/-/jobs/1` },
            { name: "unit tests", status: "FAILED", webPath: `/${repository}/-/jobs/2` },
          ),
        };
        const mergeRequest = found && {
          ...found,
          headPipeline: found.headPipeline && { ...found.headPipeline, jobs },
          discussions: { pageInfo: page, ...discussions },
        };
        return { data: { project: { mergeRequest: mergeRequest ?? null } } };
      }
      if (query.includes("issues(")) {
        const found = issues.filter(
          (item) =>
            matches(item, v) &&
            [...(v.assignees ?? [])].every((name) =>
              JSON.stringify(item.assignees).includes(`"${name}"`),
            ),
        );
        return {
          data: { project: { issuesEnabled: true, issues: { pageInfo: page, ...nodes(...found) } } },
        };
      }
      if (query.includes("issue(")) {
        const found = issues.find((item) => item.iid === v.iid);
        const notes = {
          pageInfo: page,
          ...nodes(
            note("maya", 80, 'added ~"bug" label', { system: true }),
            note("maya", 30, "I can reproduce this with the keyboard alone."),
            ...added.filter((item) => found && item.url?.includes(`/issues/${found.iid}#`)),
          ),
        };
        return { data: { project: { issue: found ? { ...found, notes } : null } } };
      }
      if (query.includes("projectMembers("))
        return {
          data: {
            project: {
              labels: { pageInfo: page, ...labels },
              projectMembers: {
                pageInfo: page,
                ...nodes(...["kai", "maya", "sam"].map((username) => ({ user: { username } }))),
              },
            },
          },
        };
      return { errors: [{ message: "Unknown query" }] };
    }
    if (route === `GET ${api}`)
      return {
        id: 7,
        default_branch: "main",
        merge_method: "merge",
        squash_option: "default_off",
        ...project,
      };
    const [, iid, rest = ""] = /\/merge_requests\/(\d+)(\/.*)?$/.exec(url.pathname) ?? [];
    const target = requests.find((item) => item.iid === iid);
    if (target && url.pathname.startsWith(api + "/") && rest !== "/diffs") {
      const input = request.method === "GET" ? {} : ((await request.json()) as Input);
      return change(target, `${request.method} ${rest}`, input);
    }
    if (/^GET .*\/merge_requests\/\d+\/diffs$/.test(route))
      return url.searchParams.get("page") === "1"
        ? [
            { old_path: "src/search.ts", new_path: "src/search.ts", deleted_file: false, diff: patch },
            { old_path: "old/index.bin", new_path: "old/index.bin", deleted_file: true, diff: "" },
          ]
        : [];
    if (route === `GET ${api}/merge_requests`)
      return requests
        .filter(
          (item) =>
            item.state === "opened" && item.sourceBranch === url.searchParams.get("source_branch"),
        )
        .map((item) => ({
          iid: Number(item.iid),
          title: item.title,
          draft: item.draft,
          source_project_id: 7,
          target_project_id: 7,
        }));
    if (route === `POST ${api}/merge_requests`) {
      const input = (await request.json()) as Record<string, string>;
      if (requests.some((item) => item.sourceBranch === input.source_branch && item.iid === "42"))
        return Response.json(
          { message: ["Another open merge request already exists for this source branch: !42"] },
          { status: 409 },
        );
      requests.unshift(
        mergeRequest(42, input.title, {
          description: input.description,
          sourceBranch: input.source_branch,
          targetBranch: input.target_branch,
          draft: input.title.startsWith("Draft: "),
          author: { username: "sam" },
          updatedAt: ago(0),
        }),
      );
      return Response.json({ iid: 42, web_url: `${web}/merge_requests/42` }, { status: 201 });
    }
    if (route === "GET /api/v4/users") {
      const id = ["kai", "maya", "sam"].indexOf(url.searchParams.get("username") ?? "");
      return id < 0 ? [] : [{ id: id + 1, username: url.searchParams.get("username") }];
    }
    const written = issues.find((item) => url.pathname.startsWith(`${api}/issues/${item.iid}`));
    if (written && route === `POST ${api}/issues/${written.iid}/notes`) {
      const { body } = (await request.json()) as { body: string };
      added.push(note("sam", 0, body, { url: `${web}/issues/${written.iid}#note_0` }));
      return Response.json({ id: 1 }, { status: 201 });
    }
    if (written && request.method === "PUT") {
      const { assignee_ids, state_event, labels: names, ...input } = (await request.json()) as any;
      // The free plan keeps one assignee and says nothing about the others.
      const kept = assignee_ids?.slice(0, 1).map((id: number) => ["kai", "maya", "sam"][id - 1]);
      Object.assign(written, input, {
        updatedAt: ago(0),
        ...(state_event && {
          state: state_event === "close" ? "closed" : "opened",
          closedAt: state_event === "close" ? ago(0) : null,
        }),
        ...(names !== undefined && {
          labels: nodes(...labels.nodes.filter(({ title }) => names.split(",").includes(title))),
        }),
        ...(kept && { assignees: nodes(...kept.map((username: string) => ({ username }))) }),
      });
      return { iid: Number(written.iid), assignees: written.assignees.nodes };
    }
    if (/^GET .*\/issues\/\d+\/related_merge_requests$/.test(route))
      return [
        {
          iid: 41,
          title: "Match tags in project search",
          web_url: `${web}/merge_requests/41`,
          references: { full: `${repository}!41` },
        },
      ];
    if (route === `POST ${api}/issues`) {
      const input = (await request.json()) as Record<string, string>;
      const picked = (input.labels ?? "").split(",").filter(Boolean);
      issues.unshift(
        issue(13, input.title, {
          description: input.description,
          labels: nodes(...labels.nodes.filter((item) => picked.includes(item.title))),
          assignees: nodes(),
          author: { username: "sam" },
          createdAt: ago(0),
          updatedAt: ago(0),
        }),
      );
      return Response.json({ iid: 13, web_url: `${web}/issues/13` }, { status: 201 });
    }
  };
  return answer;
}
