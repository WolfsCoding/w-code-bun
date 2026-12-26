import { Effect } from "effect";
import type { PullRow } from "@w-code/pulls/model";
import type { ServiceContext } from ".";
import { mergeChoice, offered } from "./actions";
import { gitlabActions, obstacle, undrafted } from "./gitlabActions";
import { gitlabIssues } from "./gitlabIssues";
import { ServiceError, TransportError, path, type Api } from "./http";
import type { PullEvent, PullService, ServiceDetail } from "./pulls";

export type Nodes<T> = { nodes: (T | null)[] };
export type Person = { username: string } | null;
type Row = {
  iid: string;
  title: string;
  state: "opened" | "closed" | "merged" | "locked";
  draft: boolean;
  updatedAt: string;
  conflicts: boolean;
  author: Person;
  labels: Nodes<{ title: string; color: string }>;
  approvedBy: Nodes<{ username: string }>;
  reviewers: Nodes<{
    username: string;
    mergeRequestInteraction: { reviewState: string | null } | null;
  }>;
  diffStatsSummary: { additions: number; deletions: number; fileCount: number } | null;
  headPipeline: { status: string } | null;
};
type Note = {
  author: Person;
  createdAt: string;
  body: string;
  system: boolean;
  position: {
    newPath: string | null;
    oldPath: string | null;
    newLine: number | null;
    oldLine: number | null;
  } | null;
};
type Detail = Row & {
  userPermissions: Record<
    "canMerge" | "createNote" | "updateMergeRequest" | "adminMergeRequest",
    boolean
  >;
  detailedMergeStatus: string | null;
  squashOnMerge: boolean;
  autoMergeEnabled: boolean;
  availableAutoMergeStrategies: string[] | null;
  description: string | null;
  sourceBranch: string;
  targetBranch: string;
  diffHeadSha: string | null;
  assignees: Nodes<{ username: string }>;
  headPipeline: {
    status: string;
    jobs: Nodes<{ name: string; status: string; webPath: string | null }> & {
      pageInfo: { hasNextPage: boolean };
    };
  } | null;
  discussions: Nodes<{
    id: string;
    userPermissions: { resolveNote: boolean };
    resolvable: boolean;
    resolved: boolean;
    notes: Nodes<Note> & { pageInfo: { hasNextPage: boolean } };
  }> & { pageInfo: { hasPreviousPage: boolean } };
};

export type Project = {
  /** Only in answers of the paid editions. */
  merge_trains_enabled?: boolean;
  default_branch: string | null;
  merge_method: "merge" | "rebase_merge" | "ff";
  squash_option?: "never" | "always" | "default_on" | "default_off";
};

// Every field is in the free edition too. A server refuses a whole query for one it lacks.
const fields = `
  iid title state draft updatedAt conflicts author { username }
  labels(first: 20) { nodes { title color } }
  approvedBy(first: 20) { nodes { username } }
  reviewers(first: 20) { nodes { username mergeRequestInteraction { reviewState } } }
  diffStatsSummary { additions deletions fileCount }
`;
const listing = `query Pulls($path: ID!, $after: String, $state: MergeRequestState, $sort: MergeRequestSort,
  $search: String, $labels: [String!], $iids: [String!], $author: String, $reviewer: String) {
  project(fullPath: $path) {
    mergeRequests(first: 30, after: $after, state: $state, sort: $sort, search: $search,
      labels: $labels, iids: $iids, authorUsername: $author, reviewerUsername: $reviewer) {
      count pageInfo { hasNextPage endCursor }
      nodes { ${fields} headPipeline { status } }
    }
  }
}`;
const detail = `query Pull($path: ID!, $iid: String!) {
  project(fullPath: $path) {
    mergeRequest(iid: $iid) {
      ${fields}
      description sourceBranch targetBranch diffHeadSha detailedMergeStatus
      squashOnMerge autoMergeEnabled availableAutoMergeStrategies
      userPermissions { canMerge createNote updateMergeRequest adminMergeRequest }
      assignees(first: 20) { nodes { username } }
      headPipeline { status jobs(first: 100) { pageInfo { hasNextPage } nodes { name status webPath } } }
      discussions(last: 50) {
        pageInfo { hasPreviousPage }
        nodes {
          id resolvable resolved userPermissions { resolveNote }
          notes(first: 20) {
            pageInfo { hasNextPage }
            nodes { author { username } createdAt body system position { newPath oldPath newLine oldLine } }
          }
        }
      }
    }
  }
}`;

