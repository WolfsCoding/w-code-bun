import { Deferred, Effect, Exit } from "effect";
import { isAbsolute, join, relative } from "node:path";
import type { RunAccess } from "./access";
import { clip, codexStep, LONGEST, tasksOf } from "./activity";
import { connect, type Json } from "./appServer";
import { codexModels } from "./catalog";
import type { CodexLease } from "./codexPool";
import { givenName } from "./claudeSetup";
import { codexCli } from "./clis";
import { codexCommands, endOf, type CodexCommand, type CommandItem } from "./codexCommands";
import { rewindsInPlaceEffect, rewindToEffect } from "./codexRewind";
import { allowRules, type ConfigLayer } from "./codexRules";
import { everyEdit, everyUse, networkTo, thisCommand, thisRequest, type Grant } from "./grants";
import { codexWindows } from "./limits";
import { checkImages, isUrl } from "./media";
import { prepareServers } from "./mcp";
import { commandLine, envOf, type Launch } from "./launch";
import { codexPatches } from "./stepPatches";
import { checkTokens, startCli } from "./process";
import type {
  AgentCommand,
  AgentGoal as Goal,
  AgentProvider,
  CommandScope,
  Emit,
  NextTurn,
  RunInput,
  Subagent,
} from "./provider";
import type { AgentQuestion } from "./requests";
import { codexTotal, type TokenUsage } from "./usage";

const readOnly = { type: "readOnly", networkAccess: false };
const workspace = {
  type: "workspaceWrite",
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: false,
  excludeSlashTmp: false,
};
type Permissions = { approvalPolicy: unknown; approvalsReviewer: string; sandboxPolicy: Json };
// The turn permissions of T3 Code's codexRuntimeModeTurnDefaults.
const MODES: Record<RunAccess, Permissions> = {
  "read-only": { approvalPolicy: "never", approvalsReviewer: "user", sandboxPolicy: readOnly },
  "approval-required": {
    approvalPolicy: "untrusted",
    approvalsReviewer: "user",
    sandboxPolicy: readOnly,
  },
  "auto-accept-edits": {
    approvalPolicy: "on-request",
    approvalsReviewer: "user",
    sandboxPolicy: workspace,
  },
  auto: { approvalPolicy: "on-request", approvalsReviewer: "auto_review", sandboxPolicy: workspace },
  "full-access": {
    // `never` would also refuse the questions of MCP servers before anyone sees them.
    approvalPolicy: {
      granular: {
        mcp_elicitations: true,
        request_permissions: false,
        rules: false,
        sandbox_approval: false,
        skill_approval: false,
      },
    },
    approvalsReviewer: "user",
    sandboxPolicy: { type: "dangerFullAccess" },
  },
};

export function permissionsFor(input: Pick<RunInput, "access" | "ask" | "tracked">): Permissions {
  const { access, ask, tracked } = input;
  let mode = MODES[access];
  if (tracked && mode.sandboxPolicy === workspace)
    mode = { ...mode, sandboxPolicy: { ...workspace, writableRoots: tracked } };
  // With nobody to answer, Codex declines what it would have asked. Auto has its own reviewer.
  return ask || access === "auto" ? mode : { ...mode, approvalPolicy: "never" };
}

export const imageItem = (image: string) =>
  isUrl(image) ? { type: "image", url: image } : { type: "localImage", path: image };

export function buildArgs(input: RunInput): string[] {
  checkTokens(input);
  const settings = [
    // Lets Codex put questions outside its plan mode.
    "features.default_mode_request_user_input=true",
    "suppress_unstable_features_warning=true",
  ];
  // Hooks and plugins run programs of their own, which no mode below Full access lets through.
  if (input.access !== "full-access")
    settings.push("features.hooks=false", "features.plugins=false", "features.apps=false", "notify=[]");
  return ["app-server", ...settings.flatMap((setting) => ["-c", setting])];
}

type Server = { tools?: Record<string, unknown> | null; approvals_reviewer?: unknown };
type Config = {
  mcp_servers?: Record<string, Server> | null;
  windows?: { sandbox?: string | null } | null;
};
/** What the thread changes in the user's configuration. */
export function threadConfig(
  config: Config,
  { access, mcp, skills, backgroundCompactionEnabled }: Pick<RunInput, "access" | "mcp" | "skills" | "backgroundCompactionEnabled">,
  platform = process.platform,
  userAgent = "",
) {
  // W Code's own server asks the user itself.
  const asks = (name: string) => mcp?.servers.some((server) => server.app && server.name === name);
  const changes: Json = { mcp_optional_startup_grace_ms: 10000 };
  if (backgroundCompactionEnabled) {
    // Older versions, including early 0.163 prereleases, only take a boolean.
    const version = /\/(\d+)\.(\d+)\.\d+(-[^\s]+)?(?=\s|$)/.exec(userAgent);
    const threshold = version && (+version[1] > 0 || +version[2] > 163 ||
      (+version[2] === 163 && !version[3]));
    changes["features.async_compaction"] = threshold
      ? { enabled: true, model_async_compact_threshold_percent: 85 }
      : true;
    changes.suppress_unstable_features_warning = true;
  }
  // The user may have let a server's tools run unasked in Codex. The thread's mode decides here.
  if (access !== "full-access")
    for (const [name, server] of Object.entries(config.mcp_servers ?? {})) {
      if (asks(name)) continue;
      const key = `mcp_servers.${name}.`;
      changes[key + "default_tools_approval_mode"] = "prompt";
      for (const tool of Object.keys(server.tools ?? {}))
        changes[`${key}tools.${tool}.approval_mode`] = "prompt";
      if (server.approvals_reviewer != null)
        changes[key + "approvals_reviewer"] = MODES[access].approvalsReviewer;
    }
  if (skills)
    for (const name of Object.keys(config.mcp_servers ?? {}))
      if (!mcp?.servers.some((server) => server.name === name))
        changes[`mcp_servers.${name}.enabled`] = false;
  // Without a sandbox that can write, Codex on Windows runs a workspace turn read-only.
  if (platform === "win32" && MODES[access].sandboxPolicy === workspace && !config.windows?.sandbox)
    changes["windows.sandbox"] = "unelevated";
  return changes;
}

