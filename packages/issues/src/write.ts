import { Effect } from "effect";
import { github, repositoryEffect, runGitHub, writeIssue, writeIssueEffect } from "@w-code/github";
import { checked as validate, problem, request } from "./effects";
import type { IssueLink } from "./types";

type RestIssue = { number: number; title: string; html_url: string; state: string };

function checked(number: number) {
  if (!Number.isSafeInteger(number) || number < 1) throw Error("Invalid issue number.");
  return number;
}
function limited(text: string, name: string, max: number) {
  if (!text.trim()) throw Error(`Enter a ${name}.`);
  if (text.length > max) throw Error(`Enter a shorter ${name}.`);
  return text.trim();
}

/** Writes to the issues of the repository a checkout's origin names. */
export function issueWrites(
  root: string,
  connect: (root: string) => Promise<{ repository: string; host?: string }> = github,
  write = writeIssue,
) {
  const repository =
    connect === github ? repositoryEffect(root) : request("connect", () => connect(root));
  const send = <T>(...args: Parameters<typeof writeIssue>) =>
    write === writeIssue ? writeIssueEffect<T>(...args) : request("write", () => write<T>(...args));
  return {
    create: Effect.fn("issues.createIssue")(function* (title: string, body: string, labels: string[]) {
      const data = yield* validate(() => ({
        title: limited(title, "title", 256),
        body: body.trim() && limited(body, "description", 65536),
        labels,
      }));
      const { repository: name, host } = yield* repository;
      const issue = yield* send<RestIssue>(name, "POST", "", data, host);
      if (!Number.isSafeInteger(issue.number) || issue.number < 1)
        return yield* Effect.fail(
          problem("create", "GitHub gave no issue number. Check GitHub before you retry."),
        );
      return {
        ...(host && { host }),
        repository: name,
        number: issue.number,
        title: issue.title,
        url: issue.html_url,
      } satisfies IssueLink;
    }),
    comment: Effect.fn("issues.comment")(function* (number: number, body: string) {
      const data = yield* validate(() => ({ body: limited(body, "comment", 65536) }));
      const { repository: name, host } = yield* repository;
      const id = yield* validate(() => checked(number));
      const comment = yield* send<{ html_url: string }>(name, "POST", `/${id}/comments`, data, host);
      return { url: comment.html_url };
    }),
    setState: Effect.fn("issues.setState")(function* (number: number, state: "open" | "closed") {
      const { repository: name, host } = yield* repository;
      const id = yield* validate(() => checked(number));
      const issue = yield* send<RestIssue>(name, "PATCH", "/" + id, { state }, host);
      return { number: issue.number, state: issue.state, url: issue.html_url };
    }),
  };
}

export function issueWriter(...args: Parameters<typeof issueWrites>) {
  const writer = issueWrites(...args);
  return {
    create: (...args: Parameters<typeof writer.create>) => runGitHub(writer.create(...args)),
    comment: (...args: Parameters<typeof writer.comment>) => runGitHub(writer.comment(...args)),
    setState: (...args: Parameters<typeof writer.setState>) => runGitHub(writer.setState(...args)),
  };
}
