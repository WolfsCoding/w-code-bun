import { Deferred, Effect, Exit, Stream } from "effect";
import { claudeStep, clip, LONGEST, tasksOf, type AgentTask, type ToolStep } from "./activity";
import { claudeCounts } from "./lineCounts";
import { followOutput, outputRoot, printedBy } from "./claudeOutput";
import { savedTasks, TASK_TOOLS } from "./claudeTasks";
import type { RunAccess } from "./access";
import { claudeModels } from "./catalog";
import { claudeCommands } from "./claudeCommands";
import {
  givenName,
  initialize,
  modeHook,
  POLICY_FLAGS,
  projectSetup,
  skillCommand,
  type ProjectSetup,
} from "./claudeSetup";
import { claudeCli } from "./clis";
import { claudeMessage } from "./media";
import { prepareServers } from "./mcp";
import { commandLine, envOf, type Launch } from "./launch";
import { checkTokens, isShim, startCli } from "./process";
import { claudePatches } from "./stepPatches";
import type {
  AgentCommand,
  AgentProvider,
  CommandScope,
  Emit,
  LimitHit,
  NextTurn,
  RunInput,
  Subagent,
} from "./provider";
import { permission, CLAUDE_COMMAND_TOOLS, type ControlRequest } from "./requests";
import { addUsage, claudeCache, claudeUsage, type TokenUsage } from "./usage";

const MODE: Record<RunAccess, string> = {
  "read-only": "manual",
  "approval-required": "manual",
  "auto-accept-edits": "acceptEdits",
  auto: "auto",
  "full-access": "bypassPermissions",
};
// From the strictest to the loosest. Claude reports "manual" as "default".
const LOOSER = ["manual", "acceptEdits", "auto", "bypassPermissions"];
const READ_TOOLS = ["Read", "Grep", "Glob", "LS"];
// Below Full access Claude gets the tools the modes were checked with, and no others.
const TOOLS = [
  "Read",
  "Grep",
  "Glob",
  "Edit",
  "Write",
  "NotebookEdit",
  ...CLAUDE_COMMAND_TOOLS,
  "WebFetch",
  "WebSearch",
  "Agent",
  "Skill",
  "AskUserQuestion",
  "TodoWrite",
  ...TASK_TOOLS,
  "TaskStop",
  "TaskOutput",
  "ToolSearch",
];
// W Code Bun has no plan mode and makes the worktrees itself. It lets go of the process once no
// command of it runs, so nothing would be left to wake up.
const UNFIT_TOOLS = [
  "EnterPlanMode",
  "ExitPlanMode",
  "EnterWorktree",
  "ExitWorktree",
  "CronCreate",
  "CronDelete",
  "CronList",
  "ScheduleWakeup",
];

function toolArgs({ access, ask }: RunInput, project?: ProjectSetup) {
  if (access === "read-only")
    return [
      "--restricted",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--tools",
      (ask ? [...READ_TOOLS, "AskUserQuestion"] : READ_TOOLS).join(","),
      "--allowedTools",
      READ_TOOLS.join(","),
    ];
  if (access === "full-access")
    return ["--disallowedTools", UNFIT_TOOLS.join(","), "--allowedTools", TASK_TOOLS.join(",")];
  return [...POLICY_FLAGS, "--setting-sources", project?.sources ?? "user", "--tools", TOOLS.join(",")];
}

export function buildArgs(input: RunInput, project?: ProjectSetup): string[] {
  checkTokens(input);
  const folders = [...(input.folders ?? []), ...(input.tracked ?? [])];
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--replay-user-messages",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    ...(folders.length ? ["--add-dir", ...folders] : []),
    ...toolArgs(input, project),
    ...(input.skills && input.access !== "read-only"
      ? ["--strict-mcp-config", "--plugin-dir", input.skills]
      : []),
    "--permission-mode",
    MODE[input.access],
    "--permission-prompt-tool",
    "stdio",
    ...(input.effort ? ["--effort", input.effort] : []),
    ...(input.model ? ["--model", input.model] : []),
    ...(input.sessionId ? ["--resume", input.sessionId] : []),
    ...(input.sessionId && input.forkSession ? ["--fork-session"] : []),
    // The CLI rejects this option without --resume.
    ...(input.sessionId && input.resumeSessionAt ? ["--resume-session-at", input.resumeSessionAt] : []),
  ];
}

