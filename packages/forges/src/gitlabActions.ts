import type { LineComment } from "@w-code/pulls/model";
import { edited, newer, outdated, sendReview, type ServiceAction } from "./actions";
import { graphql, present, type Nodes, type Person, type Project } from "./gitlab";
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
  return async (number: number, action: ServiceAction) => {
    const request = project + path`/merge_requests/${number}`;
    const read = (query = {}) => api.get<Current>(request, query);
    const change = (body: object) => api.write("PUT", request, body);
    async function mutate<T>(query: string, input = {}) {
      const { change } = await graphql<{ change: (T & { errors: string[] }) | null }>(api, query, {
        input: { projectPath: repository, iid: String(number), ...input },
      });
      if (change?.errors[0]) throw Error("GitLab rejected the request: " + change.errors[0]);
      return change;
    }
    /** The free edition takes one person, and leaves out the others without a word. */
    async function assign(kind: "assignees" | "reviewers", mode: "APPEND" | "REMOVE", names: string[]) {
      const change = await mutate<{ mergeRequest: { people: Nodes<Person> } | null }>(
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
        throw Error(`GitLab did not add ${left.join(", ")}. Its free edition takes one person only.`);
    }
    /** GitLab answers 401 to an account that may not do this, as it does to a wrong token. */
    const refuse = (reason: string) => (error: unknown) => {
      throw error instanceof ServiceError && error.status === 401 ? Error(reason) : error;
    };

    /** Runs on the server, so it is asked for until the new commits are there. */
    async function rebase(before: string) {
      await api.write("PUT", request + "/rebase", {});
      for (let tries = 0; tries < 60; tries++) {
        const now = await read({ include_rebase_in_progress: true });
        if (!now.rebase_in_progress && now.merge_error)
          throw Error("GitLab could not rebase the branch. " + now.merge_error);
        if (!now.rebase_in_progress && now.sha !== before) return now;
        await Bun.sleep(1000);
      }
      throw Error("GitLab is still rebasing the branch. Refresh in a moment and merge it then.");
    }
    async function merge({ method, sha }: { method: string; sha: string }, auto: boolean) {
      const [now, { merge_trains_enabled: train }] = await Promise.all([
        read(),
        api.get<Project>(project),
      ]);
      let current = now;
      if (current.sha !== sha) throw newer();
      // A plain merge skips the train, or is refused.
      auto ||= !!train;
      const behind = !auto && current.detailed_merge_status === "need_rebase";
      if (behind) current = await rebase(sha);
      // The merge itself can only turn this on.
      if (current.squash && method !== "squash") await change({ squash: false });
      await api
        .write("PUT", request + "/merge", {
          sha: current.sha,
          ...(method === "squash" && { squash: true }),
          // Servers know one name or the other, and one that knows neither would merge at once.
          ...(auto && { merge_when_pipeline_succeeds: true, auto_merge: true }),
        })
        .catch(refuse("GitLab does not let you merge into this branch."))
        .catch(async (error) => {
          if (!(error instanceof ServiceError) || ![405, 422].includes(error.status)) throw error;
          const now = await read();
          throw Error(
            (behind ? "The branch was rebased, but GitLab does not merge it yet. " : "") +
              (obstacle(now.detailed_merge_status) ??
                now.merge_error ??
                "GitLab is still checking whether it can be merged. Try again in a moment."),
          );
        });
    }
    /** A position names the line on both sides, so it is looked up in the diff that was reviewed. */
    async function positions(sha: string, comments: LineComment[]) {
      const versions = await api.get<Version[]>(request + "/versions", { per_page: 100 });
      const version = versions.find((item) => item.head_commit_sha === sha);
      if (!version) throw newer();
      const { diffs } = await api.get<{ diffs: File[] }>(request + path`/versions/${version.id}`);
      return comments.map(({ path: name, line, side }) => {
        const file = diffs.find((item) => (item.deleted_file ? item.old_path : item.new_path) === name);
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
      });
    }

    switch (action.kind) {
      case "merge":
        return merge(action, false);
      case "autoMerge":
        return merge(action, true);
      case "cancelAutoMerge":
        return api
          .write("POST", request + "/cancel_merge_when_pipeline_succeeds", {})
          .catch(refuse("GitLab does not let you turn this off."));
      case "close":
      case "reopen":
        return change({ state_event: action.kind });
      case "ready":
      case "draft":
        return mutate(mutation("MergeRequestSetDraft"), { draft: action.kind === "draft" });
      case "comment":
        return api.write("POST", request + "/notes", { body: action.body });
      case "reply":
        return api.write("POST", request + path`/discussions/${action.thread}` + "/notes", {
          body: action.body,
        });
      case "resolve":
        return api.write("PUT", request + path`/discussions/${action.thread}`, {
          resolved: action.resolved,
        });
      case "review": {
        const { sha, comments, verdict } = action;
        if (verdict === "approve" && (await read()).sha !== sha) throw outdated();
        const placed = comments.length ? await positions(sha, comments) : [];
        if (verdict === "request changes") {
          // The verdict is kept with the reviewer. It goes first, because older servers lack it.
          await assign("reviewers", "APPEND", [login]);
          await mutate(mutation("MergeRequestRequestChanges")).catch((error: Error) => {
            throw /doesn't exist|isn't a defined/i.test(error.message)
              ? Error("This GitLab server cannot request changes. Send a comment instead.")
              : error;
          });
        }
        return sendReview(
          "GitLab",
          action,
          {
            line: ({ body }, at) =>
              api.write("POST", request + "/discussions", { body, position: placed[at] }),
            summary: (body) => api.write("POST", request + "/notes", { body }),
            verdict: async (verdict) => {
              if (verdict === "approve")
                await api
                  .write("POST", request + "/approve", { sha })
                  .catch(refuse("GitLab does not take your approval. You may have given it already."));
            },
          },
          verdict === "request changes" ? "Your request for changes" : undefined,
        );
      }
      case "edit": {
        const current = await read();
        const { title, body } = edited("GitLab", action, {
          title: undrafted(current.title),
          body: current.description ?? "",
        });
        if (title === undefined && body === undefined) return;
        return change({
          ...(title && { title: (current.draft ? "Draft: " : "") + title }),
          ...(body !== undefined && { description: body }),
        });
      }
      case "labels":
        // A label's name cannot contain a comma.
        return change({
          ...(action.add.length && { add_labels: action.add.join(",") }),
          ...(action.remove.length && { remove_labels: action.remove.join(",") }),
        });
      case "assignees":
      case "reviewers":
        if (action.remove.length) await assign(action.kind, "REMOVE", action.remove);
        if (action.add.length) await assign(action.kind, "APPEND", action.add);
        return;
    }
  };
}
