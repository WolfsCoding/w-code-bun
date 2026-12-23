import type { Fake } from "./index";

// Answers follow https://developer.atlassian.com/cloud/bitbucket/rest and what public repositories
// answered without a sign-in. A pull request opened here is listed afterwards.
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString().replace("Z", "123+00:00");
const user = (nickname: string) => ({
  type: "user",
  nickname,
  display_name: nickname,
  uuid: `{${nickname}}`,
});
const vote = (nickname: string, state: string | null, minutes: number | null) => ({
  user: user(nickname),
  state,
  approved: state === "approved",
  participated_on: minutes && ago(minutes),
});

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
`;

export function fakeBitbucket(repository: string) {
  const pull = (id: number, title: string, branch: string, more: object = {}) => ({
    id,
    title,
    description: "Search now trims extra spaces and matches **tags** too.",
    state: "OPEN",
    draft: false,
    author: user("maya") as ReturnType<typeof user> | null,
    created_on: ago(900 - id),
    updated_on: ago(300 - id),
    comment_count: id % 7,
    source: {
      branch: { name: branch },
      commit: { hash: "8c29a6c1" },
      repository: { full_name: repository },
    },
    destination: { branch: { name: "main" } },
    reviewers: [] as ReturnType<typeof user>[],
    participants: [] as ReturnType<typeof vote>[],
    ...more,
  });
  const pulls = [
    pull(41, "Match tags in project search", "search-tags", {
      updated_on: ago(6),
      reviewers: [user("kai")],
      participants: [vote("kai", "approved", 9)],
    }),
    pull(40, "Keep filters between projects", "filters", { draft: true, author: user("sam") }),
    pull(38, 'Rename the "activity" feed', "feed", {
      reviewers: [user("sam"), user("kai")],
      participants: [vote("kai", "changes_requested", 30), vote("sam", null, null)],
    }),
    pull(36, "Try another index", "index", { state: "SUPERSEDED" }),
    pull(35, "Drop the old search index", "old-index", { state: "MERGED", author: null }),
  ];
  type Pull = (typeof pulls)[number];
  /** Reads the few forms of Bitbucket's query language that the app writes. */
  const holds = (item: Pull, term: string): boolean => {
    if (term.startsWith("("))
      return term
        .slice(1, -1)
        .split(" OR ")
        .some((part) => holds(item, part));
    const [, field, operator, value] = /^(\S+) (=|~) (.+)$/.exec(term)!;
    const wanted = value.startsWith('"') ? JSON.parse(value) : value;
    const found: Record<string, unknown[]> = {
      id: [String(item.id)],
      state: [item.state],
      title: [item.title],
      description: [item.description],
      "author.uuid": [item.author?.uuid],
      "reviewers.uuid": item.reviewers.map(({ uuid }) => uuid),
      "source.branch.name": [item.source.branch.name],
      "source.repository.full_name": [item.source.repository.full_name],
    };
    return found[field].some((has) =>
      operator === "="
        ? has === wanted
        : String(has).toLowerCase().includes(String(wanted).toLowerCase()),
    );
  };

  const answer: Fake = async (request, url) => {
    const root = `/2.0/repositories/${repository}`;
    const route = `${request.method} ${url.pathname.replace(root, "")}`;
    const query = url.searchParams;
    if (route === "GET /2.0/user") return user("sam");
    if (route === "GET ") return { full_name: repository, mainbranch: { type: "branch", name: "main" } };
    if (route === "GET /pullrequests") {
      const terms = query.get("q")!.split(" AND ");
      const found = pulls.filter((item) => terms.every((term) => holds(item, term)));
      return { values: found, size: found.length, page: 1, pagelen: 50 };
    }
    if (route === "POST /pullrequests") {
      const input = (await request.json()) as Pull;
      if (!input.source?.branch.name || !input.destination?.branch.name)
        return Response.json(
          { type: "error", error: { message: "source is required" } },
          { status: 400 },
        );
      const { title, description, draft } = input;
      const made = pull(42, title, input.source.branch.name, {
        description,
        draft,
        author: user("sam"),
        updated_on: ago(0),
      });
      pulls.unshift(made);
      return Response.json(made, { status: 201 });
    }
    const item = pulls.find(({ id }) => id === Number(/\/pullrequests\/(\d+)/.exec(route)?.[1]));
    const comment = (id: number, author: string, minutes: number, raw: string, more: object = {}) => ({
      id,
      content: { raw },
      user: user(author),
      created_on: ago(minutes),
      deleted: false,
      pending: false,
      ...more,
    });
    if (route === "GET /diff/orbit:8c29a6c1") return new Response(diff);
    if (!item) return;
    switch (route.replace(/\d+/, "N")) {
      case "GET /pullrequests/N":
        return item;
      case "GET /pullrequests/N/comments":
        return {
          values: [
            comment(1, "maya", 60, "", { deleted: true }),
            comment(2, "kai", 40, "Can we also cover empty input?", {
              inline: { path: "src/search.ts", from: null, to: 8 },
              resolution: { type: "comment_resolution" },
            }),
            comment(3, "maya", 35, "Covered now.", {
              parent: { id: 2 },
              inline: { path: "src/search.ts", from: null, to: 8 },
            }),
          ],
        };
      case "GET /pullrequests/N/statuses":
        return {
          values: [
            { key: "1", name: "typecheck", state: "SUCCESSFUL", url: "https://ci.acme.com/1" },
            { key: "2", name: "", state: "FAILED", url: "javascript:alert(1)" },
          ],
        };
      case "GET /pullrequests/N/diffstat":
        return query.get("page") === "1"
          ? {
              values: [{ lines_added: 30, lines_removed: 9 }],
              next: url.href.replace("page=1", "page=2"),
            }
          : { values: [{ lines_added: 4, lines_removed: 0 }] };
      case "GET /pullrequests/N/conflicts":
        return { values: [{ type: "file_conflict", path: "src/search.ts" }] };
      // The diff is at an address of its own.
      case "GET /pullrequests/N/diff":
        return new Response(null, {
          status: 302,
          headers: { location: `${url.origin}${root}/diff/orbit:8c29a6c1` },
        });
    }
  };
  return answer;
}
