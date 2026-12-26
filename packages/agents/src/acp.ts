import { diffLines } from "diff";
import { tmpdir } from "node:os";
import type { RunAccess } from "./access";
import { appBridge, type AppBridge } from "./acpBridge";
import { readForm } from "./acpForm";
import { keptAgents } from "./acpKept";
import { changedOptions, type AgentOption, type OptionValue } from "./agentOptions";
import { acpSubagents, type SubagentHints } from "./acpSubagents";
import { clip, LONGEST, tasksOf, type Change, type ToolStep } from "./activity";
import type { LineCounts } from "./lineCounts";
import { connect, type Json } from "./appServer";
import { EFFORT, type Model } from "./catalog";
import type { CliSetup } from "./clis";
import { thisRequest } from "./grants";
import { commandLine, envOf, type Launch } from "./launch";
import { checkImages, readImage } from "./media";
import { startCli, type Env } from "./process";
import { acpPatches } from "./stepPatches";
import type { AgentCommand, AgentProvider, Emit, RunInput } from "./provider";
import { providerInfo, type Provider } from "./providers";
import { acpUsage } from "./usage";

/** What sets one ACP agent apart from the others. */
export type AcpAgent = {
  provider: Provider;
  command: string;
  /**
   * What makes the CLI speak ACP. A user-added agent has it in its launch arguments. One that takes
   * its mode from here has a function.
   */
  args: string[] | ((access?: RunAccess) => string[]);
  cli: CliSetup;
  /** The sign-in to ask for before a session, where the agent offers it. */
  signIn?: string | ((env: Env) => string);
  /**
   * The session option that decides what the agent asks about, with the values that hold it to each
   * mode, the preferred one first. Without it only the agent decides what it asks about.
   */
  mode?: { option: string; values: Partial<Record<RunAccess, string[]>> };
  /** The request that hands a running turn a message, and the field for it. */
  steer?: { method: string; field: string };
  /** What goes over the account's environment. */
  env?: (env: Env) => Env;
  extras?: AcpExtras;
};
/** What an agent adds to ACP. */
export type AcpExtras = {
  /** Client capabilities it knows, as their `_meta`. */
  capabilities?: Json;
  /** The update of ACP that says the same as a notification of its own. */
  update?: (method: string, params: Json) => { update: Update; session?: string } | undefined;
  /** The `_meta` of the handshake. */
  hello?: Json;
  /** It takes images, whatever it says. */
  images?: true;
  /** Its session counts as loaded once nothing more of the conversation comes. */
  quietLoad?: true;
  /** The form that asks the same as a request of its own, and the answer to that request. */
  question?: (
    method: string,
    params: Json,
  ) => { form: Elicitation; answer: (reply: Json) => Json } | undefined;
  /** The reason a notification gives for the end of this prompt. Throws when the prompt failed. */
  ended?: (method: string, params: Json, promptId: string) => string | undefined;
};

type Choice = { value?: string; name?: string; description?: string | null; options?: Choice[] };
type Option = {
  id?: string;
  name?: string;
  description?: string | null;
  category?: string | null;
  type?: string;
  currentValue?: unknown;
  options?: Choice[];
};
type ListedModel = {
  modelId?: string;
  name?: string;
  /** Grok puts the levels and the window of a model here. */
  _meta?: { reasoningEfforts?: { value?: string; id?: string }[]; totalContextTokens?: number } | null;
};
type Setup = {
  sessionId?: string;
  modes?: {
    currentModeId?: string;
    availableModes?: { id?: string; name?: string; description?: string | null }[];
  } | null;
  models?: { currentModelId?: string; availableModels?: ListedModel[] } | null;
  configOptions?: Option[] | null;
};
type Initialized = {
  _meta?: { modelState?: Setup["models"] } | null;
  protocolVersion?: number;
  authMethods?: { id?: string; name?: string; type?: string }[];
  agentCapabilities?: {
    loadSession?: boolean;
    promptCapabilities?: { image?: boolean };
    mcpCapabilities?: { http?: boolean };
    sessionCapabilities?: { resume?: unknown };
  };
};
type Content = {
  type?: string;
  content?: { type?: string; text?: string };
  path?: string;
  oldText?: string | null;
  newText?: string;
};
type ToolCall = {
  toolCallId?: string;
  title?: string | null;
  kind?: string | null;
  status?: string | null;
  content?: Content[] | null;
  locations?: { path?: string }[] | null;
  rawInput?: unknown;
  rawOutput?: unknown;
};
type Update = ToolCall &
  Setup &
  SubagentHints & {
    sessionUpdate?: string;
    content?: unknown;
    messageId?: string;
    currentModeId?: string;
    used?: number;
    size?: number;
    entries?: { content?: string; status?: string }[];
    availableCommands?: { name?: string; description?: string; input?: { hint?: string } | null }[];
  };
