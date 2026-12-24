import type { Fake } from "./index";

// Answers follow https://linear.app/developers/graphql. The queries themselves were checked against
// Linear's live schema, which reads a query before it asks for a key.
type Filter = Record<string, any>;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const nodes = <T>(...items: T[]) => ({ nodes: items });
const pageInfo = { hasNextPage: false, endCursor: null };
const labels = [
  { id: "l1", name: "Bug", color: "#EB5757" },
  { id: "l2", name: "Feature", color: "#BB87FC" },
];

const states = [
  { id: "s4", name: "Done", type: "completed", position: 3 },
  { id: "s3", name: "In Review", type: "started", position: 9 },
  { id: "s2", name: "In Progress", type: "started", position: 2 },
  { id: "s1", name: "Backlog", type: "backlog", position: 0 },
  { id: "s5", name: "Canceled", type: "canceled", position: 4 },
];
const stateOf = (name: string) => states.find((state) => state.name === name)!;
const members = ["sam", "maya"].map((displayName) => ({ id: "u-" + displayName, displayName }));

export function fakeLinear(): Fake {
  const issue = (number: number, title: string, more: object = {}) => ({
    id: "i-" + number,
    number,
    title,
    createdAt: ago(6000 - number),
    updatedAt: ago(500 - number * 10),
    completedAt: null as string | null,
    canceledAt: null as string | null,
    state: stateOf("In Progress"),
    creator: { displayName: "maya" } as { displayName: string } | null,
    botActor: null as object | null,
    assignee: members[0] as (typeof members)[number] | null,
    labels: nodes(labels[0]),
    description: "Search drops the last letter when you type **fast**.",
    ...more,
  });
  const issues = [
    issue(24, "Search drops the last letter"),
    issue(21, "Offer recent searches", {
      assignee: null,
      labels: nodes(labels[1]),
      creator: null,
      botActor: { name: "GitHub", userDisplayName: null },
    }),
    issue(17, "Index tags", { state: stateOf("Done"), completedAt: ago(70) }),
  ];
  const added: { issue: string; body: string }[] = [];
  const fits = (item: (typeof issues)[number], { and = [], state }: Filter) =>
    (!state ||
      (state.type.in
        ? state.type.in.includes(item.state.type)
        : !state.type.nin.includes(item.state.type))) &&
    and.every(
      (clause: Filter) =>
        (!clause.or ||
          clause.or.some(
            (part: Filter) =>
              part.number?.eq === item.number ||
              (part.title &&
                item.title.toLowerCase().includes(part.title.containsIgnoreCase.toLowerCase())),
          )) &&
        (!clause.assignee ||
          item.assignee?.displayName ===
            (clause.assignee.isMe ? "sam" : clause.assignee.displayName.eq)) &&
        (!clause.creator || item.creator?.displayName === "sam") &&
        (!clause.labels || item.labels.nodes.some(({ name }) => name === clause.labels.some.name.eq)),
    );
  return async (request) => {
    const { query, variables: v } = (await request.json()) as { query: string; variables: Filter };
    if (query.includes("organization"))
      return { data: { viewer: { name: "Sam Rivers" }, organization: { urlKey: "acme" } } };
    if (query.startsWith("{ teams"))
      return {
        data: { teams: nodes({ key: "ENG", name: "Engineering" }, { key: "DES", name: "Design" }) },
      };
    if (query.startsWith("query Team"))
      return {
        data: {
          teams:
            v.key === "ENG"
              ? nodes({
                  id: "team-1",
                  labels: { pageInfo, ...nodes(labels[1]) },
                  members: { pageInfo, ...nodes(...members) },
                })
              : nodes(),
          issueLabels: { pageInfo, ...nodes(labels[0]) },
        },
      };
    if (query.startsWith("query Issues")) {
      const found = v.filter.team.key.eq === "ENG" ? issues.filter((item) => fits(item, v.filter)) : [];
      return { data: { issues: { pageInfo, ...nodes(...found) } } };
    }
    if (query.startsWith("mutation Create")) {
      const { teamId, title, description, labelIds } = v.input;
      if (teamId !== "team-1") return { errors: [{ message: "Entity not found: Team" }] };
      issues.unshift(
        issue(25, title, {
          description,
          labels: nodes(...labels.filter(({ id }) => labelIds.includes(id))),
          creator: { displayName: "sam" },
          assignee: null,
          state: stateOf("Backlog"),
          createdAt: ago(0),
          updatedAt: ago(0),
        }),
      );
      return { data: { issueCreate: { success: true, issue: { number: 25 } } } };
    }
    if (query.startsWith("mutation Comment")) {
      const { issueId, body } = v.input;
      const success = issues.some(({ id }) => id === issueId);
      if (success) added.push({ issue: issueId, body });
      return { data: { commentCreate: { success } } };
    }
    if (query.startsWith("mutation Update")) {
      const { stateId, labelIds, assigneeId, ...input } = v.input;
      const changed = issues.find(({ id }) => id === v.id);
      if (!changed) return { errors: [{ message: "Entity not found: Issue" }] };
      Object.assign(changed, input, { updatedAt: ago(0) });
      if (stateId) changed.state = states.find(({ id }) => id === stateId)!;
      if (labelIds) changed.labels = nodes(...labels.filter(({ id }) => labelIds.includes(id)));
      if (assigneeId !== undefined)
        changed.assignee = members.find(({ id }) => id === assigneeId) ?? null;
      return { data: { issueUpdate: { success: true } } };
    }
    const found = issues.find((item) => "ENG-" + item.number === v.id);
    if (!found)
      return Response.json({ errors: [{ message: "Entity not found: Issue" }] }, { status: 400 });
    const comment = (id: string, minutes: number, body: string, by = "maya") => ({
      id,
      body,
      createdAt: ago(minutes),
      url: `https://linear.app/acme/issue/ENG-${found.number}#comment-${id}`,
      user: { displayName: by },
      botActor: null,
    });
    const entry = {
      id: "h1",
      createdAt: ago(45),
      actor: { displayName: "sam" },
      botActor: null,
      fromState: { name: "Todo", type: "unstarted" },
      toState: { name: "In Progress", type: "started" },
      fromAssignee: null,
      toAssignee: null,
      addedLabels: [{ name: "Bug" }],
      removedLabels: null,
      fromTitle: null,
      toTitle: null,
    };
    return {
      data: {
        issue: {
          ...found,
          team: { key: "ENG", states: nodes(...states) },
          reactions: [{ emoji: "+1" }, { emoji: "+1" }, { emoji: "tada" }],
          comments: v.after
            ? { pageInfo, ...nodes(comment("c0", 900, "The first report of this.")) }
            : {
                pageInfo: { hasNextPage: true, endCursor: "older" },
                ...nodes(
                  ...added
                    .filter((item) => item.issue === found.id)
                    .map(({ body }, at) => comment("n" + at, 0, body, "sam"))
                    .reverse(),
                  comment("c2", 20, "Only on Windows, it seems."),
                  comment("c1", 40, "It happens at 60 words a minute."),
                ),
              },
          attachments: nodes(
            { title: "Trim the query", url: "https://github.com/acme/orbit/pull/7" },
            { title: "A design", url: "https://example.com/design" },
          ),
          history: nodes(entry),
        },
      },
    };
  };
}
