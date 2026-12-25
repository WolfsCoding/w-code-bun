import { github, writeIssue } from "@w-code/github";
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
export function issueWriter(
  root: string,
  connect: (root: string) => Promise<{ repository: string; host?: string }> = github,
  write = writeIssue,
) {
  return {
    async create(title: string, body: string, labels: string[]): Promise<IssueLink> {
      const data = {
        title: limited(title, "title", 256),
        body: body.trim() && limited(body, "description", 65536),
        labels,
      };
      const { repository, host } = await connect(root);
      const issue = await write<RestIssue>(repository, "POST", "", data, host);
      if (!Number.isSafeInteger(issue.number) || issue.number < 1)
        throw Error("GitHub gave no issue number. Check GitHub before you retry.");
      return {
        ...(host && { host }),
        repository,
        number: issue.number,
        title: issue.title,
        url: issue.html_url,
      };
    },
    async comment(number: number, body: string) {
      const data = { body: limited(body, "comment", 65536) };
      const { repository, host } = await connect(root);
      const comment = await write<{ html_url: string }>(
        repository,
        "POST",
        `/${checked(number)}/comments`,
        data,
        host,
      );
      return { url: comment.html_url };
    },
    async setState(number: number, state: "open" | "closed") {
      const { repository, host } = await connect(root);
      const issue = await write<RestIssue>(repository, "PATCH", "/" + checked(number), { state }, host);
      return { number: issue.number, state: issue.state, url: issue.html_url };
    },
  };
}
