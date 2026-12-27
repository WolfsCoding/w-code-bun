// Tool behavior and wording follow T3 Code's orchestrator, thread, project, pull request and issue
// toolkits. See NOTICE.md.
import * as Effect from "effect/Effect";
import {
  attempt,
  io,
  refuse,
  ThreadOperationError,
  turnOperation,
  type ThreadFailure,
  type TurnCallback,
} from "../threads/threadEffects";
import { threadTool, waitFor } from "./threadTool";
import { modelPattern } from "@w-code/preferences";
import type { Provider } from "@w-code/agents";
import { accountId, type AccountEntry, type AccountRef } from "@w-code/agents/accounts";
import { heldAccess } from "@w-code/agents/providers";
import { accessModes, isAccess, type Access } from "@w-code/agents/access";
import type { Model } from "@w-code/agents/catalog";
import { EFFORT } from "@w-code/agents/catalog";
import { commandLayer, type ForgeCommand } from "@w-code/forges/command";
import { issues, IssueTrackers } from "@w-code/issues";
import type { IssueProvider } from "@w-code/issues/provider";
import { defaultFilters, type IssueScope } from "@w-code/issues/types";
import { issueWrites } from "@w-code/issues/write";
import type { AgentLink, Project, Thread } from "@w-code/contracts";
import { workOf } from "@w-code/contracts/handoff";
import { stepCountOf, titleSeed } from "@w-code/contracts/transcript";
import { defaults as pullDefaults, linkOf } from "@w-code/pulls/model";
import type { PullProvider } from "@w-code/pulls/provider";
import type { Workspace } from "@w-code/workspace";
import { clip, issueDetail, issuePage, pullDetail, pullPage } from "./agentRows";
import { within, type AgentTool, type Caller } from "./agentServer";
import type { agentThreads } from "./agentThreads";
import { joinStack } from "./pullTools";
import { patchesForAgent } from "./readPull";
import { describe, type Delegate } from "./delegatedTasks";
import { leavesControl, listTargets, pickTarget, targetFields } from "./runTargets";

type Turns = ReturnType<typeof agentThreads>;
type Deps = {
  groupForChild?: (parent: string) => Promise<Thread["group"]>;
  threads: Pick<Turns, "delegates" | "done" | "stop" | "collect"> & {
    start: TurnCallback<Parameters<Turns["start"]>, string>;
    steer: TurnCallback<Parameters<Turns["steer"]>, boolean>;
    delegate: TurnCallback<Parameters<Turns["delegate"]>, Delegate>;
  };
  /** The threads of the open projects, with what their running turns did so far. */
  read: () => Promise<Thread[]>;
  /** A thread with all its tool calls. */
  whole: (thread: Thread) => Thread;
  activity: (thread: string) => "working" | "waiting for the user" | "idle";
  cancel: (thread: string) => void;
  projects: () => Project[];
  rootOf: (thread: Thread) => string | undefined;
  accounts: () => AccountEntry[];
  models: (account: AccountRef) => Promise<Model[]>;
  /** The checked files of a workspace root this host serves. */
  workspace: (root: string) => Promise<Workspace>;
  /** The service that hosts the origin of a workspace root. */
  pulls: (root: string) => Promise<PullProvider>;
  issueBindings?: (root: string) => IssueScope[];
  issues: (root: string, scope?: IssueScope) => Promise<IssueProvider>;
  /** Creates a Git worktree on a new branch from the commit checked out in `root`. */
  createWorktree: (root: string, branch: string) => Promise<string>;
  /** Makes a folder for a thread that belongs to no project. */
  ownFolder: (project: Project, thread: Pick<Thread, "id" | "title">) => string | undefined;
  addProject: (path: string) => Project;
  updateProject: (id: string, patch: { name?: string; pinned?: boolean }) => Project;
  link: (link: AgentLink) => void;
};

const time = (value?: number) => (value === undefined ? undefined : new Date(value).toISOString());

