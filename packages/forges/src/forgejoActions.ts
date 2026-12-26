import { Effect } from "effect";
import { actionError, edited, newer, outdated, type ServiceAction } from "./actions";
import {
  by,
  labelsEffect,
  pageEffect,
  repo,
  work,
  type Pull,
  type Repository,
  type User,
} from "./forgejo";
import type { ServiceContext } from ".";
import { splitPatch } from "./patch";
import { path } from "./http";

const events = { comment: "COMMENT", approve: "APPROVED", "request changes": "REQUEST_CHANGES" };

/** Whether it merges by itself. Only the timeline tells, by the later of turning it on and off. */
export async function scheduled({ api, repository }: ServiceContext, number: number) {
  return api.run(
    Effect.gen(function* () {
      let on = false;
      for (let at = 1; at <= 10; at++) {
        const { rows, more } = yield* pageEffect<{ type: string } | null>(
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
    }),
  );
}

export function forgejoActions({ api, repository }: ServiceContext) {
  const root = repo(repository);
  const run = Effect.fn("forgejo.action")(function* (number: number, action: ServiceAction) {
    const { get, write } = api.effects;
    const pull = root + path`/pulls/${number}`;
    const issue = root + path`/issues/${number}`;
    const read = () => get<Pull>(pull);
    const change = (body: object) => write("PATCH", pull, body);

    switch (action.kind) {
      case "merge":
      case "autoMerge": {
        const { method, sha } = action;
        const [{ head }, rules] = yield* Effect.all([read(), get<Repository>(root)], {
          concurrency: "unbounded",
        });
        if (head.sha !== sha) return yield* Effect.fail(actionError(newer()));
        const tidy = !!rules.default_delete_branch_after_merge;
        return yield* write("POST", pull + "/merge", {
          Do: method,
          head_commit_id: sha,
          delete_branch_after_merge: tidy,
          ...(action.kind === "autoMerge" && { merge_when_checks_succeed: true }),
        }).pipe(
          Effect.catch((error) => {
            // The branch goes after the merge, and one that may not be deleted fails the request.
            if (!tidy) return Effect.fail(error);
            return read().pipe(
              Effect.flatMap((item) => (item.merged ? Effect.void : Effect.fail(error))),
            );
          }),
        );
      }
      case "cancelAutoMerge":
        return yield* write("DELETE", pull + "/merge", undefined);
      case "close":
      case "reopen":
        return yield* change({ state: action.kind === "close" ? "closed" : "open" });
      case "ready":
      case "draft": {
        // The title alone makes it a draft.
        const title = (yield* read()).title.replace(work, "");
        return yield* change({ title: action.kind === "draft" ? "WIP: " + title : title });
      }
      case "comment":
        return yield* write("POST", issue + "/comments", { body: action.body });
      case "review": {
        const { verdict, sha, body, comments } = action;
        if (verdict === "approve" && (yield* read()).head.sha !== sha)
          return yield* Effect.fail(actionError(outdated()));
        const files = comments.some(({ side }) => side === "left")
          ? splitPatch((yield* api.effects.send(pull + ".diff", { accept: "text/plain, */*" })).text)
          : [];
        return yield* write("POST", pull + "/reviews", {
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
        const current = yield* read();
        const { title, body } = yield* Effect.try({
          try: () =>
            edited("Forgejo", action, {
              title: current.title.replace(work, ""),
              body: current.body ?? "",
            }),
          catch: actionError,
        });
        if (title === undefined && body === undefined) return;
        const mark = work.exec(current.title)?.[0] ?? "";
        return yield* change({
          ...(title && { title: mark + title }),
          ...(body !== undefined && { body }),
        });
      }
      case "labels": {
        const known = yield* labelsEffect(api, repository);
        const idOf = (name: string) => {
          const found = known.rows.find((item) => item.name === name);
          if (!found) throw Error(`Forgejo has no label "${name}" for this repository.`);
          return found.id;
        };
        const [added, removed] = yield* Effect.try({
          try: () => [action.add.map(idOf), action.remove.map(idOf)],
          catch: actionError,
        });
        if (added.length) yield* write("POST", issue + "/labels", { labels: added });
        for (const id of removed) yield* write("DELETE", issue + path`/labels/${id}`, undefined);
        return;
      }
      case "assignees": {
        const { assignees } = yield* get<{ assignees: User[] | null }>(issue);
        const kept = (assignees ?? []).map(by).filter((name) => !action.remove.includes(name));
        return yield* write("PATCH", issue, { assignees: [...new Set([...kept, ...action.add])] });
      }
      case "reviewers": {
        const requests = pull + "/requested_reviewers";
        if (action.add.length) yield* write("POST", requests, { reviewers: action.add });
        if (action.remove.length) yield* write("DELETE", requests, { reviewers: action.remove });
        return;
      }
      default:
        return yield* Effect.fail(
          actionError("Forgejo cannot do this here. Open the pull request there."),
        );
    }
  });
  return (number: number, action: ServiceAction, signal?: AbortSignal) =>
    api.run(run(number, action), { signal });
}
