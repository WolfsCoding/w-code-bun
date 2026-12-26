// Tool behavior and wording follow T3 Code's pull request toolkit. See NOTICE.md.
import * as Effect from "effect/Effect";
import type { Thread } from "@w-code/contracts";
import {
  linkOf,
  mergeMethods,
  pullRef,
  pullReference,
  samePull,
  stackThrough,
  verdicts,
  type PullAction,
  type PullDetail,
  type PullRef,
} from "@w-code/pulls/model";
import type { PullProvider } from "@w-code/pulls/provider";
import { failures, startWatch } from "@w-code/pulls/watch";
import { agentTool, type AgentTool, type Caller } from "./agentServer";
import { io, turnOperation } from "../threads/threadEffects";
import { threadTool } from "./threadTool";
import { notDelegate, reach, type Reach } from "./reach";

type Deps = Reach & { pulls: (root: string) => Promise<PullProvider> };
type Target = { number: number; project?: string };
type Plan = { service: PullProvider; ref: PullRef; item: PullDetail; actions: PullAction[] };

const target = {
  number: { type: "integer", minimum: 1 },
  project: { type: "string", description: "A project id. Default: yours." },
} as const;
const names = { type: "array", items: { type: "string" }, maxItems: 25 } as const;
const checkField = {
  type: "string",
  maxLength: 300,
  description: "The name of one check. Default: every one that failed.",
} as const;
const pullsField = {
  type: "array",
  items: { type: "string" },
  maxItems: 50,
  description: "Numbers in your repository, or addresses.",
} as const;
const ASKED = "Only when the user asked for it.";
const MAX_LOG = 20000;
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

const words: Partial<Record<PullAction["kind"], string>> = {
  edit: "edit its text",
  labels: "change its labels",
  reviewers: "change its reviewers",
  close: "close it",
  reopen: "reopen it",
  ready: "mark it as ready",
  draft: "turn it into a draft",
  comment: "comment on it",
  review: "review it",
  merge: "merge it",
  mergeStack: "merge its stack",
  autoMerge: "let it merge by itself",
};
function need(item: PullDetail, kind: PullAction["kind"]) {
  if (!item.can.includes(kind))
    throw Error(
      `This account cannot ${words[kind] ?? kind} on ${item.service} as #${item.number} stands now (${item.state}${item.draft ? ", draft" : ""}).` +
        (/merge/i.test(kind) && item.merge.blocked ? " " + item.merge.blocked : ""),
    );
}
function reviewed(item: PullDetail, sha: string) {
  if (item.sha !== sha)
    throw Error(`#${item.number} is at ${item.sha} now, not at ${sha}. Read it again first.`);
}
const remarks: PullAction["kind"][] = ["comment", "reply", "resolve", "review"];
const summary = (item: PullDetail) => ({
  number: item.number,
  url: item.url,
  title: item.title,
  state: item.state,
  ...(item.draft ? { draft: true } : {}),
  sha: item.sha,
  ...(item.merge.waiting ? { merges: `by itself (${item.merge.waiting})` } : {}),
});

/** The link of a thread as the service shows it now. A watch ends with the pull request. */
function refreshed(thread: Thread, item: PullDetail): Partial<Thread> {
  if (!thread.pullRequests?.some((link) => samePull(link, item))) return {};
  return {
    pullRequests: thread.pullRequests.map((link) => (samePull(link, item) ? linkOf(item) : link)),
    ...(item.state === "open" ? {} : unwatched(thread, [item])),
  };
}
function unwatched(thread: Thread, pulls: PullRef[]): Partial<Thread> {
  const left = thread.watching?.filter((watch) => !pulls.some((pull) => samePull(watch, pull)));
  return { watching: left?.length ? left : undefined };
}
export function linked(thread: Thread, pulls: Thread["pullRequests"] = []): Partial<Thread> {
  const links = [...(thread.pullRequests ?? [])];
  for (const pull of pulls) if (!links.some((link) => samePull(link, pull))) links.push(pull);
  return links.length > (thread.pullRequests?.length ?? 0) ? { pullRequests: links } : {};
}
/** A new pull request joins the stack of the one below it. It stays open when that is refused. */
export async function joinStack(service: PullProvider, ref: PullRef) {
  try {
    if (!(await service.detail(pullRef(ref))).can.includes("stack")) return {};
    await service.act(pullRef(ref), { kind: "stack" });
    return { stacked: true };
  } catch (error) {
    return { stacked: false, reason: reason(error) };
  }
}

