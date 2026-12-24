import type { Fake } from "./index";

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

export function fakeGitlab(repository: string, site = "https://git.acme.com") {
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
    }),
    mergeRequest(40, "Draft: Keep filters between projects", {
      draft: true,
      author: { username: "sam" },
      headPipeline: { status: "RUNNING" },
    }),
    mergeRequest(38, "Rename the activity feed", {
      reviewers: nodes({
        username: "sam",
        mergeRequestInteraction: { reviewState: "REQUESTED_CHANGES" },
      }),
      conflicts: true,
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
  const discussions = {
    pageInfo: page,
    ...nodes(
      {
        resolvable: false,
        resolved: false,
        notes: {
          pageInfo: page,
          ...nodes(note("kai", 9, "approved this merge request", { system: true })),
        },
      },
      {
        resolvable: false,
        resolved: false,
        notes: { pageInfo: page, ...nodes(note("maya", 50, "added 2 commits", { system: true })) },
      },
      {
        resolvable: true,
        resolved: true,
        notes: {
          pageInfo: page,
          ...nodes(
            note("kai", 40, "Can we also cover empty input?", {
              position: {
                newPath: "src/search.ts",
                oldPath: "src/search.ts",
                newLine: 8,
                oldLine: null,
              },
            }),
          ),
        },
      },
    ),
  };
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
      if (v.path !== repository) return { data: { project: null } };
      if (query.includes("mergeRequests(")) {
        const found = requests.filter(
          (item) =>
            matches(item, v) &&
            (!v.reviewer || JSON.stringify(item.reviewers).includes(`"${v.reviewer}"`)),
        );
        return {
          data: {
            project: { mergeRequests: { count: found.length, pageInfo: page, ...nodes(...found) } },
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
          discussions,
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
    if (route === `GET ${api}`) return { id: 7, default_branch: "main" };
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