/**
 * Turns on what has no argument of its own. `--settings` takes it as JSON, which cmd.exe would
 * tear apart on its way to a shim.
 */
function sessionSettings({ speed, ultracode, access, skills }: RunInput, project: ProjectSetup) {
  const hidden = skills ? project.personalSkills : [];
  const settings = {
    ...(hidden.length && { skillOverrides: Object.fromEntries(hidden.map((name) => [name, "off"])) }),
    ...(speed === "fast" && { fastMode: true }),
    // Below Full access Claude has no Workflow tool.
    ...(ultracode && access === "full-access" && { ultracode: true }),
  };
  if (!Object.keys(settings).length) return;
  return (
    JSON.stringify({
      type: "control_request",
      request_id: "wcb-settings",
      request: { subtype: "apply_flag_settings", settings },
    }) + "\n"
  );
}

type Counts = Record<string, unknown>;
type RateLimit = {
  status?: string;
  rateLimitType?: string;
  resetsAt?: number;
  overageStatus?: string;
  isUsingOverage?: boolean;
  overageInUse?: boolean;
};
type Frame = {
  type?: string;
  subtype?: string;
  session_id?: string;
  permissionMode?: string;
  uuid?: string;
  isReplay?: boolean;
  parent_tool_use_id?: string | null;
  agent_id?: string;
  /** What the tool reports beside the text the model gets. */
  tool_use_result?: unknown;
  is_error?: boolean;
  result?: string;
  model?: string;
  usage?: Counts;
  modelUsage?: Record<string, { contextWindow?: number } | undefined>;
  message?: {
    id?: string;
    model?: string;
    usage?: Counts;
    content?: string | (Parameters<typeof claudeStep>[0] & { text?: string })[];
  };
  event?: {
    type?: string;
    delta?: { type?: string; text?: string };
    content_block?: { type?: string; name?: string };
    message?: { id?: string };
  };
  // Of `system` frames.
  status?: string | null;
  compact_metadata?: { trigger?: string; post_tokens?: number };
  task_id?: string;
  tool_use_id?: string;
  task_type?: string;
  subagent_type?: string;
  is_backgrounded?: boolean;
  description?: string;
  prompt?: string;
  summary?: string;
  patch?: { is_backgrounded?: boolean };
  tasks?: { task_id: string; task_type?: string }[];
  rate_limit_info?: RateLimit;
};