const runFields = {
  title: {
    type: "string",
    maxLength: 100,
    description: "A short title. Without one, the prompt's first line.",
  },
  ...targetFields,
  model: { type: "string", maxLength: 200, description: "A model ID from list_models." },
  effort: { type: "string", maxLength: 20, description: "A reasoning level the model lists." },
  access: {
    type: "string",
    enum: accessModes,
    description: "Permission mode. Default: yours. It cannot allow more than yours.",
  },
  worktree: {
    type: "boolean",
    description:
      "Work in a new Git worktree on a new branch from your last commit. Without it, both of you edit the same files.",
  },
} as const;
type RunArgs = {
  title?: string;
  provider?: Provider;
  account?: string;
  model?: string;
  effort?: string;
  access?: Access;
  worktree?: boolean;
};

export function agentTools(deps: Deps): AgentTool[] {
  const { threads } = deps;
  const start = turnOperation("start a turn", threads.start);
  const steer = turnOperation("steer a turn", threads.steer);
  const delegate = turnOperation("delegate a task", threads.delegate);
  const read = io("read threads", () => deps.read());
  const projects = attempt("list projects", () => deps.projects());
  const projectOf = Effect.fn("AgentTools.projectOf")(function* (
    id: string | undefined,
    caller: Caller,
  ) {
    const wanted = id ?? caller.project;
    const project = (yield* projects).find((item) => item.id === wanted && !item.archived);
    if (!project) return yield* refuse("Unknown project. Use an id from list_projects.");
    return project;
  });
  /** Where a call about pull requests or issues looks: the caller's checkout, or another project. */
  const rootFor = (project: string | undefined, caller: Caller) =>
    project === undefined || project === caller.project
      ? Effect.succeed(caller.root)
      : Effect.map(projectOf(project, caller), (item) => item.root);
  const pulls = (root: string) => io("open the pull request provider", () => deps.pulls(root));
  const issuesAt = <A, E>(
    root: string,
    operation: string,
    work: Effect.Effect<A, E, IssueTrackers | ForgeCommand>,
  ) =>
    work.pipe(
      Effect.provideService(IssueTrackers, {
        provider: (scope) => deps.issues(root, scope),
        sources: async () => [],
      }),
      Effect.provide(commandLayer),
      Effect.mapError((cause) => new ThreadOperationError({ operation, cause })),
    );
  const find = Effect.fn("AgentTools.find")(function* (id: string) {
    const thread = (yield* read).find((item) => item.id === id);
    if (!thread) return yield* refuse("Unknown thread. Use an id from list_threads.");
    return thread;
  });
  const allowed = Effect.fn("AgentTools.allowed")(function* (access: Access, caller: Caller) {
    if (!within(access, caller.access))
      return yield* refuse(
        `This thread runs in ${caller.access}, so it cannot use a thread that runs in ${access}.`,
      );
    return access;
  });
  const create = Effect.fn("AgentTools.create")(function* (
    prompt: string,
    args: RunArgs,
    caller: Caller,
    project: Project,
    agent: NonNullable<Thread["agent"]>,
  ): Effect.fn.Return<Thread, ThreadFailure> {
    const { provider, account, inherits } = yield* attempt("select an account", () =>
      pickTarget(args, caller, deps.accounts()),
    );
    const model = args.model ?? (inherits ? (caller.model ?? "") : "");
    const effort = args.effort ?? (inherits && args.model === undefined ? caller.effort : undefined);
    if (model && !modelPattern.test(model)) return yield* refuse("Give a model ID from list_models.");
    if (effort && !EFFORT.test(effort)) return yield* refuse("Give a reasoning level from list_models.");
    if (!isAccess(caller.access)) return yield* refuse("A read-only turn starts no threads.");
    const access = heldAccess(provider, yield* allowed(args.access ?? caller.access, caller));
    const id = crypto.randomUUID();
    const title = titleSeed(args.title ?? prompt);
    let root = project.id === caller.project ? caller.root : project.root;
    if (args.worktree)
      root = yield* io("create a worktree", () => deps.createWorktree(root, "agent/" + id.slice(0, 8)));
    else if (root === project.root)
      root =
        (yield* attempt("create a thread folder", () => deps.ownFolder(project, { id, title }))) ?? root;
    const now = Date.now();
    return {
      id,
      project: project.id,
      ...(root === project.root ? {} : { worktree: root }),
      title,
      provider,
      ...(account === undefined ? {} : { account }),
      model,
      effort,
      access,
      agent,
      ...(agent === "delegate" ? { parent: caller.thread } : {}),
      messages: [],
      tabs: [],
      active: "",
      pinned: false,
      settled: false,
      unread: true,
      updated: now,
      createdAt: now,
      draft: "",
    };
  });
  const titleOf = (caller: Caller) =>
    Effect.map(
      read,
      (items) => items.find((item) => item.id === caller.thread)?.title ?? "Another thread",
    );
  const row = (thread: Thread) => ({
    id: thread.id,
    title: thread.title,
    state: deps.activity(thread.id),
    provider: thread.provider,
    ...(thread.model ? { model: thread.model } : {}),
    ...(thread.agent === "delegate" ? { delegatedBy: thread.parent } : {}),
    ...(thread.archivedAt ? { archived: true } : thread.settled ? { settled: true } : {}),
    ...(thread.group ? { group: thread.group.name } : {}),
    ...((thread.snoozedUntil ?? 0) > Date.now() ? { snoozedUntil: time(thread.snoozedUntil) } : {}),
    updated: time(thread.updated),
  });

  function task(item: Delegate) {
    const { thread, title, ending } = item;
    return ending
      ? { task: thread, title, state: ending.outcome, result: describe(ending) }
      : { task: thread, title, state: deps.activity(thread) };
  }
  const tasks = Effect.fn("AgentTools.tasks")(function* (ids: string[] | undefined, caller: Caller) {
    const mine = threads.delegates(caller.thread);
    if (!ids?.length) return mine.filter((item) => !item.collected);
    const selected: Delegate[] = [];
    for (const id of ids) {
      const found = mine.find((item) => item.thread === id);
      if (!found) return yield* refuse("You delegated no task with the id " + id + ".");
      selected.push(found);
    }
    return selected;
  });
  const notDelegate = (caller: Caller) => !caller.delegate;
  const loose = (args: RunArgs, caller: Caller) =>
    attempt("check account permissions", () => leavesControl(args, caller, deps.accounts()));
  const done = (item: Delegate) => io("wait for a task", () => threads.done(item));
  const collect = (items: Delegate[]) => attempt("collect task results", () => threads.collect(items));

  return [
    threadTool({
      name: "list_threads",
      description:
        "List W Code threads, the latest first. Leaves out settled and archived ones unless `all` is true. A thread without a project is in the one you asked for, or else in yours. read_thread also tells its folder and permission mode.",
      effect: "read",
      fields: {
        project: { type: "string", description: "A project id. Without it, every open project." },
        search: { type: "string", maxLength: 200, description: "Text in the title or a message." },
        all: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      *run({ project, search, all, limit = 30 }, caller) {
        const wanted = project === undefined ? undefined : (yield* projectOf(project, caller)).id;
        const needle = search?.trim().toLowerCase();
        const found = (yield* read)
          .filter(
            (thread) =>
              (wanted === undefined || thread.project === wanted) &&
              (all || (!thread.settled && !thread.archivedAt)) &&
              (thread.messages.length > 0 || deps.activity(thread.id) !== "idle") &&
              (!needle ||
                thread.title.toLowerCase().includes(needle) ||
                thread.messages.some((message) => message.text.toLowerCase().includes(needle))),
          )
          .sort((a, b) => b.updated - a.updated);
        return {
          you: caller.thread,
          threads: found.slice(0, limit).map((thread) => ({
            ...row(thread),
            ...(thread.project === (wanted ?? caller.project) ? {} : { project: thread.project }),
          })),
          ...(found.length > limit ? { more: found.length - limit } : {}),
        };
      },
    }),
    threadTool({
      name: "read_thread",
      description:
        "Read a thread's messages, the newest last. For older ones pass `before` with the first index you got.",
      effect: "read",
      fields: {
        thread: { type: "string" },
        before: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
        work: {
          type: "boolean",
          description: "Also give the commands with the end of their output, and the changed files.",
        },
      },
      required: ["thread"],
      *run({ thread: id, before, limit = 10, work }) {
        const thread = yield* find(id);
        const end = Math.min(before ?? thread.messages.length, thread.messages.length);
        const first = Math.max(0, end - limit);
        const asked = { ...thread, messages: thread.messages.slice(first, end) };
        return {
          // An older page needs no more than its messages.
          ...(before === undefined
            ? {
                ...row(thread),
                project: thread.project,
                ...(thread.worktree ? { worktree: thread.worktree } : {}),
                ...(thread.account === undefined ? {} : { account: thread.account }),
                access: thread.access,
              }
            : { id }),
          total: thread.messages.length,
          messages: (work
            ? yield* attempt("read tool calls", () => deps.whole(asked))
            : asked
          ).messages.map((message, i) => ({
            index: first + i,
            role: message.role,
            text: clip(message.text),
            ...(stepCountOf(message) ? { tools: stepCountOf(message) } : {}),
            ...(work && message.steps?.length ? { work: clip(workOf(message).join("\n\n")) } : {}),
            time: time(message.finishedAt ?? message.createdAt),
          })),
        };
      },
    }),
    threadTool({
      name: "start_thread",
      description:
        "Start a new, separate thread for the user. Only when the user asked for a thread. To get a result back, use delegate_task.",
      *effect(args, caller) {
        return elsewhere(args.project, caller) || (yield* loose(args, caller)) ? "outside" : "app";
      },
      fields: {
        prompt: { type: "string", description: "The first message. The thread sees nothing else." },
        project: { type: "string", description: "A project id. Default: yours." },
        ...runFields,
      },
      required: ["prompt"],
      offered: notDelegate,
      *run({ prompt, project, ...args }, caller) {
        const thread = yield* create(prompt, args, caller, yield* projectOf(project, caller), "thread");
        if (deps.groupForChild)
          thread.group = yield* io("group related threads", () => deps.groupForChild!(caller.thread));
        yield* start(thread, prompt, yield* titleOf(caller), {
          fromThread: caller.thread,
          created: true,
        });
        return { thread: thread.id, title: thread.title, state: "working" };
      },
    }),
    threadTool({
      name: "send_message",
      description:
        "Send a message to another thread. It starts a turn in an idle thread and goes into a running one. The thread's permission mode must be within yours.",
      *effect({ thread: id }, caller) {
        const thread = yield* find(id);
        const here = deps.rootOf(thread) === caller.root && !thread.folders?.length;
        const { provider } = thread;
        return here && !(yield* loose({ provider, account: accountId(thread) }, caller))
          ? "app"
          : "outside";
      },
      fields: { thread: { type: "string" }, message: { type: "string" } },
      required: ["thread", "message"],
      *check({ thread: id }, caller) {
        if (id === caller.thread) return yield* refuse("That is your own thread.");
        const thread = yield* find(id);
        yield* allowed(thread.access, caller);
        if (thread.archivedAt) return yield* refuse("That thread is archived.");
      },
      offered: notDelegate,
      *run({ thread: id, message }, caller) {
        if (deps.activity(id) !== "idle") {
          if (yield* steer(id, message)) return { thread: id, sent: "into its running turn" };
          return yield* refuse(
            "That thread is working and takes no message now. Try again when it is done.",
          );
        }
        const thread = yield* find(id);
        const from = yield* titleOf(caller);
        if (thread.agent === "delegate" && thread.parent === caller.thread)
          yield* delegate(caller.thread, thread, message, from, false);
        else yield* start(thread, message, from, { fromThread: caller.thread });
        return { thread: id, sent: "as a new turn" };
      },
    }),
    threadTool({
      name: "delegate_task",
      description:
        "Hand a task to another agent and go on. It sees only `task`, not this conversation, so give it the goal, the context and what to answer with. Returns a task id for wait_for_tasks and cancel_task. Never put a secret in `task`.",
      *effect(args, caller) {
        return (yield* loose(args, caller)) ? "outside" : "app";
      },
      always: true,
      fields: {
        task: { type: "string", description: "What the other agent should do and report." },
        ...runFields,
      },
      required: ["task"],
      offered: notDelegate,
      *run({ task: prompt, ...args }, caller) {
        const project = yield* projectOf(undefined, caller);
        const thread = yield* create(prompt, args, caller, project, "delegate");
        const item = yield* delegate(caller.thread, thread, prompt, yield* titleOf(caller));
        return {
          ...task(item),
          next: "Call wait_for_tasks for its result. If you end your turn first, the result comes as a message.",
        };
      },
    }),
    threadTool({
      name: "wait_for_tasks",
      description:
        "Wait for tasks you delegated and get their results. Without `tasks`, for all whose result you have not read. When the time is up it returns what is done so far, and you can call it again.",
      effect: "read",
      always: true,
      fields: {
        tasks: { type: "array", items: { type: "string" }, maxItems: 20 },
        minutes: { type: "integer", minimum: 1, maximum: 120, description: "Default: 30." },
      },
      offered: notDelegate,
      *run({ tasks: ids, minutes = 30 }, caller, signal) {
        const wanted = yield* tasks(ids, caller);
        if (!wanted.length) return "You have no delegated tasks to wait for.";
        yield* waitFor(
          Effect.forEach(wanted, done, { concurrency: "unbounded", discard: true }),
          minutes,
          signal,
        );
        yield* collect(wanted.filter((item) => item.ending));
        return { tasks: wanted.map(task) };
      },
    }),
    threadTool({
      name: "cancel_task",
      description: "Stop a task you delegated. A task that is done keeps its result.",
      effect: "read",
      fields: { task: { type: "string" } },
      required: ["task"],
      offered: notDelegate,
      *run({ task: id }, caller) {
        const [item] = yield* tasks([id], caller);
        yield* attempt("stop a task", () => threads.stop(item));
        yield* done(item);
        yield* collect([item]);
        return task(item);
      },
    }),
    threadTool({
      name: "list_models",
      description:
        "List the accounts threads and tasks can run on, with their models and the reasoning levels of each.",
      effect: "read",
      fields: { provider: targetFields.provider, account: { type: "string", maxLength: 60 } },
      *run(args) {
        return yield* io("list models", () => listTargets(args, deps.accounts(), deps.models));
      },
    }),
    threadTool({
      name: "list_projects",
      description: "List the projects in W Code with their folders and threads that work.",
      effect: "read",
      fields: {},
      *run(_, caller) {
        const all = yield* read;
        return {
          yours: caller.project,
          projects: (yield* projects).map((project) => {
            const mine = all.filter((thread) => thread.project === project.id);
            return {
              ...summary(project),
              threads: mine.filter((thread) => !thread.settled && !thread.archivedAt).length,
              working: mine.filter((thread) => deps.activity(thread.id) !== "idle").length,
            };
          }),
        };
      },
    }),
    threadTool({
      name: "add_project",
      description: "Add an existing folder to the project list. Its files stay as they are.",
      effect: "outside",
      fields: { folder: { type: "string", description: "The full path of the folder." } },
      required: ["folder"],
      *run({ folder }) {
        return summary(yield* attempt("add a project", () => deps.addProject(folder)));
      },
    }),
    threadTool({
      name: "update_project",
      description: "Rename a project in the list, or pin it. The folder keeps its name.",
      effect: "app",
      fields: {
        project: { type: "string" },
        name: { type: "string", maxLength: 200 },
        pinned: { type: "boolean" },
      },
      required: ["project"],
      *check({ project }, caller) {
        return yield* projectOf(project, caller);
      },
      *run({ project, ...patch }) {
        return summary(yield* attempt("update a project", () => deps.updateProject(project, patch)));
      },
    }),
    threadTool({
      name: "list_pull_requests",
      description: "List pull requests of the repository you work in, or of another project.",
      effect: "read",
      fields: {
        project: { type: "string" },
        state: { type: "string", enum: ["open", "closed", "merged", "all"] },
        involvement: { type: "string", enum: ["all", "authored", "reviewing"] },
        search: { type: "string", maxLength: 256 },
        after: { type: "string", description: "`next` of the previous page." },
      },
      *run({ project, after, ...filters }, caller) {
        const service = yield* pulls(yield* rootFor(project, caller));
        return pullPage(
          yield* io("list pull requests", () =>
            service.list({ ...pullDefaults, ...filters }, after ?? null),
          ),
        );
      },
    }),
    threadTool({
      name: "read_pull_request",
      description:
        "Read a pull request: description, checks, reviews and comments. Passed checks and resolved threads are only counted, and folded parts of comments left out, unless `all` is true. Pass `files` with a page number, from 1, for its changes instead.",
      effect: "read",
      fields: {
        number: { type: "integer", minimum: 1 },
        project: { type: "string" },
        all: { type: "boolean" },
        files: { type: "integer", minimum: 1, maximum: 100 },
        path: { type: "string", description: "One file on that page of `files`, with all its changes." },
      },
      required: ["number"],
      *run({ number, project, all, files, path }, caller) {
        const service = yield* pulls(yield* rootFor(project, caller));
        const ref = { ...service.scope, number };
        if (files === undefined)
          return pullDetail(yield* io("read a pull request", () => service.detail(ref)), all);
        const page = yield* io("read changed files", () => service.files(ref, files));
        return { files: yield* attempt("select patches", () => patchesForAgent(page, path)) };
      },
    }),
    threadTool({
      name: "create_pull_request",
      description:
        "Push your checked out branch and open a pull request for its commits. Only when the user asked for it. Commit first.",
      effect: "outside",
      fields: {
        title: { type: "string", maxLength: 256 },
        body: { type: "string", maxLength: 65536 },
        base: { type: "string", description: "The branch to merge into. Default: the main one." },
        branch: {
          type: "string",
          maxLength: 200,
          description: "A new branch name, when the checked out branch is the base.",
        },
        draft: { type: "boolean" },
        stack: {
          type: "boolean",
          description: "false: do not join the stack of the pull request it is based on.",
        },
      },
      required: ["title", "body"],
      *run({ title, body, base, branch, draft = false, stack = true }, caller) {
        const [service, work] = yield* Effect.all(
          [pulls(caller.root), io("open the workspace", () => deps.workspace(caller.root))],
          { concurrency: "unbounded" },
        );
        const found = yield* io("prepare a pull request", () => service.draft(work, base));
        const target = branch ?? found.branch;
        if (!target) return yield* refuse("No branch is checked out. Give a name for a new one.");
        if (found.existing && target === found.branch)
          return yield* refuse("This branch already has a pull request: " + found.existing.url);
        const input = { head: found.head, branch: target, base: found.base, title, body, draft };
        // A provider can commit the write even after the caller disconnects.
        // Finish recording the link once the request is in flight.
        const link = yield* io("create a pull request", () => service.create(work, input)).pipe(
          Effect.tap((pull) =>
            attempt("link a pull request", () =>
              deps.link({ thread: caller.thread, pull: linkOf(pull) }),
            ),
          ),
          Effect.uninterruptible,
        );
        return {
          ...link,
          ...(stack && base ? yield* io("join the stack", () => joinStack(service, link)) : {}),
        };
      },
    }),
    threadTool({
      name: "list_issues",
      description: "List issues of the repository you work in, or of another project.",
      effect: "read",
      fields: {
        project: { type: "string" },
        status: { type: "string", enum: ["open", "closed", "all"] },
        who: { type: "string", enum: ["all", "assigned", "authored", "mentioned"] },
        search: { type: "string", maxLength: 200 },
        labels: { type: "array", items: { type: "string" }, maxItems: 20 },
        after: { type: "string", description: "`next` of the previous page." },
      },
      *run({ project, search = "", after, ...filters }, caller) {
        const root = yield* rootFor(project, caller);
        const page = yield* issuesAt(
          root,
          "list issues",
          issues.list({ ...defaultFilters, ...filters, q: search }, after),
        );
        return issuePage(page);
      },
    }),
    threadTool({
      name: "read_issue",
      description: "Read an issue with its latest comments.",
      effect: "read",
      fields: { number: { type: "integer", minimum: 1 }, project: { type: "string" } },
      required: ["number"],
      *run({ number, project }, caller) {
        const root = yield* rootFor(project, caller);
        const { scope } = yield* io("open the issue provider", () => deps.issues(root));
        return issueDetail(yield* issuesAt(root, "read an issue", issues.detail({ ...scope, number })));
      },
    }),
    threadTool({
      name: "create_issue",
      description:
        "Open an issue in the first linked tracker or the repository. Specify a linked team or project key to choose another. Only when the user asked for it.",
      effect: "outside",
      fields: {
        tracker: { type: "string", maxLength: 500 },
        title: { type: "string", maxLength: 256 },
        body: { type: "string", maxLength: 65536 },
        labels: { type: "array", items: { type: "string" }, maxItems: 20 },
      },
      required: ["title"],
      *run({ title, body = "", labels = [], tracker }, caller) {
        const linked = deps.issueBindings?.(caller.root) ?? [];
        const selected = tracker ? linked.find((item) => item.repository === tracker) : linked[0];
        if (tracker && !selected)
          return yield* refuse("Choose a team or project linked in Source control & issues.");
        const { scope } = yield* io("open the issue provider", () => deps.issues(caller.root, selected));
        if (
          selected &&
          (scope.account !== selected.account ||
            scope.host !== selected.host ||
            scope.repository !== selected.repository)
        )
          return yield* refuse("Reconnect the linked tracker in Source control & issues.");
        return yield* issuesAt(
          caller.root,
          "create an issue",
          scope.host
            ? issues.create(scope, { title, body, labels })
            : issueWrites(caller.root).create(title, body, labels),
        ).pipe(
          Effect.tap((issue) =>
            attempt("link an issue", () => deps.link({ thread: caller.thread, issue })),
          ),
          Effect.uninterruptible,
        );
      },
    }),
    threadTool({
      name: "comment_on_issue",
      description: "Comment on an issue or a pull request on GitHub. Only when the user asked for it.",
      effect: "outside",
      fields: { number: { type: "integer", minimum: 1 }, body: { type: "string", maxLength: 65536 } },
      required: ["number", "body"],
      *run({ number, body }, caller) {
        return yield* issuesAt(
          caller.root,
          "comment on an issue",
          issueWrites(caller.root).comment(number, body),
        );
      },
    }),
    threadTool({
      name: "set_issue_state",
      description: "Close or reopen an issue on GitHub. Only when the user asked for it.",
      effect: "outside",
      fields: {
        number: { type: "integer", minimum: 1 },
        state: { type: "string", enum: ["open", "closed"] },
      },
      required: ["number", "state"],
      *run({ number, state }, caller) {
        return yield* issuesAt(
          caller.root,
          "change issue state",
          issueWrites(caller.root).setState(number, state),
        );
      },
    }),
  ];
}
const elsewhere = (project: string | undefined, caller: Caller) =>
  project !== undefined && project !== caller.project;
const summary = ({ id, name, root, pinned, archived }: Project) => ({
  id,
  name,
  folder: root,
  ...(pinned ? { pinned } : {}),
  ...(archived ? { archived } : {}),
});
