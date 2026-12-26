import { isAbsolute, join, relative } from "node:path";
import type { RunAccess } from "./access";
import { clip, codexStep, LONGEST, tasksOf } from "./activity";
import { connect, type Json } from "./appServer";
import { codexModels } from "./catalog";
import { givenName } from "./claudeSetup";
import { codexCli } from "./clis";
import { codexCommands, endOf, type CodexCommand, type CommandItem } from "./codexCommands";
import { rewindsInPlace, rewindTo } from "./codexRewind";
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
  { access, mcp, skills }: Pick<RunInput, "access" | "mcp" | "skills">,
  platform = process.platform,
) {
  // W Code's own server asks the user itself.
  const asks = (name: string) => mcp?.servers.some((server) => server.app && server.name === name);
  const changes: Json = { mcp_optional_startup_grace_ms: 10000 };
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
  over: PromiseWithResolvers<void>;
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
    ));
  input.signal.throwIfAborted();
  const cli = startCli(commandLine(launch, withOwn(launch, mcp?.args ?? buildArgs(input))), {
    cwd: input.cwd,
    env: { ...launch.env, ...mcp?.env },
    signal: life.signal,
  });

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
    if (error) return over.reject(Error(error.message));
    if ([...agents.values()].some((item) => item.status === "running")) return;
    if (waited) return void proceed(now, tell()).catch(over.reject);
    now.waiting = commands.running().some(({ id }) => background?.awaits(id));
    if (now.waiting) return emit({ type: "status", value: "waiting" });
    if (goal?.status !== "active" && !reported) return over.resolve();
    grace = setTimeout(over.resolve, GRACE);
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
    if (!now && !gone && !commands.running().length && !news.length) void close();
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
  async function check(owner: string) {
    const ids = commands.ids(owner);
    if (!ids.length) return;
    const running = new Set<string>();
    let cursor: string | null = null;
    do {
      const page = (await call("thread/backgroundTerminals/list", { threadId: owner, cursor }).catch(
        () => ({}),
      )) as { data?: { processId: string }[]; nextCursor?: string | null };
      for (const { processId } of page.data ?? []) running.add(processId);
      cursor = page.nextCursor ?? null;
    } while (cursor);
    for (const id of ids) {
      const command = running.has(id) ? undefined : commands.take(id);
      if (command) ended(id, command, false);
    }
  }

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

  const server = connect(cli, {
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
          return void check(params.threadId ?? "").then(settle);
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
          return decide("Command", String(params.command ?? ""), commandGrant(params));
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
  });
  const { call } = server;
  server.closed
    .then(async () => {
      const failure = await cli.failure("codex");
      throw failure ?? Error("Agent exited without a completion event. Check CLI compatibility.");
    })
    .catch((failure) => {
      commands.clear();
      news = [];
      if (now) now.over.reject(failure);
      else if (!gone) void close();
    });

  /** The process takes no further turn. */
  const leave = () => {
    if (gone) return;
    gone = true;
    commands.clear();
    background?.ended();
  };
  async function close() {
    // Between two turns the next one starts a process of its own right away.
    if (!now) leave();
    // The app server saves the session, ends its commands and leaves when its input ends.
    void cli.end();
    await Promise.race([cli.child.exited, Bun.sleep(1500)]);
    await cli.stop();
    cli.close();
    await mcp?.clean();
    leave();
  }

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
  const setGoal = async (changes: Json) => {
    goal = (await call("thread/goal/set", { threadId: thread, ...changes })).goal as Goal;
  };
  /** Starts a turn of Codex. */
  async function begin(now: Turn, text: string, extra: Json[] = [], images = now.input.images ?? []) {
    now.started = true;
    now.waiting = false;
    const { turn: begun } = await call("turn/start", {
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
  }
  /** Starts a further one after Codex rested. */
  async function proceed(now: Turn, text: string, images: string[] = []) {
    now.starting = true;
    await begin(now, text, [], images).finally(() => (now.starting = false));
    settle();
  }

  /** Opens the session. True when a goal was at work in it, which is paused for now. */
  async function load() {
    await server.open();
    const { config, layers } = (await call("config/read", { cwd: input.cwd, includeLayers: true })) as {
      config?: Config;
      layers?: ConfigLayer[] | null;
    };
    await checkRules(layers ?? []);
    await giveSkills(call, input.skills);
    const hidden = input.skills ? (await listSkills(call, input)).off : [];
    // Codex goes on with an active goal as soon as it loads a thread, and trusts a project it is
    // started in with a sandbox that can write. So it loads read-only, and the turn sets the rest.
    const load = {
      cwd: input.cwd,
      sandbox: "read-only",
      approvalPolicy: permissions.approvalPolicy,
      approvalsReviewer: permissions.approvalsReviewer,
      config: {
        ...threadConfig(config ?? {}, input),
        ...(hidden.length && {
          "skills.config": hidden.map(({ path }) => ({ path, enabled: false })),
        }),
      },
      ...model,
    };
    const { sessionId, resumeSessionAt: kept } = input;
    const copies = input.forkSession || (sessionId && kept && !(await rewindsInPlace(call, sessionId)));
    const loaded = sessionId
      ? await call(copies ? "thread/fork" : "thread/resume", {
          threadId: sessionId,
          excludeTurns: true,
          ...(copies && kept ? { lastTurnId: kept } : {}),
          ...load,
        })
      : await call("thread/start", load);
    thread = (loaded.thread as { id: string }).id;
    emit({ type: "session", value: thread });
    if (!input.sessionId) return false;
    // A Codex without goals refuses the question.
    const saved = await call("thread/goal/get", { threadId: thread }).catch((): Json => ({}));
    goal = (saved.goal ?? undefined) as Goal | undefined;
    const active = goal?.status === "active";
    if (active) await setGoal({ status: "paused" });
    if (active && turn) {
      past.add(turn);
      await call("turn/interrupt", { threadId: thread, turnId: turn }).catch(() => {});
      turn = undefined;
    }
    if (kept) await rewindTo(call, thread, kept);
    return active;
  }

  /** Works through one message. `resumed` says that a paused goal goes on with it. */
  async function work(now: Turn, { empty = false, resumed = false } = {}) {
    const { over } = now;
    // The goal is paused until the turn runs, so that Codex starts none of its own before it.
    const pursue = async (text: string, extra?: Json[]) => {
      now.starting = true;
      await begin(now, text, extra);
      if (!now.error && goal?.status === "paused") await setGoal({ status: "active" });
      now.starting = false;
      tellGoal();
      settle();
      return over.promise;
    };
    const { prompt } = now.input;
    if (prompt === undefined) {
      await begin(now, tell());
      return over.promise;
    }

    const [, command, words = ""] = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(prompt.trim()) ?? [];
    const rest = words.trim();
    if (command === "compact") {
      if (empty) return notice("There is nothing to compact yet.");
      now.started = true;
      await call("thread/compact/start", { threadId: thread });
      await over.promise;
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
        await call("thread/goal/clear", { threadId: thread });
        goal = undefined;
        tellGoal();
        return notice(`Goal cleared: ${objective}`);
      }
      const again = word === "resume" && goal;
      const objective = again ? again.objective : rest;
      await setGoal({ objective, status: "paused", origin: "user" });
      notice(`Goal ${again ? "resumed" : "set"}: ${objective}`);
      return pursue(again ? "Continue working towards the goal." : objective);
    }
    const skill =
      command && (await listSkills(call, input)).on.find(({ name }) => givenName(name) === command);
    const text = skill ? `$${skill.name} ${rest}`.trim() : prompt;
    const extra: Json[] = skill ? [{ type: "skill", name: skill.name, path: skill.path }] : [];
    const missed = tell();
    if (missed) extra.push({ type: "text", text: missed, text_elements: [] });
    if (resumed) return pursue(text, extra);
    await begin(now, text, extra);
    return over.promise;
  }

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

  async function through(next: NextTurn, emit: Emit, job: (now: Turn) => Promise<void>) {
    if (gone || now) throw Error("The agent's process ended. Send the message again.");
    const { signal } = next;
    const over = Promise.withResolvers<void>();
    over.promise.catch(() => {});
    const current: Turn = {
      ...{ input: next, emit, over, said: false, started: false, starting: false },
      ...{ waiting: false, waited: false, reported: false },
    };
    now = current;
    const stop = async () => {
      // Codex carries an active goal on by itself. The user stopped it, so the goal waits for them.
      // An app that is closing leaves the goal active for its next start.
      if (signal.reason !== "closing")
        await Promise.race([
          Promise.all([
            goal?.status === "active" && call("thread/goal/set", { threadId: thread, status: "paused" }),
            turn && call("turn/interrupt", { threadId: thread, turnId: turn }),
          ]).catch(() => {}),
          Bun.sleep(1000),
        ]);
      over.reject(Error("Aborted"));
      life.abort();
    };
    signal.addEventListener("abort", stop, { once: true });
    next.steering?.(async (text, images = []) => {
      if (signal.aborted) return false;
      checkImages(images);
      if (!turn)
        return (
          current.waiting &&
          proceed(current, text, images).then(
            () => true,
            () => false,
          )
        );
      const content = [{ type: "text", text, text_elements: [] }, ...images.map(imageItem)];
      // Codex refuses when the turn just ended or is one that takes no messages.
      return call("turn/steer", { threadId: thread, expectedTurnId: turn, input: content }).then(
        () => true,
        () => false,
      );
    });
    const report = () => {
      const { usage, held } = current;
      if (usage) emit({ type: "usage", value: usage, ...(held ? { held } : {}) });
      current.usage = undefined;
      rewound = false;
    };
    try {
      if (signal.aborted) await stop();
      // `over` fails the run from outside of `job`. Its success is for `job` to act on.
      await Promise.race([job(current), over.promise.then(() => new Promise<never>(() => {}))]);
      signal.throwIfAborted();
      report();
      emit({ type: "status", value: "done" });
    } catch (failure) {
      report();
      if (current.error?.codexErrorInfo === "usageLimitExceeded" && !signal.aborted) {
        const limits = await Promise.race([
          call("account/rateLimits/read", {}).catch((): Json => ({})),
          Bun.sleep(5000).then((): Json => ({})),
        ]);
        const full = codexWindows(limits).find((window) => window.usedPercent >= 100);
        emit({
          type: "limit",
          value: {
            ...(full ? { window: full.label } : {}),
            ...(full?.resetsAt ? { resetsAt: full.resetsAt } : {}),
          },
        });
      }
      throw failure;
    } finally {
      clearTimeout(grace);
      next.steering?.();
      signal.removeEventListener("abort", stop);
      if (signal.aborted || !rest()) {
        await close();
        now = undefined;
      }
    }
  }

  background?.opened({
    run: (next, emit) =>
      through(next, emit, (now) => {
        emit({ type: "session", value: thread });
        checkImages(next.images ?? []);
        return work(now);
      }),
    stop(id) {
      const command = commands.get(id);
      if (!command) return;
      command.stopped = true;
      const owner = command.thread;
      void call("thread/backgroundTerminals/terminate", { threadId: owner, processId: id })
        .catch((): Json => ({}))
        .then(({ terminated }) => (terminated ? undefined : check(owner)));
    },
    output: async (id) => commands.get(id)?.output ?? "",
    close: () => life.abort(),
  });
  const { signal, prompt, images, ask, steering } = input;
  await through({ signal, prompt, images, ask, steering, called: input.mcp?.called }, emitFirst, (now) =>
    load().then((resumed) => work(now, { empty: !input.sessionId, resumed })),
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
async function listSkills(
  call: ReturnType<typeof connect>["call"],
  { cwd, skills: own }: Pick<RunInput, "cwd" | "skills">,
) {
  const { data } = (await call("skills/list", { cwds: [cwd] })) as { data?: { skills?: Skill[] }[] };
  const outside = (path: string) => {
    const rest = relative(own!, path);
    return rest.startsWith("..") || isAbsolute(rest);
  };
  const off = ({ enabled, scope, pluginId, path }: Skill) =>
    enabled === false || (!!own && scope === "user" && !pluginId && outside(path));
  const all = (data ?? []).flatMap((entry) => entry.skills ?? []);
  return { on: all.filter((skill) => !off(skill)), off: all.filter(off) };
}
const giveSkills = async (call: ReturnType<typeof connect>["call"], own?: string) =>
  own && void (await call("skills/extraRoots/set", { extraRoots: [join(own, "skills")] }));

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
  const gone = server.closed.then(() => {
    throw Error("Codex closed the connection.");
  });
  gone.catch(() => {});
  try {
    const skills = await Promise.race([
      gone,
      server
        .open()
        .then(() => giveSkills(server.call, scope.skills))
        .then(() => listSkills(server.call, scope)),
    ]);
    return [
      ...BUILT_IN,
      ...skills.on.map(({ name, shortDescription, description }): AgentCommand => ({
        name: givenName(name),
        description: shortDescription || description,
        skill: true,
      })),
    ];
  } finally {
    await cli.stop();
    cli.close();
  }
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