/** Turns Claude's frames into events, and keeps what the run has to know at its end. */
function reader(send: Emit, printsTo: string, home?: string) {
  let session: string | undefined;
  let listed = "[]";
  const list = (tasks: AgentTask[]) => {
    const next = JSON.stringify(tasks);
    if (next !== listed) send({ type: "tasks", value: tasks });
    listed = next;
  };
  const tools = new Map<string, ToolStep>();
  /** Stops following the output of each running command. */
  const commands = new Map<string, AbortController>();
  const agents = new Map<string, Subagent>();
  const background = new Set<string>();
  const limits = new Map<string, LimitHit>();
  const known: { error?: string; limits: typeof limits } = { limits };
  let said = false;
  let partial = false;
  let streamed: string | undefined;
  /** Claude starts an answer over when its stream breaks off. The new one then has another id. */
  const streams = (id: string | undefined) => {
    if (id !== streamed) partial = false;
    streamed = id;
  };
  let model: string | undefined;
  let used: number | undefined;
  let usage: TokenUsage | undefined;

  const say = (text: string, starts: boolean) => {
    send({
      type: "text",
      value: (said && starts ? "\n\n" : "") + text,
      ...(starts ? { startsMessage: true } : {}),
    });
    said = true;
  };
  const agent = (id: string, changes: Partial<Subagent>) => {
    const next: Subagent = { id, status: "running", ...agents.get(id), ...changes };
    agents.set(id, next);
    send({ type: "subagent", value: next });
  };

  function message(frame: Frame) {
    const blocks = frame.message?.content;
    if (!Array.isArray(blocks)) return;
    const assistant = frame.type === "assistant";
    const step = frame.parent_tool_use_id;
    const child = step
      ? (frame.agent_id ?? [...agents.values()].find((item) => item.step === step)?.id ?? step)
      : undefined;
    if (assistant && !child) streams(frame.message?.id);
    let first = true;
    for (const block of blocks) {
      const value = claudeStep(block, tools, child);
      const printed = value && blocks.length === 1 ? printedBy(frame.tool_use_result) : undefined;
      if (value && value.status !== "running") {
        commands.get(value.id)?.abort();
        commands.delete(value.id);
        if (printed) value.output = clip(printed);
        if (value.changes && blocks.length === 1)
          value.changes = value.changes.map((change) => ({
            ...change,
            ...claudeCounts(frame.tool_use_result),
          }));
        if (printed && printed.length > LONGEST)
          send({ type: "output", step: value.id, value: printed, whole: true });
        if (session && TASK_TOOLS.includes(value.name)) list(savedTasks(home, session));
      } else if (value?.name === "TodoWrite" && !child && Array.isArray(block.input?.todos))
        // Versions before the task tools send the whole list with every change.
        list(tasksOf(block.input.todos.map((todo) => ({ text: todo?.content, status: todo?.status }))));
      if (value) {
        const started = [...agents.values()].find(
          (item) => item.step === value.id && item.status === "running",
        );
        // Claude's note to itself that the agent went to the background.
        const away = started && background.has(started.id);
        send({ type: "tool", value: away ? { ...value, output: undefined } : value });
        const files = value.status === "completed" ? claudePatches(frame.tool_use_result) : [];
        if (files.length) send({ type: "patches", value: { step: value.id, files } });
        if (started && !away && value.status !== "running")
          agent(started.id, { status: value.status, ...(value.output && { report: value.output }) });
      }
      if (!assistant || block.type !== "text" || !block.text) continue;
      if (child) send({ type: "subagentText", agent: child, value: block.text });
      else if (!partial) {
        // Blocks of one message stay one message.
        send({
          type: "text",
          value: (said ? "\n\n" : "") + block.text,
          ...(first ? { startsMessage: true } : {}),
        });
        said = true;
        first = false;
      }
    }
    // Subagent messages live in a side transcript that a resume cannot target.
    if (!assistant || child) return;
    partial = false;
    if (frame.uuid) send({ type: "cursor", value: frame.uuid });
    const counts = claudeUsage(frame.message?.usage);
    if (!counts?.input) return;
    model = frame.message?.model ?? model;
    used = counts.input + counts.output;
    const cache = claudeCache(frame.message?.usage);
    send({ type: "context", value: { used, ...(cache ? { cache } : {}) } });
  }

  function system(frame: Frame) {
    switch (frame.subtype) {
      case "init":
        if (!frame.session_id) return;
        model = frame.model ?? model;
        send({ type: "session", value: frame.session_id });
        send({ type: "status", value: "running" });
        if (!session) {
          // What an earlier turn left to do is still on the list.
          const open = savedTasks(home, frame.session_id);
          if (open.some((task) => task.status !== "completed")) list(open);
        }
        session = frame.session_id;
        return;
      case "status":
        if (frame.status === "compacting") send({ type: "status", value: "compacting" });
        return;
      case "compact_boundary": {
        const { trigger, post_tokens } = frame.compact_metadata ?? {};
        send({
          type: "tool",
          value: { id: crypto.randomUUID(), name: "Compact context", status: "completed" },
        });
        if (post_tokens) send({ type: "context", value: { used: (used = post_tokens) } });
        if (trigger === "manual") say("Compacted the conversation.", true);
        return;
      }
      case "task_started": {
        const { session_id: session, task_id: task, tool_use_id: step } = frame;
        if (frame.task_type === "local_bash" && !frame.is_backgrounded && session && task && step) {
          const done = new AbortController();
          commands.set(step, done);
          // The end brings the output as well, so a file that cannot be read costs nothing more.
          followOutput(
            { root: printsTo, session, task },
            (value) => send({ type: "output", step, value }),
            done.signal,
          ).catch(() => {});
        }
        if (frame.task_type !== "local_agent" || !frame.task_id) return;
        if (frame.is_backgrounded) background.add(frame.task_id);
        const parent = tools.get(frame.tool_use_id ?? "")?.agent;
        return agent(frame.task_id, {
          status: "running",
          ...(frame.tool_use_id ? { step: frame.tool_use_id } : {}),
          ...(parent ? { parent } : {}),
          ...(frame.subagent_type ? { name: frame.subagent_type } : {}),
          ...(frame.prompt || frame.description ? { task: frame.prompt || frame.description } : {}),
        });
      }
      case "task_updated":
        if (frame.task_id && frame.patch?.is_backgrounded) background.add(frame.task_id);
        return;
      case "task_notification":
        if (!frame.task_id || !agents.has(frame.task_id)) return;
        return agent(frame.task_id, {
          status:
            frame.status === "completed" || frame.status === "failed" ? frame.status : "interrupted",
          ...(frame.summary ? { report: frame.summary } : {}),
        });
    }
  }

  function limit({ status, rateLimitType = "", resetsAt, ...overage }: RateLimit) {
    const paid =
      overage.isUsingOverage || overage.overageInUse || /^allowed/.test(overage.overageStatus ?? "");
    if (status !== "rejected" || paid) return void limits.delete(rateLimitType);
    const window =
      rateLimitType === "five_hour"
        ? "Session"
        : rateLimitType.startsWith("seven_day")
          ? "Weekly"
          : undefined;
    limits.set(rateLimitType, {
      ...(window ? { window } : {}),
      ...(resetsAt ? { resetsAt: resetsAt * 1000 } : {}),
    });
  }

  function result(frame: Frame) {
    const turn = claudeUsage(frame.usage, model);
    // Claude can answer a message sent into the turn, or the report of a subagent, in a further
    // turn of its own. Each result counts its own turn, so the run reports their sum.
    if (turn) {
      usage = usage ? addUsage(usage, turn) : turn;
      send({ type: "usage", value: usage });
    }
    const window = frame.modelUsage?.[model ?? ""]?.contextWindow;
    if (window && used) send({ type: "context", value: { used, window } });
    if (frame.is_error || frame.subtype !== "success")
      known.error = frame.result || `Claude ${frame.subtype ?? "error"}`;
    else if (!said && frame.result) say(frame.result, false);
  }

  return Object.assign(known, {
    close() {
      for (const command of commands.values()) command.abort();
    },
    read(frame: Frame) {
      if (frame.type === "system") return system(frame);
      if (frame.type === "assistant" || frame.type === "user") return message(frame);
      if (frame.type === "rate_limit_event") return limit(frame.rate_limit_info ?? {});
      if (frame.type === "result") return result(frame);
      if (frame.type !== "stream_event" || frame.parent_tool_use_id) return;
      const { type, delta, content_block: block } = frame.event ?? {};
      if (type === "message_start") streams(frame.event?.message?.id);
      else if (type === "content_block_delta" && delta?.type === "text_delta" && delta.text) {
        say(delta.text, !partial);
        partial = true;
      } else if (type === "content_block_start" && block?.type === "thinking") {
        // Only that it thinks. Never what.
        send({ type: "status", value: "reasoning" });
      } else if (type === "content_block_start" && block?.type === "tool_use")
        send({ type: "status", value: `tool:${block.name ?? "unknown"}` });
    },
  });
}

