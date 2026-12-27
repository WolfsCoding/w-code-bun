import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { homedir } from "node:os";
import { agents, findCli, type Launch } from "@w-code/agents";
import {
  codexRuntime,
  accountName,
  refOf,
  type Account,
  type AccountRef,
} from "@w-code/agents/accounts";
import type { CliAction, CliInfo, CliRun } from "@w-code/agents/clis";
import { redactor, startOfSecret } from "@w-code/agents/mcp";
import { captureCli, commandFor, withEnv } from "@w-code/agents/process";
import { providerInfo, type Provider } from "@w-code/agents/providers";
import type { accountStore } from "./accounts";
import { registryPublicError, type AgentRegistry } from "./registry";
import { runSetupProcess, setupMethod } from "./setupEffects";

// Every host of this process starts the same CLIs, so they share what is in use.
const turns = new Set<{ provider: Provider; id: string }>();
const changing = new Set<Provider>();
export function requireCli(provider: Provider) {
  if (changing.has(provider))
    throw Error(`${providerInfo[provider].name} is being updated. Try again when it is done.`);
}
/** Keeps the CLI from being updated while a turn runs on it. Returns how to let go of it. */
export function useCli({ provider, account = provider }: AccountRef) {
  requireCli(provider);
  const turn = { provider, id: account };
  turns.add(turn);
  return () => void turns.delete(turn);
}

const MAX_OUTPUT = 64_000;
const TIME_LIMIT = 15 * 60_000;
const HOUR = 3_600_000;
const semver = /\d+\.\d+\.\d+(?:-[\w.]+)?/;
/** Whether the second version is the newer one. A prerelease comes before its release. */
export const isNewer = (current: string, latest: string) => Bun.semver.order(latest, current) > 0;
/** Terminal output as lines. A progress bar draws over its own line, so its last state stays. */
export const plainOutput = (raw: string) =>
  Bun.stripANSI(raw)
    .replaceAll("\r\n", "\n")
    .replace(/[^\n]*\r(?=[^\n])/g, "")
    .replaceAll("\r", "");

class CliProblem extends Schema.TaggedError<CliProblem>()("CliProblem", {
  stage: Schema.Literals(["command", "busy", "exit", "verify", "stop", "timeout"]),
  message: Schema.String,
}) {}

class SetupIOError extends Schema.TaggedError<SetupIOError>()("SetupIOError", {
  operation: Schema.Literals([
    "account",
    "launch",
    "find",
    "install",
    "signIn",
    "signIns",
    "latest",
    "status",
  ]),
  cause: Schema.Defect(),
}) {
  override get message() {
    return `CLI setup failed during ${this.operation}.`;
  }
}

// Preserve messages supplied by the existing account, provider and injected registry APIs.
export const cliPublicError = (error: unknown) =>
  error instanceof SetupIOError && error.cause instanceof Error
    ? error.cause
    : registryPublicError(error);
const external = <A>(operation: SetupIOError["operation"], work: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: (cause) => new SetupIOError({ operation, cause }) });

/** An injected installer or sign-in still owns its process until the Promise settles. */
const externalWork = (operation: "install" | "signIn", work: (signal: AbortSignal) => Promise<void>) =>
  Effect.callback<void, SetupIOError>((resume, signal) => {
    const done = Promise.try(() => work(signal)).then(
      () => resume(Effect.void),
      (cause) => resume(Effect.fail(new SetupIOError({ operation, cause }))),
    );
    return Effect.promise(() => done);
  });

type Print = (text: string) => void;
type RegistryFailure = Effect.Error<ReturnType<AgentRegistry["install"]["effect"]>>;
type Work = (print: Print) => Effect.Effect<void, RegistryFailure | SetupIOError>;
/** A command, or what the host does itself for an agent that has no commands Settings knows. */
type Step = CliAction & { launch: Launch } & ({ argv: string[] } | { work: Work });
const typed = (argv: string[]) => argv.map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(" ");

type Options = {
  accounts: ReturnType<typeof accountStore>;
  updateChecks?: () => boolean;
  /** Installs the agents that are from the ACP Registry. */
  registry?: {
    installed: AgentRegistry["installed"];
    installCodex?: AgentRegistry["installCodex"];
    find: Injected<AgentRegistry["find"]>;
    install: Injected<AgentRegistry["install"]>;
  };
  /** Where installers and version numbers come from. The vendor's address unless a test has its own. */
  source?: (url: string) => string;
  /** Called after a command that may have changed what the provider offers. */
  changed: (provider: Provider) => void;
};

