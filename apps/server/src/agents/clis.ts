import { homedir } from "node:os";
import { agents, findCli, type Launch } from "@w-code/agents";
import { accountName, refOf, type Account, type AccountRef } from "@w-code/agents/accounts";
import type { CliAction, CliInfo, CliRun } from "@w-code/agents/clis";
import { redactor, startOfSecret } from "@w-code/agents/mcp";
import { commandFor, outputOf, stopProcess, withEnv } from "@w-code/agents/process";
import { providerInfo, type Provider } from "@w-code/agents/providers";
import type { accountStore } from "./accounts";
import type { AgentRegistry } from "./registry";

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

type Work = (signal: AbortSignal, print: (text: string) => void) => Promise<void>;
/** A command, or what the host does itself for an agent that has no commands Settings knows. */
type Step = CliAction & { launch: Launch } & ({ argv: string[] } | { work: Work });
const typed = (argv: string[]) => argv.map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(" ");

/**
 * Installs, updates and signs in to the CLIs with their own commands. Each one runs only when the
 * user starts it, by the exact text Settings showed.
 */
export function cliTools({
  accounts,
  registry,
  source = (url) => url,
  changed,
}: {
  accounts: ReturnType<typeof accountStore>;
  /** Installs the agents that are from the ACP Registry. */
  registry?: Pick<AgentRegistry, "find" | "install" | "installed">;
  /** Where installers and version numbers come from. The vendor's address unless a test has its own. */
  source?: (url: string) => string;
  /** Called after a command that may have changed what the provider offers. */
  changed: (provider: Provider) => void;
}) {
  const closed = new AbortController();
  let run: (Omit<CliRun, "version"> & { stop: () => void; answer: (text: string) => void }) | undefined;
  let version = 0;
  const waiters = new Set<() => void>();
  function tell() {
    version++;
    for (const answer of waiters) answer();
    waiters.clear();
  }

  async function ask({ command: [binary, ...prefix], env }: Launch, args: string[]) {
    const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(15000)]);
    const child = Bun.spawn(commandFor(binary, [...prefix, ...args]), {
      env: withEnv(env),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const stop = () => stopProcess(child);
    signal.addEventListener("abort", stop, { once: true });
    const [out, error, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    signal.removeEventListener("abort", stop);
    signal.throwIfAborted();
    return { out, all: out + error, code };
  }
  const releases = new Map<Provider, { time: number; version: Promise<string | undefined> }>();
  function latest(provider: Provider) {
    const release = agents[provider].cli.latest;
    const known = releases.get(provider);
    if (known && Date.now() - known.time < HOUR) return known.version;
    const version = release
      ? fetch(source(release.url), {
          signal: AbortSignal.any([closed.signal, AbortSignal.timeout(10000)]),
        })
          .then(async (response) =>
            response.ok ? semver.exec(release.read(await response.text()))?.[0] : undefined,
          )
          .catch(() => undefined)
      : Promise.resolve(undefined);
    releases.set(provider, { time: Date.now(), version });
    return version;
  }

  /** The newest version for an agent of the ACP Registry, unless it is installed. */
  async function agentStep({ registry: id, name, binary }: Account): Promise<Step[]> {
    if (!id || binary || !registry) return [];
    const agent = await registry.find(id).catch(() => undefined);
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
        work: (signal, print) => registry.install(id, signal, print),
      },
    ];
  }
  /** The sign-ins an added agent names when it is asked. */
  async function ownSignIns({ provider }: Account, launch: Launch): Promise<Step[]> {
    const { signIns, signIn } = agents[provider];
    if (!signIns || !signIn) return [];
    const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(15000)]);
    const offered = await signIns(launch, signal).catch(() => []);
    return offered.map(({ id, name }) => ({
      kind: "signIn",
      label: name,
      command: `${typed([...launch.command, ...(launch.args ?? [])])} → authenticate ${id}`,
      source: "the agent",
      launch,
      async work(signal, print) {
        print("The agent opens its sign-in, most often in your browser.\n");
        await signIn(launch, id, signal, print);
      },
    }));
  }

  async function steps(account: Account): Promise<Step[]> {
    const { provider, binary } = account;
    const { cli } = agents[provider];
    const { homeVariable } = providerInfo[provider];
    const launch = await accounts.launch(refOf(account)).catch((error: Error) => {
      // Only a missing CLI can be installed. Any other trouble is the user's to know.
      if (binary || findCli(provider)) throw error;
    });
    if (providerInfo[provider].custom)
      return [...(await agentStep(account)), ...(launch ? await ownSignIns(account, launch) : [])];
    if (!launch) {
      if (!cli.install) return [];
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
      ...(cli.update ? [step("update", `Update ${name}`, cli.update, `${name}'s own updater`)] : []),
      ...cli.signIn.map(({ label, args }) => step("signIn", label, args, `the ${name} CLI`)),
      ...(cli.signOut ? [step("signOut", "Sign out", cli.signOut, `the ${name} CLI`)] : []),
    ];
  }
  /** Whether it replaces a program that other accounts and running turns use. */
  const replaces = ({ registry }: Account, kind: CliAction["kind"]) =>
    !registry && (kind === "install" || kind === "update");
  function inUse(account: Account, kind: CliAction["kind"]) {
    const { provider, id, registry } = account;
    // Each version of an agent of the ACP Registry has its own folder.
    if (registry && kind !== "signIn") return false;
    const all = replaces(account, kind);
    return [...turns].some((turn) => turn.provider === provider && (all || turn.id === id));
  }
  function requireIdle(account: Account, kind: CliAction["kind"]) {
    if (run?.status === "running") throw Error(`Wait for "${run.label}" to finish, or stop it.`);
    if (inUse(account, kind))
      throw Error(
        replaces(account, kind)
          ? `Stop the running threads of ${providerInfo[account.provider].name} first.`
          : `Stop the running threads of ${accountName(account)} first.`,
      );
  }
  async function status(account: Account): Promise<Pick<CliInfo, "signedIn" | "user">> {
    const { status } = agents[account.provider].cli;
    if (!status) return {};
    try {
      const launch = await accounts.launch(refOf(account));
      const { out, all, code } = await ask(launch, status.args);
      return status.read(out.trim() || all, code);
    } catch {
      return {};
    }
  }

  return {
    async info(id: string): Promise<CliInfo> {
      const account = accounts.byId(id);
      if (!account.enabled) return { actions: [] };
      const found = await steps(account);
      const actions = found.map(({ kind, label, command, line, source, folder }): CliAction => ({
        ...{ kind, label, command, source },
        ...(line && { line }),
        ...(folder && { folder }),
      }));
      const agent = account.registry && !account.binary && registry?.installed(account.registry);
      if (agent) {
        const update = actions.some(({ kind }) => kind === "update");
        const latest = update ? (await registry!.find(account.registry!)).version : undefined;
        return { version: agent.version, ...(latest && { latest }), actions };
      }
      const program = found.find((step) => "argv" in step && step.kind !== "install")?.launch;
      if (!program) return { actions };
      const [current, newest, signIn] = await Promise.all([
        ask(program, ["--version"]).then(
          ({ all }) => semver.exec(all)?.[0],
          () => undefined,
        ),
        latest(account.provider),
        status(account),
      ]);
      return {
        ...signIn,
        ...(current && { version: current }),
        ...(current && newest && isNewer(current, newest) && { latest: newest }),
        actions,
      };
    },
    /** Starts what `info` listed under this exact command. */
    async start(id: string, command: string) {
      const account = accounts.byId(id);
      const step = (await steps(account)).find((item) => item.command === command);
      if (!step) throw Error("This command changed. Close the dialog and look at it again.");
      const { kind, launch, label } = step;
      closed.signal.throwIfAborted();
      requireIdle(account, kind);
      const { provider } = account;
      const { name } = providerInfo[provider];
      const shared = replaces(account, kind);
      if (shared) changing.add(provider);
      const hidden = { secrets: [...(launch.secrets ?? [])] };
      const stop = new AbortController();
      const signal = AbortSignal.any([closed.signal, stop.signal, AbortSignal.timeout(TIME_LIMIT)]);
      let raw = "";
      const current: NonNullable<typeof run> = {
        account: id,
        label,
        status: "running",
        input: "argv" in step && !shared,
        output: "",
        stop: () => stop.abort(),
        answer: () => {},
      };
      run = current;
      const show = (last: boolean) => {
        const text = redactor(hidden)(plainOutput(raw));
        current.output = last ? text : text.slice(0, startOfSecret(text, hidden));
        tell();
      };
      const print = (text: string) => {
        raw = (raw + text).slice(-MAX_OUTPUT);
        show(false);
      };
      async function spawned(argv: string[]) {
        const child = Bun.spawn(argv, {
          cwd: homedir(),
          env: withEnv(launch.env),
          // An installer or updater that asks something would wait forever.
          stdin: shared ? "ignore" : "pipe",
          stdout: "pipe",
          stderr: "pipe",
        });
        const end = () => stopProcess(child);
        signal.addEventListener("abort", end, { once: true });
        current.answer = (text) => {
          // What the user pastes can be a one-time code, so a CLI that repeats it is not shown.
          hidden.secrets.push(text);
          child.stdin?.write(text + "\n");
          void child.stdin?.flush();
        };
        const follow = async (stream: ReadableStream<Uint8Array<ArrayBuffer>>) => {
          const decoder = new TextDecoder();
          for await (const chunk of outputOf(child, stream))
            print(decoder.decode(chunk, { stream: true }));
        };
        try {
          await Promise.all([follow(child.stdout), follow(child.stderr)]);
          const code = await child.exited;
          if (code && !signal.aborted) throw Error(`It ended with code ${code}.`);
        } finally {
          signal.removeEventListener("abort", end);
        }
      }
      async function work(step: Step) {
        try {
          await ("work" in step ? step.work(signal, print) : spawned(step.argv));
        } catch (error) {
          if (!signal.aborted) throw error;
        }
        if (stop.signal.aborted) throw Error("Stopped.");
        if (signal.aborted) throw Error("It took longer than 15 minutes and was stopped.");
        if (shared && kind === "install" && !findCli(provider))
          throw Error(`It ended, but ${name} was not found afterwards.`);
        if (kind === "signIn" && (await status(account)).signedIn === false)
          throw Error(`It ended, but ${name} is still not signed in.`);
      }
      void work(step)
        .then(
          () => {
            current.status = "done";
          },
          (error: Error) => {
            current.status = "failed";
            current.problem = error.message;
          },
        )
        .finally(() => {
          current.answer = () => {};
          if (shared) changing.delete(provider);
          if (closed.signal.aborted) return;
          changed(provider);
          show(true);
        });
      tell();
    },
    /** The last command, once something about it changed after version `seen`. */
    async watch(seen: number): Promise<CliRun | null> {
      if (version <= seen && run?.status === "running")
        await new Promise<void>((resolve) => waiters.add(resolve));
      if (!run) return null;
      const { stop: _, answer: __, ...shown } = run;
      return { ...shown, version };
    },
    answer(text: string) {
      if (/[\0-\x1f\x7f]/.test(text) || text.length > 4096) throw Error("Enter one line.");
      run?.answer(text);
    },
    stop: () => run?.stop(),
    close() {
      closed.abort();
      tell();
    },
  };
}
