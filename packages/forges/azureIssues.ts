import { by, isRefused, version, type Identity, type List } from "./azure";
import { htmlToMarkdown } from "./html";
import { path, ServiceError, utc } from "./http";
import type { ServiceContext } from "./index";
import type { IssueService, ServiceIssue } from "./issues";

// Work items of Azure Boards. They belong to the project, not to one of its repositories.
type Fields = {
  "System.Title"?: string;
  "System.State"?: string;
  "System.CreatedDate"?: string;
  "System.ChangedDate"?: string;
  "Microsoft.VSTS.Common.ClosedDate"?: string;
  "System.Description"?: string;
  "Microsoft.VSTS.TCM.ReproSteps"?: string;
  "System.Tags"?: string;
  "System.TeamProject"?: string;
  "System.CommentCount"?: number;
  "System.CreatedBy"?: Identity | string;
  "System.AssignedTo"?: Identity | string;
};
type Item = {
  id: number;
  fields: Fields;
  multilineFieldsFormat?: Record<string, string>;
  relations?: { rel: string; url: string }[] | null;
};
type Type = { name: string; isDisabled?: boolean; states?: { name: string; category: string }[] };
type Comment = {
  id: number;
  text?: string;
  format?: string;
  createdDate: string;
  createdBy?: Identity;
  isDeleted?: boolean;
};
type Update = {
  id: number;
  revisedDate: string;
  revisedBy?: Identity;
  fields?: Record<string, { oldValue?: unknown; newValue?: unknown }>;
};

const PAGE = 50;
const COMMENTS = 100;
const LISTED = [
  "System.Title",
  "System.State",
  "System.CreatedDate",
  "System.ChangedDate",
  "Microsoft.VSTS.Common.ClosedDate",
  "System.CreatedBy",
  "System.AssignedTo",
  "System.CommentCount",
  "System.Tags",
];
/** What a new issue is filed as, by the names of the stock processes. */
const KINDS = ["Issue", "Bug", "Task", "User Story", "Product Backlog Item"];
const FINISHED = ["Resolved", "Completed", "Removed"];
const STOCK = ["closed", "done", "removed", "resolved", "completed"];
const preview = { "api-version": "7.1-preview.4" };

const person = (value?: unknown) =>
  typeof value === "string"
    ? value.replace(/\s*<[^>]*>$/, "")
    : value
      ? by(value as Identity)
      : undefined;
const tagsOf = (tags?: unknown) =>
  typeof tags === "string" ? [...new Set(tags.split(";").map((tag) => tag.trim()))].filter(Boolean) : [];
const quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;
const markdown = (text = "", format?: string) =>
  format?.toLowerCase() === "markdown"
    ? text
    : htmlToMarkdown(text, "_(image, open in Azure DevOps to view)_");