// Claude reads the report of a background agent or workflow, and the end of a command, in a turn it
// starts by itself. It has this long.
const GRACE = 5000;
// A command that runs this long while a message waits goes to the background. As in T3 Code.
const STEER_GRACE = 3000;
// Claude leaves about 0.1 seconds after its input ended. It is stopped after this long.
const LEAVE = 3000;

/** A turn of the host. Claude can work through several of its own in one. */
type Turn = {
  input: NextTurn;
  emit: Emit;
  claude: ReturnType<typeof reader>;
  /** Whether Claude still reads messages, and whether it finished the last one it has. */
  reading: boolean;
  resting: boolean;
  completed: boolean;
  /** Whether something the turn waits for ended since Claude last began a turn. */
  waited: boolean;
  /** The messages sent into the turn that Claude has not echoed yet, oldest first. */
  unechoed: string[];
  over: Deferred.Deferred<void, Error>;
};

async function run(input: RunInput, emit: Emit, launch: Launch) {
  // cmd.exe would act on these characters in the arguments of a shim.
  const unsafe =
    isShim(launch.command[0]) &&
    [...(input.folders ?? []), input.skills ?? ""].find((path) => /[&|<>^%!"]/.test(path));
  if (unsafe) throw Error(`This Claude Code installation cannot open the folder ${unsafe}`);
  const prompt = claudeMessage(skillCommand(input.prompt, input.skills), input.images);
  const project = await projectSetup(input.cwd, envOf(launch).CLAUDE_CONFIG_DIR);
  const plain = buildArgs(input, project);
  const { background } = input;
  // The process can outlive the turn, and each turn can stop it.
  const life = new AbortController();
  const kill = () => life.abort();
  input.signal.addEventListener("abort", kill, { once: true });
  if (input.signal.aborted) kill();
  let turn: Turn | undefined;
  let mcp: Awaited<ReturnType<typeof prepareServers>> | undefined;
  let cli: ReturnType<typeof startCli>;
  try {
    if (input.mcp)
      mcp = await prepareServers({ ...input, signal: life.signal }, plain, {
        ...input.mcp,
        called: input.mcp.called && ((call) => turn?.input.called?.(call)),
      });
    // The user's own arguments go last, where one without its value can take none of these.
    cli = startCli(commandLine(launch, [...(mcp?.args ?? plain), ...(launch.args ?? [])]), {
      cwd: input.cwd,
      // Claude offers previews of its options only to an app that says how it shows them.
      env: { CLAUDE_CODE_QUESTION_PREVIEW_FORMAT: "markdown", ...launch.env, ...mcp?.env },
      signal: life.signal,
    });
  } catch (error) {
    input.signal.removeEventListener("abort", kill);
    await mcp?.clean();
    throw error;
  }
  const env = { ...envOf(launch), ...mcp?.env };
  const { cwd } = input;
  const commands = claudeCommands();
  let agents = new Set<string>();
  // The frames of a turn Claude began by itself, until the host takes it.
  let early: object[] = [];
  let gone = false;
  let killed = false;
  let refused = false;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let mover: ReturnType<typeof setTimeout> | undefined;
  let leaving: ReturnType<typeof setTimeout> | undefined;

  const send = (frame: object) => cli.write(JSON.stringify(frame) + "\n");
  const request = (request: object) =>
    void send({ type: "control_request", request_id: crypto.randomUUID(), request });
  const respond = (request_id: string, response: object) =>
    send({ type: "control_response", response: { subtype: "success", request_id, response } });
  const answer = async (frame: ControlRequest, now?: Turn) => {
    const { subtype, input: asked } = frame.request;
    if (subtype === "hook_callback") return respond(frame.request_id, modeHook(asked));
    if (subtype !== "can_use_tool" || !now)
      return send({
        type: "control_response",
        response: {
          subtype: "error",
          request_id: frame.request_id,
          error: "Not supported by W Code Bun",
        },
      });
    const response = await permission(frame, { ...input, ask: now.input.ask });
    if (cli.child.exitCode !== null || now.input.signal.aborted || !now.reading) return;
    await respond(frame.request_id, response);
  };
  /** The process takes no further turn. */
  const leave = () => {
    if (gone) return;
    gone = true;
    clearTimeout(grace);
    background?.ended();
  };
  /** Lets the process end by itself, and ends it when it does not. */
  const dismiss = () => {
    void cli.end();
    leaving = setTimeout(() => {
      killed = true;
      kill();
    }, LEAVE);
  };
  /** Settles the promise of a turn. */
  const conclude = ({ input, emit, claude, completed, over }: Turn, failure?: Error) => {
    input.steering?.();
    claude.close();
    input.signal.removeEventListener("abort", kill);
    if (input.signal.aborted) return void Deferred.doneUnsafe(over, Exit.fail(Error("Aborted")));
    if (claude.error) {
      const [limit] = claude.limits.values();
      if (limit) emit({ type: "limit", value: limit });
      return void Deferred.doneUnsafe(over, Exit.fail(Error(claude.error)));
    }
    if (failure && !killed) return void Deferred.doneUnsafe(over, Exit.fail(failure));
    if (!completed)
      return void Deferred.doneUnsafe(
        over,
        Exit.fail(Error("Agent exited without a completion event. Check CLI compatibility.")),
      );
    Deferred.doneUnsafe(over, Exit.void);
  };
  const finish = (now: Turn) => {
    clearTimeout(grace);
    clearTimeout(mover);
    if (!now.reading) return;
    now.reading = false;
    now.input.steering?.();
    // A command that ended still wakes Claude, unless it read of that in this turn.
    const stays = background && (commands.running().length > 0 || commands.news() !== undefined);
    if (!stays) {
      // Claude Code would wait for its commands after the end of its input.
      if (commands.running().length) {
        killed = true;
        // Bun loses the end of the output when the process is stopped right where it is read.
        setTimeout(kill);
      } else dismiss();
    }
    if (!now.claude.error) {
      now.completed = true;
      now.emit({ type: "status", value: "done" });
    }
    if (!stays) return;
    turn = undefined;
    background.rests();
    idle();
    conclude(now);
  };
  /** Ends the turn once Claude rests and will not go on by itself. */
  const settle = (now: Turn) => {
    clearTimeout(grace);
    if (!now.resting) return;
    if (now.claude.error) return finish(now);
    // Claude Code 2.1.355 reports queued_turn_count 0 even before it answers a message in a
    // turn of its own. The missing echo is what tells.
    if (now.unechoed.length || agents.size) return;
    if (commands.running().some(({ id }) => background?.awaits(id)))
      return now.emit({ type: "status", value: "waiting" });
    if (!now.waited) return finish(now);
    grace = setTimeout(() => finish(now), GRACE);
  };
  /** Ends a process between two turns once none of its commands runs. */
  const idle = () => {
    clearTimeout(grace);
    if (turn || early.length || gone || commands.running().length) return;
    const end = () => {
      leave();
      dismiss();
    };
    if (commands.news() === undefined) end();
    else grace = setTimeout(end, GRACE);
  };
  /** Moves what holds up a waiting message to the background. Claude reads it then. */
  const unblock = () => {
    clearTimeout(mover);
    const blocking = turn?.unechoed.length ? commands.blocking() : [];
    if (!blocking.length) return;
    const now = Date.now();
    for (const { id, since } of blocking)
      if (now - since >= STEER_GRACE) request({ subtype: "background_tasks", tool_use_id: id });
    // Claude Code refuses while it only shows the call and has not registered its task.
    const next = Math.min(...blocking.map(({ since }) => since)) + STEER_GRACE - now;
    mover = setTimeout(unblock, next > 0 ? next : 1000);
  };
  const begin = (input: NextTurn, emit: Emit): Turn => {
    const now: Turn = {
      ...{ input, emit, unechoed: [], over: Deferred.makeUnsafe<void, Error>() },
      claude: reader(emit, outputRoot(env, cwd), env.CLAUDE_CONFIG_DIR),
      ...{ reading: true, resting: false, completed: false, waited: false },
    };
    turn = now;
    input.signal.addEventListener("abort", kill, { once: true });
    if (input.signal.aborted) kill();
    input.steering?.((text, images) => {
      if (!now.reading || cli.child.exitCode !== null || input.signal.aborted) return false;
      say(now, text, images);
      return true;
    });
    return now;
  };
  /** Sends a message that Claude will echo. */
  const say = (now: Turn, text: string, images?: string[]) => {
    const uuid = crypto.randomUUID();
    void cli.write(claudeMessage(skillCommand(text, input.skills), images, uuid));
    now.unechoed.push(uuid);
    clearTimeout(grace);
    unblock();
  };
  const take = (now: Turn, raw: object) => {
    const frame = raw as Frame;
    if (frame.type === "control_request")
      return void answer(raw as ControlRequest, now).catch(() => {
        now.claude.error = "Unable to reply to Claude";
        cli.stop();
      });
    if (mcp?.frame(raw, (line) => now.reading && void cli.write(line))) return;
    // Claude echoes a message in the turn that takes it. Several taken together share the
    // echo of the newest.
    if (frame.type === "user" && frame.isReplay && frame.uuid)
      now.unechoed.splice(0, now.unechoed.indexOf(frame.uuid) + 1);
    if (frame.type === "system" && frame.subtype === "init") {
      // A resumed session must not bring back a looser mode of an earlier turn.
      if (LOOSER.indexOf(frame.permissionMode ?? "") > LOOSER.indexOf(MODE[input.access])) {
        now.claude.error = "Claude did not take the thread's permission mode, so it was stopped.";
        refused = true;
        return cli.stop();
      }
      now.resting = now.waited = false;
      clearTimeout(grace);
    }
    now.claude.read(frame);
    if (frame.type === "result") now.resting = true;
    if (frame.type === "result" || frame.subtype === "background_tasks_changed") settle(now);
  };
  const handle = (raw: object) => {
    if (refused) return;
    const frame = raw as Frame;
    const news = commands.news();
    const awaited = commands.running().filter(({ id }) => background?.awaits(id)).length;
    if (commands.read(raw)) background?.changed(commands.running());
    if (frame.type === "system" && frame.subtype === "background_tasks_changed") {
      const before = agents.size;
      agents = new Set(
        frame.tasks?.flatMap(({ task_type, task_id }) =>
          task_type === "local_agent" || task_type === "local_workflow" ? task_id : [],
        ),
      );
      const left = commands.running().filter(({ id }) => background?.awaits(id)).length;
      const told = left < awaited && commands.news() !== undefined;
      if (turn && (told || agents.size < before)) turn.waited = true;
    }
    if (turn) {
      take(turn, raw);
      if (frame.type === "assistant" || frame.type === "user") unblock();
    } else if (gone) return;
    else if (early.length) early.push(raw);
    else if (frame.type === "system" && frame.subtype === "init") {
      clearTimeout(grace);
      early.push(raw);
      background?.woke(news ?? "A command reported something new.");
    } else if (frame.type === "control_request") void answer(raw as ControlRequest);
    else if (frame.subtype === "background_tasks_changed") idle();
  };

  const first = begin(
    {
      ...{ signal: input.signal, ask: input.ask, steering: input.steering },
      called: input.mcp?.called,
    },
    emit,
  );
  background?.opened({
    run(next, emit) {
      if (gone || turn)
        return Promise.reject(Error("The agent's process ended. Send the message again."));
      const now = begin(next, emit);
      if (next.prompt !== undefined) say(now, next.prompt, next.images);
      const frames = early;
      early = [];
      for (const frame of frames) take(now, frame);
      return Effect.runPromise(Deferred.await(now.over));
    },
    stop: (task_id) => request({ subtype: "stop_task", task_id }),
    output: (id) => commands.output(id),
    close: kill,
  });
  if (input.access !== "read-only") void cli.write(initialize(input, project));
  const settings = sessionSettings(input, project);
  if (settings) void cli.write(settings);
  void cli.write(prompt);
  // The reader belongs to the process. A resting turn can settle while it keeps listening.
  const read = Stream.runForEach(cli.frames, (frame) => Effect.try(() => handle(frame))).pipe(
    Effect.andThen(Effect.tryPromise(() => cli.failure("claude"))),
    Effect.catch((error) =>
      Effect.gen(function* () {
        yield* Effect.promise(cli.stop);
        const { cause } = error;
        return cause instanceof Error ? cause : Error(String(cause));
      }),
    ),
  );
  Effect.runFork(
    Effect.gen(function* () {
      const failure = yield* read;
      clearTimeout(grace);
      clearTimeout(mover);
      clearTimeout(leaving);
      if (turn) turn.reading = false;
      yield* Effect.promise(cli.close);
      if (mcp) yield* Effect.ignore(Effect.tryPromise(mcp.clean));
      leave();
      if (turn) conclude(turn, failure);
    }),
  );
  return Effect.runPromise(Deferred.await(first.over));
}

// Commands that change what the composer sets, only concern Claude's own terminal, need the
// tools above, or are not meant for people.
const UNFIT_COMMANDS = new Set([
  "agents",
  "auto-mode-setup",
  "clear",
  "color",
  "effort",
  "focus",
  "heapdump",
  "list-agents",
  "loop",
  "model",
  "rename",
  "workflow-launch-exec",
]);
type ListedCommand = {
  name: string;
  description?: string;
  menuDescription?: string;
  argumentHint?: string;
  builtin?: boolean;
};
async function commands(scope: CommandScope, launch: Launch) {
  const project = await projectSetup(scope.cwd, envOf(launch).CLAUDE_CONFIG_DIR);
  const cli = startCli(
    commandLine(launch, [
      "-p",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
      "--strict-mcp-config",
      ...POLICY_FLAGS,
      "--setting-sources",
      project.sources,
      ...(scope.skills ? ["--plugin-dir", scope.skills] : []),
      ...(launch.args ?? []),
    ]),
    { ...scope, env: launch.env },
  );
  const listed: AgentCommand[] = [];
  try {
    // Asked as for a mode that runs no hooks, whatever the thread's mode is.
    void cli.write(initialize({ access: "auto-accept-edits" }, project));
    void cli.end();
    await cli.read((raw) => {
      const { type, response } = raw as {
        type?: string;
        response?: { response?: { commands?: ListedCommand[] } };
      };
      if (type !== "control_response") return;
      for (const command of response?.response?.commands ?? []) {
        const { name, description, menuDescription, argumentHint, builtin } = command;
        if (UNFIT_COMMANDS.has(name) || name.startsWith("__")) continue;
        // It is a hook, and those only run with Full access.
        if (name === "goal" && scope.access !== "full-access") continue;
        if (scope.skills && project.personalSkills.includes(name)) continue;
        listed.push({
          name: givenName(name),
          description: menuDescription || description,
          ...(argumentHint ? { hint: argumentHint } : {}),
          ...(builtin ? {} : { skill: true }),
        });
      }
    });
    const failure = await cli.failure("claude");
    if (failure) throw failure;
    return listed;
  } finally {
    await cli.close();
  }
}

export const claude: AgentProvider = {
  command: "claude",
  cli: claudeCli,
  run,
  commands,
  models: claudeModels,
};
