import { linear } from "./connect";
import { path, type Api } from "./http";
import type { ServiceContext } from "./index";
import { everything, idsOf, keyOf, type IssueService, type ServiceIssue } from "./issues";
import { pullReference } from "../pulls/model";

type Nodes<T> = { nodes: T[] };
type Page<T> = Nodes<T> & { pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type User = { displayName: string } | null;
type Bot = { name: string | null; userDisplayName: string | null } | null;
type Label = { id: string; name: string; color: string };
type State = { name: string; type: string } | null;
type Step = NonNullable<State> & { id: string; position: number };
type Member = NonNullable<User> & { id: string };
type Issue = {
  number: number;
  title: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  canceledAt: string | null;
  state: NonNullable<State>;
  creator: User;
  botActor: Bot;
  assignee: User;
  labels: Nodes<Label>;
};
type Comments = Page<{
  id: string;
  body: string;
  createdAt: string;
  url: string;
  user: User;
  botActor: Bot;
}>;
type Entry = {
  id: string;
  createdAt: string;
  actor: User;
  botActor: Bot;
  fromState: State;
  toState: State;
  fromAssignee: User;
  toAssignee: User;
  addedLabels: { name: string }[] | null;
  removedLabels: { name: string }[] | null;
  fromTitle: string | null;
  toTitle: string | null;
};
type Detail = Issue & {
  state: { id: string };
  team: { key: string; states: Nodes<Step> };
  description: string | null;
  reactions: { emoji: string }[];
  comments: Comments;
  attachments: Nodes<{ title: string; url: string }>;
  history: Nodes<Entry>;
};

const bot = "botActor { name userDisplayName }";
const fields = `
  number title createdAt updatedAt completedAt canceledAt state { id name type }
  creator { displayName } ${bot} assignee { displayName } labels { nodes { id name color } }
`;
const thread = `(first: 50, after: $after, orderBy: createdAt) {
  pageInfo { hasNextPage endCursor }
  nodes { id body createdAt url user { displayName } ${bot} }
}`;
const listing = `query Issues($filter: IssueFilter!, $after: String, $order: PaginationOrderBy!) {
  issues(first: 50, after: $after, filter: $filter, orderBy: $order) {
    pageInfo { hasNextPage endCursor } nodes { ${fields} }
  }
}`;
const detail = `query Issue($id: String!, $after: String) {
  issue(id: $id) {
    ${fields} team { key states(first: 100) { nodes { id name type position } } } description reactions { emoji } comments${thread}
    attachments(first: 50) { nodes { title url } }
    history(first: 100, orderBy: createdAt) {
      nodes {
        id createdAt actor { displayName } ${bot} fromState { name type } toState { name type }
        fromAssignee { displayName } toAssignee { displayName }
        addedLabels { name } removedLabels { name } fromTitle toTitle
      }
    }
  }
}`;
const older = `query Comments($id: String!, $after: String) { issue(id: $id) { team { key } comments${thread} } }`;
const options = `query Team($key: String!) {
  teams(first: 1, filter: { key: { eq: $key } }) {
    nodes {
      id
      labels(first: 250) { pageInfo { hasNextPage } nodes { id name color } }
      members(first: 250) { pageInfo { hasNextPage } nodes { id displayName } }
    }
  }
  issueLabels(first: 250, filter: { team: { null: true } }) {
    pageInfo { hasNextPage } nodes { id name color }
  }
}`;

const target = `query Target($id: String!) {
  issue(id: $id) {
    id team { key } labels { nodes { id name color } } assignee { id displayName }
  }
}`;

/** Linear answers with the short name of an emoji, or with the emoji itself. */
const reactions: Record<string, string> = {
  "+1": "THUMBS_UP",
  "👍": "THUMBS_UP",
  "-1": "THUMBS_DOWN",
  "👎": "THUMBS_DOWN",
  smile: "LAUGH",
  tada: "HOORAY",
  confused: "CONFUSED",
  heart: "HEART",
  rocket: "ROCKET",
  eyes: "EYES",
};
const closed = ["completed", "canceled", "duplicate"];
/** The order of a board. */
const order = ["triage", "backlog", "unstarted", "started", ...closed];
const standing = ({ type }: { type: string }): Pick<ServiceIssue, "state" | "stateReason"> =>
  closed.includes(type)
    ? { state: "CLOSED", stateReason: type === "completed" ? "COMPLETED" : "NOT_PLANNED" }
    : { state: "OPEN", stateReason: null };
const label = ({ name, color }: Label) => ({ name, color: color.replace("#", "") });
/** The person, else the integration that acted for one. */
const by = (user: User, bot: Bot) =>
  user?.displayName ?? bot?.userDisplayName ?? bot?.name ?? "deleted user";
const row = (item: Issue): ServiceIssue => ({
  number: item.number,
  title: item.title,
  ...standing(item.state),
  author: by(item.creator, item.botActor),
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
  closedAt: item.completedAt ?? item.canceledAt,
  labels: item.labels.nodes.map(label),
  assignees: item.assignee ? [item.assignee.displayName] : [],
  // A list says nothing about comments.
  commentCount: 0,
});
/** Linear answers with the newest comments first. */
const comments = ({ nodes, pageInfo }: Comments) => ({
  comments: nodes
    .map((comment) => ({
      id: comment.id,
      author: by(comment.user, comment.botActor),
      createdAt: comment.createdAt,
      body: comment.body,
      url: comment.url,
    }))
    .reverse(),
  older: pageInfo.hasNextPage ? pageInfo.endCursor : null,
});
function events(entry: Entry) {
  const texts = [
    entry.toState && entry.toState.name !== entry.fromState?.name && "moved to " + entry.toState.name,
    ...(entry.addedLabels ?? []).map((item) => "added " + item.name),
    ...(entry.removedLabels ?? []).map((item) => "removed " + item.name),
    entry.fromAssignee && "unassigned " + entry.fromAssignee.displayName,
    entry.toAssignee && "assigned " + entry.toAssignee.displayName,
    entry.toTitle && "changed the title to " + entry.toTitle,
  ];
  return texts
    .filter((text) => !!text)
    .map((text, at) => ({
      id: entry.id + ":" + at,
      createdAt: entry.createdAt,
      actor: by(entry.actor, entry.botActor),
      text: String(text),
    }));
}

export async function linearTeams(api: Api) {
  const { teams } = await linear<{ teams: Nodes<{ key: string; name: string }> }>(
    api,
    "{ teams(first: 250) { nodes { key name } } }",
  );
  return teams.nodes.map(({ key, name }) => ({ repository: key, name }));
}

/** The issues of one team. `repository` is its key, such as `ENG`. */
export function linearIssues({ api, site, host, repository }: ServiceContext): IssueService {
  const team = keyOf(repository);
  const key = (number: number) => `${team}-${number}`;
  const none = () => Error("Issue not found. Check the number and your access.");
  /** An issue that moved to another team still answers to its old name. */
  async function read<T extends { team: { key: string } }>(
    query: string,
    number: number,
    after?: string,
  ) {
    const { issue } = await linear<{ issue: T | null }>(api, query, { id: key(number), after }).catch(
      (error) => {
        throw /not found/i.test(error.message) ? none() : error;
      },
    );
    if (issue?.team.key !== team) throw none();
    return issue;
  }
  async function scope() {
    type Team = {
      id: string;
      labels: Page<Label>;
      members: Page<Member>;
    };
    const { teams, issueLabels } = await linear<{ teams: Nodes<Team>; issueLabels: Page<Label> }>(
      api,
      options,
      { key: team },
    );
    const [found] = teams.nodes;
    if (!found) throw Error(`Linear has no team ${team}, or your key cannot see it.`);
    return {
      ...found,
      labels: [...found.labels.nodes, ...issueLabels.nodes],
      more: found.labels.pageInfo.hasNextPage || issueLabels.pageInfo.hasNextPage,
    };
  }
  return {
    service: "Linear",
    host,
    repository: team,
    key,
    url: (number) => site + path`/issue/${key(number)}`,
    async list({ status, who, order, q, labels, assignee }, after) {
      const me = { isMe: { eq: true } };
      const text = q.trim();
      const [, named, number] = /^(?:([a-z][a-z0-9]*)-|#)?(\d{1,9})$/i.exec(text) ?? [];
      const filter = {
        team: { key: { eq: team } },
        ...(status !== "all" && {
          state: { type: status === "closed" ? { in: closed } : { nin: closed } },
        }),
        and: [
          who === "assigned" && { assignee: me },
          who === "authored" && { creator: me },
          who === "mentioned" && { subscribers: { some: me } },
          assignee && { assignee: { displayName: { eq: assignee } } },
          ...labels.map((name) => ({ labels: { some: { name: { eq: name } } } })),
          text && {
            or: [
              { title: { containsIgnoreCase: text } },
              { description: { containsIgnoreCase: text } },
              ...(number && (!named || named.toUpperCase() === team)
                ? [{ number: { eq: Number(number) } }]
                : []),
            ],
          },
        ].filter((clause) => !!clause),
      };
      const { issues } = await linear<{ issues: Page<Issue> }>(api, listing, {
        filter,
        after,
        order: order === "created" ? "createdAt" : "updatedAt",
      });
      return {
        rows: issues.nodes.map(row),
        next: issues.pageInfo.hasNextPage ? issues.pageInfo.endCursor : null,
      };
    },
    async detail(number) {
      const item = await read<Detail>(detail, number);
      const counts = new Map<string, number>();
      for (const { emoji } of item.reactions) {
        const content = reactions[emoji] ?? emoji;
        counts.set(content, (counts.get(content) ?? 0) + 1);
      }
      return {
        ...row(item),
        ...comments(item.comments),
        commentCount: item.comments.nodes.length,
        body: item.description ?? "",
        can: everything,
        status: item.state.name,
        statuses: item.team.states.nodes
          .filter(({ id }) => id !== item.state.id)
          .toSorted((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.position - b.position)
          .map((state) => ({ id: state.id, name: state.name, ...standing(state) })),
        oneAssignee: true,
        // Linear's GitHub and GitLab integrations record pull requests as attachments.
        pulls: item.attachments.nodes.flatMap(({ title, url }) => {
          const ref = pullReference(url);
          return ref ? [{ ...ref, title: title.trim() || url, url }] : [];
        }),
        events: item.history.nodes.flatMap(events),
        reactions: [...counts].map(([content, count]) => ({ content, count })),
      };
    },
    async comments(number, before) {
      return comments((await read<Pick<Detail, "team" | "comments">>(older, number, before)).comments);
    },
    async options() {
      const { labels, members, more } = await scope();
      return {
        labels: labels.map(label),
        assignees: members.nodes.map((person) => person.displayName).sort(),
        moreLabels: more,
        moreAssignees: members.pageInfo.hasNextPage,
      };
    },
    async create({ title, body, labels }) {
      const found = await scope();
      const labelIds = labels.map((name) => {
        const match = found.labels.find((item) => item.name === name);
        if (!match) throw Error(`Linear has no label "${name}" for this team.`);
        return match.id;
      });
      const { issueCreate } = await linear<{
        issueCreate: { success: boolean; issue: { number: number } | null };
      }>(
        api,
        `mutation Create($input: IssueCreateInput!) {
          issueCreate(input: $input) { success issue { number } }
        }`,
        { input: { teamId: found.id, title, description: body, labelIds } },
      );
      if (!issueCreate.success || !issueCreate.issue) throw Error("Linear did not create the issue.");
      return issueCreate.issue.number;
    },
    async change(number, change) {
      type Target = {
        id: string;
        team: { key: string };
        labels: Nodes<Label>;
        assignee: Member | null;
      };
      const issue = await read<Target>(target, number);
      if ("comment" in change) {
        const { commentCreate } = await linear<{ commentCreate: { success: boolean } }>(
          api,
          "mutation Comment($input: CommentCreateInput!) { commentCreate(input: $input) { success } }",
          { input: { issueId: issue.id, body: change.comment } },
        );
        if (!commentCreate.success) throw Error("Linear did not post the comment.");
        return;
      }
      const none = (name: string) => `Linear does not offer "${name}" for this team.`;
      const input = async () => {
        if ("title" in change) return { title: change.title };
        if ("body" in change) return { description: change.body };
        if ("status" in change) return { stateId: change.status.id };
        const { labels, members } = await scope();
        if ("labels" in change)
          return {
            labelIds: idsOf(change.labels, issue.labels.nodes, labels, ({ name }) => name, none),
          };
        const has = issue.assignee ? [issue.assignee] : [];
        const nameOf = ({ displayName }: Member) => displayName;
        const [assigneeId = null] = idsOf(change.assignees, has, members.nodes, nameOf, none);
        return { assigneeId };
      };
      const { issueUpdate } = await linear<{ issueUpdate: { success: boolean } }>(
        api,
        `mutation Update($id: String!, $input: IssueUpdateInput!) {
          issueUpdate(id: $id, input: $input) { success }
        }`,
        { id: issue.id, input: await input() },
      );
      if (!issueUpdate.success) throw Error("Linear did not change the issue.");
    },
  };
}