export const present = <T>({ nodes }: Nodes<T>) => nodes.filter((node) => node !== null);
export const gone = "Deleted user";
export async function graphql<T>(api: Api, query: string, variables: Record<string, unknown>) {
  return api.run(graphqlEffect<T>(api, query, variables));
}
export function graphqlEffect<T>(api: Api, query: string, variables: Record<string, unknown>) {
  return Effect.gen(function* () {
    const { data, errors } = yield* api.effects.post<{ data?: T; errors?: { message: string }[] }>(
      "/graphql",
      {
        query,
        variables,
      },
    );
    if (errors?.length)
      return yield* Effect.fail(
        new TransportError({
          message: "GitLab rejected the request: " + errors[0].message.slice(0, 300),
        }),
      );
    if (!data)
      return yield* Effect.fail(
        new TransportError({
          message: "GitLab returned an unreadable response. Check the address in Settings.",
        }),
      );
    return data;
  });
}

const waiting = new Set([
  "CREATED",
  "WAITING_FOR_RESOURCE",
  "WAITING_FOR_CALLBACK",
  "PREPARING",
  "PENDING",
  "RUNNING",
  "SCHEDULED",
]);
const checks = (status: string) =>
  status === "FAILED" ? "FAILURE" : waiting.has(status) ? "PENDING" : status;
const runs: Record<string, string> = { FAILED: "FAILURE", RUNNING: "IN_PROGRESS", PENDING: "QUEUED" };
const states = { open: "opened", closed: "closed", merged: "merged", all: "all" };
const sorts = { updated: "UPDATED_DESC", newest: "CREATED_DESC", oldest: "CREATED_ASC" };