export function pullTools(deps: Deps): AgentTool[] {
  const { edits } = deps;
  const at = reach(deps);
  async function open({ number, project }: Target, caller: Caller) {
    const service = await deps.pulls(at.root(project, caller));
    const ref = { ...service.scope, number };
    return { service, ref, item: await service.detail(ref) };
  }
  async function settle({ service, ref }: Plan, caller: Caller) {
    const item = await service.detail(ref);
    await edits.edit(caller.thread, (thread) => refreshed(thread, item)).catch(() => {});
    return summary(item);
  }
  /** Sends the actions one by one. When one is refused, the agent learns which ones were not. */
  async function send(plan: Plan, caller: Caller) {
    const done: string[] = [];
    for (const action of plan.actions)
      try {
        await plan.service.act(plan.ref, action);
        done.push(action.kind);
      } catch (error) {
        await settle(plan, caller).catch(() => {});
        throw Error((done.length ? `Done: ${done.join(", ")}. Then: ` : "") + reason(error));
      }
    // A comment changes nothing of what the agent hears back.
    return plan.actions.every(({ kind }) => remarks.includes(kind))
      ? summary(plan.item)
      : settle(plan, caller);
  }

  type Update = Target & {
    title?: string;
    body?: string;
    ready?: boolean;
    state?: "open" | "closed";
    addLabels?: string[];
    removeLabels?: string[];
    addReviewers?: string[];
    removeReviewers?: string[];
  };
  async function planUpdate(args: Update, caller: Caller): Promise<Plan> {
    const found = await open(args, caller);
    const { item } = found;
    const { title = item.title, body = item.body, ready, state } = args;
    const actions: PullAction[] = [];
    if (title !== item.title || body !== item.body)
      actions.push({ kind: "edit", title, body, from: { title: item.title, body: item.body } });
    const { addLabels = [], removeLabels = [], addReviewers = [], removeReviewers = [] } = args;
    if (addLabels.length + removeLabels.length)
      actions.push({ kind: "labels", add: addLabels, remove: removeLabels });
    if (addReviewers.length + removeReviewers.length)
      actions.push({ kind: "reviewers", add: addReviewers, remove: removeReviewers });
    if (state === "closed" && item.state !== "closed") actions.push({ kind: "close" });
    if (state === "open" && item.state !== "open") actions.push({ kind: "reopen" });
    if (ready !== undefined && ready === item.draft) actions.push({ kind: ready ? "ready" : "draft" });
    if (!actions.length) throw Error(`#${item.number} already is as you ask. Give what to change.`);
    // Whether it can be ready or a draft shows only once it is open again.
    const reopens = actions.some((action) => action.kind === "reopen");
    for (const { kind } of actions) if (!reopens || !/ready|draft/.test(kind)) need(item, kind);
    return { ...found, actions };
  }

  type Response = Target & { thread?: string; body?: string; resolved?: boolean };
  async function planResponse(args: Response, caller: Caller): Promise<Plan> {
    const found = await open(args, caller);
    const { thread: id, body, resolved } = args;
    if (id === undefined) {
      if (resolved !== undefined) throw Error("Give the thread to resolve or reopen.");
      if (!body?.trim()) throw Error("Give a body.");
      need(found.item, "comment");
      return { ...found, actions: [{ kind: "comment", body }] };
    }
    const thread = found.item.threads.find((item) => item.id === id);
    if (!thread) throw Error("Unknown review thread. Use an id from read_pull_request.");
    const actions: PullAction[] = [];
    if (body?.trim()) {
      if (!thread.canReply) throw Error("This account cannot reply to that review thread.");
      actions.push({ kind: "reply", thread: id, body });
    }
    if (resolved !== undefined && resolved !== thread.resolved) {
      if (!thread.canResolve) throw Error("This account cannot resolve or reopen that review thread.");
      actions.push({ kind: "resolve", thread: id, resolved });
    }
    if (!actions.length) throw Error("Give a body, or a `resolved` that changes the thread.");
    return { ...found, actions };
  }

  type Comment = { path: string; line: number; side?: "new" | "old"; body: string };
  type Review = Target & {
    verdict: (typeof verdicts)[number];
    sha: string;
    body?: string;
    comments?: Comment[];
  };
  async function planReview(args: Review, caller: Caller): Promise<Plan> {
    const found = await open(args, caller);
    const { item } = found;
    const { verdict, sha, body = "", comments = [] } = args;
    need(item, "review");
    if (!item.verdicts.includes(verdict))
      throw Error("This account can only comment on this pull request.");
    reviewed(item, sha);
    if (verdict !== "approve" && !body.trim() && !comments.length)
      throw Error("Give a body or line comments.");
    const lines = comments.map(({ side, ...comment }) => ({
      ...comment,
      side: side === "old" ? ("left" as const) : ("right" as const),
    }));
    return { ...found, actions: [{ kind: "review", sha, verdict, body, comments: lines }] };
  }

  type Merge = Target & {
    sha: string;
    method?: (typeof mergeMethods)[number];
    auto?: boolean;
    stack?: boolean;
  };
  async function planMerge(args: Merge, caller: Caller): Promise<Plan> {
    const found = await open(args, caller);
    const { item } = found;
    const { sha, auto, stack } = args;
    reviewed(item, sha);
    if (item.state !== "open") throw Error(`#${item.number} is already ${item.state}.`);
    const landing = item.stack ? stackThrough(item.stack, item.number) : [];
    const kind = auto ? "autoMerge" : item.stack ? "mergeStack" : "merge";
    if (item.stack && auto) throw Error("A pull request in a stack cannot merge by itself later.");
    if (landing.length > 1 && !stack) {
      const below = landing.slice(0, -1).map((layer) => "#" + layer.number);
      throw Error(
        `#${item.number} is in a stack, so ${below.join(", ")} below it would merge too. Pass stack: true if the user wants that.`,
      );
    }
    need(item, kind);
    const method = args.method ?? item.merge.preferred;
    if (!method || !item.merge.methods.includes(method))
      throw Error(`This repository merges with ${item.merge.methods.join(" or ") || "no method"}.`);
    if (kind !== "mergeStack") return { ...found, actions: [{ kind, method, sha }] };
    const heads = landing.map((layer) => ({ number: layer.number, sha: layer.sha! }));
    return { ...found, actions: [{ kind, method, stack: item.stack!.number, heads }] };
  }

  /** The checks a call is about: one by its name, or every one that failed. */
  function checksOf(item: PullDetail, name?: string) {
    if (name === undefined) return item.runs.filter((run) => failures.includes(run.state));
    const found = item.runs.filter((run) => run.name.toLowerCase() === name.toLowerCase());
    if (found.length) return found;
    const known = [...new Set(item.runs.map((run) => run.name))].join(", ");
    throw Error(known ? `No check has that name. There are: ${known}.` : "It has no checks.");
  }
  const NO_FAILURE = "No check failed on this commit.";

  const edit = turnOperation("edit pull request links", edits.edit);
  const provider = (caller: Caller) =>
    io("open the pull request provider", () => deps.pulls(caller.root));
  const resolve = Effect.fn("PullTools.resolve")(function* (pulls: string[], caller: Caller) {
    const service = yield* provider(caller);
    const refs = pulls.map((text) => ({ text, ref: pullReference(text, service.scope) }));
    return { service, refs };
  });

  return [
    agentTool({
      name: "update_pull_request",
      description:
        "Edit a pull request's title, description, labels or reviewers, close or reopen it, or mark it as ready (false: back to a draft). " +
        ASKED,
      effect: "outside",
      fields: {
        ...target,
        title: { type: "string", maxLength: 256 },
        body: { type: "string", maxLength: 65536 },
        ready: { type: "boolean" },
        state: { type: "string", enum: ["open", "closed"] },
        addLabels: names,
        removeLabels: names,
        addReviewers: { ...names, description: "Logins, or owner/team for a team." },
        removeReviewers: names,
      },
      required: ["number"],
      check: planUpdate,
      run: (_, caller, __, plan) => send(plan, caller),
    }),
    agentTool({
      name: "respond_to_pull_request",
      description:
        "Reply to, resolve or reopen a review thread of a pull request. Without `thread`, comment on the pull request. " +
        ASKED,
      effect: "outside",
      fields: {
        ...target,
        thread: { type: "string", description: "The id of a review thread in read_pull_request." },
        body: { type: "string", maxLength: 65536 },
        resolved: { type: "boolean" },
      },
      required: ["number"],
      check: planResponse,
      run: (_, caller, __, plan) => send(plan, caller),
    }),
    agentTool({
      name: "review_pull_request",
      description:
        "Submit a review: approve, request changes or comment, with optional comments on lines. " +
        ASKED,
      effect: "outside",
      fields: {
        ...target,
        verdict: { type: "string", enum: verdicts },
        sha: { type: "string", description: "The commit you reviewed: `sha` in read_pull_request." },
        body: { type: "string", maxLength: 65536 },
        comments: {
          type: "array",
          maxItems: 50,
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              line: { type: "integer", minimum: 1 },
              side: {
                type: "string",
                enum: ["new", "old"],
                description: "Default: new. For a removed line: old, with its number in the base.",
              },
              body: { type: "string", maxLength: 65536 },
            },
            required: ["path", "line", "body"],
          },
        },
      },
      required: ["number", "verdict", "sha"],
      check: planReview,
      run: (_, caller, __, plan) => send(plan, caller),
    }),
    agentTool({
      name: "merge_pull_request",
      description: "Merge a pull request. It is refused when the branch moved on from `sha`. " + ASKED,
      effect: "outside",
      fields: {
        ...target,
        sha: { type: "string", description: "The commit to merge: `sha` in read_pull_request." },
        method: { type: "string", enum: mergeMethods },
        auto: { type: "boolean", description: "Merge once the required checks pass." },
        stack: {
          type: "boolean",
          description: "Also merge every open pull request below it in its stack.",
        },
      },
      required: ["number", "sha"],
      check: planMerge,
      run: (_, caller, __, plan) => send(plan, caller),
    }),
    agentTool({
      name: "read_check_logs",
      description: "Read the end of the logs of a pull request's failed checks, or of one named check.",
      effect: "read",
      fields: {
        ...target,
        check: checkField,
        lines: { type: "integer", minimum: 1, maximum: 2000, description: "Default: 200." },
      },
      required: ["number"],
      async run({ check, lines = 200, ...args }, caller) {
        const { service, item } = await open(args, caller);
        if (!service.logs) throw Error(`W Code cannot read check logs of ${item.service}.`);
        const runs = checksOf(item, check);
        if (!runs.length) return NO_FAILURE;
        const read = await service.logs(runs.slice(0, 10), lines);
        return {
          sha: item.sha,
          checks: read.map((entry) => ({
            ...entry,
            ...(entry.log && { log: entry.log.slice(-MAX_LOG) }),
          })),
          ...(runs.length > 10 ? { more: runs.slice(10).map((run) => run.name) } : {}),
        };
      },
    }),
    agentTool({
      name: "rerun_checks",
      description: "Run a pull request's failed checks again, or one named check.",
      effect: "outside",
      fields: { ...target, check: checkField },
      required: ["number"],
      async check({ check, ...args }, caller) {
        const { service, item } = await open(args, caller);
        if (!service.rerun) throw Error(`W Code cannot run checks of ${item.service} again.`);
        const runs = checksOf(item, check);
        if (!runs.length) throw Error(NO_FAILURE);
        return { rerun: service.rerun, runs };
      },
      run: async ({ check }, _, __, { rerun, runs }) => ({
        checks: await rerun(runs, check !== undefined),
      }),
    }),
    threadTool({
      name: "link_pull_requests",
      description:
        "Link pull requests to this thread, so the user sees their status on it. One you create is linked already.",
      effect: "app",
      fields: { pulls: pullsField },
      required: ["pulls"],
      *run({ pulls }, caller, signal) {
        const { service, refs } = yield* resolve(pulls, caller);
        const found = yield* io("read pull request links", () =>
          service.links(refs.flatMap(({ ref }) => ref ?? [])),
        );
        const failed = refs.flatMap(({ text, ref }) => {
          if (!ref) return { pull: text, reason: "This is no address of a pull request." };
          if (found.some((link) => samePull(link, ref))) return [];
          return { pull: text, reason: `${service.scope.repository} has no pull request like this.` };
        });
        if (found.length) yield* edit(caller.thread, (thread) => linked(thread, found), signal);
        return { linked: found.map((link) => link.url), ...(failed.length ? { failed } : {}) };
      },
    }),
    threadTool({
      name: "unlink_pull_requests",
      description:
        "Take pull requests off this thread. They stay as they are, and a watch on them ends.",
      effect: "app",
      fields: { pulls: pullsField },
      required: ["pulls"],
      *run({ pulls }, caller, signal) {
        const refs = (yield* resolve(pulls, caller)).refs.flatMap(({ ref }) => ref ?? []);
        let gone: string[] = [];
        yield* edit(
          caller.thread,
          (thread) => {
            const [drop, keep] = [true, false].map((wanted) =>
              (thread.pullRequests ?? []).filter(
                (link) => refs.some((ref) => samePull(ref, link)) === wanted,
              ),
            );
            gone = drop.map((link) => link.url);
            return gone.length ? { pullRequests: keep, ...unwatched(thread, drop) } : {};
          },
          signal,
        );
        return { unlinked: gone };
      },
    }),
    threadTool({
      name: "watch_pull_request",
      description:
        "Watch a pull request of your repository: W Code continues this thread when its checks finish, someone comments, or it is merged or closed. Use it instead of waiting or polling, then end your turn.",
      effect: "app",
      fields: { number: target.number },
      required: ["number"],
      offered: notDelegate,
      *run({ number }, caller, signal) {
        const service = yield* provider(caller);
        const item = yield* io("read a pull request", () =>
          service.detail({ ...service.scope, number }),
        );
        if (item.state !== "open")
          return `#${number} is already ${item.state}, so there is nothing to watch.`;
        const watch = startWatch(item);
        yield* edit(
          caller.thread,
          (thread) => ({
            ...linked(thread, [linkOf(item)]),
            watching: [...(unwatched(thread, [item]).watching ?? []), watch],
          }),
          signal,
        );
        return {
          watching: item.url,
          sha: item.sha,
          ...(watch.failed.length ? { failedAlready: watch.failed } : {}),
          next: watch.failed.length
            ? "These checks failed before the watch began, so no message comes for them. Look into them now."
            : watch.passed
              ? "The checks passed already, so no message comes for them. The watch still tells you what changes later."
              : "End your turn. A message in this thread tells you what changed.",
        };
      },
    }),
    threadTool({
      name: "unwatch_pull_request",
      description: "Stop watching a pull request in this thread. Do it before you hand the work back.",
      effect: "app",
      fields: { number: target.number },
      required: ["number"],
      offered: notDelegate,
      *run({ number }, caller, signal) {
        const { scope } = yield* provider(caller);
        let was = false;
        yield* edit(
          caller.thread,
          (thread) => {
            was = !!thread.watching?.some((watch) => samePull(watch, { ...scope, number }));
            return was ? unwatched(thread, [{ ...scope, number }]) : {};
          },
          signal,
        );
        return was ? `Stopped watching #${number}.` : `#${number} was not watched.`;
      },
    }),
  ];
}