type FormField = { enum?: string[]; oneOf?: { const: string }[] };
/**
 * What approving fills into the form an MCP server sent: for each required choice the answer that
 * holds once. Undefined when it asks for more than yes or no, which the approval card cannot give.
 */
export function approvalForm(schema: unknown) {
  const { required, properties } = (schema ?? {}) as {
    required?: string[] | null;
    properties?: Record<string, FormField>;
  };
  const content: Record<string, string> = {};
  for (const key of required ?? []) {
    const field = properties?.[key];
    const choice = (field?.oneOf?.map((option) => option.const) ?? field?.enum ?? []).find(
      (value) =>
        /once|accept|approve|allow|yes/i.test(value) && !/session|always|permanent|persist/i.test(value),
    );
    if (!choice) return;
    content[key] = choice;
  }
  return content;
}

type Item = CommandItem & { phase?: string; receiverThreadIds?: string[] };
type TurnError = { message: string; codexErrorInfo?: unknown };
type Params = Json & {
  threadId?: string;
  turnId?: string;
  itemId?: string;
  delta?: string;
  item?: Item;
  turn?: { id: string; status?: string; error?: TurnError | null };
  thread?: { id: string; parentThreadId?: string | null; agentNickname?: string; agentRole?: string };
};

// Rules the user let through since the app started. A changed rule asks again.
const acceptedRules = new Set<string>();
const goalText = ({ objective, status }: Goal) =>
  `Goal ${status.replace(/[A-Z]/g, (letter) => " " + letter.toLowerCase())}: ${objective}`;
// Codex starts the next turn of a goal milliseconds after the last one. This leaves it time.
const GRACE = 5000;
/** What Codex calls an agent that does not work any more, other than by completing. */
const ENDED: Record<string, Subagent["status"] | undefined> = {
  errored: "failed",
  interrupted: "interrupted",
  shutdown: "interrupted",
  notFound: "interrupted",
};

/** All that Codex says about a command, but for what names this one request or only describes it. */
function commandGrant(params: Params): Grant | undefined {
  // Typing into a running program is never the same twice.
  if ((params.kind ?? "command") !== "command") return;
  const { threadId, turnId, itemId, approvalId, startedAtMs, reason, commandActions, ...rest } = params;
  return thisCommand(
    Object.fromEntries(Object.entries(rest).filter(([name]) => !name.startsWith("proposed"))),
  );
}

/** The user's own settings go first, so that the ones a mode depends on have the last word. */
const withOwn = ({ args: own = [] }: Launch, [server, ...args]: string[]) => [server, ...own, ...args];

/** A turn of the host. Codex can work through several of its own in one. */
type Turn = {
  input: NextTurn;
  emit: Emit;
  over: Deferred.Deferred<void, Error>;
  said: boolean;
  /** Whether a message was sent, and whether another is on its way or a goal follows it. */
  started: boolean;
  starting: boolean;
  /** Whether it stays open for a command, and whether one it stayed open for ended. */
  waiting: boolean;
  waited: boolean;
  /** Whether a subagent ended while Codex rested. It then reads the report in a turn of its own. */
  reported: boolean;
  error?: TurnError;
  usage?: TokenUsage;
  /** What a rewound session had used before the turn. Codex counts the removed turns no more. */
  held?: TokenUsage;
};