type Elicitation = { mode?: string; message?: string; requestedSchema?: unknown };
type Permission = {
  toolCall?: ToolCall;
  options?: { optionId?: string; name?: string; kind?: string }[];
};

const VERSION = 1;
const MAX_DETAIL = 64000;
const kindNames: Record<string, string | undefined> = {
  execute: "Command",
  edit: "Edit",
  delete: "Delete",
  move: "Move",
  read: "Read",
  search: "Search files",
  fetch: "Fetch",
};
const isRecord = (value: unknown): value is Json => !!value && typeof value === "object";
/** The command a tool call runs, where the agent says. */
function commandOf({ rawInput }: ToolCall) {
  const command = isRecord(rawInput) ? (rawInput.command ?? rawInput.CommandLine) : undefined;
  if (typeof command === "string") return command;
  if (Array.isArray(command) && command.every((part) => typeof part === "string"))
    return command.join(" ");
}
const pathsOf = ({ locations, content }: ToolCall) => [
  ...new Set([...(content ?? []), ...(locations ?? [])].flatMap((item) => item.path ?? [])),
];
const textOf = (content: ToolCall["content"]) =>
  (content ?? []).flatMap((item) => item.content?.text ?? []).join("\n");
const outputOf = ({ content, rawOutput }: ToolCall) =>
  textOf(content) || (typeof rawOutput === "string" ? rawOutput : undefined);

/** The lines a file gained and lost. Texts too different to compare soon go uncounted. */
function textCounts(before: string, after: string): LineCounts {
  const parts = diffLines(before, after, { timeout: 200 }) ?? [];
  const sum = (key: "added" | "removed") =>
    parts.reduce((total, part) => total + (part[key] ? part.count : 0), 0);
  return parts.length ? { added: sum("added"), removed: sum("removed") } : {};
}

export function acpStep(call: ToolCall): ToolStep | undefined {
  if (!call.toolCallId) return;
  const { kind, status, title } = call;
  const done = status === "completed";
  const changes = (call.content ?? []).flatMap((item): Change[] =>
    item.type === "diff" && item.path
      ? [
          {
            path: item.path,
            kind: item.oldText == null ? "add" : "update",
            ...(done && item.newText != null && textCounts(item.oldText ?? "", item.newText)),
          },
        ]
      : [],
  );
  const detail = commandOf(call) ?? (pathsOf(call).join(", ") || title || undefined);
  const output = outputOf(call);
  return {
    id: call.toolCallId,
    name: kindNames[kind ?? ""] ?? (title || "Tool"),
    status: done ? "completed" : status === "failed" ? "failed" : "running",
    ...(detail && { detail: clip(detail) }),
    ...(output && { output: clip(output) }),
    ...(done && changes.length && { changes }),
  };
}
/** Everything the agent said about the call, so nobody approves less than what will happen. */
export function acpDetail(call: ToolCall) {
  const command = commandOf(call);
  const diffs = (call.content ?? []).flatMap((item) =>
    item.type === "diff"
      ? [
          item.path,
          ...(item.oldText ?? "").split("\n").map((line) => "- " + line),
          ...(item.newText ?? "").split("\n").map((line) => "+ " + line),
        ].join("\n")
      : [],
  );
  const input =
    isRecord(call.rawInput) && Object.keys(call.rawInput).length
      ? JSON.stringify(call.rawInput, null, 2)
      : undefined;
  if (command) return command;
  const parts = [call.title, ...(diffs.length ? diffs : [pathsOf(call).join("\n"), input])];
  return parts.filter(Boolean).join("\n\n");
}

const flat = (choices: Choice[] = []): Choice[] =>
  choices.flatMap((choice) => choice.options ?? [choice]);
const pick = (options: Option[], category: string, id = category) =>
  options.find((option) => option.category === category) ?? options.find((option) => option.id === id);
