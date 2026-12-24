import { by, isRefused, version, type Identity, type List } from "./azure";
import { htmlToMarkdown, keepsAsMarkdown } from "./html";
import { path, ServiceError, utc } from "./http";
import type { ServiceContext } from "./index";
import { everything, named, type IssueService, type ServiceIssue } from "./issues";

// Work items of Azure Boards. They belong to the project, not to one of its repositories.
type Fields = {
  "System.Title"?: string;
  "System.State"?: string;
  "System.WorkItemType"?: string;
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
/** A bug keeps its text in a field of its own, and may have no description at all. */
const bodyField = (fields: Fields) =>
  !fields["System.Description"]?.trim() &&
  (fields["System.WorkItemType"] === "Bug" || fields["Microsoft.VSTS.TCM.ReproSteps"]?.trim())
    ? "Microsoft.VSTS.TCM.ReproSteps"
    : "System.Description";
const isMarkdown = (format?: string) => format?.toLowerCase() === "markdown";
const markdown = (text = "", format?: string) =>
  isMarkdown(format) ? text : htmlToMarkdown(text, "_(image, open in Azure DevOps to view)_");

export function azureIssues({ api, site, host, repository }: ServiceContext): IssueService {
  const [project = ""] = repository.split("/");
  const root = path`/${project}/_apis/wit`;
  const url = (number: number) => site + path`/${project}/_workitems/edit/${number}`;
  const types = async () => (await api.get<List<Type>>(root + "/workitemtypes", version)).value ?? [];
  /** Every process names its own states, so the category says which of them are finished. */
  function finished(kinds: Type[]) {
    const found = kinds.flatMap(({ states = [] }) =>
      states.filter(({ category }) => FINISHED.includes(category)).map(({ name }) => name.toLowerCase()),
    );
    return found.length ? [...new Set(found)] : STOCK;
  }
  const standing = (state: string, closed: string[]) =>
    closed.includes(state.toLowerCase()) ? ("CLOSED" as const) : ("OPEN" as const);
  function row({ id, fields }: Item, closed: string[]): ServiceIssue {
    const assignee = person(fields["System.AssignedTo"]);
    const state = standing(fields["System.State"] ?? "", closed);
    const created = utc(fields["System.CreatedDate"] ?? "");
    const ended = fields["Microsoft.VSTS.Common.ClosedDate"];
    return {
      number: id,
      title: fields["System.Title"] ?? "",
      state,
      stateReason: null,
      author: person(fields["System.CreatedBy"]) ?? "Deleted user",
      createdAt: created,
      updatedAt: utc(fields["System.ChangedDate"] ?? created),
      closedAt: state === "CLOSED" && ended ? utc(ended) : null,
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
  /** The nearest thing to who can be assigned. A token may not reach it. */
  async function people() {
    const teams = path`/_apis/projects/${project}/teams`;
    type Member = { identity: Identity };
    const members = await api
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
      });
    const found = members
      .flatMap(({ value = [] }) => value.map(({ identity }) => identity))
      .filter(({ isContainer }) => !isContainer);
    // Someone can be in several teams.
    return [...new Map(found.map((identity) => [identity.id, identity])).values()];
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
      const closed = finished(await types());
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
      const [found, kinds, page, updates] = await Promise.all([
        api.get<Item>(root + item, { ...version, $expand: "all" }),
        types(),
        comments(number),
        api.get<List<Update>>(root + item + "/updates", { ...version, $top: 200 }),
      ]).catch((error) => {
        throw error instanceof ServiceError && error.status === 404 ? none() : error;
      });
      const { fields, multilineFieldsFormat: formats, relations } = found;
      // Azure answers for every project of the organization.
      if (fields["System.TeamProject"]?.toLowerCase() !== project.toLowerCase()) throw none();
      const field = bodyField(fields);
      const closed = finished(kinds);
      const states = kinds.find(({ name }) => name === fields["System.WorkItemType"])?.states ?? [];
      const statuses = states
        .filter(({ name }) => name !== fields["System.State"])
        .map(({ name }) => ({ id: name, name, state: standing(name, closed), stateReason: null }));
      return {
        ...row(found, closed),
        ...page,
        body: markdown(fields[field], formats?.[field]),
        can: everything.filter((kind) => kind !== "status" || statuses.length),
        status: fields["System.State"] ?? "",
        statuses,
        oneAssignee: true,
        ...(!isMarkdown(formats?.[field]) &&
          !keepsAsMarkdown(fields[field] ?? "") && {
            bodyLocked:
              "This description has formatting that would be lost here. Edit it in Azure DevOps.",
          }),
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
      const [tags, members] = await Promise.all([
        api.get<List<{ name: string }>>(root + "/tags", version),
        people(),
      ]);
      return {
        labels: (tags.value ?? []).map(({ name }) => ({ name, color: "" })),
        assignees: [...new Set(members.map(by))].sort(),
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
    async change(number, change) {
      const issue = path`/workItems/${number}`;
      if ("comment" in change)
        return api.write(
          "POST",
          root + issue + "/comments",
          { text: change.comment },
          {
            query: { ...preview, format: "markdown" },
          },
        );
      const { fields } = await api.get<Item>(root + issue, version);
      const set = (field: string, value: string, op = "add") => ({
        op,
        path: "/fields/" + field,
        value,
      });
      const patch = async () => {
        if ("title" in change) return [set("System.Title", change.title)];
        if ("status" in change) return [set("System.State", change.status.id)];
        // Adding tags keeps the old ones too.
        if ("labels" in change)
          return [
            set("System.Tags", change.labels.join("; "), fields["System.Tags"] ? "replace" : "add"),
          ];
        if ("body" in change) {
          const field = bodyField(fields);
          return [
            set(field, change.body),
            { op: "add", path: "/multilineFieldsFormat/" + field, value: "Markdown" },
          ];
        }
        const [name] = change.assignees;
        if (!name) return [set("System.AssignedTo", "")];
        const member = named(await people(), name, by, `No team of this project has "${name}".`);
        return [set("System.AssignedTo", member.uniqueName ?? name)];
      };
      await api.write("PATCH", root + issue, await patch(), {
        query: version,
        type: "application/json-patch+json",
      });
    },
  };
}
