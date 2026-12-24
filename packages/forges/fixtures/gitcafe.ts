import type { Fake } from "./index";

// Answers follow https://git.cafe/api/openapi/json and what git.cafe answered for theo/t3code without
// a sign-in. Like it, this filters by ids, takes several labels as "any of" and refuses other orders.
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const local = (handle: string) => ({ kind: "local", actorId: "act_" + handle, handle });
const github = (login: string) => ({ kind: "github", actorId: "act_" + login, login });
const person = (handle: string) => ({ id: "act_" + handle, actor: local(handle) });
const refused = (detail: string, status = 400) =>
  Response.json({ title: "Invalid request", status, detail }, { status });

export function fakeGitcafe(repository: string) {
  const labels = [
    { id: "label_bug", name: "bug", color: "#d9534f" },
    { id: "label_docs", name: "docs", color: null },
  ];
  const pull = (number: number, title: string, branch: string, more: object = {}) => ({
    number,
    title,
    description: "Search now trims extra spaces and matches **tags** too.",
    state: "open",
    draft: false,
    author: local("maya") as { actorId: string },
    sourceBranch: branch,
    targetBranch: "main",
    headOid: "8c29a6c" + number,
    updatedAt: ago(300 - number),
    version: 3,
    labels: [labels[0]],
    reviewers: [] as { actor: { actorId: string } }[],
    reviewVerdicts: { items: [] as object[], truncated: false },
    providerConflictCheck: null as { state: string } | null,
    sourceRepo: null,
    isCrossFork: false,
    ...more,
  });
  const pulls = [
    pull(41, "Match tags in project search", "search-tags", {
      reviewVerdicts: { items: [{ reviewer: local("kai"), verdict: "approve" }], truncated: false },
    }),
    pull(40, "Keep filters between projects", "filters", { draft: true, author: local("sam") }),
    pull(38, "Rename the activity feed", "feed", {
      reviewers: [person("sam")],
      labels,
      author: github("kai-gh"),
      providerConflictCheck: { state: "conflicting" },
    }),
    pull(36, "Try another index", "index", { state: "closed" }),
    pull(35, "Drop the old search index", "old-index", {
      state: "merged",
      author: { kind: "unavailable", actorId: "act_gone" },
    }),
  ];
  const issue = (number: number, title: string, more: object = {}) => ({
    number,
    title,
    description: "Clearing the query leaves the keyboard **without a focus target**.",
    stateType: "unstarted",
    author: local("kai"),
    createdAt: ago(5000 - number),
    updatedAt: ago(400 - number),
    closedAt: null,
    labels: [labels[0]],
    assignees: [person("sam")],
    reactionCounts: { items: [{ emojiKind: "unicode", emojiValue: "❤️", count: 2 }] },
    version: 5,
    capabilities: {
      edit: true,
      comment: true,
      close: true,
      reopen: true,
      manageAssignees: true,
      manageLabels: true,
    },
    ...more,
  });
  const issues = [
    issue(12, "Focus gets lost after clearing search"),
    issue(9, "Document the search syntax", {
      labels: [labels[1]],
      assignees: [],
      capabilities: { comment: true },
    }),
    issue(4, "Links break with spaces", { stateType: "canceled", closedAt: ago(90) }),
  ];
  const comment = (id: string, author: object, minutes: number, body: string, more: object = {}) => ({
    id,
    threadId: id,
    author,
    body,
    createdAt: ago(minutes),
    path: null,
    line: null,
    resolvedAt: null,
    ...more,
  });
  const added: (ReturnType<typeof comment> & { issue: number })[] = [];
  const list = (items: object[]) => ({ items, next: null });
  const line = (origin: string, content: string) => ({ origin, content });

  const answer: Fake = async (request, url) => {
    const query = url.searchParams;
    const ids = (key: string): unknown[] | undefined =>
      query.has(key) ? JSON.parse(query.get(key)!) : undefined;
    const route = `${request.method} ${url.pathname.replace(`/api/repos/${repository}`, "")}`;
    const number = Number(/\/(\d+)/.exec(route)?.[1]);
    const input = request.method === "GET" ? {} : await request.json();
    switch (route) {
      case "GET /api/auth/principal":
        return { actorId: "act_sam", handle: "sam" };
      case "GET ":
        return { id: "repo_1", name: "orbit", defaultBranch: "main" };
      case "GET /labels":
        return list(labels);
      case "GET /issues/assignee-candidates":
        return list(["sam", "kai", "maya"].map(person));
      case "GET /pulls": {
        if (!["newest", "oldest"].includes(query.get("sort") ?? "newest"))
          return refused("The request does not match the expected contract at query.sort.");
        const found = pulls.filter(
          (item) =>
            (!query.has("state") || item.state === query.get("state")) &&
            item.title.toLowerCase().includes(query.get("q")?.toLowerCase() ?? "") &&
            (ids("labels")?.some((id) => item.labels.some((label) => label.id === id)) ?? true) &&
            (ids("authors")?.includes(item.author.actorId) ?? true) &&
            (ids("reviewers")?.some((id) => item.reviewers.some(({ actor }) => actor.actorId === id)) ??
              true) &&
            (ids("sourceBranches")?.includes(item.sourceBranch) ?? true) &&
            (ids("crossForkValues")?.includes(item.isCrossFork) ?? true),
        );
        if (query.get("sort") === "oldest") found.reverse();
        // Two to a page, so that the next page is asked for.
        const start = Number(query.get("after") ?? 0);
        const next = start + 2 < found.length ? String(start + 2) : null;
        return { items: found.slice(start, start + 2), next };
      }
      case "POST /pulls": {
        if (input.repo !== "repo_1") return refused("Unknown repository.", 404);
        const made = pull(42, input.title, input.source, {
          description: input.description,
          targetBranch: input.target,
          author: local("sam"),
          updatedAt: ago(0),
        });
        pulls.unshift(made);
        return Response.json(made, { status: 201 });
      }
      case "GET /issues/":
        return {
          ...list(
            issues.filter(
              (item) =>
                (!query.has("statuses") ||
                  (item.stateType === "canceled") === (query.get("statuses") === "closed")) &&
                item.title.toLowerCase().includes(query.get("q")?.toLowerCase() ?? "") &&
                (!query.has("labels") ||
                  item.labels.some((label) => label.id === query.get("labels"))) &&
                (!query.has("author") || item.author.actorId === query.get("author")) &&
                (!query.has("assignee") ||
                  item.assignees.some(({ id }) => id === query.get("assignee"))),
            ),
          ),
          total: issues.length,
        };
      case "POST /issues/": {
        const made = issue(13, input.title, {
          description: input.description,
          labels: labels.filter(({ id }) => input.labelIds.includes(id)),
          assignees: [],
          author: local("sam"),
          updatedAt: ago(0),
        });
        issues.unshift(made);
        return Response.json(made, { status: 201 });
      }
    }
    const asked = pulls.find((item) => item.number === number);
    if (asked)
      switch (route.replace(/\d+/, "N")) {
        case "GET /pulls/N": {
          const { labels: _, reviewers: __, reviewVerdicts: ___, ...detail } = asked;
          return detail;
        }
        case "GET /pulls/N/labels":
          return list(asked.labels);
        case "GET /pulls/N/reviewers":
          return list(asked.reviewers);
        case "GET /pulls/N/assignees":
          return list([person("maya")]);
        case "POST /pulls/N/draft":
          if (input.expectedVersion !== asked.version) return refused("Changed since.", 409);
          asked.draft = true;
          return { version: ++asked.version };
        case "GET /pulls/N/status":
          return {
            merge: { conflicts: asked.providerConflictCheck?.state ?? "none" },
            checks: {
              contexts: [
                { context: "typecheck", state: "success", url: "https://git.cafe/runs/1" },
                { context: "unit tests", state: "failure", url: "https://git.cafe/runs/2" },
                { context: "preview", state: "success", skipped: true },
              ],
            },
          };
        case "GET /pulls/N/comments":
          return list([
            comment("c1", local("maya"), 50, "Ready for another look."),
            comment("c2", github("kai-gh"), 40, "Can we also cover empty input?", {
              path: "src/search.ts",
              line: 8,
              side: "right",
              resolvedAt: ago(20),
            }),
          ]);
        case "GET /pulls/N/reviews":
          return list([
            { ...comment("r1", local("kai"), 40, ""), verdict: "request_changes", dismissedAt: null },
            { ...comment("r2", local("kai"), 9, "Good now."), verdict: "approve", dismissedAt: null },
          ]);
        case "GET /pulls/N/changes":
          return list([
            { path: "src/search.ts", status: "modified" },
            { path: "old/index.bin", status: "deleted" },
          ]);
        case "POST /pulls/N/diff-files":
          if (input.expectedVersion !== asked.version) return refused("Changed since.", 409);
          return {
            items: [
              {
                path: "src/search.ts",
                additions: 2,
                deletions: 1,
                hunks: [
                  {
                    oldStart: 7,
                    oldLines: 2,
                    newStart: 7,
                    newLines: 3,
                    lines: [
                      line("-", "  const term = query.toLowerCase();\n"),
                      line("+", "  const term = query.trim().toLowerCase();\n"),
                      line("+", "  if (!term) return projects.slice(0, limit);\n"),
                      line(" ", "}"),
                      line("=", "\n\\ No newline at end of file\n"),
                    ],
                  },
                ],
              },
              { path: "old/index.bin", additions: 0, deletions: 0, binary: true },
            ].filter(({ path }) => input.paths.includes(path)),
          };
      }
    const opened = issues.find((item) => item.number === number);
    if (opened && request.method !== "GET") {
      if (route.endsWith("/comments/")) {
        added.push({ ...comment("i9" + added.length, local("sam"), 0, input.body), issue: number });
        return Response.json(added.at(-1), { status: 201 });
      }
      const { expectedVersion, ...change } = input;
      if (expectedVersion !== opened.version) return refused("The issue changed since.", 409);
      const people = ["sam", "kai", "maya"].map(person);
      if (route.endsWith("/close")) opened.stateType = change.state;
      else if (route.endsWith("/reopen")) opened.stateType = "unstarted";
      else if (route.endsWith("/labels"))
        opened.labels = labels.filter(({ id }) => change.labelIds.includes(id));
      else if (route.endsWith("/assignees"))
        opened.assignees = people.filter(({ id }) => change.actorIds.includes(id));
      else Object.assign(opened, change);
      opened.version++;
      return opened;
    }
    if (opened)
      switch (route.replace(/\d+/, "N")) {
        case "GET /issues/N":
          return opened;
        case "GET /issues/N/comments/":
          return list([
            comment("i1", local("maya"), 30, "I can reproduce this with the keyboard alone."),
            ...added.filter((item) => item.issue === number),
          ]);
        case "GET /issues/N/links/":
          return list([{ number: 41, title: "Match tags in project search", state: "open" }]);
      }
  };
  return answer;
}