const effortOf = (options: Option[]) =>
  pick(options, "thought_level", "effort") ?? options.find((option) => option.id === "effortLevel");

/** The option for the modes of a session, which some agents list on their own. */
const MODES = "session-mode";
/** What the user can set in this session, without the option that holds the thread's mode. */
function ownOptions({ configOptions, modes }: Setup, held?: string): AgentOption[] {
  const all = configOptions ?? [];
  const known = [pick(all, "model"), effortOf(all)];
  const listed = all.filter(
    (option) =>
      !known.includes(option) && option.id !== held && !(held === MODES && option.category === "mode"),
  );
  if (modes && held === undefined && !all.some(({ category }) => category === "mode"))
    listed.push({
      id: MODES,
      name: "Mode",
      currentValue: modes.currentModeId,
      options: modes.availableModes?.map(({ id, ...mode }) => ({ ...mode, value: id })),
    });
  return listed.slice(0, 16).flatMap((option): AgentOption[] => {
    const { id, name, description, currentValue: value, options } = option;
    if (!id) return [];
    const about = { id, name: name || id, ...(description && { description }) };
    if (typeof value === "boolean") return [{ ...about, value }];
    const choices = flat(options).flatMap(({ value, name, description }) =>
      value ? [{ value, name: name || value, ...(description && { description }) }] : [],
    );
    return typeof value === "string" && choices.length > 1 ? [{ ...about, value, choices }] : [];
  });
}

/** The option that is the thread's to set. All of them, where the command line holds the mode. */
const heldBy = ({ mode, args }: AcpAgent) =>
  mode?.option ?? (typeof args === "function" ? MODES : undefined);

/** From the least to the most, which is the order the picker shows. */
const RANKS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
function levelsOf({ _meta }: ListedModel) {
  const levels = (_meta?.reasoningEfforts ?? []).flatMap(({ value, id }) => value ?? id ?? []);
  const known = [...new Set(levels)].filter((level) => EFFORT.test(level));
  return known.toSorted((a, b) => RANKS.indexOf(a) - RANKS.indexOf(b)).map((id) => ({ id }));
}

export function acpModels(setup: Setup, held?: string): Model[] {
  const { models, configOptions } = setup;
  const options = configOptions ?? [];
  const own = ownOptions(setup, held);
  // The levels are those of the current model. Another one may refuse a level, which is then left out.
  const efforts = flat(effortOf(options)?.options).flatMap(({ value }) =>
    value && EFFORT.test(value) ? [{ id: value }] : [],
  );
  const option = pick(options, "model");
  const listed = flat(option?.options).map(({ value, name }) => ({ id: value, name, efforts }));
  const known = listed.length
    ? listed
    : (models?.availableModels ?? []).map((model) => {
        const levels = levelsOf(model);
        return { id: model.modelId, name: model.name, efforts: levels.length ? levels : efforts };
      });
  const current = option?.currentValue ?? models?.currentModelId;
  return (
    known
      .flatMap(({ id, name, efforts }) =>
        id ? [{ id, name: name || id, efforts, ...(own.length && { options: own }) }] : [],
      )
      // The workbench takes the first one for the model of a thread that names none.
      .sort((a, b) => Number(b.id === current) - Number(a.id === current))
  );
}

