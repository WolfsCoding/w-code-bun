import type { OriginCli } from "../origin";

// Stands in for the `origin` command, after the CLI and API reference of Cursor Origin. Numbers are
// text, "closed" holds what was merged, and only the search takes words and reviewers.
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const user = (handle: string) => ({
  user: { id: "user_" + handle, email: handle + "@acme.com", handle },
});

export function fakeOrigin(repository: string, email: string | null = "sam@acme.com") {
  const account = { email };
  const pull = (number: number, title: string, branch: string, more: object = {}) => ({
    number: String(number),
    state: "open",
    draft: false,
    merged: false,
    title,
    body: "Search now trims extra spaces and matches **tags** too.",
    head: { ref: branch, sha: "8c29a6c" + number },
    base: { ref: "main", sha: "b0" },
    author: user("maya") as object | undefined,
    createdAt: ago(900 - number),
    updatedAt: ago(300 - number),
    additions: "34",
    deletions: "9",
    changedFiles: "2",
    labels: [{ name: "bug", color: "#d9534f" }],
    version: { headSha: "8c29a6c" + number, potentialMergeCommit: { state: "prepared" } },
    ...more,
  });
  const pulls = [
    pull(41, "Match tags in project search", "search-tags"),
    pull(40, "Keep filters between projects", "filters", { draft: true, author: user("sam") }),
    pull(38, "Rename the activity feed", "feed", {
      author: { app: { id: "app_1", displayName: "Tidy" } },
      labels: [{ name: "bug" }, { name: "docs" }],
      version: { headSha: "8c29a6c38", potentialMergeCommit: { state: "merge_conflict" } },
    }),
    pull(35, "Drop the old index", "old-index", { state: "closed", merged: true, author: undefined }),
    pull(34, "Speed up the old index", "speed", { state: "closed", merged: true }),
    pull(33, "Try another index", "index", { state: "closed" }),
  ];
  const calls: string[][] = [];

  function answer(method: string, url: URL, input: Record<string, unknown>): unknown {
    const query = url.searchParams;
    const route = `${method} ${url.pathname.replace("/repos/" + repository, "")}`;
    const page = (found: typeof pulls, total?: number) => {
      // Two to a page, so that the next page is asked for.
      const start = Number(query.get("pageToken") ?? 0);
      const next = start + 2 < found.length ? String(start + 2) : "";
      return { pullRequests: found.slice(start, start + 2), nextPageToken: next, totalCount: total };
    };
    const inState = (item: (typeof pulls)[number], state: string | null) =>
      state === "all" || (state === "merged" ? item.merged : item.state === (state ?? "open"));
    const by = (item: (typeof pulls)[number], handle: string) =>
      JSON.stringify(item.author ?? {}).includes(`"${handle}@acme.com"`);
    switch (route) {
      case "GET ":
        return { name: "orbit", defaultBranch: "main" };
      case "GET /pulls": {
        const found = pulls.filter(
          (item) =>
            inState(item, query.get("state")) &&
            (!query.has("author") || by(item, query.get("author")!.split("@")[0])) &&
            (!query.has("head") || item.head.ref === query.get("head")) &&
            query.getAll("labels").every((name) => item.labels.some((label) => label.name === name)),
        );
        return page(query.get("direction") === "asc" ? found.toReversed() : found);
      }
      case "GET /search/pulls": {
        if (query.get("repo") !== repository) return;
        const q = query.get("q")!;
        const names = [...q.matchAll(/label:"([^"]+)"/g)].map((match) => match[1]);
        const words = q
          .replace(/[\w-]+:("[^"]*"|\S+)/g, "")
          .trim()
          .toLowerCase();
        const found = pulls.filter(
          (item) =>
            inState(item, /is:(\w+)/.exec(q)?.[1] ?? "all") &&
            (!q.includes("author:@me") || by(item, "sam")) &&
            (!q.includes("review-requested:@me") || item.number === "38") &&
            names.every((name) => item.labels.some((label) => label.name === name)) &&
            item.title.toLowerCase().includes(words),
        );
        return page(found, found.length);
      }
      case "POST /pulls": {
        const { title, body, head, base, draft } = input as Record<string, string>;
        const made = pull(42, title, head, {
          body,
          draft,
          base: { ref: base, sha: "b0" },
          author: user("sam"),
          updatedAt: ago(0),
        });
        pulls.unshift(made);
        return made;
      }
    }
    const checks = /^GET \/commits\/8c29a6c\d+\/check-runs$/.test(route);
    if (checks)
      return {
        checkRuns: [
          { name: "typecheck", status: "completed", conclusion: "success" },
          {
            name: "unit tests",
            status: "completed",
            conclusion: "timed_out",
            detailsUrl: "https://ci.acme.com/2",
          },
        ],
        nextPageToken: "",
      };
    const asked = pulls.find((item) => item.number === /\/pulls\/(\d+)/.exec(route)?.[1]);
    if (!asked) return;
    switch (route.replace(/\d+/, "N")) {
      case "GET /pulls/N":
        return asked;
      case "GET /pulls/N/requested_reviewers":
        return { users: [], groups: [], reviewers: [{ group: { id: "grp_1" } }] };
      case "GET /pulls/N/comments":
        return {
          comments: [
            { author: user("maya"), body: "Ready for another look.", createdAt: ago(50), thread: {} },
            {
              author: user("kai"),
              body: "Can we also cover empty input?",
              createdAt: ago(40),
              thread: { path: "src/search.ts", startLine: 8, endLine: 0, resolvedAt: ago(20) },
            },
          ],
        };
      case "GET /pulls/N/reviews":
        return {
          reviews: [
            { author: user("kai"), verdict: "request_changes", submittedAt: ago(40), dismissal: {} },
            { author: user("kai"), verdict: "approve", body: "Good now.", submittedAt: ago(9) },
          ],
        };
      case "GET /pulls/N/files":
        return query.has("pageToken")
          ? { files: [{ filename: "old/index.bin", additions: 0, deletions: 0, patch: "" }] }
          : {
              files: [
                {
                  filename: "src/search.ts",
                  additions: 2,
                  deletions: 1,
                  patch: query.has("excludePatch")
                    ? ""
                    : "@@ -7,2 +7,3 @@\n-  const term = query;\n+  const term = query.trim();\n+  if (!term) return [];\n }\n",
                },
              ],
              nextPageToken: "files-2",
            };
    }
  }

  const cli: OriginCli = async (args, input) => {
    calls.push(args);
    if (args[0] === "auth")
      return account.email
        ? { code: 0, out: JSON.stringify({ account }), error: "" }
        : { code: 1, out: "", error: "Error: not authenticated. Run origin auth login." };
    const method = args[args.indexOf("-X") + 1];
    const found = answer(
      method,
      new URL(args.at(-1)!, "https://api.cursor.com"),
      JSON.parse(input ?? "{}"),
    );
    return found
      ? { code: 0, out: JSON.stringify(found), error: "" }
      : {
          code: 1,
          out: JSON.stringify({ code: 5, message: "resource not found", details: [] }),
          error: "Error: HTTP 404: resource not found",
        };
  };
  return { cli, calls, account };
}