export function azureIssues({ api, site, host, repository }: ServiceContext): IssueService {
  const [project = ""] = repository.split("/");
  const root = path`/${project}/_apis/wit`;
  const url = (number: number) => site + path`/${project}/_workitems/edit/${number}`;
  const types = async () => (await api.get<List<Type>>(root + "/workitemtypes", version)).value ?? [];
  /** Every process names its own states, so the category says which of them are finished. */
  async function finished() {
    const found = (await types()).flatMap(({ states = [] }) =>
      states.filter(({ category }) => FINISHED.includes(category)).map(({ name }) => name.toLowerCase()),
    );
    return found.length ? [...new Set(found)] : STOCK;
  }
  function row({ id, fields }: Item, closed: string[]): ServiceIssue {
    const assignee = person(fields["System.AssignedTo"]);
    const done = closed.includes((fields["System.State"] ?? "").toLowerCase());
    const created = utc(fields["System.CreatedDate"] ?? "");
    const ended = fields["Microsoft.VSTS.Common.ClosedDate"];
    return {
      number: id,
      title: fields["System.Title"] ?? "",
      state: done ? "CLOSED" : "OPEN",
      stateReason: null,
      author: person(fields["System.CreatedBy"]) ?? "Deleted user",
      createdAt: created,
      updatedAt: utc(fields["System.ChangedDate"] ?? created),
      closedAt: done && ended ? utc(ended) : null,
      labels: tagsOf(fields["System.Tags"]).map((name) => ({ name, color: "" })),
      assignees: assignee ? [assignee] : [],
      commentCount: fields["System.CommentCount"] ?? 0,
    };
  }
  async function comments(number: number, before?: string) {
    const found = await api.get<{ comments?: Comment[]; continuationToken?: string }>(
      root + path`/workItems/${number}/comments`,
      { ...preview, $top: COMMENTS, order: "desc", continuationToken: before },
    );
    return {
      comments: (found.comments ?? [])
        .filter(({ isDeleted }) => !isDeleted)
        .map((comment) => ({
          id: String(comment.id),
          author: by(comment.createdBy),
          createdAt: utc(comment.createdDate),
          body: markdown(comment.text, comment.format),
          url: url(number),
        }))
        .reverse(),
      older: found.continuationToken || null,
    };
  }
  function said({ fields = {} }: Update) {
    const { oldValue: was, newValue: is } = fields["System.State"] ?? {};
    const title = fields["System.Title"];
    const tags = fields["System.Tags"];
    const [before, after] = [tagsOf(tags?.oldValue), tagsOf(tags?.newValue)];
    const assigned = fields["System.AssignedTo"];
    const [from, to] = [person(assigned?.oldValue), person(assigned?.newValue)];
    return [
      ...(was && is ? ["moved to " + is] : []),
      ...(title?.oldValue ? ["changed the title to " + title.newValue] : []),
      ...after.filter((tag) => !before.includes(tag)).map((tag) => "added " + tag),
      ...before.filter((tag) => !after.includes(tag)).map((tag) => "removed " + tag),
      ...(to && to !== from ? ["assigned " + to] : from && !to ? ["unassigned " + from] : []),
    ];
  }
  /** A linked pull request can be in any project of the organization, also in one that is hidden. */
  async function linked(relations: Item["relations"]) {
    const numbers = (relations ?? []).flatMap(({ rel, url }) => {
      const id = /^vstfs:\/\/\/Git\/PullRequestId\/.*(?:%2F|\/)([1-9]\d*)$/i.exec(url)?.[1];
      return rel === "ArtifactLink" && id ? [Number(id)] : [];
    });
    type Pull = { title: string; repository: { name: string; project: { name: string } } };
    const found = await Promise.all(
      [...new Set(numbers)].slice(0, 10).map((number) =>
        api.get<Pull>(path`/_apis/git/pullrequests/${number}`, version).then(
          ({ title, repository: { name, project } }) => ({
            host,
            repository: project.name + "/" + name,
            number,
            title,
            url: site + path`/${project.name}/_git/${name}/pullrequest/${number}`,
          }),
          (error) => {
            if (isRefused(error)) return undefined;
            throw error;
          },
        ),
      ),
    );
    return found.filter((pull) => pull !== undefined);
  }
  return {
    service: "Azure DevOps",
    host,
    repository,
    url,
    async list({ status, who, order, q, labels, assignee }, after) {
      if (who === "mentioned") throw Error("Azure DevOps cannot list the issues that mention you.");
      const cursor = after === null ? undefined : /^([\d-]{10}T[\d:.]+Z)\|(\d{1,10})$/.exec(after);
      if (cursor === null) throw Error("Invalid page.");
      const closed = await finished();
      const states = `(${closed.map(quoted).join(", ")})`;
      const date = order === "created" ? "[System.CreatedDate]" : "[System.ChangedDate]";
      const text = q.trim();
      const id = /^#?([1-9]\d{0,9})$/.exec(text)?.[1];
      const title = "[System.Title] CONTAINS " + quoted(text);
      const where = [
        "[System.TeamProject] = " + quoted(project),
        status === "open" && "[System.State] NOT IN " + states,
        status === "closed" && "[System.State] IN " + states,
        who === "assigned" && "[System.AssignedTo] = @Me",
        who === "authored" && "[System.CreatedBy] = @Me",
        text && (id ? `([System.Id] = ${id} OR ${title})` : title),
        ...labels.map((label) => "[System.Tags] CONTAINS " + quoted(label)),
        assignee && "[System.AssignedTo] = " + quoted(assignee),
        cursor &&
          `(${date} < '${cursor[1]}' OR (${date} = '${cursor[1]}' AND [System.Id] < ${cursor[2]}))`,
      ];
      const { workItems = [] } = await api.post<{ workItems?: { id: number }[] }>(
        root + "/wiql",
        {
          query: `SELECT [System.Id] FROM WorkItems WHERE ${where.filter(Boolean).join(" AND ")} ORDER BY ${date} DESC, [System.Id] DESC`,
        },
        { ...version, timePrecision: true, $top: PAGE + 1 },
      );
      const ids = workItems.slice(0, PAGE).map(({ id }) => id);
      if (!ids.length) return { rows: [], next: null };
      const { value = [] } = await api.post<List<Item | null>>(
        root + "/workitemsbatch",
        { ids, fields: LISTED, errorPolicy: "Omit" },
        version,
      );
      const items = value
        .filter((item) => item !== null)
        .toSorted((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
      const last = items.at(-1);
      // As Azure wrote it, because it keeps more digits than a JavaScript date.
      const reached = last?.fields[order === "created" ? "System.CreatedDate" : "System.ChangedDate"];
      return {
        rows: items.map((item) => row(item, closed)),
        next: workItems.length > PAGE && last ? `${reached}|${last.id}` : null,
      };
    },
    async detail(number) {
      const none = () => Error("Issue not found. Check the number and your access.");
      const item = path`/workItems/${number}`;
      const [found, closed, page, updates] = await Promise.all([
        api.get<Item>(root + item, { ...version, $expand: "all" }),
        finished(),
        comments(number),
        api.get<List<Update>>(root + item + "/updates", { ...version, $top: 200 }),
      ]).catch((error) => {
        throw error instanceof ServiceError && error.status === 404 ? none() : error;
      });
      const { fields, multilineFieldsFormat: formats, relations } = found;
      // Azure answers for every project of the organization.
      if (fields["System.TeamProject"]?.toLowerCase() !== project.toLowerCase()) throw none();
      // A bug keeps its text in a field of its own.
      const field = fields["System.Description"]?.trim()
        ? "System.Description"
        : "Microsoft.VSTS.TCM.ReproSteps";
      return {
        ...row(found, closed),
        ...page,
        body: markdown(fields[field], formats?.[field]),
        can: [],
        status: fields["System.State"] ?? "",
        statuses: [],
        pulls: await linked(relations),
        events: (updates.value ?? [])
          .filter(({ id }) => id > 1)
          .flatMap((update) => {
            // The newest revision is dated to the year 9999.
            const changed = update.fields?.["System.ChangedDate"]?.newValue;
            return said(update).map((text, at) => ({
              id: `u${update.id}-${at}`,
              createdAt: utc(typeof changed === "string" ? changed : update.revisedDate),
              actor: by(update.revisedBy),
              text,
            }));
          }),
        reactions: [],
      };
    },
    comments: (number, before) => comments(number, before),
    async options() {
      const teams = path`/_apis/projects/${project}/teams`;
      type Member = { identity: Identity };
      const [tags, members] = await Promise.all([
        api.get<List<{ name: string }>>(root + "/tags", version),
        // The nearest thing to who can be assigned. A token may not reach it.
        api
          .get<List<{ id: string }>>(teams, { ...version, $top: 5 })
          .then(({ value = [] }) =>
            Promise.all(
              value.map(({ id }) =>
                api.get<List<Member>>(teams + path`/${id}/members`, { ...version, $top: 100 }),
              ),
            ),
          )
          .catch((error) => {
            if (isRefused(error)) return [];
            throw error;
          }),
      ]);
      const people = members
        .flatMap(({ value = [] }) => value)
        .filter(({ identity }) => !identity.isContainer)
        .map(({ identity }) => by(identity));
      return {
        labels: (tags.value ?? []).map(({ name }) => ({ name, color: "" })),
        assignees: [...new Set(people)].sort(),
        moreLabels: false,
        moreAssignees: true,
      };
    },
    async create({ title, body, labels }) {
      const names = (await types()).filter(({ isDisabled }) => !isDisabled).map(({ name }) => name);
      const kind = KINDS.find((name) => names.includes(name)) ?? names[0];
      if (!kind) throw Error("This Azure DevOps project has no work item type to file an issue as.");
      const field = kind === "Bug" ? "Microsoft.VSTS.TCM.ReproSteps" : "System.Description";
      const add = (path: string, value: string) => ({ op: "add", path, value });
      const { data } = await api.json<{ id: number }>(`${root}/workitems/$${encodeURIComponent(kind)}`, {
        method: "POST",
        query: version,
        type: "application/json-patch+json",
        body: [
          add("/fields/System.Title", title),
          ...(body
            ? [add("/fields/" + field, body), add("/multilineFieldsFormat/" + field, "Markdown")]
            : []),
          ...(labels.length ? [add("/fields/System.Tags", labels.join("; "))] : []),
        ],
      });
      return data.id;
    },
  };
}