type Handlers = {
  update: (update: Update, session?: string) => void;
  permission: (request: Permission) => Promise<Json>;
  question: (request: Elicitation) => Promise<Json>;
  /** Every notification, for those that end a prompt. */
  notified: (method: string, params: Json) => void;
};
/** Starts the agent and shakes hands. `within` fails as soon as the process is gone. */
async function start(
  agent: AcpAgent,
  launch: Launch,
  scope: { cwd: string; signal: AbortSignal; access?: RunAccess; heard?: (text: string) => void },
  handlers: Partial<Handlers> = {},
) {
  const { name } = providerInfo[agent.provider];
  const { extras, signIn } = agent;
  const { access, ...where } = scope;
  const args = typeof agent.args === "function" ? agent.args(access) : agent.args;
  const env = envOf(launch);
  const cli = startCli(commandLine(launch, [...args, ...(launch.args ?? [])]), {
    ...where,
    env: { ...launch.env, ...agent.env?.(env) },
  });
  const server = connect(
    cli,
    {
      notify(method, params) {
        if (method === "session/update" && isRecord(params.update))
          handlers.update?.(
            params.update,
            typeof params.sessionId === "string" ? params.sessionId : undefined,
          );
        const own = extras?.update?.(method, params);
        if (own) handlers.update?.(own.update, own.session);
        handlers.notified?.(method, params);
      },
      async request(method, params) {
        // Files and terminals are left to the agent, so it cannot reach them through this app.
        if (method === "session/request_permission") return handlers.permission?.(params);
        if (method === "elicitation/create") return handlers.question?.(params);
        const own = extras?.question?.(method, params);
        if (own && handlers.question) return own.answer(await handlers.question(own.form));
      },
    },
    { name, version: "2.0" },
  );
  const gone = server.closed.then(async () => {
    throw (await cli.failure(name)) ?? Error(`${name} ended before it answered.`);
  });
  gone.catch(() => {});
  const within = <Result>(work: Promise<Result>) => Promise.race([work, gone]);
  async function call<Result = Json>(method: string, params: Json) {
    try {
      return (await within(server.call(method, params))) as Result;
    } catch (error) {
      const code = error instanceof Error && isRecord(error.cause) ? error.cause.code : undefined;
      if (code === -32000)
        throw Error(
          `${name} is not signed in. Sign in ${agent.cli.signIn.length ? "under Settings → Providers" : agent.command ? "with its own command in a terminal" : "under Settings → Providers or with its own command in a terminal"}.`,
          { cause: error },
        );
      throw error;
    }
  }
  async function close() {
    void cli.end();
    await Promise.race([cli.child.exited, Bun.sleep(1500)]);
    await cli.stop();
    cli.close();
  }
  try {
    const about = await call<Initialized>("initialize", {
      protocolVersion: VERSION,
      clientInfo: { name: "w-code-bun", title: "W Code Bun", version: "0" },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        session: { configOptions: { boolean: {} } },
        ...(handlers.question && { elicitation: { form: {} } }),
        ...(extras?.capabilities && { _meta: extras.capabilities }),
      },
      ...(extras?.hello && { _meta: extras.hello }),
    });
    if (about.protocolVersion !== VERSION)
      throw Error(`${name} speaks a version of ACP that W Code Bun doesn't know. Update one of them.`);
    const methodId = typeof signIn === "function" ? signIn(env) : signIn;
    if (methodId && about.authMethods?.some(({ id }) => id === methodId))
      // Without a saved sign-in this opens a browser and waits, which a thread cannot show.
      await Promise.race([
        call("authenticate", { methodId }),
        Bun.sleep(30000).then(() => {
          throw Error(`${name} did not confirm its sign-in. Sign in under Settings → Providers.`);
        }),
      ]);
    return { ...cli, name, about, call, notify: server.notify, closed: server.closed, handlers, close };
  } catch (error) {
    await close();
    throw error;
  }
}
type PromptAnswer = { stopReason?: string; usage?: Json };
type Agent = Awaited<ReturnType<typeof start>>;
/** A started agent with its open session. */
type Session = { server: Agent; setup?: Setup; bridge?: AppBridge };

const kept = keptAgents<Session>();
/** Ends the agent that waits for a message of this thread. */
export const endKept = kept.close;
/** Ends all of them at once. */
export const stopKept = kept.stop;
const opens = ({ agentCapabilities }: Initialized) =>
  !!agentCapabilities?.sessionCapabilities?.resume
    ? "session/resume"
    : agentCapabilities?.loadSession
      ? "session/load"
      : undefined;

/** Sets one option and returns the state after it. The agent answers with every option. */
async function setOption({ call }: Agent, setup: Setup, configId: string, value: OptionValue) {
  const { configOptions } = await call<Setup>("session/set_config_option", {
    sessionId: setup.sessionId,
    configId,
    ...(typeof value === "boolean" && { type: "boolean" }),
    value,
  });
  return configOptions ? { ...setup, configOptions } : setup;
}

/**
 * Holds the session to the thread's mode, or fails before the agent gets a prompt. Returns a check
 * that tells whether an update of the agent leaves the mode.
 */
