import { Effect } from "effect";
import { structuredPatch } from "diff";
import { mergeMethods, verdicts, type PullDetail, type PullFile } from "@w-code/pulls/model";
import { mergeChoice, offered } from "./actions";
import { azureActions, completer, strategies } from "./azureActions";
import { path, ServiceError, utc, type Api } from "./http";
import type { ServiceContext } from ".";
import { count } from "./patch";
import type { PullEvent, PullService } from "./pulls";

// Azure DevOps Services, from the documented answers of its REST API 7.1.
export type Identity = {
  id?: string;
  displayName?: string;
  uniqueName?: string;
  isContainer?: boolean;
};
export type List<T> = { value?: T[] };
export type Pull = {
  pullRequestId: number;
  title: string;
  description?: string;
  status: "active" | "completed" | "abandoned";
  isDraft?: boolean;
  createdBy?: Identity;
  creationDate: string;
  closedDate?: string;
  sourceRefName: string;
  targetRefName: string;
  mergeStatus?: string;
  mergeFailureMessage?: string;
  autoCompleteSetBy?: Identity | null;
  completionOptions?: { mergeStrategy?: string } | null;
  lastMergeSourceCommit?: { commitId: string };
  forkSource?: object | null;
  reviewers?: (Identity & { vote: number })[];
  labels?: { name: string }[] | null;
  repository: { project: { id: string } };
};
type Thread = {
  id: number;
  isDeleted?: boolean;
  status?: string;
  threadContext?: {
    filePath?: string;
    rightFileStart?: { line: number } | null;
    leftFileStart?: { line: number } | null;
  } | null;
  properties?: Record<string, { $value?: unknown }> | null;
  identities?: Record<string, Identity> | null;
  comments?: {
    author?: Identity;
    content?: string;
    publishedDate: string;
    commentType?: string;
    isDeleted?: boolean;
  }[];
};
type Status = {
  state: string;
  context?: { name?: string; genre?: string | null };
  targetUrl?: string | null;
};
type Evaluation = {
  status: string;
  context?: { buildId?: number; buildDefinitionName?: string; isExpired?: boolean } | null;
  configuration: {
    isEnabled?: boolean;
    isDeleted?: boolean;
    isBlocking?: boolean;
    type: { id: string; displayName?: string };
    settings?: Partial<
      Record<"allowNoFastForward" | "allowSquash" | "allowRebase" | "allowRebaseMerge", boolean>
    > & {
      displayName?: string | null;
      defaultDisplayName?: string | null;
      statusName?: string;
      statusGenre?: string | null;
      manualQueueOnly?: boolean;
    };
  };
};
type Iteration = {
  id: number;
  sourceRefCommit?: { commitId: string };
  commonRefCommit?: { commitId: string };
};
type Change = {
  changeType?: string;
  changeTrackingId?: number;
  sourceServerItem?: string;
  originalPath?: string;
  item?: { path?: string; gitObjectType?: string };
};

export const version = { "api-version": "7.1" };
export const by = (person?: Identity | null) =>
  person?.displayName || person?.uniqueName || "Deleted user";
export const isRefused = (error: unknown) => error instanceof ServiceError && error.status !== 429;

