import { Context, Effect, Layer } from "effect";
import { runGitHub, type GitHubRequirements } from "@w-code/github";
import { trackerEffects } from "./github";
import { problem, checked, request } from "./effects";
export { IssueError } from "./effects";
import { changeOf } from "./change";
import type { Trackers } from "./provider";
import {
  issueScope,
  sameScope,
  type IssueAction,
  type IssueFilters,
  type IssueMethods,
  type IssueRef,
  type IssueScope,
  type NewIssue,
} from "./types";

const line = (text: unknown, limit = 200) =>
  typeof text === "string" && text.length <= limit && !/[\r\n]/.test(text);

function checkFilters({ q, status, who, order, labels, assignee }: IssueFilters) {
  if (
    !["all", "assigned", "authored", "mentioned"].includes(who) ||
    !["open", "closed", "all"].includes(status) ||
    !["created", "updated"].includes(order) ||
    !Array.isArray(labels) ||
    labels.length > 20 ||
    ![q, assignee, ...labels].every((text) => line(text))
  )
    throw Error("Invalid issue filters.");
}
function checkCursor(cursor: unknown) {
  if (typeof cursor !== "string" || cursor.length > 4096) throw Error("Invalid issue page.");
  return cursor;
}
function checkScope(scope: IssueScope) {
  if (
    !scope ||
    !line(scope.repository) ||
    !(scope.account === undefined || (line(scope.account) && scope.account !== "")) ||
    !(scope.host === undefined || (line(scope.host) && scope.host !== ""))
  )
    throw Error("Invalid issue repository.");
  return issueScope(scope);
}
function checkNew({ title, body, labels }: NewIssue): NewIssue {
  if (
    !line(title, 255) ||
    typeof body !== "string" ||
    body.length > 65536 ||
    !Array.isArray(labels) ||
    labels.length > 20 ||
    !labels.every((label) => line(label))
  )
    throw Error("Invalid issue.");
  if (!title.trim()) throw Error("Enter a title.");
  return { title: title.trim(), body: body.trim(), labels };
}

type Handlers = {
  [K in keyof IssueMethods]: (
    ...args: Parameters<IssueMethods[K]>
  ) => Promise<ReturnType<IssueMethods[K]>>;
};
export class IssueTrackers extends Context.Service<IssueTrackers, Trackers>()(
  "w-code/issues/Trackers",
) {}
export const trackerLayer = (trackers: Trackers) => Layer.succeed(IssueTrackers, trackers);

const bound = Effect.fn("issues.bind")(function* (scope: IssueScope) {
  const { provider } = yield* IssueTrackers;
  const target = yield* checked(() => checkScope(scope));
  const found = yield* request("provider", () => provider(target));
  if (!sameScope(found.scope, scope))
    return yield* Effect.fail(problem("scope", "This issue belongs to another repository."));
  return found;
});
const open = Effect.fn("issues.open")(function* (ref: IssueRef) {
  if (!Number.isSafeInteger(ref?.number) || ref.number < 1)
    return yield* Effect.fail(problem("validate", "Invalid issue number."));
  return yield* bound(ref);
});

export const issues = {
  list: Effect.fn("issues.list")(function* (
    filters: IssueFilters,
    after?: string | null,
    scope?: IssueScope,
  ) {
    const cursor = yield* checked(() => {
      checkFilters(filters);
      return after == null ? null : checkCursor(after);
    });
    const { provider } = yield* IssueTrackers;
    const tracker = yield* scope ? bound(scope) : request("provider", () => provider());
    return yield* trackerEffects(tracker).list(filters, cursor);
  }),
  detail: Effect.fn("issues.detail")(function* (ref: IssueRef) {
    const tracker = yield* open(ref);
    return yield* trackerEffects(tracker).detail(ref.number);
  }),
  comments: Effect.fn("issues.comments")(function* (ref: IssueRef, before: string) {
    const tracker = yield* open(ref);
    const cursor = yield* checked(() => checkCursor(before));
    return yield* trackerEffects(tracker).comments(ref.number, cursor);
  }),
  options: Effect.fn("issues.options")(function* (scope: IssueScope) {
    const tracker = yield* bound(scope);
    return yield* trackerEffects(tracker).options();
  }),
  sources: Effect.gen(function* () {
    const { sources } = yield* IssueTrackers;
    return yield* request("sources", sources);
  }),
  create: Effect.fn("issues.create")(function* (scope: IssueScope, issue: NewIssue) {
    const tracker = yield* bound(scope);
    const input = yield* checked(() => checkNew(issue));
    return yield* trackerEffects(tracker).create(input);
  }),
  action: Effect.fn("issues.action")(function* (ref: IssueRef, action: IssueAction) {
    const tracker = yield* open(ref);
    // Read and change through the same provider, even if the project's default changes.
    const service = trackerEffects(tracker);
    const issue = yield* service.detail(ref.number);
    const change = yield* checked(() => changeOf(issue, action));
    yield* service.change(ref.number, change);
    return null;
  }),
};

export function issueMethods(trackers: Trackers): Handlers {
  const layer = trackerLayer(trackers);
  const run = <A, E>(effect: Effect.Effect<A, E, IssueTrackers | GitHubRequirements>) =>
    runGitHub(Effect.provide(effect, layer));
  return {
    issueList: (...args) => run(issues.list(...args)),
    issueDetail: (ref) => run(issues.detail(ref)),
    issueComments: (...args) => run(issues.comments(...args)),
    issueOptions: (scope) => run(issues.options(scope)),
    issueSources: () => run(issues.sources),
    createIssue: (...args) => run(issues.create(...args)),
    issueAction: (...args) => run(issues.action(...args)),
  };
}
