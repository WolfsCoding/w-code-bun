import {
  mergeMethods,
  verdicts,
  type LineComment,
  type MergeMethod,
  type PullAction,
  type ReviewVerdict,
} from "@w-code/pulls/model";

type Kind<K extends PullAction["kind"]> = Extract<PullAction, { kind: K }>;
/** The writes a service can offer. The others exist on GitHub only. */
export type ServiceAction = Kind<
  | "merge"
  | "autoMerge"
  | "cancelAutoMerge"
  | "close"
  | "reopen"
  | "ready"
  | "draft"
  | "comment"
  | "reply"
  | "resolve"
  | "review"
  | "edit"
  | "labels"
  | "assignees"
  | "reviewers"
>;

function written(body: unknown) {
  if (typeof body !== "string" || !body.trim()) throw Error("Write a comment first.");
  if (body.length > 65536) throw Error("The comment is too long.");
  return body.trim();
}
function named(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 1024) throw Error("Invalid selection.");
  return value;
}
function names(picked: unknown) {
  if (!Array.isArray(picked) || picked.length > 100) throw Error("Invalid selection.");
  return picked.map(named);
}
// Bitbucket shortens its commits to 12 characters.
function commit(sha: unknown) {
  if (typeof sha !== "string" || !/^[0-9a-f]{7,64}$/.test(sha)) throw Error("Invalid commit.");
  return sha;
}

/** Actions come from the page, so each is read anew. */
export function readAction(action: PullAction): ServiceAction {
  switch (action?.kind) {
    case "merge":
    case "autoMerge": {
      const { kind, method, sha } = action;
      if (!mergeMethods.includes(method)) throw Error("Invalid merge request.");
      return { kind, method, sha: commit(sha) };
    }
    case "cancelAutoMerge":
    case "close":
    case "reopen":
    case "ready":
    case "draft":
      return { kind: action.kind };
    case "comment":
      return { kind: "comment", body: written(action.body) };
    case "reply":
      return { kind: "reply", thread: named(action.thread), body: written(action.body) };
    case "resolve":
      return { kind: "resolve", thread: named(action.thread), resolved: !!action.resolved };
    case "review": {
      const { verdict, sha, body, comments } = action;
      if (!verdicts.includes(verdict) || typeof body !== "string" || !Array.isArray(comments))
        throw Error("Invalid review.");
      if (verdict !== "approve" && !body.trim() && !comments.length)
        throw Error("Write a summary or comment on a line first.");
      return {
        kind: "review",
        verdict,
        sha: commit(sha),
        body: body.trim() && written(body),
        comments: comments.map(({ path, line, side, body }) => {
          if (!Number.isSafeInteger(line) || line < 1) throw Error("Invalid line comment.");
          return {
            path: named(path),
            line,
            side: side === "left" ? "left" : "right",
            body: written(body),
          };
        }),
      };
    }
    case "edit": {
      const { title, body, from } = action;
      if (typeof title !== "string" || !title.trim()) throw Error("Enter a title.");
      if (typeof body !== "string" || title.length > 256 || body.length > 65536)
        throw Error("The title or the description is too long.");
      return { kind: "edit", title: title.trim(), body, from };
    }
    case "labels":
    case "assignees":
    case "reviewers":
      return { kind: action.kind, add: names(action.add), remove: names(action.remove) };
    default:
      throw Error("Unknown pull request action.");
  }
}

export const newer = () => Error("There are newer commits. Refresh the pull request to see them first.");

/** An approval counts for the newest commit, so one for an earlier commit is not given. */
export const outdated = () =>
  Error(
    "There are newer commits than the one you reviewed. Refresh, look at them and approve then. A comment can still be sent.",
  );

/** What an edit changes. Throws when the text is no longer the one that was edited. */
export function edited(
  service: string,
  { title, body, from }: Kind<"edit">,
  current: { title: string; body: string },
) {
  if (current.title !== from?.title || current.body !== from.body)
    throw Error(
      `The title or description changed on ${service} since you opened it. Copy your text, refresh and edit again.`,
    );
  return {
    ...(title !== current.title && { title }),
    ...(body !== current.body && { body }),
  };
}

/**
 * Sends a review to a service that does not take it as one piece. An approval goes last, so that a
 * review that was cut short approves nothing. When a part is refused, the reason says what is there
 * already: `first` names what was sent before.
 */
export async function sendReview(
  service: string,
  { body, comments, verdict }: Kind<"review">,
  send: {
    line(comment: LineComment, at: number): Promise<unknown>;
    summary(body: string): Promise<unknown>;
    verdict(verdict: Exclude<ReviewVerdict, "comment">): Promise<unknown>;
  },
  first?: string,
) {
  let sent = first && first + " is";
  try {
    for (const [at, comment] of comments.entries()) {
      await send.line(comment, at);
      sent = at ? `${at + 1} of your line comments are` : "1 of your line comments is";
    }
    if (body) {
      await send.summary(body);
      sent = comments.length ? "Your line comments and your summary are" : "Your summary is";
    }
    if (verdict !== "comment") await send.verdict(verdict);
  } catch (error) {
    if (!sent) throw error;
    throw Error(
      `${sent} on ${service} already. Remove what is there before you send the rest. ${(error as Error).message}`,
    );
  }
}

/** The methods a pull request offers, with the one that goes first. */
export function mergeChoice(allowed: Record<MergeMethod, unknown>, preferred?: MergeMethod) {
  const methods = mergeMethods.filter((method) => allowed[method]);
  return {
    methods,
    preferred: preferred && methods.includes(preferred) ? preferred : methods[0],
    queue: false,
  };
}
/** The kinds of write that are offered now. */
export const offered = (offers: Partial<Record<ServiceAction["kind"], unknown>>) =>
  (Object.keys(offers) as ServiceAction["kind"][]).filter((kind) => offers[kind]);