type Injected<F extends { effect: unknown } & ((...args: never[]) => unknown)> = ((
  ...args: Parameters<F>
) => ReturnType<F>) &
  Partial<Pick<F, "effect">>;

const ask = Effect.fn("CliTools.ask")(function* (
  { command: [binary, ...prefix], env }: Launch,
  args: string[],
) {
  const {
    stdout: out,
    stderr,
    code,
  } = yield* captureCli(commandFor(binary, [...prefix, ...args]), {
    env: withEnv(env),
    timeout: 15000,
  });
  return { out, all: out + stderr, code };
});

const make = Effect.fn("CliTools.open")(function* ({
  accounts,
  registry,
  updateChecks = () => true,
  source = (url) => url,
  changed,
}: Options) {
  const scope = yield* Scope.make();
  const closed = new AbortController();
  let run: (Omit<CliRun, "version"> & { stop: () => void; answer: (text: string) => void }) | undefined;
  let version = 0;
  let update = Deferred.makeUnsafe<void>();
  function tell() {
    version++;
    Deferred.doneUnsafe(update, Effect.void);
    update = Deferred.makeUnsafe();
  }

  const accountById = (id: string) =>
    Effect.try({
      try: () => accounts.byId(id),
      catch: (cause) => new SetupIOError({ operation: "account", cause }),
    });
  const launchFor = (account: Account) => external("launch", () => accounts.launch(refOf(account)));
  const findAgent = Effect.fn("CliTools.findAgent")(function* (id: string) {
    if (registry?.find.effect) return yield* registry.find.effect(id);
    return yield* external("find", () => registry!.find(id));
  });

  const latest = Effect.fn("CliTools.latest")(
    function* (provider: Provider) {
      const release = agents[provider].cli.latest;
      if (!release) return;
      const signal = yield* Effect.abortSignal;
      const response = yield* external("latest", () => fetch(source(release.url), { signal }));
      if (!response.ok) return;
      const body = yield* external("latest", () => response.text());
      return yield* Effect.try({
        try: () => semver.exec(release.read(body))?.[0],
        catch: (cause) => new SetupIOError({ operation: "latest", cause }),
      });
    },
    Effect.scoped,
    Effect.timeout(10_000),
    Effect.orElseSucceed(() => undefined),
  );
  const releases = yield* Cache.make({
    lookup: latest,
    capacity: Object.keys(agents).length,
    timeToLive: HOUR,
  });

  /** The newest version for an agent of the ACP Registry, unless it is installed. */
  const agentStep = Effect.fn("CliTools.agentStep")(function* ({ registry: id, name, binary }: Account) {
    if (!id || binary || !registry || (registry.installed(id) && !updateChecks())) return [];
    const agent = yield* findAgent(id).pipe(Effect.orElseSucceed(() => undefined));
    const current = registry.installed(id);
    if (!agent || agent.version === current?.version) return [];
    const { download } = agent;
    return [
      {
        kind: current ? "update" : "install",
        label: `${current ? "Update" : "Install"} ${name}`,
        command:
          download.type === "npm"
            ? `bun add ${download.name}@${download.version}`
            : `Download ${download.url}`,
        source: "the ACP Registry",
        launch: { command: [] },
        work: (print) =>
          registry.install.effect?.(id, print) ??
          externalWork("install", (signal) => registry.install(id, signal, print)),
      },
    ] satisfies Step[];
  });

  /** The sign-ins an added agent names when it is asked. */
  const ownSignIns = Effect.fn("CliTools.ownSignIns")(function* ({ provider }: Account, launch: Launch) {
    const { signIns, signIn } = agents[provider];
    if (!signIns || !signIn) return [];
    const offered = yield* external("signIns", (signal) => signIns(launch, signal)).pipe(
      Effect.timeout(15_000),
      Effect.orElseSucceed(() => []),
    );
    return offered.map(({ id, name }): Step => ({
      kind: "signIn",
      label: name,
      command: `${typed([...launch.command, ...(launch.args ?? [])])} → authenticate ${id}`,
      source: "the agent",
      launch,
      work: (print) =>
        externalWork("signIn", (signal) => {
          print("The agent opens its sign-in, most often in your browser.\n");
          return signIn(launch, id, signal, print);
        }),
    }));
  });

  const steps = Effect.fn("CliTools.steps")(function* (
    account: Account,
  ): Effect.fn.Return<Step[], SetupIOError> {
    const { provider, binary } = account;
    const { cli } = agents[provider];
    const { homeVariable } = providerInfo[provider];
    const privateSteps: Step[] = [];
    if (account.managedCodex) {
      const current = registry?.installed(codexRuntime);
      const install = registry?.installCodex;
      const version = current && !updateChecks() ? undefined : yield* Cache.get(releases, "codex");
      if (install && version && (!current || isNewer(current.version, version))) {
        privateSteps.push({
          kind: current ? "update" : "install",
          label: current ? "Update Codex" : "Install Codex",
          command: "bun add --exact --trust @openai/codex@" + version,
          source: "registry.npmjs.org",
          launch: { command: [] },
          work: (print) => install(version, print),
        });
      }
      if (!current) return privateSteps;
    }
    const launch = yield* launchFor(account).pipe(
      Effect.catch((error) =>
        binary || findCli(provider) ? Effect.fail(error) : Effect.succeed(undefined),
      ),
    );
    if (providerInfo[provider].custom)
      return [...(yield* agentStep(account)), ...(launch ? yield* ownSignIns(account, launch) : [])];
    function installer(): Step[] {
      if (!cli.install || binary) return [];
      const url = source(cli.install.url);
      const line = cli.install.line(url);
      const shell =
        process.platform === "win32"
          ? ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command"]
          : ["/bin/sh", "-c"];
      return [
        {
          kind: "install",
          label: `Install ${providerInfo[provider].name}`,
          command: [...shell, `"${line}"`].join(" "),
          line,
          source: url,
          argv: [...shell, line],
          launch: { command: shell },
        },
      ];
    }
    if (!launch) return installer();
    const [program, ...prefix] = launch.command;
    const step = (kind: CliAction["kind"], label: string, args: string[], source: string): Step => {
      const argv = commandFor(program, [...prefix, ...args]);
      // An installation belongs to all accounts, and updaters look for it in the default folder.
      const own = kind !== "update";
      const folder = own && homeVariable ? launch.env?.[homeVariable] : undefined;
      return {
        kind,
        label,
        command: typed(argv),
        source,
        ...(folder && { folder: `${homeVariable}=${folder}` }),
        argv,
        launch: own ? launch : { command: launch.command },
      };
    };
    const name = providerInfo[provider].name;
    return [
      ...privateSteps,
      ...(!account.managedCodex && cli.signIn.length && accounts.managed(account)
        ? installer().map((step) => ({ ...step, kind: "reinstall" as const }))
        : []),
      ...(!account.managedCodex && cli.update
        ? [step("update", `Update ${name}`, cli.update, `${name}'s own updater`)]
        : []),
      ...cli.signIn.map(({ label, args }) => step("signIn", label, args, `the ${name} CLI`)),
      ...(cli.signOut ? [step("signOut", "Sign out", cli.signOut, `the ${name} CLI`)] : []),
    ];
  });
  /** Whether it replaces a program that other accounts and running turns use. */
  const replaces = ({ registry, managedCodex }: Account, kind: CliAction["kind"]) =>
    !managedCodex && !registry && (kind === "install" || kind === "reinstall" || kind === "update");
  function inUse(account: Account, kind: CliAction["kind"]) {
    const { provider, id, registry } = account;
    // Each version of an agent of the ACP Registry has its own folder.
    if (registry && kind !== "signIn") return false;
    const all = replaces(account, kind);
    return [...turns].some((turn) => turn.provider === provider && (all || turn.id === id));
  }
  function busy(account: Account, kind: CliAction["kind"]) {
    if (run?.status === "running") return `Wait for "${run.label}" to finish, or stop it.`;
    if (inUse(account, kind))
      return replaces(account, kind)
        ? `Stop the running threads of ${providerInfo[account.provider].name} first.`
        : `Stop the running threads of ${accountName(account)} first.`;
  }
  const status = Effect.fn("CliTools.status")(
    function* (account: Account) {
      const { status } = agents[account.provider].cli;
      if (!status) return {};
      const launch = yield* launchFor(account);
      const { out, all, code } = yield* ask(launch, status.args);
      return yield* Effect.try({
        try: () => status.read(out.trim() || all, code),
        catch: (cause) => new SetupIOError({ operation: "status", cause }),
      });
    },
    Effect.orElseSucceed((): Pick<CliInfo, "signedIn" | "user"> => ({})),
  );

  const info = Effect.fn("CliTools.info")(function* (
    id: string,
  ): Effect.fn.Return<CliInfo, SetupIOError | Effect.Error<ReturnType<typeof findAgent>>> {
    const account = yield* accountById(id);
    if (!account.enabled || !accounts.allowed(account.provider)) return { actions: [] };
    const found = yield* steps(account);
    const actions = found.map(({ kind, label, command, line, source, folder }): CliAction => ({
      ...{ kind, label, command, source },
      ...(line && { line }),
      ...(folder && { folder }),
    }));
    const agent = account.registry && !account.binary && registry?.installed(account.registry);
    if (agent) {
      const update = actions.some(({ kind }) => kind === "update");
      const latest = update ? (yield* findAgent(account.registry!)).version : undefined;
      return { version: agent.version, ...(latest && { latest }), actions };
    }
    const program = found.find(
      (step) => "argv" in step && step.kind !== "install" && step.kind !== "reinstall",
    )?.launch;
    if (!program) return { actions };
    const [current, newest, signIn] = yield* Effect.all(
      [
        ask(program, ["--version"]).pipe(
          Effect.map(({ all }) => semver.exec(all)?.[0]),
          Effect.orElseSucceed(() => undefined),
        ),
        updateChecks() ? Cache.get(releases, account.provider) : Effect.succeed(undefined),
        status(account),
      ],
      { concurrency: "unbounded" },
    );
    return {
      ...signIn,
      ...(current && { version: current }),
      ...(current && newest && isNewer(current, newest) && { latest: newest }),
      actions,
    };
  });

  /** Starts what `info` listed under this exact command. */
  const start = Effect.fn("CliTools.start")(function* (id: string, command: string, automatic = false) {
    const account = yield* accountById(id);
    if (!account.enabled || !accounts.allowed(account.provider))
      return yield* new CliProblem({ stage: "command", message: "This provider is not enabled." });
    const step = (yield* steps(account)).find((item) => item.command === command);
    if (!step)
      return yield* new CliProblem({
        stage: "command",
        message: "This command changed. Close the dialog and look at it again.",
      });
    const { kind, launch, label } = step;
    if (closed.signal.aborted) return yield* Effect.interrupt;
    if (
      automatic &&
      (!updateChecks() ||
        kind !== "update" ||
        turns.size ||
        changing.size ||
        !accounts.managed(account) ||
        JSON.stringify(account) !== JSON.stringify(yield* accountById(id)))
    )
      return;
    const problem = busy(account, kind);
    if (problem) return yield* new CliProblem({ stage: "busy", message: problem });
    const { provider } = account;
    const { name } = providerInfo[provider];
    const shared = replaces(account, kind);
    const hidden = { secrets: [...(launch.secrets ?? [])] };
    const stop = Deferred.makeUnsafe<never, CliProblem>();
    let raw = "";
    const current: NonNullable<typeof run> = {
      account: id,
      label,
      status: "running",
      input: "argv" in step && !shared,
      output: "",
      stop: () => {
        Deferred.doneUnsafe(stop, Effect.fail(new CliProblem({ stage: "stop", message: "Stopped." })));
      },
      answer: () => {},
    };
    const show = (last: boolean) => {
      const text = redactor(hidden)(plainOutput(raw));
      current.output = last ? text : text.slice(0, startOfSecret(text, hidden));
      tell();
    };
    const print = (text: string) => {
      raw = (raw + text).slice(-MAX_OUTPUT);
      show(false);
    };

    const execute = Effect.fn("CliTools.execute")(function* (step: Step) {
      if ("work" in step) return yield* step.work(print);
      const code = yield* runSetupProcess(step.argv, {
        cwd: homedir(),
        env: withEnv(launch.env),
        output: print,
        // An installer or updater that asks something would wait forever.
        input: shared
          ? undefined
          : (write) => {
              current.answer = (text) => {
                // A CLI can echo a one-time code.
                hidden.secrets.push(text);
                write(text);
              };
            },
      });
      if (code) return yield* new CliProblem({ stage: "exit", message: `It ended with code ${code}.` });
    });

    const work = Effect.gen(function* () {
      yield* execute(step).pipe(
        Effect.timeoutOrElse({
          duration: TIME_LIMIT,
          orElse: () =>
            Effect.fail(
              new CliProblem({
                stage: "timeout",
                message: "It took longer than 15 minutes and was stopped.",
              }),
            ),
        }),
      );
      current.answer = () => {};
      if (shared && (kind === "install" || kind === "reinstall") && !findCli(provider))
        return yield* new CliProblem({
          stage: "verify",
          message: `It ended, but ${name} was not found afterwards.`,
        });
      if (shared && kind === "install") {
        const path = findCli(provider);
        if (path) accounts.recordInstall(provider, path);
      }
      if (kind === "signIn" && (yield* status(account)).signedIn === false)
        return yield* new CliProblem({
          stage: "verify",
          message: `It ended, but ${name} is still not signed in.`,
        });
    }).pipe(
      Effect.raceFirst(Deferred.await(stop)),
      Effect.onExit((exit) =>
        Effect.sync(() => {
          current.answer = () => {};
          if (shared) changing.delete(provider);
          if (Exit.isSuccess(exit)) current.status = "done";
          else {
            current.status = "failed";
            const error = cliPublicError(Cause.squash(exit.cause));
            current.problem = error instanceof Error ? error.message : "Stopped.";
          }
          if (closed.signal.aborted) return;
          changed(provider);
          show(true);
        }),
      ),
    );
    // Claim the provider and register its cleanup before another start can observe it.
    if (shared) changing.add(provider);
    run = current;
    yield* Effect.forkIn(work, scope, { startImmediately: true });
    tell();
  });

  /** The last command, once something about it changed after version `seen`. */
  const watch = Effect.fn("CliTools.watch")(function* (seen: number) {
    if (version <= seen && run?.status === "running" && !closed.signal.aborted)
      yield* Deferred.await(update);
    if (!run) return null;
    const { stop: _, answer: __, ...shown } = run;
    return { ...shown, version };
  });
  // Update a shared program once, even if it has several configured accounts.
  const attempted = new Map<string, number>();
  const maintain = Effect.fn("CliTools.maintain")(function* () {
    for (const account of accounts.entries()) {
      if (!updateChecks() || turns.size || changing.size || run?.status === "running") return;
      if (!account.enabled || !account.installed || !accounts.managed(account)) continue;
      const key = account.managedCodex ? codexRuntime : (account.registry ?? account.provider);
      if ((attempted.get(key) ?? 0) > Date.now() - HOUR) continue;
      const current = yield* info(account.id).pipe(Effect.orElseSucceed(() => undefined));
      const update = current?.actions.find((action) => action.kind === "update");
      if (!current?.latest || !update || turns.size) continue;
      attempted.set(key, Date.now());
      yield* start(account.id, update.command, true).pipe(Effect.ignore);
      let result = yield* watch(0);
      while (result?.account === account.id && result.status === "running")
        result = yield* watch(result.version);
    }
  });
  return {
    refresh: () => Cache.invalidateAll(releases),
    maintain,
    info,
    start,
    watch,
    closed,
    scope,
    tell,
    answer(text: string) {
      if (/[\0-\x1f\x7f]/.test(text) || text.length > 4096) throw Error("Enter one line.");
      run?.answer(text);
    },
    stop: () => run?.stop(),
  };
});

/** Promise and synchronous callbacks used by Settings. */
export function cliTools(options: Options) {
  const cli = Effect.runSync(make(options));
  const boundary = { signal: cli.closed.signal, error: cliPublicError };
  let closing: Promise<void> | undefined;
  return {
    refresh: setupMethod(cli.refresh, boundary),
    maintain: setupMethod(cli.maintain, boundary),
    info: setupMethod(cli.info, boundary),
    start: setupMethod(cli.start, boundary),
    watch: setupMethod(cli.watch),
    answer: cli.answer,
    stop: cli.stop,
    close() {
      if (closing) return closing;
      // Aborting a command can re-enter close through an injected cleanup callback.
      const done = Promise.withResolvers<void>();
      closing = done.promise;
      cli.closed.abort();
      void Effect.runPromise(Scope.close(cli.scope, Exit.void)).then(done.resolve, done.reject);
      cli.tell();
      return closing;
    },
  };
}
