import type { Fake } from "./index";

// Answers follow https://learn.microsoft.com/rest/api/azure/devops, version 7.1. No public project
// with pull requests was found to compare them with. What is opened here is listed afterwards.
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString().replace("Z", "0118Z");
const person = (name: string) => ({
  id: `id-${name.toLowerCase()}`,
  displayName: name,
  uniqueName: name.toLowerCase() + "@acme.com",
});
const value = <T>(...items: T[]) => ({ count: items.length, value: items });

const before = `export function search(query: string) {
  const term = query.toLowerCase();
  return projects.filter((project) => project.includes(term));
}
`;
const after = before.replace(
  "query.toLowerCase();",
  "query.trim().toLowerCase();\n  if (!term) return projects;",
);

/** `strategies` are the settings of the policy that limits how the base branch is merged into. */
export function fakeAzure(
  project: string,
  name: string,
  organization = "acme",
  strategies: object = { allowNoFastForward: true, allowSquash: true, allowRebase: true },
) {
  const site = `https://dev.azure.com/${organization}`;
  const repository = { id: "r-1", name, project: { id: "p-1", name: project } };
  const pull = (pullRequestId: number, title: string, branch: string, more: object = {}) => ({
    pullRequestId,
    title,
    description: "Search now trims extra spaces and matches **tags** too.",
    status: "active",
    isDraft: false,
    createdBy: person("Maya"),
    creationDate: ago(300 - pullRequestId),
    sourceRefName: "refs/heads/" + branch,
    targetRefName: "refs/heads/main",
    mergeStatus: "succeeded",
    lastMergeSourceCommit: { commitId: "8c29a6c1" },
    reviewers: [] as (ReturnType<typeof person> & { vote: number })[],
    autoCompleteSetBy: undefined as { id: string } | undefined,
    completionOptions: { deleteSourceBranch: true } as Record<string, unknown>,
    mergeFailureMessage: "",
    labels: [{ id: "l-1", name: "search", active: true }],
    repository,
    ...more,
  });
  const pulls = [
    pull(41, "Match tags in project search", "search-tags", {
      creationDate: ago(6),
      reviewers: [{ ...person("Kai"), vote: 10 }],
    }),
    pull(40, "Keep filters between projects", "filters", { isDraft: true, createdBy: person("Sam") }),
    pull(38, "Rename the activity feed", "feed", {
      mergeStatus: "conflicts",
      reviewers: [
        { ...person("Sam"), vote: 0 },
        { ...person("Kai"), vote: -5 },
      ],
    }),
    pull(36, "Try another index", "index", { status: "abandoned", closedDate: ago(80) }),
    pull(35, "Drop the old search index", "old-index", { status: "completed", closedDate: ago(90) }),
  ];
  const remark = (id: number, name: string, minutes: number, content: string, commentType = "text") => ({
    id,
    author: person(name),
    content,
    publishedDate: ago(minutes),
    commentType,
  });
  type Thread = { id: number; status?: string; comments: ReturnType<typeof remark>[] };
  const voted = (id: number, name: string, minutes: number, vote: number) => ({
    id,
    comments: [remark(1, "Azure", minutes, `${name} voted ${vote}`, "system")],
    properties: {
      CodeReviewThreadType: { $value: "VoteUpdate" },
      CodeReviewVoteResult: { $value: String(vote) },
      CodeReviewVotedByIdentity: { $value: "1" },
    },
    identities: { "1": person(name) },
  });
  const threads: Thread[] = [
    {
      id: 1,
      comments: [remark(1, "Maya", 50, "Maya added Kai as a reviewer", "system")],
      properties: { CodeReviewThreadType: { $value: "ReviewersUpdate" } },
    } as Thread,
    voted(2, "Kai", 9, 10),
    {
      id: 3,
      status: "fixed",
      comments: [remark(1, "Kai", 40, "Can we also cover empty input?")],
      threadContext: { filePath: "/src/search.ts", rightFileStart: { line: 3, offset: 1 } },
    } as Thread,
  ];
  type Pull = (typeof pulls)[number];
  const met = (item: Pull) => item.reviewers.filter(({ vote }) => vote > 0).length > 1;
  const refuse = (status: number, message: string) => Response.json({ message }, { status });
  /** What a write does to one pull request. */
  function change(item: Pull, route: string, input: Record<string, unknown>) {
    const [, id, more] = /\/threads(?:\/(\d+)(\/comments)?)?$/.exec(route) ?? [];
    const thread = threads.find((other) => other.id === Number(id));
    if (id && !thread) return;
    if (route === "PATCH /pullrequests/N") {
      const { status, lastMergeSourceCommit, completionOptions, autoCompleteSetBy, ...rest } =
        input as Partial<Pull>;
      if (completionOptions) item.completionOptions = completionOptions;
      if (autoCompleteSetBy) item.autoCompleteSetBy = autoCompleteSetBy;
      Object.assign(item, rest);
      if (status !== "completed") {
        if (status) item.status = status;
        return item;
      }
      if (lastMergeSourceCommit?.commitId !== item.lastMergeSourceCommit.commitId)
        return refuse(
          409,
          "TF401192: The source branch has been modified since the last merge attempt.",
        );
      if (item.mergeStatus === "conflicts") return item;
      if (met(item)) item.status = "completed";
      else
        Object.assign(item, {
          mergeStatus: "rejectedByPolicy",
          mergeFailureMessage: "TF402455: The pull request needs one more approval.",
        });
      return item;
    }
    if (route === "PUT /pullrequests/N/reviewers/id-sam") {
      const vote = Number(input.vote);
      item.reviewers = [
        ...item.reviewers.filter(({ id }) => id !== "id-sam"),
        { ...person("Sam"), vote },
      ];
      threads.push(voted(threads.length + 1, "Sam", 0, vote));
      return item.reviewers.at(-1);
    }
    if (thread && more) {
      thread.comments.push(remark(thread.comments.length + 1, "Sam", 0, String(input.content)));
      return {};
    }
    if (thread) {
      thread.status = String(input.status);
      return thread;
    }
    if (route === "POST /pullrequests/N/threads") {
      const { comments, ...rest } = input as { comments: { content: string }[] };
      const made = {
        ...rest,
        id: threads.length + 1,
        comments: [remark(1, "Sam", 0, comments[0].content)],
      };
      threads.push(made);
      return made;
    }
  }
  const item = (id: number, title: string, minutes: number, more: object = {}) => ({
    id,
    fields: {
      "System.TeamProject": project,
      "System.WorkItemType": "Issue",
      "System.Title": title,
      "System.State": "To Do",
      "System.CreatedDate": ago(minutes + 900),
      "System.ChangedDate": ago(minutes),
      "System.CreatedBy": person("Kai"),
      "System.AssignedTo": person("Sam") as object | undefined,
      "System.CommentCount": 2,
      "System.Tags": "bug; search",
      "System.Description":
        "<div>Clearing the query leaves the keyboard <b>without a focus target</b>.</div>",
      ...more,
    } as Record<string, unknown>,
    multilineFieldsFormat: {} as Record<string, string>,
    relations: [
      { rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/p-1%2Fr-1%2F41" },
      { rel: "ArtifactLink", url: "vstfs:///Git/PullRequestId/p-9%2Fr-9%2F77" },
      { rel: "System.LinkTypes.Hierarchy-Forward", url: `${site}/_apis/wit/workItems/9` },
    ],
  });
  const items = [
    item(12, "Focus gets lost after clearing search", 20),
    item(9, "Document the user's search syntax", 40, {
      "System.Tags": "docs",
      "System.AssignedTo": undefined,
    }),
    item(6, "Match the mockup", 60, {
      "System.WorkItemType": "Bug",
      "System.State": "Shipped",
      "System.AssignedTo": undefined,
      "System.Description": undefined,
      "Microsoft.VSTS.TCM.ReproSteps": '<div>Like this: <img src="https://dev.azure.com/x"></div>',
    }),
    item(4, "Links break with spaces", 90, {
      "System.State": "Shipped",
      "Microsoft.VSTS.Common.ClosedDate": ago(90),
    }),
    item(3, "Elsewhere", 95, { "System.TeamProject": "Other" }),
  ];
  const added: { item: number; text: string; format: string }[] = [];
  /** Reads the few conditions of WIQL that the app writes. */
  const holds = (found: (typeof items)[number], condition: string): boolean => {
    if (condition.startsWith("("))
      return condition
        .slice(1, -1)
        .split(" OR ")
        .some((part) => holds(found, part));
    const [, field, operator, right] = /^\[([\w.]+)\] (NOT IN|IN|=|CONTAINS) (.+)$/.exec(condition)!;
    const wanted = [...right.matchAll(/'((?:[^']|'')*)'/g)].map(([, text]) =>
      text.replaceAll("''", "'").toLowerCase(),
    );
    const has = field === "System.Id" ? found.id : found.fields[field];
    if (right === "@Me") return (has as { displayName?: string })?.displayName === "Sam";
    if (field === "System.Id") return String(has) === right;
    const text = (
      typeof has === "object" ? (has as { displayName: string }).displayName : String(has ?? "")
    ).toLowerCase();
    if (operator === "CONTAINS") return text.includes(wanted[0]);
    return wanted.includes(text) !== (operator === "NOT IN");
  };

  const answer: Fake = async (request, url) => {
    const query = url.searchParams;
    const area = `/${organization}/${encodeURIComponent(project)}/_apis`;
    const git = `/git/repositories/${name}`;
    const route = `${request.method} ${url.pathname.replace(area, "").replace(git, "")}`;
    if (route === `GET /${organization}/_apis/connectionData`)
      return {
        authenticatedUser: {
          id: "id-sam",
          providerDisplayName: "Sam",
          properties: { Account: { $type: "System.String", $value: "sam@acme.com" } },
        },
      };
    if (!query.has("api-version"))
      return Response.json({ message: "No api-version was supplied." }, { status: 400 });
    if (route === "GET ") return { ...repository, defaultBranch: "refs/heads/main" };
    if (route === "GET /pullrequests") {
      const is = (key: string, has?: string) =>
        !query.has("searchCriteria." + key) || query.get("searchCriteria." + key) === has;
      const found = pulls.filter(
        (item) =>
          (query.get("searchCriteria.status") === "all" || is("status", item.status)) &&
          is("creatorId", item.createdBy.id) &&
          is("sourceRefName", item.sourceRefName) &&
          (!query.has("searchCriteria.reviewerId") ||
            JSON.stringify(item.reviewers).includes(`"${query.get("searchCriteria.reviewerId")}"`)),
      );
      const skip = Number(query.get("$skip"));
      return value(...found.slice(skip, skip + Number(query.get("$top"))));
    }
    if (route === "POST /pullrequests") {
      const input = (await request.json()) as ReturnType<typeof pull>;
      const branch = input.sourceRefName.replace("refs/heads/", "");
      if (pulls.some((item) => item.status === "active" && item.sourceRefName === input.sourceRefName))
        return Response.json(
          {
            message: "TF401179: An active pull request for the source and target branch already exists.",
          },
          { status: 409 },
        );
      const { title, description, isDraft } = input;
      const made = pull(42, title, branch, {
        description,
        isDraft,
        createdBy: person("Sam"),
        creationDate: ago(0),
      });
      pulls.unshift(made);
      return Response.json(made, { status: 201 });
    }
    const id = Number(/\/(\d+)/.exec(route)?.[1]);
    const asked = pulls.find((item) => item.pullRequestId === id);
    if (/\/pullrequests\/\d+/.test(route) && !asked)
      return Response.json(
        { message: "TF401180: The requested pull request was not found." },
        { status: 404 },
      );
    if (asked && /^(POST|PUT|PATCH) \/pullrequests/.test(route))
      return change(asked, route.replace(/\d+/, "N"), (await request.json()) as Record<string, unknown>);
    switch (route.replace(/\d+/, "N")) {
      case "GET /pullrequests/N":
      case `GET /${organization}/_apis/git/pullrequests/N`:
        return { ...asked, labels: null };
      case "GET /pullrequests/N/labels":
        return value(...asked!.labels);
      case "GET /pullrequests/N/statuses":
        return value(
          { state: "pending", context: { name: "typecheck", genre: "ci" } },
          {
            state: "succeeded",
            context: { name: "typecheck", genre: "ci" },
            targetUrl: "https://ci.acme.com/1",
          },
        );
      case "GET /pullrequests/N/threads":
        return value(...threads);
      case "GET /pullrequests/N/iterations":
        return value(
          { id: 1, sourceRefCommit: { commitId: "old" }, commonRefCommit: { commitId: "base" } },
          { id: 2, sourceRefCommit: { commitId: "8c29a6c1" }, commonRefCommit: { commitId: "base" } },
        );
      case "GET /pullrequests/N/iterations/2/changes":
        return {
          changeEntries: [
            { changeId: 1, changeType: "edit", item: { path: "/src/search.ts", gitObjectType: "blob" } },
            { changeId: 2, changeType: "add", item: { path: "/docs/tags.md", gitObjectType: "blob" } },
            {
              changeId: 3,
              changeType: "delete",
              originalPath: "/old/index.bin",
              item: { gitObjectType: "blob" },
            },
          ].slice(Number(query.get("$skip"))),
        };
      case "GET /policy/evaluations": {
        const build = { id: "0609b952-1397-4640-95ec-e00a01b2c241", displayName: "Build" };
        const people = { id: "fa4e907d-c16b-4a4c-9dfa-4906e5d171dd", displayName: "Minimum reviewers" };
        const merging = { id: "fa4e907d-c16b-4a4c-9dfa-4916e5d171ab", displayName: "Merge strategy" };
        const about = pulls.find((item) => query.get("artifactId")?.endsWith("/" + item.pullRequestId));
        return value(
          {
            status: "rejected",
            context: { buildId: 7, buildDefinitionName: "unit tests" },
            configuration: { isEnabled: true, isBlocking: false, type: build, settings: {} },
          },
          {
            status: about && met(about) ? "approved" : "queued",
            configuration: { isEnabled: true, isBlocking: true, type: people, settings: {} },
          },
          {
            status: "approved",
            configuration: { isEnabled: true, isBlocking: true, type: merging, settings: strategies },
          },
        );
      }
      case "GET /items": {
        const files: Record<string, object> = {
          "base /src/search.ts": { content: before },
          "8c29a6c1 /src/search.ts": { content: after },
          "8c29a6c1 /docs/tags.md": { content: "# Tags\n" },
          "base /old/index.bin": { contentMetadata: { isBinary: true } },
        };
        return files[`${query.get("versionDescriptor.version")} ${query.get("path")}`];
      }
      case "GET /wit/workitemtypes": {
        const states = [
          { name: "To Do", category: "Proposed" },
          { name: "Doing", category: "InProgress" },
          { name: "Shipped", category: "Completed" },
        ];
        return value(...["Epic", "Issue", "Bug"].map((name) => ({ name, states })));
      }
      case "GET /wit/tags":
        return value(...["bug", "docs", "search"].map((name) => ({ id: name, name })));
      case "POST /wit/wiql": {
        const { query: wiql } = (await request.json()) as { query: string };
        const [, where] = / WHERE (.+) ORDER BY /.exec(wiql)!;
        const conditions = where.split(/ AND (?=[[(])/);
        const found = items.filter((item) => conditions.every((condition) => holds(item, condition)));
        return { workItems: found.map(({ id }) => ({ id, url: `${site}/_apis/wit/workItems/${id}` })) };
      }
      case "POST /wit/workitemsbatch": {
        const { ids } = (await request.json()) as { ids: number[] };
        return value(...items.filter(({ id }) => ids.includes(id)).reverse());
      }
      case "POST /wit/workitems/$Issue": {
        if (request.headers.get("content-type") !== "application/json-patch+json")
          return Response.json({ message: "The request media type is not supported." }, { status: 415 });
        const made = item(13, "", 0, {
          "System.CreatedBy": person("Sam"),
          "System.AssignedTo": undefined,
          "System.Tags": "",
          "System.Description": "",
        });
        for (const { path, value } of (await request.json()) as { path: string; value: string }[]) {
          const [, part, field] = path.split("/");
          if (part === "fields") made.fields[field] = value;
          else made.multilineFieldsFormat[field] = value.toLowerCase();
        }
        items.unshift(made);
        return made;
      }
      case "GET /wit/workItems/N":
        return items.find((item) => item.id === id);
      case "PATCH /wit/workItems/N": {
        if (request.headers.get("content-type") !== "application/json-patch+json")
          return Response.json({ message: "The request media type is not supported." }, { status: 415 });
        const changed = items.find((item) => item.id === id)!;
        type Operation = { op: string; path: string; value: string };
        for (const { op, path, value } of (await request.json()) as Operation[]) {
          const [, part, field] = path.split("/");
          if (part !== "fields") changed.multilineFieldsFormat[field] = value.toLowerCase();
          else if (field === "System.Tags" && op === "add" && changed.fields[field])
            changed.fields[field] += "; " + value;
          else if (field === "System.AssignedTo")
            changed.fields[field] = ["Sam", "Kai", "Maya"]
              .map(person)
              .find(({ uniqueName }) => uniqueName === value);
          else changed.fields[field] = value;
        }
        return changed;
      }
      case "POST /wit/workItems/N/comments": {
        const { text } = (await request.json()) as { text: string };
        added.push({ item: id, text, format: query.get("format") ?? "html" });
        return { id: 90 };
      }
      case "GET /wit/workItems/N/updates":
        return value(
          {
            id: 1,
            revisedDate: ago(80),
            revisedBy: person("Kai"),
            fields: { "System.State": { newValue: "New" } },
          },
          {
            id: 2,
            revisedDate: "9999-01-01T00:00:00Z",
            revisedBy: person("Maya"),
            fields: {
              "System.ChangedDate": { oldValue: ago(80), newValue: ago(70) },
              "System.State": { oldValue: "New", newValue: "To Do" },
              "System.Tags": { oldValue: "bug", newValue: "bug; search" },
              "System.AssignedTo": { newValue: person("Sam") },
            },
          },
        );
      case "GET /wit/workItems/N/comments": {
        const comment = (id: number, minutes: number, text: string, format: string, name = "Maya") => ({
          id,
          text,
          format,
          createdBy: person(name),
          createdDate: ago(minutes),
        });
        return query.has("continuationToken")
          ? { comments: [comment(1, 60, "Reported by a customer.", "markdown")] }
          : {
              comments: [
                ...added
                  .filter((one) => one.item === id)
                  .map(({ text, format }, at) => comment(90 + at, 0, text, format, "Sam"))
                  .reverse(),
                comment(2, 30, "<div>I can reproduce this with the keyboard alone.</div>", "html"),
              ],
              continuationToken: "older",
            };
      }
    }
    if (route === `GET /${organization}/_apis/projects/${encodeURIComponent(project)}/teams`)
      return value({ id: "t-1", name: "Web" });
    if (route.endsWith("/teams/t-1/members"))
      return value(...["Sam", "Kai", "Maya"].map((name) => ({ identity: person(name) })));
  };
  return answer;
}
