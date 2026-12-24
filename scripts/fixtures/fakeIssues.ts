// The issues of the GitHub in memory. See fakeGithub.ts, which hands their calls over.
import type { FakeRemark } from "./fakeGithub";

const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
const colors: Record<string, string> = { bug: "d73a4a", search: "0e8a16", accessibility: "a881f8" };
const people = ["maya", "kai", "lena"];

export function fakeIssue(number: number, title: string, author: string) {
  return {
    number,
    title,
    author,
    body: "Clearing the query with the **Clear search** button leaves the keyboard without a focus target.",
    state: "OPEN" as "OPEN" | "CLOSED",
    stateReason: null as string | null,
    closedAt: null as string | null,
    updatedAt: ago(number % 60),
    locked: false,
    labels: ["bug"],
    assignees: [] as string[],
    comments: [
      { author: "kai", body: "I can reproduce this with the keyboard alone.", minutes: 75 },
    ] as FakeRemark[],
  };
}
export type FakeIssue = ReturnType<typeof fakeIssue>;
type Answer = { json?: unknown; refused?: string; status?: number };

export function fakeIssues(repository: string, viewer: string, issues: FakeIssue[]) {
  const access = { archived: false, permission: "WRITE" };
  const page = { hasNextPage: false, hasPreviousPage: false, startCursor: null, endCursor: null };
  const nodes = <T>(items: T[]) => ({ nodes: items, totalCount: items.length, pageInfo: page });
  const label = (name: string) => ({ name, color: colors[name] });
  const url = (number: number) => `https://github.com/${repository}/issues/${number}`;
  function raw(issue: FakeIssue) {
    const writer = access.permission === "WRITE";
    const mine = issue.author === viewer;
    return {
      ...issue,
      url: url(issue.number),
      repository: { nameWithOwner: repository },
      author: { login: issue.author },
      createdAt: ago(600),
      labels: nodes(issue.labels.map(label)),
      assignees: nodes(issue.assignees.map((login) => ({ login }))),
      comments: nodes(
        issue.comments.map(({ author, body, minutes }, at) => ({
          id: "C" + at,
          author: { login: author },
          body,
          createdAt: ago(minutes),
          url: `${url(issue.number)}#issuecomment-${at}`,
        })),
      ),
      viewerCanUpdate: writer || mine,
      viewerCanClose: writer || mine,
      viewerCanReopen: writer || mine,
      reactionGroups: [],
      closedByPullRequestsReferences: nodes([]),
      timelineItems: nodes([]),
    };
  }
  const find = (number: number) => issues.find((issue) => issue.number === number);
  const rest = (issue: FakeIssue) => ({
    number: issue.number,
    title: issue.title,
    html_url: url(issue.number),
    labels: issue.labels.map(label),
    assignees: issue.assignees.map((login) => ({ login })),
  });
  return {
    access,
    find: (number: number) => find(number)!,
    query(name: string, variables: { q: string; number: number }): object | undefined {
      const about = {
        hasIssuesEnabled: true,
        isArchived: access.archived,
        viewerPermission: access.permission,
      };
      switch (name) {
        case "Issues": {
          const state = /is:(open|closed)/.exec(variables.q)?.[1].toUpperCase();
          const words = [...variables.q.matchAll(/ "([^"]*)"/g)].map(([, word]) => word.toLowerCase());
          const listed = issues.filter(
            (issue) =>
              (!state || issue.state === state) &&
              words.every((word) => issue.title.toLowerCase().includes(word)),
          );
          return {
            repository: about,
            search: nodes(listed.toSorted((a, b) => b.number - a.number).map(raw)),
          };
        }
        case "IssueDetail": {
          const issue = find(variables.number);
          return { repository: { ...about, issue: issue ? raw(issue) : null } };
        }
        case "IssueOptions":
          return {
            repository: {
              labels: nodes(Object.keys(colors).map(label)),
              assignableUsers: nodes(people.map((login) => ({ login }))),
            },
          };
      }
    },
    /** Undefined for a path that is not about an issue here. */
    write(method: string, path: string, body: any): Answer | undefined {
      if (method === "POST" && path === "issues") {
        const number = Math.max(...issues.map((issue) => issue.number)) + 1;
        issues.push({
          ...fakeIssue(number, body.title, viewer),
          body: body.body,
          labels: body.labels,
          comments: [],
        });
        return { json: rest(find(number)!) };
      }
      const [, number, comments] = /^issues\/(\d+)(\/comments)?$/.exec(path) ?? [];
      const issue = find(Number(number));
      if (!issue) return;
      if (method === "POST" && comments) {
        issue.comments.push({ author: viewer, body: body.body, minutes: 0 });
        return { json: { id: 1 } };
      }
      if (method !== "PATCH" || comments) return;
      const { state, state_reason: reason, ...patch } = body;
      Object.assign(issue, patch, { updatedAt: ago(0) });
      if (state)
        Object.assign(issue, {
          state: state.toUpperCase(),
          stateReason: reason?.toUpperCase() ?? null,
          closedAt: state === "closed" ? ago(0) : null,
        });
      // GitHub leaves out who cannot be assigned, and says nothing about it.
      issue.assignees = issue.assignees.filter((login) => people.includes(login));
      return { json: rest(issue) };
    },
  };
}
