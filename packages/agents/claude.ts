import { claudeStep, clip, LONGEST, tasksOf, type AgentTask, type ToolStep } from "./activity";
import { claudeCounts } from "./lineCounts";
import { followOutput, outputRoot, printedBy } from "./claudeOutput";
import { savedTasks, TASK_TOOLS } from "./claudeTasks";
import type { RunAccess } from "./access";
import { claudeModels } from "./catalog";
import { initialize, modeHook, POLICY_FLAGS, projectSetup, type ProjectSetup } from "./claudeSetup";
import { claudeCli } from "./clis";
import { claudeMessage } from "./media";
import { prepareServers } from "./mcp";
import { commandLine, envOf, type Launch } from "./launch";
import { checkTokens, isShim, startCli } from "./process";
import type {
  AgentCommand,
  AgentProvider,
  CommandScope,
  Emit,
  LimitHit,
  RunInput,
  Subagent,
} from "./provider";
import { permission, CLAUDE_COMMAND_TOOLS, type ControlRequest } from "./requests";
import { addUsage, claudeUsage, type TokenUsage } from "./usage";

const MODE: Record<RunAccess, string> = {
  "read-only": "manual",
  "approval-required": "manual",
  "auto-accept-edits": "acceptEdits",
  auto: "auto",
  "full-access": "bypassPermissions",
};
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
// W Code Bun has no plan mode, makes the worktrees itself, and ends the process with the turn,
// so nothing would be left to wake up.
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
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--replay-user-messages",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    ...(input.folders?.length ? ["--add-dir", ...input.folders] : []),
    ...toolArgs(input, project),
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
  uuid?: string;
  isReplay?: boolean;
  parent_tool_use_id?: string | null;
  agent_id?: string;
  is_error?: boolean;
  result?: string;
  model?: string;
  usage?: Counts;
  modelUsage?: Record<string, { contextWindow?: number } | undefined>;
  message?: {
    model?: string;
    usage?: Counts;
    content?: string | (Parameters<typeof claudeStep>[0] & { text?: string })[];
  };
  event?: {
    type?: string;
    delta?: { type?: string; text?: string };
    content_block?: { type?: string; name?: string };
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
  tasks?: { task_id: string; task_type?: string }[];
  // Of `user` frames that answer a tool call.
  tool_use_result?: unknown;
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
    send({ type: "context", value: { used } });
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
      if (type === "content_block_delta" && delta?.type === "text_delta" && delta.text) {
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

// Claude reads the report of a background agent in a turn it starts by itself. It has this long.
const GRACE = 5000;

async function run(input: RunInput, emit: Emit, launch: Launch) {
  // cmd.exe would act on these characters in the arguments of a shim.
  const unsafe = isShim(launch.command[0]) && input.folders?.find((path) => /[&|<>^%!"]/.test(path));
  if (unsafe) throw Error(`This Claude Code installation cannot open the attached folder ${unsafe}`);
  const prompt = claudeMessage(input.prompt, input.images);
  const project = await projectSetup(input.cwd, envOf(launch).CLAUDE_CONFIG_DIR);
  const plain = buildArgs(input, project);
  const mcp = input.mcp && (await prepareServers(input, plain, input.mcp));
  try {
    // The user's own arguments go last, where one without its value can take none of these.
    const cli = startCli(commandLine(launch, [...(mcp?.args ?? plain), ...(launch.args ?? [])]), {
      cwd: input.cwd,
      env: { ...launch.env, ...mcp?.env },
      signal: input.signal,
    });
    const env = { ...envOf(launch), ...mcp?.env };
    const claude = reader(emit, outputRoot(env, input.cwd), env.CLAUDE_CONFIG_DIR);
    // Whether Claude still reads messages, and whether it finished the last one it has.
    let reading = true;
    let resting = false;
    let completed = false;
    let grace: ReturnType<typeof setTimeout> | undefined;
    // The messages sent into the turn that Claude has not echoed yet, oldest first.
    const unechoed: string[] = [];
    const background = new Set<string>();

    const respond = (request_id: string, response: object) =>
      cli.write(
        JSON.stringify({
          type: "control_response",
          response: { subtype: "success", request_id, response },
        }) + "\n",
      );
    const answer = async (frame: ControlRequest) => {
      const { subtype, input: asked } = frame.request;
      if (subtype === "hook_callback") return respond(frame.request_id, modeHook(asked));
      if (subtype !== "can_use_tool")
        return cli.write(
          JSON.stringify({
            type: "control_response",
            response: {
              subtype: "error",
              request_id: frame.request_id,
              error: "Not supported by W Code Bun",
            },
          }) + "\n",
        );
      const response = await permission(frame, input);
      if (cli.child.exitCode !== null || input.signal.aborted || !reading) return;
      await respond(frame.request_id, response);
    };
    const finish = () => {
      clearTimeout(grace);
      if (!reading) return;
      reading = false;
      input.steering?.();
      void cli.end();
      if (claude.error) return;
      completed = true;
      emit({ type: "status", value: "done" });
    };
    /** Ends the run once Claude rests and will not go on by itself. */
    const settle = () => {
      clearTimeout(grace);
      if (!resting) return;
      if (claude.error) return finish();
      // Claude Code 2.1.355 reports queued_turn_count 0 even before it answers a message in a
      // turn of its own. The missing echo is what tells.
      if (unechoed.length || background.size) return;
      if (!waited) return finish();
      grace = setTimeout(finish, GRACE);
    };
    // Whether a background agent ended since Claude last began a turn.
    let waited = false;

    try {
      if (input.access !== "read-only") void cli.write(initialize(input, project));
      void cli.write(prompt);
      input.steering?.((text, images) => {
        if (!reading || cli.child.exitCode !== null || input.signal.aborted) return false;
        const uuid = crypto.randomUUID();
        void cli.write(claudeMessage(text, images, uuid));
        unechoed.push(uuid);
        clearTimeout(grace);
        return true;
      });
      await cli.read((raw) => {
        const frame = raw as Frame;
        if (frame.type === "control_request")
          return void answer(raw as ControlRequest).catch(() => {
            claude.error = "Unable to reply to Claude";
            cli.stop();
          });
        if (mcp?.frame(raw, (line) => reading && void cli.write(line))) return;
        // Claude echoes a message in the turn that takes it. Several taken together share the
        // echo of the newest.
        if (frame.type === "user" && frame.isReplay && frame.uuid)
          unechoed.splice(0, unechoed.indexOf(frame.uuid) + 1);
        if (frame.type === "system" && frame.subtype === "init") {
          resting = waited = false;
          clearTimeout(grace);
        }
        if (frame.type === "system" && frame.subtype === "background_tasks_changed") {
          const before = background.size;
          background.clear();
          for (const { task_id, task_type } of frame.tasks ?? [])
            if (task_type === "local_agent") background.add(task_id);
          waited ||= background.size < before;
          settle();
        }
        claude.read(frame);
        if (frame.type === "result") {
          resting = true;
          settle();
        }
      });
      const failure = await cli.failure("claude");
      input.signal.throwIfAborted();
      if (claude.error) {
        const [limit] = claude.limits.values();
        if (limit) emit({ type: "limit", value: limit });
        throw new Error(claude.error);
      }
      if (failure) throw failure;
      if (!completed) throw Error("Agent exited without a completion event. Check CLI compatibility.");
    } finally {
      clearTimeout(grace);
      reading = false;
      input.steering?.();
      claude.close();
      cli.close();
    }
  } finally {
    await mcp?.clean();
  }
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
        listed.push({
          name,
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
    cli.close();
  }
}

export const claude: AgentProvider = {
  command: "claude",
  cli: claudeCli,
  run,
  commands,
  models: claudeModels,
};