const PAGE = 100;
const statuses = { open: "active", merged: "completed", closed: "abandoned", all: "all" };
const states = { active: "open", completed: "merged", abandoned: "closed" } as const;
const branchOf = (ref: string) => ref.replace(/^refs\/heads\//, "");
const checks: Record<string, string> = {
  succeeded: "SUCCESS",
  failed: "FAILURE",
  error: "FAILURE",
  notApplicable: "SKIPPED",
};
const policies: Record<string, string> = {
  approved: "SUCCESS",
  rejected: "FAILURE",
  broken: "FAILURE",
  notApplicable: "SKIPPED",
};
// The other policies wait for people, and would read as checks that never end.
const BUILD = "0609b952-1397-4640-95ec-e00a01b2c241";
const STATUS = "cbdc66da-9728-4af8-aada-9a5a32e4a226";
const STRATEGY = "fa4e907d-c16b-4a4c-9dfa-4916e5d171ab";
const settingOf: Record<
  string,
  "allowNoFastForward" | "allowSquash" | "allowRebase" | "allowRebaseMerge"
> = {
  noFastForward: "allowNoFastForward",
  squash: "allowSquash",
  rebase: "allowRebase",
  rebaseMerge: "allowRebaseMerge",
};

/** Git counts an empty side from the line before it. */
const range = (start: number, lines: number) => `${lines ? start : start - 1},${lines}`;

/** Azure answers with whole files, so the patch is made here. */
async function patchOf(
  read: (file: string, commit: string) => Promise<string | null>,
  change: Change,
  { commonRefCommit: from, sourceRefCommit: to }: Iteration,
): Promise<PullFile> {
  const type = (change.changeType ?? "").toLowerCase();
  const source = change.sourceServerItem ?? change.originalPath;
  const file = change.item?.path ?? source ?? "";
  const bare = { filename: file.replace(/^\/+/, ""), additions: 0, deletions: 0 };
  // A submodule has no text.
  if (!file || !from || !to || (change.item?.gitObjectType ?? "blob") !== "blob") return bare;
  const [before, after] = await Promise.all([
    /\badd\b/.test(type) ? "" : read(source ?? file, from.commitId),
    /\bdelete\b/.test(type) ? "" : read(file, to.commitId),
  ]);
  if (before === null || after === null) return bare;
  // The limits stop a rewritten file from holding up the rest.
  const { hunks } = structuredPatch(file, file, before, after, undefined, undefined, {
    context: 3,
    maxEditLength: 5000,
    timeout: 2000,
  }) ?? { hunks: [] };
  if (!hunks.length) return bare;
  const patch = hunks
    .map(
      (hunk) =>
        `@@ -${range(hunk.oldStart, hunk.oldLines)} +${range(hunk.newStart, hunk.newLines)} @@\n` +
        hunk.lines.join("\n"),
    )
    .join("\n");
  return { ...bare, ...count(patch), patch };
}

/** The most that is read of one file. Larger ones are shown without their lines. */
const LARGE = 512 * 1024;
const reader = (api: Api, root: string) => async (file: string, commit: string) => {
  const found = await api
    .get<{ content?: string; contentMetadata?: { isBinary?: boolean } }>(root + "/items", {
      ...version,
      path: file,
      "versionDescriptor.version": commit,
      "versionDescriptor.versionType": "commit",
      includeContent: true,
      includeContentMetadata: true,
      $format: "json",
    })
    .catch((error) => {
      if (error instanceof ServiceError && error.status === 404) return undefined;
      throw error;
    });
  const text = found?.content ?? "";
  return !found || found.contentMetadata?.isBinary || text.includes("\0") || text.length > LARGE
    ? null
    : text;
};

/** What both reading and changing a pull request need to know about it. */
export function azureReads({ api, repository }: ServiceContext) {
  const [project = "", name = ""] = repository.split("/");
  const root = path`/${project}/_apis/git/repositories/${name}`;
  const pulls = root + "/pullrequests";
  const latest = (number: number) =>
    api.effects
      .get<List<Iteration>>(pulls + path`/${number}` + "/iterations", version)
      .pipe(Effect.map(({ value }) => value?.toSorted((a, b) => b.id - a.id)[0]));
  const lastIteration = (number: number) => api.run(latest(number));
  const diff = (number: number, iteration: number, top: number, skip: number) =>
    api.effects.get<{ changeEntries?: Change[] }>(
      pulls + path`/${number}/iterations/${iteration}` + "/changes",
      { ...version, $top: top, $skip: skip },
    );
  const changes = (...args: Parameters<typeof diff>) => api.run(diff(...args));
  /** The policies of the base branch. `evaluations` is null when this account may not read them. */
  const policies = Effect.fn("azure.policies")(function* ({ pullRequestId, repository }: Pull) {
    const evaluations = yield* api.effects
      .get<List<Evaluation>>(path`/${project}/_apis/policy/evaluations`, {
        "api-version": "7.1-preview.1",
        artifactId: `vstfs:///CodeReview/CodeReviewId/${repository.project.id}/${pullRequestId}`,
      })
      .pipe(
        Effect.map(({ value = [] }) =>
          value.filter(
            ({ configuration }) => configuration.isEnabled !== false && !configuration.isDeleted,
          ),
        ),
        Effect.catch((error) => (isRefused(error) ? Effect.succeed(null) : Effect.fail(error))),
      );
    const blocking = (evaluations ?? []).filter(({ configuration }) => configuration.isBlocking);
    const limits = blocking.filter(
      ({ configuration }) => configuration.type.id.toLowerCase() === STRATEGY,
    );
    return {
      evaluations,
      allowed: (strategy: string) =>
        limits.every(({ configuration }) => configuration.settings?.[settingOf[strategy]]),
      /** The names of those that are not met yet. */
      open: blocking
        .filter(
          (policy) => !limits.includes(policy) && !/^(approved|notApplicable)$/.test(policy.status),
        )
        .map(
          ({ configuration: { settings, type }, context }) =>
            settings?.displayName || context?.buildDefinitionName || type.displayName || "a policy",
        ),
    };
  });
  const rulesOf = (item: Pull) => api.run(policies(item));
  return {
    project,
    name,
    root,
    pulls,
    lastIteration,
    changes,
    rulesOf,
    effects: { latest, diff, policies },
  };
}

export function azurePulls(context: ServiceContext): PullService {
  const { api, site, host, repository, login, user = "" } = context;
  const { project, name, root, pulls, lastIteration, changes, rulesOf } = azureReads(context);
  const url = (number: number) => site + path`/${project}/_git/${name}/pullrequest/${number}`;

  function row(item: Pull) {
    const votes = (item.reviewers ?? []).map(({ vote }) => vote);
    const state = states[item.status] ?? "open";
    return {
      number: item.pullRequestId,
      title: item.title,
      url: url(item.pullRequestId),
      state,
      draft: item.isDraft ?? false,
      author: by(item.createdBy),
      // Azure keeps no date of the last change.
      updatedAt: utc(item.closedDate ?? item.creationDate),
      labels: (item.labels ?? []).map(({ name }) => ({ name, color: "" })),
      review: votes.some((vote) => vote < 0)
        ? "CHANGES_REQUESTED"
        : votes.includes(0)
          ? "REVIEW_REQUIRED"
          : votes.length
            ? "APPROVED"
            : null,
      checks: null,
      conflicts: state === "open" && item.mergeStatus === "conflicts",
    };
  }
  const pageEffect = (skip: number, query: Record<string, string | undefined>) =>
    Effect.map(
      api.effects.get<List<Pull>>(pulls, { ...version, ...query, $top: PAGE, $skip: skip }),
      (data) => data.value ?? [],
    );
  const page = (...args: Parameters<typeof pageEffect>) => api.run(pageEffect(...args));
  /** Azure does not say what an account may do. It gives its reason when it refuses. */
  function offers(item: Pull, rules: Awaited<ReturnType<typeof rulesOf>>) {
    const open = item.status === "active";
    const own = !!user && item.createdBy?.id === user;
    const waiting = open && !!completer(item);
    const methodOf = (strategy?: string) =>
      mergeMethods.find((method) => strategies[method].includes(strategy ?? ""));
    const chosen = methodOf(item.completionOptions?.mergeStrategy);
    const allowed = (method: keyof typeof strategies) => strategies[method].some(rules.allowed);
    const choice = mergeChoice(
      { merge: allowed("merge"), squash: allowed("squash"), rebase: allowed("rebase") },
      chosen,
    );
    const conflicts = item.mergeStatus === "conflicts";
    const blocked = conflicts
      ? "It has conflicts with the base branch."
      : rules.open.length && `Not met yet: ${[...new Set(rules.open)].join(", ")}.`;
    const mergeable = open && !item.isDraft && !waiting;
    return {
      merge: {
        ...choice,
        ...(waiting && { waiting: chosen ?? "merge" }),
        ...(open && blocked && { blocked }),
      },
      verdicts: own ? verdicts.filter((verdict) => verdict !== "request changes") : [...verdicts],
      can: offered({
        merge: mergeable,
        // With nothing to wait for it would merge at once.
        autoMerge: mergeable && !conflicts && rules.open.length,
        cancelAutoMerge: waiting,
        close: open,
        reopen: item.status === "abandoned",
        ready: open && item.isDraft,
        draft: open && !item.isDraft,
        comment: true,
        review: open,
        reply: true,
        resolve: true,
        edit: open,
      }),
    };
  }

  return {
    service: "Azure DevOps",
    host,
    repository,
    viewer: login,
    url,
    async list({ state, sort, involvement, text, labels, number }, after) {
      if (sort === "oldest" || sort === "comments")
        throw Error("Azure DevOps lists only the newest pull requests first. Choose another order.");
      const skip = Number(after ?? 0);
      if (!Number.isSafeInteger(skip) || skip < 0) throw Error("Invalid page.");
      const query = {
        "searchCriteria.status": statuses[state],
        "searchCriteria.creatorId": involvement === "authored" ? user : undefined,
        "searchCriteria.reviewerId": involvement === "reviewing" ? user : undefined,
      };
      const words = text.toLowerCase();
      const wanted = (item: Pull) =>
        (number ? item.pullRequestId === number : item.title.toLowerCase().includes(words)) &&
        labels.every((label) =>
          item.labels?.some(({ name }) => name.toLowerCase() === label.toLowerCase()),
        );
      // Azure cannot search titles, so a search reads a few pages at once.
      return api.run(
        Effect.gen(function* () {
          for (let at = skip, read = 1; ; at += PAGE, read++) {
            const found = yield* pageEffect(at, query);
            const rows = found.filter(wanted).map(row);
            const more = found.length === PAGE;
            if (!rows.length && more && read < 5) continue;
            const exact = !skip && !more && read === 1;
            return { rows, total: exact ? rows.length : null, next: more ? String(at + PAGE) : null };
          }
        }),
      );
    },
    async detail(number) {
      const pull = pulls + path`/${number}`;
      const [item, labels, threads, reported, iteration] = await Promise.all([
        api.get<Pull>(pull, version),
        // A single pull request leaves its labels out.
        api.get<List<{ name: string }>>(pull + "/labels", version),
        api.get<List<Thread>>(pull + "/threads", version),
        api.get<List<Status>>(pull + "/statuses", version),
        lastIteration(number),
      ]).catch((error) => {
        if (error instanceof ServiceError && error.status === 404)
          throw Error("Pull request unavailable. Check the number and repository access.");
        throw error;
      });
      const [changed, rules] = await Promise.all([
        iteration ? changes(number, iteration.id, 2000, 0) : undefined,
        rulesOf(item),
      ]);
      // Every report of a status is kept, the latest last.
      const latest = new Map<string, PullDetail["runs"][number]>();
      const nameOf = (genre?: string | null, name = "status") => (genre ? genre + "/" : "") + name;
      for (const { state, context, targetUrl } of reported.value ?? [])
        latest.set(nameOf(context?.genre, context?.name), {
          name: nameOf(context?.genre, context?.name),
          state: checks[state] ?? "PENDING",
          url: targetUrl && /^https?:\/\//.test(targetUrl) ? targetUrl : undefined,
        });
      for (const { status, context, configuration } of rules.evaluations ?? []) {
        const { type, settings, isBlocking } = configuration;
        const build = type.id.toLowerCase() === BUILD;
        if (!build && type.id.toLowerCase() !== STATUS) continue;
        const known = nameOf(settings?.statusGenre, settings?.statusName);
        if (!build && latest.has(known)) continue;
        // Nobody has to run an optional build, so it does not hold up the rest.
        const idle =
          status === "queued" && !isBlocking && (settings?.manualQueueOnly || context?.isExpired);
        latest.set(`${type.id} ${settings?.displayName ?? context?.buildDefinitionName ?? known}`, {
          name:
            settings?.displayName ||
            settings?.defaultDisplayName ||
            context?.buildDefinitionName ||
            (build ? "Build" : known),
          state: idle ? "SKIPPED" : (policies[status] ?? "PENDING"),
          url: context?.buildId
            ? site + path`/${project}/_build/results` + "?buildId=" + context.buildId
            : undefined,
        });
      }
      const runs = [...latest.values()];
      const reached = runs.map(({ state }) => state);
      const waiting = (item.reviewers ?? []).filter(({ vote }) => !vote);
      return {
        ...row({ ...item, labels: labels.value }),
        ...offers(item, rules),
        checks: !reached.length
          ? null
          : (["FAILURE", "PENDING"].find((state) => reached.includes(state)) ?? "SUCCESS"),
        body: item.description ?? "",
        base: branchOf(item.targetRefName),
        head: branchOf(item.sourceRefName),
        // The trial merge can lag behind a push, and the files shown are those of the iteration.
        sha: iteration?.sourceRefCommit?.commitId ?? item.lastMergeSourceCommit?.commitId ?? "",
        changedFiles: changed?.changeEntries?.length ?? 0,
        assignees: [],
        requested: waiting.map(by),
        events: (threads.value ?? []).flatMap((thread): PullEvent[] => {
          if (thread.isDeleted) return [];
          const { properties, identities, threadContext: at } = thread;
          const property = (key: string) => properties?.[key]?.$value;
          if (property("CodeReviewThreadType") === "VoteUpdate") {
            const vote = Number(property("CodeReviewVoteResult"));
            const [comment] = thread.comments ?? [];
            const voter = identities?.[String(property("CodeReviewVotedByIdentity"))];
            return vote && comment
              ? [
                  {
                    author: by(voter ?? comment.author),
                    date: utc(comment.publishedDate),
                    body: "",
                    state: vote > 0 ? "APPROVED" : "CHANGES_REQUESTED",
                  },
                ]
              : [];
          }
          const line = at?.rightFileStart?.line ?? at?.leftFileStart?.line;
          return (thread.comments ?? [])
            .filter(
              ({ content, commentType, isDeleted }) =>
                content?.trim() && commentType !== "system" && !isDeleted,
            )
            .map((comment) => ({
              author: by(comment.author),
              date: utc(comment.publishedDate),
              body: comment.content ?? "",
              ...(at?.filePath && {
                location: at.filePath.replace(/^\/+/, "") + (line ? ":" + line : ""),
                resolved: /^(fixed|wontFix|closed|byDesign)$/.test(thread.status ?? ""),
                thread: {
                  id: String(thread.id),
                  side: at.leftFileStart && !at.rightFileStart ? ("left" as const) : ("right" as const),
                  canReply: true,
                  canResolve: true,
                },
              }),
            }));
        }),
        partial: false,
        partialChecks: rules.evaluations === null,
        runs,
      };
    },
    async files(number, at) {
      const iteration = await lastIteration(number);
      if (!iteration) return [];
      const entries =
        (await changes(number, iteration.id, 30, (at - 1) * 30)).changeEntries?.slice(0, 30) ?? [];
      const read = reader(api, root);
      const files: PullFile[] = [];
      // Two requests a file, for a few files at a time.
      for (let start = 0; start < entries.length; start += 6)
        files.push(
          ...(await Promise.all(
            entries.slice(start, start + 6).map((change) => patchOf(read, change, iteration)),
          )),
        );
      return files;
    },
    act: azureActions(context),
    async defaultBranch() {
      const { defaultBranch } = await api.get<{ defaultBranch?: string }>(root, version);
      if (!defaultBranch) throw Error("This Azure DevOps repository has no default branch yet.");
      return branchOf(defaultBranch);
    },
    async openFor(branch) {
      const found = await page(0, {
        "searchCriteria.status": "active",
        "searchCriteria.sourceRefName": "refs/heads/" + branch,
      });
      const open = found.find((item) => !item.forkSource);
      return open && row(open);
    },
    async create({ title, body, head, base, draft }) {
      const created = await api.post<Pull>(
        pulls,
        {
          title,
          description: body,
          sourceRefName: "refs/heads/" + head,
          targetRefName: "refs/heads/" + base,
          isDraft: draft,
        },
        version,
      );
      return created.pullRequestId;
    },
  };
}