async function holdMode(agent: AcpAgent, server: Agent, setup: Setup, access: RunAccess) {
  if (!agent.mode) return () => false;
  const { option, values } = agent.mode;
  const wanted = values[access] ?? [];
  const refuse = () =>
    Error(
      `This ${server.name} cannot be held to this permission mode. Update it, or pick another mode.`,
    );
  const known = setup.configOptions?.find(({ id }) => id === option);
  const offered = known
    ? flat(known.options).flatMap(({ value }) => value ?? [])
    : (setup.modes?.availableModes ?? []).flatMap(({ id }) => id ?? []);
  const value = wanted.find((item) => offered.includes(item));
  if (!value) throw refuse();
  // Written even when it is reported already: fx names a mode that it does not follow until then.
  if (known) {
    const leaves = ({ configOptions }: Setup) =>
      !!configOptions && configOptions.find(({ id }) => id === option)?.currentValue !== value;
    if (leaves(await setOption(server, setup, option, value))) throw refuse();
    return leaves;
  }
  await server.call("session/set_mode", { sessionId: setup.sessionId, modeId: value });
  return ({ currentModeId }: Update) => currentModeId !== undefined && currentModeId !== value;
}

function windowOf(setup?: Setup, model = setup?.models?.currentModelId) {
  const listed = setup?.models?.availableModels?.find(({ modelId }) => modelId === model);
  return listed?._meta?.totalContextTokens;
}

async function chooseModel(
  server: Agent,
  setup: Setup,
  { model, effort, agentOptions }: RunInput,
  held?: string,
) {
  let next = setup;
  const { sessionId } = setup;
  // They come first, because one of them can decide which models there are.
  for (const { id, value } of changedOptions(ownOptions(setup, held), agentOptions))
    if (id === MODES) await server.call("session/set_mode", { sessionId, modeId: value });
    else next = await setOption(server, next, id, value);
  // The picker offers "default" for an agent that lists no models.
  if (model && (model !== "default" || acpModels(setup).some(({ id }) => id === model))) {
    const option = pick(next.configOptions ?? [], "model");
    if (option?.id) {
      if (option.currentValue !== model) next = await setOption(server, next, option.id, model);
    } else if (next.models) {
      const listed = next.models.availableModels?.find(({ modelId }) => modelId === model);
      const level = levelsOf(listed ?? {}).find(({ id }) => id === effort)?.id;
      if (next.models.currentModelId !== model || level)
        await server.call("session/set_model", {
          sessionId: next.sessionId,
          modelId: model,
          ...(level && { _meta: { reasoningEffort: level } }),
        });
    } else throw Error(`${server.name} doesn't let W Code Bun pick a model. Use its default.`);
  }
  // The levels depend on the model.
  const option = effort ? effortOf(next.configOptions ?? []) : undefined;
  if (effort && option?.id && flat(option.options).some(({ value }) => value === effort))
    next = await setOption(server, next, option.id, effort);
  return next;
}

/** Hands the session the servers of the turn, and says which ones the agent cannot use. */
async function servers({ mcp }: RunInput, session: Session) {
  const { about } = session.server;
  const all = mcp?.servers ?? [];
  const http = about.agentCapabilities?.mcpCapabilities?.http === true;
  const own = all.find(({ app }) => app);
  if (own && (!http || !opens(about))) {
    session.bridge ??= await appBridge();
    await session.bridge.point(own);
  }
  const { bridge } = session;
  const taken = all.filter(({ transport, app }) => transport.type === "stdio" || http || app);
  mcp?.report(
    all.map((server) =>
      taken.includes(server)
        ? { name: server.name, state: "unreported" }
        : { name: server.name, state: "failed", error: "This agent takes no HTTP servers." },
    ),
  );
  const values = (list: { name: string; value: string }[]) =>
    list.map(({ name, value }) => ({ name, value }));
  return taken.map(({ name, transport, app }) =>
    app && bridge
      ? { name, command: bridge.command, args: bridge.args, env: bridge.env }
      : transport.type === "stdio"
        ? { name, command: transport.command, args: transport.args, env: values(transport.env) }
        : { type: "http", name, url: transport.url, headers: values(transport.headers) },
  );
}

