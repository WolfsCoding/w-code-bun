import { edited, newer, outdated, type ServiceAction } from "./actions";
import { by, labelsOf, page, repo, work, type Pull, type Repository, type User } from "./forgejo";
import type { ServiceContext } from "./index";
import { splitPatch } from "./patch";
import { path } from "./http";

const events = { comment: "COMMENT", approve: "APPROVED", "request changes": "REQUEST_CHANGES" };

/** Whether it merges by itself. Only the timeline tells, by the later of turning it on and off. */
export async function scheduled({ api, repository }: ServiceContext, number: number) {
  let on = false;
  for (let at = 1; at <= 10; at++) {
    const { rows, more } = await page<{ type: string } | null>(
      api,
      repo(repository) + path`/issues/${number}/timeline`,
      at,
    );
    for (const entry of rows)
      if (entry?.type === "pull_scheduled_merge") on = true;
      else if (entry?.type === "pull_cancel_scheduled_merge") on = false;
    if (!more) break;
  }
  return on;
}

export function forgejoActions({ api, repository }: ServiceContext) {
  const root = repo(repository);
  return async (number: number, action: ServiceAction) => {
    const pull = root + path`/pulls/${number}`;
    const issue = root + path`/issues/${number}`;
    const read = () => api.get<Pull>(pull);
    const change = (body: object) => api.write("PATCH", pull, body);

    switch (action.kind) {
      case "merge":
      case "autoMerge": {
        const { method, sha } = action;
        const [{ head }, rules] = await Promise.all([read(), api.get<Repository>(root)]);
        if (head.sha !== sha) throw newer();
        const tidy = !!rules.default_delete_branch_after_merge;
        return api
          .write("POST", pull + "/merge", {
            Do: method,
            head_commit_id: sha,
            delete_branch_after_merge: tidy,
            ...(action.kind === "autoMerge" && { merge_when_checks_succeed: true }),
          })
          .catch(async (error) => {
            // The branch goes after the merge, and one that may not be deleted fails the request.
            if (!tidy || !(await read()).merged) throw error;
          });
      }
      case "cancelAutoMerge":
        return api.write("DELETE", pull + "/merge", undefined);
      case "close":
      case "reopen":
        return change({ state: action.kind === "close" ? "closed" : "open" });
      case "ready":
      case "draft": {
        // The title alone makes it a draft.
        const title = (await read()).title.replace(work, "");
        return change({ title: action.kind === "draft" ? "WIP: " + title : title });
      }
      case "comment":
        return api.write("POST", issue + "/comments", { body: action.body });
      case "review": {
        const { verdict, sha, body, comments } = action;
        if (verdict === "approve" && (await read()).head.sha !== sha) throw outdated();
        const files = comments.some(({ side }) => side === "left")
          ? splitPatch(await api.text(pull + ".diff"))
          : [];
        return api.write("POST", pull + "/reviews", {
          event: events[verdict],
          body,
          commit_id: sha,
          comments: comments.map(({ path, line, side, body }) => {
            const old = side === "left";
            // A removed line belongs to the file as it was called before.
            const from = old && files.find(({ filename }) => filename === path)?.from;
            return {
              path: from || path,
              body,
              old_position: old ? line : 0,
              new_position: old ? 0 : line,
            };
          }),
        });
      }
      case "edit": {
        const current = await read();
        const { title, body } = edited("Forgejo", action, {
          title: current.title.replace(work, ""),
          body: current.body ?? "",
        });
        if (title === undefined && body === undefined) return;
        const mark = work.exec(current.title)?.[0] ?? "";
        return change({ ...(title && { title: mark + title }), ...(body !== undefined && { body }) });
      }
      case "labels": {
        const known = await labelsOf(api, repository);
        const idOf = (name: string) => {
          const found = known.rows.find((item) => item.name === name);
          if (!found) throw Error(`Forgejo has no label "${name}" for this repository.`);
          return found.id;
        };
        const added = action.add.map(idOf);
        const removed = action.remove.map(idOf);
        if (added.length) await api.write("POST", issue + "/labels", { labels: added });
        for (const id of removed) await api.write("DELETE", issue + path`/labels/${id}`, undefined);
        return;
      }
      case "assignees": {
        const { assignees } = await api.get<{ assignees: User[] | null }>(issue);
        const kept = (assignees ?? []).map(by).filter((name) => !action.remove.includes(name));
        return api.write("PATCH", issue, { assignees: [...new Set([...kept, ...action.add])] });
      }
      case "reviewers": {
        const requests = pull + "/requested_reviewers";
        if (action.add.length) await api.write("POST", requests, { reviewers: action.add });
        if (action.remove.length) await api.write("DELETE", requests, { reviewers: action.remove });
        return;
      }
      default:
        throw Error("Forgejo cannot do this here. Open the pull request there.");
    }
  };
}
