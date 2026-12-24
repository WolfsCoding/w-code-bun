import type { Fake } from "./index";

// Answers follow https://codeberg.org/api/swagger and what codeberg.org answered without a sign-in.
// Like it, this ignores a label it does not know and takes several as "any of". What is opened here
// is listed afterwards.
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, "+00:00");
const user = (login: string) => ({ login });

const diff = `diff --git a/src/search.ts b/src/search.ts
index 1f2..3c4 100644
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

export function fakeForgejo(repository: string, site = "https://code.acme.com") {
  const web = `${site}/${repository}`;
  const labels = [
    { id: 3, name: "bug", color: "d9534f" },
    { id: 5, name: "docs", color: "5cb85c" },
  ];
  const pull = (number: number, title: string, branch: string, more: object = {}) => ({
    number,
    title,
    body: "Search now trims extra spaces and matches **tags** too.",
    state: "open",
    draft: title.startsWith("WIP: "),
    merged: false,
    user: user("maya") as { login: string } | null,
    labels: [labels[0]],
    assignees: [user("maya")],
    requested_reviewers: null as { login: string }[] | null,
    comments: 1,
    additions: 34,
    deletions: 9,
    changed_files: 2,
    created_at: ago(900 - number),
    updated_at: ago(300 - number),
    closed_at: null,
    base: { ref: "main" },
    head: { ref: branch, sha: "8c29a6c" + number, repo: { full_name: repository } },
    ...more,
  });
  const pulls = [
    pull(41, "Match tags in project search", "search-tags", { updated_at: ago(6) }),
    pull(40, "WIP: Keep filters between projects", "filters", { user: user("sam") }),
    pull(38, "Rename the activity feed", "feed", { requested_reviewers: [user("sam")] }),
    pull(36, "Try another index", "index", { state: "closed" }),
    pull(35, "Drop the old search index", "old-index", { state: "closed", merged: true, user: null }),
  ];
  const issue = (number: number, title: string, more: object = {}) => ({
    number,
    title,
    body: "Clearing the query leaves the keyboard **without a focus target**.",
    state: "open",
    user: user("kai"),
    labels: [labels[0]],
    assignees: [user("sam")] as { login: string }[] | null,
    comments: 1,
    created_at: ago(5000 - number),
    updated_at: ago(400 - number),
    closed_at: null,
    pull_request: null,
    is_locked: false,
    ...more,
  });
  const added: (ReturnType<typeof comment> & { issue: number })[] = [];
  const issues = [
    issue(12, "Focus gets lost after clearing search"),
    issue(9, "Document the search syntax", { labels: [labels[1]], assignees: null }),
    issue(4, "Links break with spaces", { state: "closed", closed_at: ago(90) }),
  ];
  const comment = (id: number, author: string, minutes: number, body: string, more: object = {}) => ({
    id,
    body,
    user: user(author),
    created_at: ago(minutes),
    html_url: `${web}/issues/12#issuecomment-${id}`,
    ...more,
  });
  const asIssue = ({ draft, merged, head: _, ...item }: ReturnType<typeof pull>) => ({
    ...item,
    repository: { full_name: repository },
    pull_request: { merged, draft },
  });

  const answer: Fake = async (request, url) => {
    const query = url.searchParams;
    const api = `/api/v1/repos/${repository}`;
    const route = `${request.method} ${url.pathname.replace(api, "")}`;
    const number = Number(/\/(\d+)/.exec(route)?.[1]);
    if (route === "GET /api/v1/user") return user("sam");
    if (route === "GET ")
      return {
        full_name: repository,
        default_branch: "main",
        archived: false,
        permissions: { admin: false, push: true, pull: true },
      };
    if (route === "GET /labels") return labels;
    if (route === "GET /assignees") return ["sam", "kai", "maya"].map(user);
    if (route === "GET /issues" || route === "GET /api/v1/repos/issues/search") {
      const all = [
        ...pulls
          .filter((item) => !query.has("review_requested") || item.requested_reviewers)
          .map(asIssue),
        ...issues,
      ];
      const words = query.get("q")?.toLowerCase() ?? "";
      const named = labels.filter(({ name }) => query.get("labels")?.split(",").includes(name));
      const found = all.filter(
        (item) =>
          !!item.pull_request === (query.get("type") === "pulls") &&
          (query.get("state") === "all" || item.state === query.get("state")) &&
          item.title.toLowerCase().includes(words) &&
          (!named.length || item.labels.some((label) => named.includes(label))) &&
          (!query.has("created_by") || item.user?.login === query.get("created_by")) &&
          (!query.has("assigned_by") ||
            item.assignees?.some(({ login }) => login === query.get("assigned_by"))),
      );
      // Two to a page, so that the next page is asked for.
      const start = (Number(query.get("page")) - 1) * 2;
      const more = start + 2 < found.length;
      return Response.json(found.slice(start, start + 2), {
        headers: {
          "x-total-count": String(found.length),
          ...(more && { link: `<${url.href}>; rel="next",<${url.href}>; rel="last"` }),
        },
      });
    }
    const item = pulls.find((other) => other.number === number);
    if (route === "GET /pulls") return pulls.filter((other) => other.state === "open");
    if (route === "POST /pulls") {
      const input = (await request.json()) as Record<string, string>;
      if (pulls.some(({ head, state }) => head.ref === input.head && state === "open"))
        return Response.json(
          { message: "pull request already exists for these targets" },
          { status: 409 },
        );
      const made = pull(42, input.title, input.head, {
        body: input.body,
        base: { ref: input.base },
        user: user("sam"),
        updated_at: ago(0),
      });
      pulls.unshift(made);
      return Response.json(made, { status: 201 });
    }
    if (route === "POST /issues") {
      const input = (await request.json()) as { title: string; body: string; labels: number[] };
      const made = issue(13, input.title, {
        body: input.body,
        labels: labels.filter(({ id }) => input.labels.includes(id)),
        assignees: null,
        user: user("sam"),
        updated_at: ago(0),
      });
      issues.unshift(made);
      return Response.json(made, { status: 201 });
    }
    if (item)
      switch (route.replace(/\d+/, "N")) {
        case "GET /pulls/N":
          return item;
        case "GET /issues/N":
          return asIssue(item);
        case "GET /pulls/N.diff":
          return new Response(diff);
        case "GET /issues/N/comments":
          return [comment(1, "maya", 50, "Ready for another look.")];
        case "GET /pulls/N/reviews":
          return [
            {
              ...comment(7, "kai", 40, ""),
              state: "REQUEST_CHANGES",
              submitted_at: ago(40),
              comments_count: 1,
            },
            {
              ...comment(8, "kai", 9, "Good now."),
              state: "APPROVED",
              submitted_at: ago(9),
              comments_count: 0,
            },
          ];
        case "GET /pulls/N/reviews/7/comments":
          return [
            comment(2, "kai", 40, "Can we also cover empty input?", {
              path: "src/search.ts",
              position: 8,
              original_position: 0,
              resolver: user("maya"),
            }),
          ];
      }
    if (route.startsWith("GET /statuses/8c29a6c"))
      return [
        { context: "unit tests", status: "failure", target_url: `/${repository}/actions/runs/2` },
        { context: "typecheck", status: "success", target_url: `${web}/actions/runs/1` },
        { context: "unit tests", status: "pending", target_url: `/${repository}/actions/runs/1` },
      ];
    const opened = issues.find((other) => other.number === number);
    if (opened)
      switch (route.replace(/\d+/, "N")) {
        case "GET /issues/N":
          return opened;
        case "GET /issues/N/comments":
          return [
            comment(3, "maya", 30, "I can reproduce this with the keyboard alone."),
            ...added.filter((item) => item.issue === number),
          ];
        case "POST /issues/N/comments": {
          const { body } = (await request.json()) as { body: string };
          added.push({ ...comment(90 + added.length, "sam", 0, body), issue: number });
          opened.comments++;
          return Response.json(added.at(-1), { status: 201 });
        }
        case "PUT /issues/N/labels": {
          const { labels: ids } = (await request.json()) as { labels: number[] };
          opened.labels = labels.filter(({ id }) => ids.includes(id));
          return opened.labels;
        }
        case "PATCH /issues/N": {
          const input = (await request.json()) as { state?: string; assignees?: string[] };
          Object.assign(opened, input, {
            updated_at: ago(0),
            ...(input.assignees && { assignees: input.assignees.map(user) }),
            ...(input.state && { closed_at: input.state === "closed" ? ago(0) : null }),
          });
          return Response.json(opened, { status: 201 });
        }
        case "GET /issues/N/reactions":
          return ["+1", "+1", "heart"].map((content) => ({ content, user: user("kai") }));
        case "GET /issues/N/timeline": {
          const entry = (id: number, type: string, more: object) => ({
            id,
            type,
            user: user("maya"),
            created_at: ago(80 - id),
            body: "",
            ...more,
          });
          return [
            entry(1, "label", { body: "1", label: labels[0] }),
            null,
            entry(2, "pull_ref", {
              ref_issue: {
                number: 41,
                title: "Match tags in project search",
                html_url: `${web}/pulls/41`,
                repository: { full_name: repository },
                pull_request: { merged: false },
              },
            }),
            entry(3, "comment", { body: "I can reproduce this with the keyboard alone." }),
          ];
        }
      }
  };
  return answer;
}
