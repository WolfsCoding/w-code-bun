import type { Fake } from "./index";

// Answers follow https://source.tanstack.com/llms.txt and what it answered for tanstack/query without
// a sign-in. Like it, this takes one label, lists the newest first and counts merged as closed.
const ago = (minutes: number) => Date.now() - minutes * 60_000;
const missing = Response.json.bind(null, { error: "Not found" }, { status: 404 });

const patch = `diff --git a/src/search.ts b/src/search.ts
--- a/src/search.ts
+++ b/src/search.ts
@@ -7,3 +7,4 @@ export function search(query: string) {
-  const term = query.toLowerCase();
+  const term = query.trim().toLowerCase();
+  if (!term) return projects.slice(0, limit);
   return projects;
 }
diff --git a/old/index.bin b/old/index.bin
deleted file mode 100644
Binary files a/old/index.bin and /dev/null differ
`;

export function fakeTanstack(repository: string) {
  const labels = [
    { name: "bug", color: "d9534f", description: null },
    { name: "docs", color: "5cb85c", description: null },
  ];
  const item = (number: number, title: string, more: object = {}) => ({
    number,
    title,
    state: "open",
    moderation: "visible",
    author: "maya" as string | null,
    labels: ["bug"],
    assignees: ["sam"],
    comments: 1,
    createdAt: ago(900 - number),
    updatedAt: ago(300 - number),
    closedAt: null as number | null,
    body: "Clearing the query leaves the keyboard **without a focus target**.",
    ...more,
  });
  const pull = (number: number, title: string, branch: string, more: object = {}) => ({
    ...item(number, title, { body: "Search now trims extra spaces and matches **tags** too." }),
    base: "main",
    head: branch,
    githubHeadLabel: null as string | null,
    headSha: "8c29a6c" + number,
    draft: false,
    mergeable: true,
    changedFiles: 2,
    reviewRequests: [] as string[],
    buckets: { conflicts: false },
    ...more,
  });
  const pulls = [
    pull(41, "Match tags in project search", "search-tags"),
    pull(40, "Keep filters between projects", "refs/pull/40/head", {
      author: "sam",
      draft: true,
      githubHeadLabel: "filters",
    }),
    pull(38, "Rename the activity feed", "feed", {
      reviewRequests: ["sam"],
      labels: ["bug", "docs"],
      buckets: { conflicts: true },
    }),
    pull(37, "Buy cheap watches", "spam", { moderation: "held" }),
    pull(36, "Try another index", "index", { state: "closed" }),
    pull(35, "Drop the old search index", "old-index", { state: "merged", author: null }),
  ];
  const issues = [
    item(12, "Focus gets lost after clearing search"),
    item(9, "Document the search syntax", { labels: ["docs"], assignees: [] }),
    item(4, "Links break with spaces", { state: "closed", closedAt: ago(90) }),
  ];
  const said = (id: number, author: string, minutes: number, comment: string, more: object = {}) => ({
    id,
    comment,
    author,
    moderation: "visible",
    at: ago(minutes),
    review: null,
    ...more,
  });

  const added: (ReturnType<typeof said> & { issue: number })[] = [];

  const answer: Fake = async (request, url) => {
    const query = url.searchParams;
    const route = `${request.method} ${url.pathname.replace(`/api/v1/repos/${repository}`, "")}`;
    const number = Number(/\/(\d+)/.exec(route)?.[1]);
    const list = (all: (ReturnType<typeof item> & Partial<ReturnType<typeof pull>>)[]) => {
      const is = (key: string, value: string | null) =>
        !query.has(key) || value === query.get(key)?.replace("@me", "sam");
      const words = query.get("query")?.toLowerCase() ?? "";
      const found = all.filter(
        (one) =>
          (query.get("state") === "all" || (one.state === "open") === (query.get("state") === "open")) &&
          (one.title.toLowerCase().includes(words) || String(one.number) === words) &&
          (!query.has("label") || one.labels.includes(query.get("label")!)) &&
          is("author", one.author) &&
          (!query.has("assignee") || one.assignees.some((name) => is("assignee", name))) &&
          (!query.has("mention") || one.number === 9) &&
          (!one.head ||
            (is("head", one.githubHeadLabel ?? one.head) &&
              (!query.has("reviewRequested") ||
                one.reviewRequests?.some((name) => is("reviewRequested", name))))),
      );
      // Two to a page, so that the next page is asked for.
      const start = found.findIndex((one) => String(one.number) === query.get("cursor")) + 1;
      const items = found.slice(start, start + 2);
      return { items, next: start + 2 < found.length ? String(items.at(-1)?.number) : null };
    };
    switch (route.replace(/\d+/, "N")) {
      case "GET /api/vN/user":
        return { username: "sam", displayName: "Sam" };
      case "GET ":
        return { name: "orbit", defaultBranch: "main" };
      case "GET /labels":
        return labels;
      case "GET /assignees":
        return ["sam", "kai", "maya"].map((username) => ({ username, displayName: username }));
      case "GET /pulls":
        return list(pulls);
      case "GET /issues":
        return list(issues);
      case "GET /check-runs": {
        const run = (name: string, status: string, conclusion: string | null, view = "full") => ({
          view,
          name,
          status,
          conclusion,
          url: "https://source.tanstack.com/@team/orbit/actions/1",
        });
        return [
          run("typecheck", "completed", "success"),
          run("unit tests", "completed", "failure"),
          run("unit tests", "completed", "success", "superseded"),
        ];
      }
      case "POST /pulls": {
        const input = (await request.json()) as Record<string, string> & { draft: boolean };
        const { title, body, head, base, draft } = input;
        const made = pull(42, title, head, { body, base, draft, author: "sam", updatedAt: ago(0) });
        pulls.unshift(made);
        return Response.json(made, { status: 201 });
      }
      case "POST /issues": {
        const input = (await request.json()) as { title: string; body: string };
        const made = item(13, input.title, {
          body: input.body,
          author: "sam",
          labels: [],
          assignees: [],
          updatedAt: ago(0),
        });
        issues.unshift(made);
        return Response.json({ number: 13, notice: null }, { status: 201 });
      }
      case "POST /issues/N/labels": {
        const issue = issues.find((one) => one.number === number);
        if (!issue) return missing();
        issue.labels = ((await request.json()) as { labels: string[] }).labels;
        return { labels: issue.labels };
      }
    }
    const asked = pulls.find((one) => one.number === number);
    if (asked)
      switch (route.replace(/\d+/, "N")) {
        case "GET /pulls/N":
          return asked;
        case "GET /pulls/N/files":
          return {
            files: [
              { path: "src/search.ts", additions: 2, deletions: 1 },
              { path: "old/index.bin", additions: 0, deletions: 0 },
            ],
          };
        case "GET /pulls/N/diff":
          return { patch, available: true, tooLarge: null, truncated: false };
        case "GET /pulls/N/comments":
          return [
            {
              id: 2,
              path: "src/search.ts",
              side: "new",
              line: 8,
              resolved: true,
              comments: [said(2, "kai", 40, "Can we also cover empty input?")],
            },
          ];
        case "GET /issues/N":
          return query.has("cursor")
            ? {
                ...asked,
                kind: "pull",
                timeline: [said(7, "kai", 9, "Good now.", { review: "approved" })],
                next: null,
              }
            : {
                ...asked,
                kind: "pull",
                timeline: [
                  { event: "labeled", actor: "maya", at: ago(60) },
                  said(1, "maya", 50, "Ready for another look."),
                  said(2, "kai", 40, "Can we also cover empty input?", { path: "src/search.ts" }),
                  said(3, "kai", 40, "", { review: "changes_requested" }),
                  said(4, "bot", 30, "Buy cheap watches", { moderation: "held" }),
                ],
                next: "4",
              };
      }
    const issue = issues.find((one) => one.number === number);
    if (issue && request.method !== "GET") {
      const input = (await request.json()) as any;
      if (route.endsWith("/comments")) {
        added.push({ ...said(90 + added.length, "sam", 0, input.body), issue: number });
        return Response.json({ id: added.at(-1)!.id }, { status: 201 });
      }
      Object.assign(issue, input, { updatedAt: ago(0) });
      if (input.state) issue.closedAt = input.state === "closed" ? ago(0) : null;
      return { number };
    }
    if (issue && route === `GET /issues/${number}`)
      return {
        ...issue,
        kind: "issue",
        timeline: [
          { event: "closed", actor: "maya", at: ago(70) },
          { event: "reopened", actor: "maya", at: ago(69) },
          { event: "head_updated", actor: "maya", at: ago(68) },
          said(3, "maya", 30, "I can reproduce this with the keyboard alone."),
          ...added.filter((entry) => entry.issue === number),
        ],
        next: null,
        fixedBy: [{ number: 41, title: "Match tags in project search", state: "open" }],
      };
    return missing();
  };
  return answer;
}