async function run(agent: AcpAgent, input: RunInput, emit: Emit, launch: Launch) {
  const { access, signal, images = [] } = input;
  checkImages(images);
  const calls = new Map<string, ToolCall>();
  const told = new Map<string, string>();
  const changed = Promise.withResolvers<never>();
  changed.promise.catch(() => {});
  let live = false;
  let leaves: (update: Update) => boolean = () => false;
  let fresh = true;
  let message: string | undefined;
  let open: Session | undefined;
  let used: number | undefined;
  /** Called for each part of an earlier conversation. */
  let replayed = () => {};

  function merge(call: ToolCall) {
    const before = calls.get(call.toolCallId ?? "") ?? {};
    const news = Object.entries(call).filter(([, value]) => value != null);
    const next: ToolCall = { ...before, ...Object.fromEntries(news) };
    if (next.toolCallId) calls.set(next.toolCallId, next);
    return next;
  }
  const subagents = acpSubagents(emit);
  function update(event: Update, session?: string) {
    if (event.configOptions && open?.setup)
      open.setup = { ...open.setup, configOptions: event.configOptions };
    // A loaded session first repeats its whole conversation, which the thread already shows.
    if (!live) return replayed();
    const { sessionUpdate: type } = event;
    if (type === "subagent_update") return subagents.changed(event, session);
    const child = subagents.from(event, session);
    // Another session that nothing was said about is not the thread's agent.
    if (!child && session !== undefined && session !== sessionId) return;
    if (type === "agent_message_chunk") {
      const text = isRecord(event.content) ? event.content.text : undefined;
      if (typeof text !== "string" || !text) return;
      if (child) return subagents.say(child, text, event.messageId);
      const starts = fresh || (event.messageId !== undefined && event.messageId !== message);
      fresh = false;
      message = event.messageId;
      emit({ type: "text", value: text, ...(starts && { startsMessage: true }) });
    } else if (type === "tool_call" || type === "tool_call_update") {
      if (!child) fresh = true;
      const call = merge(event);
      const step = acpStep(call);
      if (!step) return;
      const running = step.status === "running";
      if (call.kind === "execute") {
        const printed = outputOf(call) ?? "";
        if (printed.length > (running ? 0 : LONGEST))
          emit({ type: "output", step: step.id, value: printed, whole: true });
        if (running) delete step.output;
      }
      // An agent that only prints more says nothing new about the call itself.
      const state = JSON.stringify(step);
      if (call.kind !== "execute" || told.get(step.id) !== state) subagents.step(step, call, child);
      told.set(step.id, state);
      if (step.changes)
        emit({ type: "patches", value: { step: step.id, files: acpPatches(call.content) } });
    } else if (child) return;
    else if (type === "plan") {
      const { entries = [] } = event;
      const tasks = tasksOf(entries.map(({ content, status }) => ({ text: content, status })));
      emit({ type: "tasks", value: tasks });
    } else if (type === "usage_update" && typeof event.used === "number") {
      if (event.used === used) return;
      used = event.used;
      const window = event.size || windowOf(open?.setup, input.model);
      emit({ type: "context", value: { used, ...(window && { window }) } });
    } else if (access !== "full-access" && leaves(event))
      changed.reject(
        Error(
          `${providerInfo[agent.provider].name} left the thread's permission mode, so it was stopped.`,
        ),
      );
  }
  async function permission({ toolCall = {}, options = [] }: Permission) {
    const by = (kind: string) => options.find((option) => option.kind === kind)?.optionId;
    const once = by("allow_once");
    const always = by("allow_always");
    const cancelled = { outcome: { outcome: "cancelled" } };
    const answer = (optionId?: string) =>
      optionId && !signal.aborted ? { outcome: { outcome: "selected", optionId } } : cancelled;
    if (!live) return cancelled;
    // A lasting permission would outlive the thread, so even Full access never gives one by itself.
    if (access === "full-access" && once) return answer(once);
    const call = merge(toolCall);
    const detail = acpDetail(call);
    if (!(once ?? always) || !input.ask || detail.length > MAX_DETAIL) return answer(by("reject_once"));
    const name = kindNames[call.kind ?? ""] ?? "Tool";
    const reply = await input.ask({
      id: crypto.randomUUID(),
      name,
      // The detail leaves out what a command's other arguments say, so those count too.
      ...(once && thisRequest(name, detail, call.rawInput)),
      detail: once
        ? detail
        : `${detail}\n\nThe agent only offers to allow this for good, in every later session too.`,
    });
    return answer(reply.allow ? (once ?? always) : by("reject_once"));
  }
  async function question({ mode = "form", message, requestedSchema }: Elicitation) {
    const form = mode === "form" ? readForm(requestedSchema, message) : undefined;
    if (!live || !form || !input.ask) return { action: "decline" };
    const { questions } = form;
    while (true) {
      const reply = await input.ask({
        id: crypto.randomUUID(),
        name: "Question",
        detail: questions.length ? "" : message || "Go on?",
        ...(questions.length && { questions }),
      });
      if (signal.aborted) return { action: "cancel" };
      if (!reply.allow) return { action: "decline" };
      const content = form.content(reply.answers ?? {});
      // Asked again when an answer does not fit, such as words for a number.
      if (content) return { action: "accept", content };
    }
  }

  const { thread, cwd } = input;
  const args = typeof agent.args === "function" ? agent.args(access) : agent.args;
  const key = JSON.stringify([agent.provider, args, launch.command, launch.args, launch.env, cwd]);
  const handlers = { update, permission, ...(input.ask && { question }) };
  open = thread === undefined ? undefined : kept.take(thread, key, input.sessionId);
  if (open) Object.assign(open.server.handlers, handlers);
  // Stopped by `close` alone, so that it can wait for the agent to save the turn.
  else {
    const starting = new AbortController();
    const halt = () => starting.abort();
    signal.addEventListener("abort", halt, { once: true });
    try {
      open = { server: await start(agent, launch, { cwd, signal: starting.signal, access }, handlers) };
    } finally {
      signal.removeEventListener("abort", halt);
    }
  }
  const current: Session = open;
  const { server } = current;
  const { call, about, name } = server;
  let sessionId = input.sessionId;
  let prompting = false;
  /** Whether the agent finished the turn, so that its session can take another one. */
  let rests = false;
  const stopped = Promise.withResolvers<never>();
  stopped.promise.catch(() => {});
  const ended = Promise.withResolvers<void>();
  const stop = async () => {
    // The agent saves the turn once it knows that it was cancelled.
    if (prompting) {
      server.notify("session/cancel", { sessionId });
      await Promise.race([ended.promise, Bun.sleep(1000)]);
    }
    stopped.reject(Error("Aborted"));
  };
  signal.addEventListener("abort", stop, { once: true });

  async function begin(): Promise<Setup> {
    const scope = { cwd, mcpServers: await servers(input, current) };
    if (current.setup) return current.setup;
    if (!sessionId) return call<Setup>("session/new", scope);
    const method = opens(about);
    if (!method)
      throw Error(`${name} cannot go on with an earlier session. Start a new thread to use it.`);
    const loading = call<Setup>(method, { sessionId, ...scope });
    const quiet = Promise.withResolvers<Setup>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (agent.extras?.quietLoad)
      replayed = () => {
        clearTimeout(timer);
        timer = setTimeout(quiet.resolve, 2000, {});
      };
    const loaded = await Promise.race([loading, quiet.promise]);
    clearTimeout(timer);
    return { models: about._meta?.modelState, ...loaded, sessionId };
  }
  async function work() {
    const opened = await begin();
    sessionId = opened.sessionId;
    if (!sessionId) throw Error(`${name} did not open a session.`);
    // The mode comes last, so nothing set before the prompt can change it again.
    current.setup = await chooseModel(server, opened, input, heldBy(agent));
    leaves = await holdMode(agent, server, current.setup, access);
    emit({ type: "session", value: sessionId });
    if (images.length && !agent.extras?.images && !about.agentCapabilities?.promptCapabilities?.image)
      throw Error(`${name} takes no images.`);
    const prompt = [
      ...images.map(readImage).flatMap(({ type, data }) => {
        return type ? [{ type: "image", mimeType: type, data }] : [];
      }),
      { type: "text", text: input.prompt },
    ];
    live = true;
    prompting = true;
    const { steer } = agent;
    if (steer)
      input.steering?.(async (text, extra = []) => {
        if (extra.length || !prompting || signal.aborted) return false;
        return call(steer.method, { sessionId, [steer.field]: text }).then(
          ({ queued, result }) => queued === true || (isRecord(result) && result.status === "queued"),
          () => false,
        );
      });
    const { ended: endedBy } = agent.extras ?? {};
    const promptId = endedBy && crypto.randomUUID();
    const told = Promise.withResolvers<PromptAnswer>();
    if (endedBy && promptId)
      server.handlers.notified = (method, params) => {
        try {
          const stopReason = endedBy(method, params, promptId);
          if (stopReason) told.resolve({ stopReason });
        } catch (error) {
          told.reject(error);
        }
      };
    const { stopReason, usage } = await Promise.race([
      call<PromptAnswer>("session/prompt", {
        sessionId,
        prompt,
        ...(promptId && { _meta: { promptId, requestId: promptId } }),
      }),
      told.promise,
    ])
      .then((answer) => {
        rests = true;
        return answer;
      })
      .finally(() => {
        prompting = false;
        ended.resolve();
      });
    const spent = acpUsage(usage, input.model);
    if (spent) emit({ type: "usage", value: spent });
    if (stopReason === "end_turn") return;
    if (stopReason === "refusal") throw Error(`${name} refused to go on with this.`);
    if (stopReason === "cancelled") throw Error(`${name} cancelled the turn.`);
    throw Error(`${name} stopped at its own limit (${stopReason}). Send a message to go on.`);
  }
  try {
    if (signal.aborted) await stop();
    await Promise.race([work(), stopped.promise, changed.promise]);
    signal.throwIfAborted();
    emit({ type: "status", value: "done" });
  } finally {
    live = false;
    input.steering?.();
    signal.removeEventListener("abort", stop);
    const { bridge } = current;
    const close = async () => {
      await server.close();
      bridge?.close();
    };
    const over = !rests || signal.reason === "closing";
    if (thread === undefined || !sessionId || over || opens(about)) await close();
    else {
      // Whatever it still says belongs to no turn, and its requests are refused.
      for (const name of Object.keys(handlers)) delete server.handlers[name as keyof Handlers];
      kept.keep(thread, {
        ...{ session: sessionId, key, agent: current, closed: server.closed, close },
        stop() {
          server.stop();
          bridge?.close();
        },
      });
    }
  }
}

