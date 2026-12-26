import { Effect } from "effect";
import type { LineComment } from "@w-code/pulls/model";
import { actionError, edited, newer, outdated, reviewEffect, type ServiceAction } from "./actions";
import { graphqlEffect, present, type Nodes, type Person, type Project } from "./gitlab";
import { path, ServiceError } from "./http";
import type { ServiceContext } from ".";
import { lineIn } from "./patch";

// The order of a review and the rebase before a merge follow T3 Code's GitLabPullRequestCli.ts.
type Current = {
  title: string;
  description: string | null;
  draft: boolean;
  sha: string;
  squash?: boolean;
  detailed_merge_status?: string;
  rebase_in_progress?: boolean;
  merge_error?: string | null;
};
type Version = {
  id: number;
  head_commit_sha: string;
  base_commit_sha: string;
  start_commit_sha: string;
};
type File = { new_path: string; old_path: string; deleted_file: boolean; diff: string };

/** What GitLab says is in the way of a merge, in lower case. The rest passes by itself. */
const obstacles: Record<string, string> = {
  ci_must_pass: "The pipeline has to pass first.",
  ci_still_running: "The pipeline is still running.",
  commits_status: "Its branch is gone or has no commits.",
  conflict: "It has conflicts with the base branch.",
  discussions_not_resolved: "Every conversation has to be resolved first.",
  not_approved: "It needs an approval first.",
  requested_changes: "A reviewer requested changes.",
  blocked_status: "Another merge request has to be merged first.",
  external_status_checks: "External status checks have to pass first.",
  jira_association: "Its title or description has to name a Jira issue.",
  missing_linked_work_item: "It has to be linked to a work item.",
  locked_paths: "Someone locked a file it changes.",
  locked_lfs_files: "Someone locked a file it changes.",
  merge_time: "It is set to merge at a later time.",
  security_policies_violations: "It goes against a security policy.",
  security_policy_pipeline_check: "It goes against a security policy.",
  title_not_matching: "Its title does not follow the rule of this project.",
};
export const obstacle = (status = "") => obstacles[status.toLowerCase()];
/** GitLab marks a draft in the title. */
export const undrafted = (title: string) => title.replace(/^\s*(?:\[draft\]|draft:|\(draft\))\s*/i, "");

const mutation = (name: string, fields = "") => `mutation Change($input: ${name}Input!) {
  change: ${name[0].toLowerCase() + name.slice(1)}(input: $input) { errors ${fields} }
}`;