export function gitlabPulls(context: ServiceContext): PullService {
  const { api, site, host, repository, login } = context;
  const project = path`/v4/projects/${repository}`;
  const url = (number: number) => `${site}/${repository}/-/merge_requests/${number}`;
  const reviewed = (item: Row) =>
    present(item.reviewers).some(
      ({ username, mergeRequestInteraction }) =>
        username === login &&
        /^(?:APPROVED|REQUESTED_CHANGES|REVIEWED)$/.test(mergeRequestInteraction?.reviewState ?? ""),
    );
  function row(item: Row): Omit<PullRow, "host" | "repository"> {
    const reviewers = present(item.reviewers);
    const number = Number(item.iid);
    return {
      number,
      title: undrafted(item.title),
      url: url(number),
      state: item.state === "merged" ? "merged" : item.state === "closed" ? "closed" : "open",
      draft: item.draft && item.state === "opened",
      author: item.author?.username ?? gone,
      updatedAt: item.updatedAt,
      labels: present(item.labels).map(({ title, color }) => ({
        name: title,
        color: color.replace("#", ""),
      })),
      additions: item.diffStatsSummary?.additions,
      deletions: item.diffStatsSummary?.deletions,
      review: reviewers.some(
        (person) => person.mergeRequestInteraction?.reviewState === "REQUESTED_CHANGES",
      )
        ? "CHANGES_REQUESTED"
        : present(item.approvedBy).length &&
            reviewers.every((person) => person.mergeRequestInteraction?.reviewState === "APPROVED")
          ? "APPROVED"
          : reviewers.length
            ? "REVIEW_REQUIRED"
            : null,
      checks: item.headPipeline && checks(item.headPipeline.status),
      conflicts: item.conflicts,
    };
  }
  function events(item: Detail): PullEvent[] {
    return present(item.discussions).flatMap(({ id, notes, resolvable, resolved, userPermissions }) =>
      present(notes).flatMap(({ author, createdAt, body, system, position }): PullEvent[] => {
        const event = { author: author?.username ?? gone, date: createdAt };
        if (system)
          return body === "approved this merge request"
            ? [{ ...event, body: "", state: "APPROVED" }]
            : body === "unapproved this merge request"
              ? [{ ...event, body: "", state: "DISMISSED" }]
              : body === "requested changes"
                ? [{ ...event, body: "", state: "CHANGES_REQUESTED" }]
                : [];
        const file = position?.newPath ?? position?.oldPath;
        const line = position?.newLine ?? position?.oldLine;
        return [
          {
            ...event,
            body,
            ...(file && { location: file + (line ? ":" + line : "") }),
            ...(file && resolvable && { resolved }),
            ...(file && {
              thread: {
                // The rest of the API takes the end of "gid://gitlab/DiffDiscussion/6a9c…".
                id: id.slice(id.lastIndexOf("/") + 1),
                side: position?.newLine ? "right" : "left",
                canReply: item.userPermissions.createNote,
                canResolve: resolvable && userPermissions.resolveNote,
              },
            }),
          },
        ];
      }),
    );
  }
  function offers(
    item: Detail,
    { merge_method, squash_option, merge_trains_enabled: train = false }: Project,
    found: PullEvent[],
  ) {
    const open = item.state === "opened";
    const { canMerge, createNote, updateMergeRequest, adminMergeRequest } = item.userPermissions;
    const usual = merge_method === "merge" ? "merge" : "rebase";
    const squash = item.squashOnMerge ? "squash" : usual;
    const choice = mergeChoice(
      {
        merge: usual === "merge" && squash_option !== "always",
        rebase: usual === "rebase" && squash_option !== "always",
        squash: squash_option !== "never",
      },
      squash,
    );
    const mergeable = open && canMerge && !item.draft && !item.autoMergeEnabled;
    const blocked = obstacle(item.detailedMergeStatus ?? "");
    return {
      merge: {
        ...choice,
        queue: train,
        ...(item.autoMergeEnabled && { waiting: train ? "queue" : squash }),
        ...(blocked && { blocked }),
      },
      verdicts:
        item.author?.username === login
          ? ["comment", "approve"]
          : ["comment", "approve", "request changes"],
      can: offered({
        merge: mergeable,
        autoMerge: mergeable && !!item.availableAutoMergeStrategies?.length,
        cancelAutoMerge: open && item.autoMergeEnabled && canMerge,
        close: open && updateMergeRequest,
        reopen: item.state === "closed" && updateMergeRequest,
        ready: open && item.draft && updateMergeRequest,
        draft: open && !item.draft && updateMergeRequest,
        comment: createNote,
        review: open && createNote,
        reply: found.some(({ thread }) => thread?.canReply),
        resolve: found.some(({ thread }) => thread?.canResolve),
        edit: updateMergeRequest,
        labels: adminMergeRequest,
        assignees: adminMergeRequest,
        reviewers: open && adminMergeRequest,
      }),
    } satisfies Partial<ServiceDetail>;
  }
  return {
    service: "GitLab",
    host,
    repository,
    viewer: login,
    url,
    async list({ state, sort, involvement, text, labels, number }, after) {
      if (sort === "comments") throw Error("GitLab does not sort by comments. Choose another order.");
      const reviewing = involvement === "reviewing";
      // GitLab also lists what this account has reviewed already, so a page may hold no match at all.
      return api.run(
        Effect.gen(function* () {
          for (let read = 1; ; read++) {
            const data = yield* graphqlEffect<{
              project: {
                mergeRequests: Nodes<Row> & {
                  count: number;
                  pageInfo: { hasNextPage: boolean; endCursor: string | null };
                };
              } | null;
            }>(api, listing, {
              path: repository,
              after,
              state: states[state],
              sort: sorts[sort],
              search: number || !text ? undefined : text,
              iids: number ? [String(number)] : undefined,
              labels: labels.length ? labels : undefined,
              author: involvement === "authored" ? login : undefined,
              reviewer: reviewing ? login : undefined,
            });
            if (!data.project) return yield* Effect.fail(missing(repository));
            const { count, pageInfo, ...page } = data.project.mergeRequests;
            const found = present(page).filter((item) => !reviewing || !reviewed(item));
            after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
            if (!found.length && after && read < 5) continue;
            return { rows: found.map(row), total: reviewing ? null : count, next: after };
          }
        }),
      );
    },
    async detail(number) {
      const [data, rules] = await Promise.all([
        graphql<{ project: { mergeRequest: Detail | null } | null }>(api, detail, {
          path: repository,
          iid: String(number),
        }),
        api.get<Project>(project),
      ]);
      const item = data.project?.mergeRequest;
      if (!item) throw Error("Pull request unavailable. Check the number and repository access.");
      const jobs = item.headPipeline?.jobs;
      const found = events(item);
      return {
        ...row(item),
        body: item.description ?? "",
        base: item.targetBranch,
        head: item.sourceBranch,
        sha: item.diffHeadSha ?? "",
        changedFiles: item.diffStatsSummary?.fileCount ?? 0,
        assignees: present(item.assignees).map((person) => person.username),
        requested: present(item.reviewers).map((person) => person.username),
        events: found,
        ...offers(item, rules, found),
        partial:
          item.discussions.pageInfo.hasPreviousPage ||
          present(item.discussions).some(({ notes }) => notes.pageInfo.hasNextPage),
        partialChecks: !!jobs?.pageInfo.hasNextPage,
        runs: (jobs ? present(jobs) : []).map(({ name, status, webPath }) => ({
          name,
          state: runs[status] ?? status,
          // The path already includes the folder a server is mounted at.
          url: webPath?.startsWith("/") ? new URL(site).origin + webPath : undefined,
        })),
      };
    },
    async files(number, page) {
      type File = { new_path: string; old_path: string; deleted_file: boolean; diff: string };
      const files = await api.get<File[]>(project + path`/merge_requests/${number}/diffs`, {
        per_page: 30,
        page,
      });
      return files.map((file) => ({
        filename: file.deleted_file ? file.old_path : file.new_path,
        ...(file.diff && { patch: file.diff.replace(/\n$/, "") }),
      }));
    },
    act: gitlabActions(context),
    async options() {
      const { labels, assignees, moreLabels, moreAssignees } = await gitlabIssues(context).options();
      return { labels, people: assignees, more: { labels: moreLabels, people: moreAssignees } };
    },
    defaultBranch: async () => (await api.get<Project>(project)).default_branch ?? "",
    async openFor(branch) {
      type Open = {
        iid: number;
        title: string;
        draft?: boolean;
        source_project_id: number;
        target_project_id: number;
      };
      const found = await api.get<Open[]>(project + "/merge_requests", {
        source_branch: branch,
        state: "opened",
      });
      // A fork can have a branch of the same name.
      const open = found.find((item) => item.source_project_id === item.target_project_id);
      return open && { number: open.iid, title: open.title, draft: !!open.draft };
    },
    async create({ title, body, head, base, draft }) {
      const created = await api.post<{ iid: number }>(project + "/merge_requests", {
        title: draft ? "Draft: " + title : title,
        description: body,
        source_branch: head,
        target_branch: base,
      });
      return created.iid;
    },
  };
}
export const missing = (repository: string) =>
  new ServiceError(`GitLab could not find ${repository}. Check the origin and your access.`, 404);