/** Opens a session without a prompt, only to read what the agent offers in it. */
async function look<Result>(
  agent: AcpAgent,
  launch: Launch,
  scope: { cwd: string; signal: AbortSignal },
  read: (setup: Setup, commands: Promise<Update["availableCommands"]>) => Result | Promise<Result>,
) {
  const commands = Promise.withResolvers<Update["availableCommands"]>();
  const server = await start(agent, launch, scope, {
    update: ({ sessionUpdate, availableCommands }) => {
      if (sessionUpdate === "available_commands_update") commands.resolve(availableCommands);
    },
  });
  try {
    const setup = await server.call<Setup>("session/new", { cwd: scope.cwd, mcpServers: [] });
    return await read(setup, commands.promise);
  } finally {
    await server.close();
  }
}

export function acpProvider(agent: AcpAgent): AgentProvider {
  return {
    command: agent.command,
    cli: agent.cli,
    run: (input, emit, launch) => run(agent, input, emit, launch),
    models: (launch) =>
      look(agent, launch, { cwd: tmpdir(), signal: AbortSignal.timeout(20000) }, (setup) => {
        const models = acpModels(setup, heldBy(agent));
        const options = ownOptions(setup, heldBy(agent));
        // The options are shown with a model, also when the agent names none.
        return models.length || !options.length
          ? models
          : [{ id: "default", name: "Default model", efforts: [], options }];
      }),
    commands: (scope, launch) =>
      look(agent, launch, scope, async (_, listed) => {
        // Agents list them right after the session opens, and one without any says nothing.
        const found = await Promise.race([listed, Bun.sleep(2000)]);
        return (found ?? []).flatMap(({ name, description, input }): AgentCommand[] =>
          name
            ? [{ name, ...(description && { description }), ...(input?.hint && { hint: input.hint }) }]
            : [],
        );
      }),
    ...(!agent.command && {
      async signIns(launch, signal) {
        const server = await start(agent, launch, { cwd: tmpdir(), signal });
        await server.close();
        // The other types need a terminal or a key in the agent's variables.
        return (server.about.authMethods ?? []).flatMap(({ id, name, type = "agent" }) =>
          id && type === "agent" ? [{ id, name: name || id }] : [],
        );
      },
      async signIn(launch, id, signal, heard) {
        let over = false;
        const during = (text: string) => over || heard(text);
        const server = await start(agent, launch, { cwd: tmpdir(), signal, heard: during });
        try {
          await server.call("authenticate", { methodId: id });
        } finally {
          over = true;
          await server.close();
        }
      },
    }),
  };
}