async function run(input: RunInput, emitFirst: Emit, launch: Launch) {
  const { access, background } = input;
  checkImages(input.images ?? []);
  // The process can outlive the turn, and each turn can stop it. Stop is handled here, so that
  // Codex can save the turn and pause its goal first.
  const life = new AbortController();
  let now: Turn | undefined;
  const mcp =
    input.mcp &&
    (await prepareServers(
      { ...input, signal: life.signal },
      buildArgs(input),
      { ...input.mcp, called: input.mcp.called && ((call) => now?.input.called?.(call)) },
      envOf(launch),
      !!input.codexPool,
    ));

  let thread = input.sessionId ?? "";
  let turn: string | undefined;
  let goal: Goal | undefined;
  let told: Goal | null | undefined;
  let gone = false;
  let rewound = !!input.resumeSessionAt;
  let grace: ReturnType<typeof setTimeout> | undefined;
  // Turns that ended, or that Codex started by itself on load.
  const past = new Set<string>();
  const phases = new Map<string, { commentary?: true }>();
  const spoken = new Set<string>();
  const thinking = new Set<string>();
  const edits = new Map<string, Item>();
  const agents = new Map<string, Subagent>();
  const commands = codexCommands();
  // The commands that ended and that Codex has not been told of.
  let news: ReturnType<typeof endOf>[] = [];

  const emit: Emit = (event) => now?.emit(event);
  const say = (text: string, extra: { startsMessage?: true; commentary?: true } = {}) => {
    // A reply to a declined request can arrive while the interrupt is still in flight.
    if (!now || now.input.signal.aborted) return;
    emit({ type: "text", value: (extra.startsMessage && now.said ? "\n\n" : "") + text, ...extra });
    now.said = true;
  };
  const notice = (text: string) => say(text, { startsMessage: true });
  const tellGoal = () => {
    const next = goal ? { objective: clip(goal.objective)!, status: goal.status } : null;
    if (JSON.stringify(next) !== JSON.stringify(told)) emit({ type: "goal", value: next });
    told = next;
  };
  const agent = (id: string, changes: Partial<Subagent>) => {
    const known = agents.get(id);
    const next: Subagent = { id, status: "running", ...known, ...changes };
    agents.set(id, next);
    if (JSON.stringify(known) !== JSON.stringify(next)) emit({ type: "subagent", value: next });
  };
  /** Ends the turn once Codex rests and will not go on by itself. */
  const settle = () => {
    clearTimeout(grace);
    if (!now || turn || !now.started || now.starting) return;
    const { error, over, waited, reported } = now;
    if (error) return void Deferred.doneUnsafe(over, Exit.fail(Error(error.message)));
    if ([...agents.values()].some((item) => item.status === "running")) return;
    if (waited)
      return void Effect.runFork(
        proceed(now, tell()).pipe(Effect.catch((error) => Deferred.fail(over, error))),
      );
    now.waiting = commands.running().some(({ id }) => background?.awaits(id));
    if (now.waiting) return emit({ type: "status", value: "waiting" });
    if (goal?.status !== "active" && !reported) return void Deferred.doneUnsafe(over, Exit.void);
    grace = setTimeout(() => Deferred.doneUnsafe(over, Exit.void), GRACE);
  };
  /** What Codex was not told yet. */
  const tell = () => {
    if (now) now.waited = false;
    const text = news.map((end) => end.text).join("\n\n");
    news = [];
    return text;
  };
  const listed = () => background?.changed(commands.running());
  /** Closes the process between two turns once nothing is left to stay for. */
  const idle = () => {
    if (!now && !gone && !commands.running().length && !news.length) void Effect.runFork(close());
  };
  /** Called for a command that is no longer among `commands`. */
  function ended(id: string, { item, stopped, turn, thread: owner }: CodexCommand, known: boolean) {
    const awaited = !!background?.awaits(id);
    // A turn that still ran by then has read the end itself.
    if (!stopped && owner === thread && (awaited || (known && past.has(turn)))) {
      news.push(endOf(item));
      if (now) now.waited ||= awaited;
      else if (news.length === 1) background?.woke(news[0].title);
    }
    listed();
    settle();
    idle();
  }
  /**
   * Drops the commands of a thread that Codex no longer runs. It can end a turn without a word on
   * one whose shell is gone, see openai/codex#53488.
   */
  const track = <A, E>(work: Effect.Effect<A, E>) =>
    void Effect.runSync(Effect.forkIn(work, shared?.scope ?? cli!.scope, { startImmediately: true }));
  const check = Effect.fn("Codex.checkCommands")(function* (owner: string) {
    const ids = commands.ids(owner);
    if (!ids.length) return;
    const running = new Set<string>();
    let cursor: string | null = null;
    do {
      const page = (yield* server
        .request("thread/backgroundTerminals/list", { threadId: owner, cursor })
        .pipe(Effect.catch(() => Effect.succeed<Json>({})))) as {
        data?: { processId: string }[];
        nextCursor?: string | null;
      };
      for (const { processId } of page.data ?? []) running.add(processId);
      cursor = page.nextCursor ?? null;
    } while (cursor);
    for (const id of ids) {
      const command = running.has(id) ? undefined : commands.take(id);
      if (command) ended(id, command, false);
    }
  });

  function step(params: Params, completed: boolean) {
    const item = params.item!;
    const child = params.threadId !== thread ? params.threadId : undefined;
    if (item.type === "reasoning") {
      // Only that it thinks. Never what.
      if (!child && item.id && !thinking.has(item.id)) emit({ type: "status", value: "reasoning" });
      if (item.id) thinking[completed ? "delete" : "add"](item.id);
      return;
    }
    if (item.type === "agentMessage") {
      if (child) {
        if (!completed || !item.text) return;
        emit({ type: "subagentText", agent: child, value: item.text });
        return agent(child, { report: item.text });
      }
      const commentary = item.phase === "commentary" ? ({ commentary: true } as const) : {};
      if (!completed && item.id) phases.set(item.id, commentary);
      else if (item.text && !spoken.has(item.id ?? ""))
        say(item.text, { startsMessage: true, ...commentary });
      return;
    }
    if (item.type === "fileChange" && item.id) edits.set(item.id, item);
    if (item.tool === "spawnAgent")
      for (const id of item.receiverThreadIds ?? [])
        agent(id, {
          step: item.id,
          ...(item.prompt ? { task: item.prompt } : {}),
          ...(child ? { parent: child } : {}),
        });
    // An agent that was closed or lost does not always end its own turn, and nothing waits for it.
    for (const [id, state] of Object.entries(item.agentsStates ?? {})) {
      const ended = ENDED[state?.status ?? ""];
      if (ended && agents.get(id)?.status === "running") agent(id, { status: ended });
    }
    const value = codexStep(item, completed);
    if (!value) return;
    if (!child && !completed) emit({ type: "status", value: item.type! });
    const printed = item.type === "commandExecution" && completed ? item.aggregatedOutput : "";
    if (printed && printed.length > LONGEST)
      emit({ type: "output", step: value.id, value: printed, whole: true });
    emit({ type: "tool", value: child ? { ...value, agent: child } : value });
    const files = value.changes ? codexPatches(item.changes) : [];
    if (files.length) emit({ type: "patches", value: { step: value.id, files } });
  }

  const handlers: Parameters<typeof connect>[1] = {
    notify(method, raw) {
      const params = raw as Params;
      const mine = params.threadId === thread;
      switch (method) {
        case "thread/started": {
          const { id, parentThreadId, agentNickname, agentRole } = params.thread!;
          if (!parentThreadId) return;
          const name = agentNickname || agentRole;
          return agent(id, {
            ...(name ? { name } : {}),
            ...(parentThreadId !== thread ? { parent: parentThreadId } : {}),
          });
        }
        case "turn/started": {
          const { id } = params.turn!;
          if (!mine) return params.threadId ? agent(params.threadId, { status: "running" }) : undefined;
          if (past.has(id)) return;
          clearTimeout(grace);
          if (now) now.reported = now.waiting = false;
          turn = id;
          if (now?.started) emit({ type: "cursor", value: id });
          return emit({ type: "status", value: "running" });
        }
        case "turn/completed": {
          const { id, status, error: failure } = params.turn!;
          if (params.threadId && commands.leave(params.threadId)) listed();
          if (!mine) {
            if (now) now.reported ||= !turn;
            if (params.threadId)
              agent(params.threadId, {
                status: status === "failed" || status === "completed" ? status : "interrupted",
              });
          } else {
            if (past.has(id)) return;
            past.add(id);
            turn = undefined;
            if (status === "failed" && now) now.error = failure ?? { message: "Codex turn failed" };
          }
          return track(check(params.threadId ?? "").pipe(Effect.andThen(Effect.sync(settle))));
        }
        case "item/started":
          if (commands.started(params, params.item!)) listed();
          return step(params, false);
        case "item/completed": {
          const command = commands.take(params.item!.processId, params.item);
          if (!command?.closed) step(params, true);
          mcp?.completed(params.item!);
          if (command) ended(params.item!.processId!, { ...command, item: params.item! }, true);
          return;
        }
        case "item/commandExecution/outputDelta":
          if (!params.delta || !params.itemId) return;
          commands.wrote(params.itemId, params.delta);
          return emit({ type: "output", step: params.itemId, value: params.delta });
        case "item/agentMessage/delta": {
          if (!mine || !params.delta || !params.itemId) return;
          const first = !spoken.has(params.itemId);
          spoken.add(params.itemId);
          return say(params.delta, {
            ...(first ? { startsMessage: true } : {}),
            ...phases.get(params.itemId),
          });
        }
        case "thread/tokenUsage/updated": {
          // A resumed session first says what it held before this run.
          if (!mine || !now?.started) return;
          const { total, last, modelContextWindow } = params.tokenUsage as {
            total: Json;
            last: { totalTokens: number } & Record<string, number>;
            modelContextWindow?: number | null;
          };
          if (rewound)
            now.held ??= codexTotal(
              Object.fromEntries(
                Object.entries(last).map(([part, tokens]) => [part, Number(total[part]) - tokens]),
              ),
            );
          now.usage = codexTotal(total) ?? now.usage;
          const window = modelContextWindow ? { window: modelContextWindow } : {};
          return emit({ type: "context", value: { used: last.totalTokens, ...window } });
        }
        case "turn/plan/updated": {
          if (!mine) return;
          const plan = params.plan as { step: string; status: string }[];
          return emit({
            type: "tasks",
            value: tasksOf(plan.map(({ step, status }) => ({ text: step, status }))),
          });
        }
        case "thread/goal/updated":
        case "thread/goal/cleared":
          if (!mine) return;
          goal = params.goal as Goal | undefined;
          // Pausing it while a turn is prepared is no news.
          if (now?.started && !now.starting) tellGoal();
          return settle();
        case "mcpServer/startupStatus/updated":
          if (params.status === "failed") mcp?.failed(String(params.name), params.error);
          return;
      }
    },

    async request(method, raw) {
      const params = raw as Params;
      const id = String(params.approvalId ?? params.itemId ?? crypto.randomUUID());
      const { ask, signal = life.signal } = now?.input ?? {};
      const allowed = async (name: string, detail: string, grant?: Grant) =>
        !!ask &&
        !signal.aborted &&
        detail.length <= 64000 &&
        (await ask({ id, name, detail, ...grant })).allow &&
        !signal.aborted;
      // "accept" is for this once. Codex offers wider answers, which would outlive the card. What the
      // user allows for longer is remembered by W Code, so Codex asks each time and gets the answer.
      const decide = async (name: string, detail: string, grant?: Grant) => ({
        decision: detail.trim() && (await allowed(name, detail, grant)) ? "accept" : "decline",
      });
      switch (method) {
        case "item/commandExecution/requestApproval": {
          const network = params.networkApprovalContext as { host?: string } | null | undefined;
          if (network)
            return decide(
              "Network access",
              String(network.host ?? params.reason ?? ""),
              network.host ? networkTo(network.host, network) : undefined,
            );
          // Codex still reviews destructive commands under the granular Full access policy.
          // Accept this execution only. Terminal input and extra permissions need their own answer.
          const command = typeof params.command === "string" ? params.command : "";
          if (
            access === "full-access" &&
            now?.started &&
            ask &&
            !signal.aborted &&
            (params.kind ?? "command") === "command" &&
            params.additionalPermissions == null &&
            command.trim()
          )
            return { decision: "accept" };
          return decide("Command", command, commandGrant(params));
        }
        case "item/fileChange/requestApproval": {
          const changes = edits.get(String(params.itemId))?.changes ?? [];
          const text = changes.map(({ path, diff }) => [path, diff].filter(Boolean).join("\n"));
          return decide(
            "Edit",
            text.length && params.grantRoot
              ? `Writes in ${params.grantRoot}\n\n${text.join("\n\n")}`
              : text.join("\n\n"),
            params.grantRoot
              ? undefined
              : everyEdit(
                  access,
                  input.cwd,
                  changes.flatMap(({ path, kind }) =>
                    kind.move_path ? [path, kind.move_path] : [path],
                  ),
                ),
          );
        }
        case "item/permissions/requestApproval": {
          const asked = JSON.stringify(params.permissions, null, 2);
          const detail = [params.reason, asked].filter(Boolean).join("\n\n");
          const { cwd, permissions } = params;
          const yes = await allowed("Extra permissions", detail, thisRequest(cwd, permissions));
          return { permissions: yes ? params.permissions : {}, scope: "turn" };
        }
        case "item/tool/requestUserInput": {
          const questions = params.questions as (AgentQuestion & { id: string; isSecret?: boolean })[];
          // The thread keeps every answer, so nobody is asked for a secret.
          if (!ask || !questions?.length || questions.some((item) => item.isSecret))
            return { answers: {} };
          const reply = await ask({
            id,
            name: "Question",
            detail: "",
            questions: questions.map(({ header, question, options }) => ({
              header,
              question,
              ...(options?.length ? { options } : {}),
            })),
          });
          return {
            answers: Object.fromEntries(
              questions.flatMap((item) => {
                const answer = reply.allow && reply.answers?.[item.question];
                return answer ? [[item.id, { answers: [answer] }]] : [];
              }),
            ),
          };
        }
        case "mcpServer/elicitation/request": {
          const { codex_approval_kind, tool_name, tool_params } = (params._meta ?? {}) as {
            codex_approval_kind?: string;
            tool_name?: string;
            tool_params?: unknown;
          };
          const content = params.mode === "url" ? undefined : approvalForm(params.requestedSchema);
          if (!content) return { action: "cancel", content: null, _meta: null };
          const { properties } = (params.requestedSchema ?? {}) as { properties?: object };
          // Codex asking for a tool. A server's own questions are new each time.
          const tool =
            codex_approval_kind === "mcp_tool_call" && !Object.keys(properties ?? {}).length
              ? tool_name
              : undefined;
          const yes = await allowed(
            tool_name
              ? `MCP tool ${tool_name} from ${params.serverName}`
              : `MCP server ${params.serverName}`,
            [params.message, tool_params && JSON.stringify(tool_params, null, 2)]
              .filter(Boolean)
              .join("\n\n"),
            tool
              ? everyUse(`${tool} from ${params.serverName}`, JSON.stringify([params.serverName, tool]))
              : undefined,
          );
          return { action: yes ? "accept" : "decline", content: yes ? content : null, _meta: null };
        }
      }
    },
  };
  const failed = (failure: Error) => {
    commands.clear();
    news = [];
    if (now) Deferred.doneUnsafe(now.over, Exit.fail(failure));
    else if (!gone) void Effect.runFork(close());
  };
  let cli: ReturnType<typeof startCli> | undefined;
  let shared: CodexLease | undefined;
  try {
    input.signal.throwIfAborted();
    const args = withOwn(launch, mcp?.args ?? buildArgs(input));
    const env = { ...launch.env, ...mcp?.env };
    if (input.codexPool) {
      if (!args.includes("--strict-config")) args.push("-c", "thread_unload_delay_secs=0");
      shared = input.codexPool.pool.join(
        {
          command: commandLine(launch, args),
          env,
          cwd: input.cwd,
          account: input.codexPool.account,
          access,
          skills: input.skills,
          session: input.forkSession ? undefined : input.sessionId,
        },
        { ...handlers, failed },
      );
    } else {
      cli = startCli(commandLine(launch, args), { cwd: input.cwd, env, signal: life.signal });
    }
  } catch (error) {
    await mcp?.clean();
    throw error;
  }
  const server = shared ?? connect(cli!, handlers);
  if ("closed" in server)
    server.closed
      .then(async () => {
        const failure = await cli!.failure("codex");
        throw failure ?? Error("Agent exited without a completion event. Check CLI compatibility.");
      })
      .catch(failed);

  /** The process takes no further turn. */
  const leave = () => {
    if (gone) return;
    gone = true;
    commands.clear();
    background?.ended();
  };
  const close = Effect.fn("Codex.close")(function* () {
    if (gone) return;
    const left = commands.left();
    // Between two turns the next one starts a process of its own right away.
    if (!now) leave();
    // The app server saves the session, ends its commands and leaves when its input ends.
    if (shared) {
      yield* Effect.forEach(
        left,
        ([processId, command]) =>
          server
            .request("thread/backgroundTerminals/terminate", { threadId: command.thread, processId })
            .pipe(Effect.ignore),
        { concurrency: "unbounded", discard: true },
      ).pipe(Effect.timeoutOption(1000));
      yield* Effect.promise(shared.release);
    } else if (cli) {
      void cli.end();
      yield* Effect.timeoutOption(
        Effect.promise(() => cli!.child.exited),
        1500,
      );
      yield* Effect.promise(cli.close);
    }
    if (mcp) yield* Effect.promise(mcp.clean);
    leave();
  });

  /** Asks about the user's allow rules, which the app server applies in every mode. */
  async function checkRules(layers: ConfigLayer[]) {
    if (access === "full-access") return;
    const rules = (await allowRules(layers)).filter((rule) => !acceptedRules.has(rule));
    if (!rules.length) return;
    const reply = await input.ask?.({
      id: crypto.randomUUID(),
      name: "Codex rules",
      detail:
        "Your saved Codex rules let these commands run without asking, in this mode too:\n\n" +
        rules.join("\n"),
    });
    if (!reply?.allow)
      throw Error(
        "Codex did not start. Your saved Codex rules let commands run that this mode asks about. Approve them, or remove them from the rules folder of your Codex home.",
      );
    for (const rule of rules) acceptedRules.add(rule);
  }

  const permissions = permissionsFor(input);
  const model = input.model ? { model: input.model } : {};
  const attempt = <A>(work: () => Promise<A>) =>
    Effect.tryPromise({
      try: work,
      catch: (cause) => (cause instanceof Error ? cause : Error(String(cause))),
    });
  const setGoal = Effect.fn("Codex.goal")(function* (changes: Json) {
    goal = (yield* server.request("thread/goal/set", { threadId: thread, ...changes })).goal as Goal;
  });
  /** Starts a turn of Codex. */
  const begin = Effect.fn("Codex.begin")(function* (
    now: Turn,
    text: string,
    extra: Json[] = [],
    images = now.input.images ?? [],
  ) {
    now.started = true;
    now.waiting = false;
    const { turn: begun } = yield* server.request("turn/start", {
      threadId: thread,
      cwd: input.cwd,
      input: [{ type: "text", text, text_elements: [] }, ...extra, ...images.map(imageItem)],
      ...permissions,
      ...model,
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.speed ? { serviceTier: input.speed } : {}),
    });
    const { id } = begun as { id: string };
    if (!past.has(id)) turn = id;
  });
  /** Starts a further one after Codex rested. */
  const proceed = Effect.fn("Codex.proceed")(function* (now: Turn, text: string, images: string[] = []) {
    now.starting = true;
    yield* begin(now, text, [], images).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          now.starting = false;
        }),
      ),
    );
    settle();
  });

  /** Opens the session. True when a goal was at work in it, which is paused for now. */
  const load = Effect.fn("Codex.load")(function* () {
    const { userAgent } = yield* server.initialize;
    const { config, layers } = (yield* server.request("config/read", {
      cwd: input.cwd,
      includeLayers: true,
    })) as {
      config?: Config;
      layers?: ConfigLayer[] | null;
    };
    yield* attempt(() => checkRules(layers ?? []));
    yield* giveSkills(server.request, input.skills);
    const hidden = input.skills ? (yield* listSkills(server.request, input)).off : [];
    // Codex goes on with an active goal as soon as it loads a thread, and trusts a project it is
    // started in with a sandbox that can write. So it loads read-only, and the turn sets the rest.
    const load = {
      cwd: input.cwd,
      sandbox: "read-only",
      approvalPolicy: permissions.approvalPolicy,
      approvalsReviewer: permissions.approvalsReviewer,
      config: {
        ...threadConfig(config ?? {}, input, process.platform, String(userAgent ?? "")),
        ...mcp?.threadConfig,
        ...(hidden.length && {
          "skills.config": hidden.map(({ path }) => ({ path, enabled: false })),
        }),
      },
      ...model,
    };
    const { sessionId, resumeSessionAt: kept } = input;
    const copies =
      input.forkSession ||
      (sessionId && kept && !(yield* rewindsInPlaceEffect(server.request, sessionId)));
    const loaded = sessionId
      ? yield* server.request(copies ? "thread/fork" : "thread/resume", {
          threadId: sessionId,
          excludeTurns: true,
          ...(copies && kept ? { lastTurnId: kept } : {}),
          ...load,
        })
      : yield* server.request("thread/start", load);
    thread = (loaded.thread as { id: string }).id;
    emit({ type: "session", value: thread });
    if (!input.sessionId) return false;
    // A Codex without goals refuses the question.
    const saved = yield* server
      .request("thread/goal/get", { threadId: thread })
      .pipe(Effect.catch(() => Effect.succeed<Json>({})));
    goal = (saved.goal ?? undefined) as Goal | undefined;
    const active = goal?.status === "active";
    if (active) yield* setGoal({ status: "paused" });
    if (active && turn) {
      past.add(turn);
      yield* server.request("turn/interrupt", { threadId: thread, turnId: turn }).pipe(Effect.ignore);
      turn = undefined;
    }
    if (kept) yield* rewindToEffect(server.request, thread, kept);
    return active;
  });

  /** Works through one message. `resumed` says that a paused goal goes on with it. */
  const work = Effect.fn("Codex.work")(function* (now: Turn, { empty = false, resumed = false } = {}) {
    const { over } = now;
    // The goal is paused until the turn runs, so that Codex starts none of its own before it.
    const pursue = Effect.fn("Codex.pursue")(function* (text: string, extra?: Json[]) {
      now.starting = true;
      yield* begin(now, text, extra);
      if (!now.error && goal?.status === "paused") yield* setGoal({ status: "active" });
      now.starting = false;
      tellGoal();
      settle();
      return yield* Deferred.await(over);
    });
    const { prompt } = now.input;
    if (prompt === undefined) {
      yield* begin(now, tell());
      return yield* Deferred.await(over);
    }

    const [, command, words = ""] = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(prompt.trim()) ?? [];
    const rest = words.trim();
    if (command === "compact") {
      if (empty) return notice("There is nothing to compact yet.");
      now.started = true;
      yield* server.request("thread/compact/start", { threadId: thread });
      yield* Deferred.await(over);
      if (goal) tellGoal();
      return notice("Compacted the conversation.");
    }
    if (command === "goal") {
      const word = rest.toLowerCase();
      if (!goal && ["", "clear", "pause", "resume"].includes(word)) {
        tellGoal();
        return notice("No goal set");
      }
      if (goal && (!word || word === "pause")) {
        tellGoal();
        return notice(word ? `Goal paused: ${goal.objective}` : goalText(goal));
      }
      if (goal && word === "clear") {
        const { objective } = goal;
        yield* server.request("thread/goal/clear", { threadId: thread });
        goal = undefined;
        tellGoal();
        return notice(`Goal cleared: ${objective}`);
      }
      const again = word === "resume" && goal;
      const objective = again ? again.objective : rest;
      yield* setGoal({ objective, status: "paused", origin: "user" });
      notice(`Goal ${again ? "resumed" : "set"}: ${objective}`);
      return yield* pursue(again ? "Continue working towards the goal." : objective);
    }
    const skill =
      command &&
      (yield* listSkills(server.request, input)).on.find(({ name }) => givenName(name) === command);
    const text = skill ? `$${skill.name} ${rest}`.trim() : prompt;
    const extra: Json[] = skill ? [{ type: "skill", name: skill.name, path: skill.path }] : [];
    const missed = tell();
    if (missed) extra.push({ type: "text", text: missed, text_elements: [] });
    if (resumed) return yield* pursue(text, extra);
    yield* begin(now, text, extra);
    return yield* Deferred.await(over);
  });

  /** Lets Codex go on without a turn while a command of it runs or waits to be told of. */
  function rest() {
    // Codex would carry on with an active goal by itself.
    const stays = background && !gone && goal?.status !== "active";
    if (!stays || !(commands.running().length || news.length)) return false;
    for (const [, command] of commands.left()) {
      if (command.closed) continue;
      command.closed = true;
      const { item, output, thread } = command;
      step({ threadId: thread, item: { ...item, aggregatedOutput: output } }, true);
    }
    now = undefined;
    background.rests();
    if (news.length) background.woke(news.map((end) => end.title).join("\n"));
    return true;
  }

  const through = Effect.fn("Codex.turn")(function* (
    next: NextTurn,
    emit: Emit,
    job: (now: Turn) => Effect.Effect<void, Error>,
  ) {
    if (gone || now)
      return yield* Effect.fail(Error("The agent's process ended. Send the message again."));
    const { signal } = next;
    const over = Deferred.makeUnsafe<void, Error>();
    const current: Turn = {
      ...{ input: next, emit, over, said: false, started: false, starting: false },
      ...{ waiting: false, waited: false, reported: false },
    };
    now = current;
    const stop = Effect.callback<void>((resume) => {
      const abort = () => resume(Effect.void);
      if (signal.aborted) return abort();
      signal.addEventListener("abort", abort, { once: true });
      return Effect.sync(() => signal.removeEventListener("abort", abort));
    }).pipe(
      Effect.andThen(
        Effect.gen(function* () {
          // Pause an active goal on user stop. Host shutdown leaves it active for the next start.
          if (signal.reason !== "closing")
            yield* Effect.all(
              [
                goal?.status === "active"
                  ? server.request("thread/goal/set", { threadId: thread, status: "paused" })
                  : Effect.void,
                turn
                  ? server.request("turn/interrupt", { threadId: thread, turnId: turn })
                  : Effect.void,
              ],
              { concurrency: "unbounded" },
            ).pipe(Effect.timeoutOption(1000), Effect.ignore);
          life.abort();
          return yield* Effect.fail(Error("Aborted"));
        }),
      ),
    );
    next.steering?.(async (text, images = []) => {
      if (signal.aborted || now !== current) return false;
      checkImages(images);
      if (!turn && !current.waiting) return false;
      const content = [{ type: "text", text, text_elements: [] }, ...images.map(imageItem)];
      const steer = turn
        ? server
            .request("turn/steer", {
              threadId: thread,
              expectedTurnId: turn,
              input: content,
            })
            .pipe(Effect.asVoid)
        : proceed(current, text, images);
      return Effect.runPromise(Effect.isSuccess(steer));
    });
    const report = () => {
      const { usage, held } = current;
      if (usage) emit({ type: "usage", value: usage, ...(held ? { held } : {}) });
      current.usage = undefined;
      rewound = false;
    };
    const outcome = Effect.gen(function* () {
      // A failure from the process also interrupts a pending RPC or approval.
      yield* Effect.raceAllFirst([
        stop,
        Deferred.await(over).pipe(Effect.andThen(Effect.never)),
        Effect.suspend(() => job(current)),
      ]);
      if (signal.aborted) return yield* Effect.fail(Error("Aborted"));
      report();
      emit({ type: "status", value: "done" });
    });
    return yield* outcome.pipe(
      Effect.tapError(() =>
        Effect.gen(function* () {
          report();
          if (current.error?.codexErrorInfo !== "usageLimitExceeded" || signal.aborted) return;
          const limits = yield* server.request("account/rateLimits/read", {}).pipe(
            Effect.timeout(5000),
            Effect.catch(() => Effect.succeed<Json>({})),
          );
          const full = codexWindows(limits).find((window) => window.usedPercent >= 100);
          emit({
            type: "limit",
            value: {
              ...(full ? { window: full.label } : {}),
              ...(full?.resetsAt ? { resetsAt: full.resetsAt } : {}),
            },
          });
        }),
      ),
      Effect.ensuring(
        Effect.gen(function* () {
          clearTimeout(grace);
          next.steering?.();
          if (signal.aborted || !rest()) {
            yield* close();
            now = undefined;
          }
        }),
      ),
    );
  });

  background?.opened({
    run: (next, emit) =>
      Effect.runPromise(
        through(next, emit, (now) => {
          emit({ type: "session", value: thread });
          checkImages(next.images ?? []);
          return work(now);
        }),
      ),
    stop(id) {
      const command = commands.get(id);
      if (!command) return;
      command.stopped = true;
      const owner = command.thread;
      track(
        server.request("thread/backgroundTerminals/terminate", { threadId: owner, processId: id }).pipe(
          Effect.catch(() => Effect.succeed<Json>({})),
          Effect.flatMap(({ terminated }) => (terminated ? Effect.void : check(owner))),
        ),
      );
    },
    output: async (id) => commands.get(id)?.output ?? "",
    close: () => {
      life.abort();
      if (shared && !now) void Effect.runFork(close());
      else if (shared && now) Deferred.doneUnsafe(now.over, Exit.fail(Error("Codex thread closed.")));
    },
  });
  const { signal, prompt, images, ask, steering } = input;
  await Effect.runPromise(
    through({ signal, prompt, images, ask, steering, called: input.mcp?.called }, emitFirst, (now) =>
      load().pipe(Effect.flatMap((resumed) => work(now, { empty: !input.sessionId, resumed }))),
    ),
  );
}