export function gitlabActions({ api, repository, login }: ServiceContext) {
  const project = path`/v4/projects/${repository}`;
  const run = Effect.fn("gitlab.action")(function* (number: number, action: ServiceAction) {
    const { get, write } = api.effects;
    const request = project + path`/merge_requests/${number}`;
    const read = (query = {}) => get<Current>(request, query);
    const change = (body: object) => write("PUT", request, body);
    function mutate<T>(query: string, input = {}) {
      return Effect.gen(function* () {
        const { change } = yield* graphqlEffect<{ change: (T & { errors: string[] }) | null }>(
          api,
          query,
          {
            input: { projectPath: repository, iid: String(number), ...input },
          },
        );
        if (change?.errors[0])
          return yield* Effect.fail(actionError("GitLab rejected the request: " + change.errors[0]));
        return change;
      });
    }
    /** The free edition takes one person, and leaves out the others without a word. */
    function* assign(kind: "assignees" | "reviewers", mode: "APPEND" | "REMOVE", names: string[]) {
      const change = yield* mutate<{ mergeRequest: { people: Nodes<Person> } | null }>(
        mutation(
          kind === "assignees" ? "MergeRequestSetAssignees" : "MergeRequestSetReviewers",
          `mergeRequest { people: ${kind}(first: 100) { nodes { username } } }`,
        ),
        {
          [kind === "assignees" ? "assigneeUsernames" : "reviewerUsernames"]: names,
          operationMode: mode,
        },
      );
      const now = change?.mergeRequest && present(change.mergeRequest.people);
      const left = names.filter((name) => !now?.some((person) => person?.username === name));
      if (mode === "APPEND" && left.length)
        return yield* Effect.fail(
          actionError(`GitLab did not add ${left.join(", ")}. Its free edition takes one person only.`),
        );
    }
    /** GitLab answers 401 to an account that may not do this, as it does to a wrong token. */
    const refuse = (reason: string) => (error: Error) =>
      error instanceof ServiceError && error.status === 401 ? actionError(reason) : error;

    function* rebase(before: string) {
      yield* write("PUT", request + "/rebase", {});
      for (let tries = 0; tries < 60; tries++) {
        const now = yield* read({ include_rebase_in_progress: true });
        if (!now.rebase_in_progress && now.merge_error)
          return yield* Effect.fail(
            actionError("GitLab could not rebase the branch. " + now.merge_error),
          );
        if (!now.rebase_in_progress && now.sha !== before) return now;
        yield* Effect.sleep(1000);
      }
      return yield* Effect.fail(
        actionError("GitLab is still rebasing the branch. Refresh in a moment and merge it then."),
      );
    }
    function* merge({ method, sha }: { method: string; sha: string }, auto: boolean) {
      const [now, { merge_trains_enabled: train }] = yield* Effect.all([read(), get<Project>(project)], {
        concurrency: "unbounded",
      });
      if (now.sha !== sha) return yield* Effect.fail(actionError(newer()));
      // A plain merge skips the train, or is refused.
      auto ||= !!train;
      const behind = !auto && now.detailed_merge_status === "need_rebase";
      const current = behind ? yield* rebase(sha) : now;
      // The merge itself can only turn this on.
      if (current.squash && method !== "squash") yield* change({ squash: false });
      yield* write("PUT", request + "/merge", {
        sha: current.sha,
        ...(method === "squash" && { squash: true }),
        // Servers know one name or the other, and one that knows neither would merge at once.
        ...(auto && { merge_when_pipeline_succeeds: true, auto_merge: true }),
      }).pipe(
        Effect.mapError(refuse("GitLab does not let you merge into this branch.")),
        Effect.catch((error) => {
          if (!(error instanceof ServiceError) || ![405, 422].includes(error.status))
            return Effect.fail(error);
          return read().pipe(
            Effect.flatMap((latest) =>
              Effect.fail(
                actionError(
                  (behind ? "The branch was rebased, but GitLab does not merge it yet. " : "") +
                    (obstacle(latest.detailed_merge_status) ??
                      latest.merge_error ??
                      "GitLab is still checking whether it can be merged. Try again in a moment."),
                ),
              ),
            ),
          );
        }),
      );
    }
    /** A position names the line on both sides, so it is looked up in the diff that was reviewed. */
    function* positions(sha: string, comments: LineComment[]) {
      const versions = yield* get<Version[]>(request + "/versions", { per_page: 100 });
      const version = versions.find((item) => item.head_commit_sha === sha);
      if (!version) return yield* Effect.fail(actionError(newer()));
      const { diffs } = yield* get<{ diffs: File[] }>(request + path`/versions/${version.id}`);
      return yield* Effect.try({
        try: () =>
          comments.map(({ path: name, line, side }) => {
            const file = diffs.find(
              (item) => (item.deleted_file ? item.old_path : item.new_path) === name,
            );
            const at = file && lineIn(file.diff, side, line);
            if (!at) throw Error(`GitLab takes no comment on line ${line} of ${name}.`);
            return {
              position_type: "text",
              base_sha: version.base_commit_sha,
              start_sha: version.start_commit_sha,
              head_sha: version.head_commit_sha,
              old_path: file.old_path,
              new_path: file.new_path,
              ...(at.old && { old_line: at.old }),
              ...(at.next && { new_line: at.next }),
            };
          }),
        catch: actionError,
      });
    }

    switch (action.kind) {
      case "merge":
        return yield* merge(action, false);
      case "autoMerge":
        return yield* merge(action, true);
      case "cancelAutoMerge":
        return yield* write("POST", request + "/cancel_merge_when_pipeline_succeeds", {}).pipe(
          Effect.mapError(refuse("GitLab does not let you turn this off.")),
        );
      case "close":
      case "reopen":
        return yield* change({ state_event: action.kind });
      case "ready":
      case "draft":
        return yield* mutate(mutation("MergeRequestSetDraft"), { draft: action.kind === "draft" });
      case "comment":
        return yield* write("POST", request + "/notes", { body: action.body });
      case "reply":
        return yield* write("POST", request + path`/discussions/${action.thread}` + "/notes", {
          body: action.body,
        });
      case "resolve":
        return yield* write("PUT", request + path`/discussions/${action.thread}`, {
          resolved: action.resolved,
        });
      case "review": {
        const { sha, comments, verdict } = action;
        if (verdict === "approve" && (yield* read()).sha !== sha)
          return yield* Effect.fail(actionError(outdated()));
        const placed = comments.length ? yield* positions(sha, comments) : [];
        if (verdict === "request changes") {
          // The verdict is kept with the reviewer. It goes first, because older servers lack it.
          yield* assign("reviewers", "APPEND", [login]);
          yield* mutate(mutation("MergeRequestRequestChanges")).pipe(
            Effect.mapError((error) =>
              /doesn't exist|isn't a defined/i.test(error.message)
                ? actionError("This GitLab server cannot request changes. Send a comment instead.")
                : error,
            ),
          );
        }
        return yield* reviewEffect(
          "GitLab",
          action,
          {
            line: ({ body }, at) =>
              write("POST", request + "/discussions", { body, position: placed[at] }),
            summary: (body) => write("POST", request + "/notes", { body }),
            verdict: (verdict) =>
              verdict === "approve"
                ? write("POST", request + "/approve", { sha }).pipe(
                    Effect.mapError(
                      refuse("GitLab does not take your approval. You may have given it already."),
                    ),
                  )
                : Effect.void,
          },
          verdict === "request changes" ? "Your request for changes" : undefined,
        );
      }
      case "edit": {
        const current = yield* read();
        const { title, body } = yield* Effect.try({
          try: () =>
            edited("GitLab", action, {
              title: undrafted(current.title),
              body: current.description ?? "",
            }),
          catch: actionError,
        });
        if (title === undefined && body === undefined) return;
        return yield* change({
          ...(title && { title: (current.draft ? "Draft: " : "") + title }),
          ...(body !== undefined && { description: body }),
        });
      }
      case "labels":
        // A label's name cannot contain a comma.
        return yield* change({
          ...(action.add.length && { add_labels: action.add.join(",") }),
          ...(action.remove.length && { remove_labels: action.remove.join(",") }),
        });
      case "assignees":
      case "reviewers":
        if (action.remove.length) yield* assign(action.kind, "REMOVE", action.remove);
        if (action.add.length) yield* assign(action.kind, "APPEND", action.add);
        return;
    }
  });
  return (number: number, action: ServiceAction, signal?: AbortSignal) =>
    api.run(run(number, action), { signal });
}