type Skill = {
  name: string;
  description?: string;
  shortDescription?: string;
  path: string;
  enabled?: boolean;
  scope?: string;
  pluginId?: string | null;
};
/** Codex finds the skills of W Code once it was told of `own`, and takes both for the user's. */
const listSkills = Effect.fn("Codex.listSkills")(function* (
  call: ReturnType<typeof connect>["request"],
  { cwd, skills: own }: Pick<RunInput, "cwd" | "skills">,
) {
  const { data } = (yield* call("skills/list", { cwds: [cwd] })) as { data?: { skills?: Skill[] }[] };
  const outside = (path: string) => {
    const rest = relative(own!, path);
    return rest.startsWith("..") || isAbsolute(rest);
  };
  const off = ({ enabled, scope, pluginId, path }: Skill) =>
    enabled === false || (!!own && scope === "user" && !pluginId && outside(path));
  const all = (data ?? []).flatMap((entry) => entry.skills ?? []);
  return { on: all.filter((skill) => !off(skill)), off: all.filter(off) };
});
const giveSkills = (request: ReturnType<typeof connect>["request"], own?: string) =>
  own
    ? request("skills/extraRoots/set", { extraRoots: [join(own, "skills")] }).pipe(Effect.asVoid)
    : Effect.void;

const BUILT_IN: AgentCommand[] = [
  {
    name: "compact",
    description: "Free up context by summarizing the conversation so far",
  },
  {
    name: "goal",
    description: "Set a goal and keep working until it is met",
    hint: "[goal | pause | resume | clear]",
  },
];
async function commands(scope: CommandScope, launch: Launch) {
  const args = withOwn(launch, buildArgs({ provider: "codex", prompt: "", ...scope }));
  const cli = startCli(commandLine(launch, args), { ...scope, env: launch.env });
  const server = connect(cli, { notify() {}, request: async () => undefined });
  const discover = Effect.gen(function* () {
    yield* server.initialize;
    yield* giveSkills(server.request, scope.skills);
    const skills = yield* listSkills(server.request, scope);
    return [
      ...BUILT_IN,
      ...skills.on.map(({ name, shortDescription, description }): AgentCommand => ({
        name: givenName(name),
        description: shortDescription || description,
        skill: true,
      })),
    ];
  });
  const gone = Effect.tryPromise(() => server.closed).pipe(
    Effect.andThen(Effect.fail(Error("Codex closed the connection."))),
  );
  return Effect.runPromise(
    Effect.raceFirst(discover, gone).pipe(Effect.ensuring(Effect.promise(cli.close))),
  );
}

export const codex: AgentProvider = {
  command: "codex",
  cli: codexCli,
  run,
  commands,
  models: codexModels,
  // Codex reports the total of its session.
  sessionUsage: true,
};
