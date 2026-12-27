import { existsSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { chmod, mkdir, open, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, extname, join, sep } from "node:path";
import * as Cache from "effect/Cache";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { codexRuntime, firstAccount, validInstanceId } from "@w-code/agents/accounts";
import {
  insidePath,
  readRegistry,
  REGISTRY,
  type Download,
  type ListedAgent,
  type RegistryAgent,
} from "@w-code/agents/registry";
import type { accountStore } from "./accounts";
import { runSetupProcess, setupMethod } from "./setupEffects";

const MAX_INDEX = 5 * 1024 * 1024;
const MAX_DOWNLOAD = 1024 * 1024 * 1024;
const TIME_LIMIT = 15 * 60_000;
const NPM = "https://registry.npmjs.org/";

/** What `agent.json` says about the installed version. It is written last, so what it names is whole. */
type Receipt = Pick<Download, "args" | "env"> & {
  version: string;
  /** The folder of this version, beside the file. */
  folder: string;
  /** The program in that folder. */
  program: string;
  /** Whether it is a script for Node.js. */
  script: boolean;
};
type Print = (text: string) => void;

const receiptOf = (root: string, id: string) => join(root, id, "agent.json");
function readReceipt(root: string, id: string): Receipt | undefined {
  try {
    return JSON.parse(readFileSync(receiptOf(root, id), "utf8"));
  } catch {
    return;
  }
}
/** The installed version of an agent of the registry and how to start it. */
export function installedAgent(root: string, id: string) {
  const receipt = readReceipt(root, id);
  if (!receipt) return;
  const { version, folder, program, script, args, env } = receipt;
  const path = join(root, id, folder, program);
  if (!existsSync(path)) return;
  // Bun would load the .env and bunfig.toml of the working folder, which is the project's.
  // Bun also puts a node shim on PATH. It reads bunfig.toml just like bun does.
  const node = script && Bun.which("node");
  const runner = !script
    ? []
    : node && !basename(dirname(node)).startsWith("bun-node-")
      ? node
      : [process.execPath, "--no-env-file", "--config=" + join(root, "bunfig.toml")];
  return { version, path, command: [runner, path].flat(), args, env };
}
export type InstalledAgent = NonNullable<ReturnType<typeof installedAgent>>;

class RegistryProblem extends Schema.TaggedError<RegistryProblem>()("RegistryProblem", {
  stage: Schema.Literals(["list", "request", "download", "unpack", "package", "install", "add"]),
  message: Schema.String,
}) {}

class RegistryIOError extends Schema.TaggedError<RegistryIOError>()("RegistryIOError", {
  operation: Schema.Literals([
    "read",
    "write",
    "create",
    "resolve",
    "chmod",
    "publish",
    "remove",
    "prune",
    "account",
    "progress",
  ]),
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message() {
    return `Failed to ${this.operation} registry data at ${this.path}.`;
  }
}

class RegistryRequestError extends Schema.TaggedError<RegistryRequestError>()("RegistryRequestError", {
  host: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message() {
    return `${this.host} could not be reached.`;
  }
}

class RegistryCommandError extends Schema.TaggedError<RegistryCommandError>()("RegistryCommandError", {
  executable: Schema.String,
  code: Schema.Number,
  cause: Schema.Defect(),
}) {
  override get message() {
    return `${this.executable} ended with code ${this.code}.`;
  }
}

/** Preserve existing Settings diagnostics at the Promise and CLI display boundaries. */
export function registryPublicError(error: unknown) {
  if (error instanceof RegistryCommandError && error.cause instanceof Error)
    return Error(`${error.executable} ended with code ${error.code}: ${error.cause.message}`, {
      cause: error,
    });
  if (error instanceof RegistryIOError) return error.cause;
  return error;
}

class MissingProgram extends Schema.TaggedError<MissingProgram>()("MissingProgram", {
  program: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message() {
    return `${this.program} is missing in the download.`;
  }
}

// Wait for pending file operations before a cancelled install removes its version folder.
const io = <A>(operation: RegistryIOError["operation"], path: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new RegistryIOError({ operation, path, cause }),
  }).pipe(Effect.uninterruptible);
const remove = (path: string) =>
  io("remove", path, () => rm(path, { recursive: true, force: true, maxRetries: 5 }));
const progress = (print: Print, path: string, text: string) =>
  Effect.try({
    try: () => print(text),
    catch: (cause) => new RegistryIOError({ operation: "progress", path, cause }),
  });

const run = Effect.fn("AgentRegistry.run")(function* (argv: string[], cwd: string, print?: Print) {
  let out = "";
  let error = "";
  const code = yield* runSetupProcess(argv, {
    cwd,
    env: process.env,
    output(text, pipe) {
      if (pipe === "stdout") out += text;
      else error += text;
      print?.(text);
    },
  });
  if (code) {
    const detail = (error.trim() || out.trim()).split("\n").slice(-5).join("\n");
    return yield* new RegistryCommandError({
      executable: basename(argv[0]),
      code,
      cause: Error(detail),
    });
  }
  return out;
});

const request = Effect.fn("AgentRegistry.request")(function* (url: string) {
  const { host, protocol } = new URL(url);
  // Keep the response in scope even when validation rejects it before opening the stream.
  const signal = yield* Effect.abortSignal;
  const response = yield* Effect.tryPromise({
    try: () => fetch(url, { signal, headers: { "accept-encoding": "identity" }, decompress: false }),
    catch: (cause) => new RegistryRequestError({ host, cause }),
  });
  const body = response.body;
  if (!response.ok || !body)
    return yield* new RegistryProblem({
      stage: "request",
      message: `${host} answered with ${response.status}.`,
    });
  if (new URL(response.url).protocol !== protocol)
    return yield* new RegistryProblem({
      stage: "request",
      message: `${host} led to an insecure address.`,
    });
  const chunks = Stream.fromReadableStream({
    evaluate: () => body,
    onError: (cause) => new RegistryRequestError({ host, cause }),
  });
  return { chunks, size: Number(response.headers.get("content-length")) || undefined };
});
const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

/** Saves a file and returns its SHA-256. */
const save = Effect.fn("AgentRegistry.save")(function* (url: string, path: string, print: Print) {
  const { chunks, size } = yield* request(url);
  const hash = new Bun.CryptoHasher("sha256");
  let read = 0;
  let told = 0;
  yield* Effect.acquireUseRelease(
    io("create", path, () => open(path, "wx", 0o600)),
    (file) =>
      Stream.runForEach(chunks, (chunk) =>
        Effect.gen(function* () {
          read += chunk.length;
          if (read > MAX_DOWNLOAD)
            return yield* new RegistryProblem({
              stage: "download",
              message: "The download is larger than 1 GB and was stopped.",
            });
          hash.update(chunk);
          yield* io("write", path, () => file.writeFile(chunk));
          if (Date.now() - told < 250) return;
          told = Date.now();
          yield* progress(print, path, `\r${megabytes(read)}${size ? ` of ${megabytes(size)}` : ""} MB`);
        }),
      ),
    (file) => io("write", path, () => file.close()),
  );
  yield* progress(print, path, `\r${megabytes(read)} MB\n`);
  return hash.digest("hex");
}, Effect.scoped);

class RegistryIndexError extends Schema.TaggedError<RegistryIndexError>()("RegistryIndexError", {
  cause: Schema.Defect(),
}) {
  override get message() {
    return "The ACP Registry answered with something else than a list of agents.";
  }
}

/** Unpacks an archive after a look at its paths. */
const unpack = Effect.fn("AgentRegistry.unpack")(function* (
  archive: string,
  format: "zip" | "tar",
  into: string,
) {
  // GNU tar, the one of Linux, reads no zip files. A Git for Windows on the PATH brings it too.
  const zip = format === "zip" && process.platform === "linux";
  const tar =
    process.platform === "win32"
      ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
      : "tar";
  const list = zip ? ["unzip", "-Z1", archive] : [tar, "-tf", archive];
  const extract = zip ? ["unzip", "-q", archive, "-d", into] : [tar, "-xf", archive, "-C", into];
  const paths = (yield* run(list, into)).split(/\r?\n/).filter((path) => path.trim());
  if (!paths.every((path) => /^\.\/?$/.test(path) || insidePath(path)))
    return yield* new RegistryProblem({
      stage: "unpack",
      message: "The archive has files that would land outside its folder.",
    });
  yield* run(extract, into);
});

/** Puts the agent into the empty folder and returns its program, as a path in it. */
const fetchAgent = Effect.fn("AgentRegistry.fetchAgent")(function* (
  { id, download }: ListedAgent,
  folder: string,
  source: (url: string) => string,
  print: Print,
) {
  if (download.type === "archive") {
    const { url, format, program, sha256 } = download;
    yield* progress(print, folder, `Downloading ${url}\n`);
    const target = join(folder, program);
    yield* io("create", dirname(target), () => mkdir(dirname(target), { recursive: true }));
    const file = format === "file" ? target : folder + ".download";
    if (format !== "file") yield* Effect.addFinalizer(() => Effect.ignore(remove(file)));
    const hash = yield* save(source(url), file, print);
    if (sha256 && hash !== sha256)
      return yield* new RegistryProblem({
        stage: "download",
        message: "The download is not the file the ACP Registry names. It was deleted.",
      });
    if (format !== "file") yield* unpack(file, format, folder);
    return program;
  }
  const { name, version } = download;
  const manifest = join(folder, "package.json");
  yield* io("write", manifest, () => Bun.write(manifest, '{ "private": true }\n'));
  const registry = source(NPM);
  yield* run(
    [
      ...[process.execPath, "add", "--exact"],
      // Its own install script may run, as with npx. Those of its dependencies may not.
      "--trust",
      ...(registry !== NPM ? [`--registry=${registry}`] : []),
      `${name}@${version}`,
    ],
    folder,
    print,
  );
  const installed = join(folder, "node_modules", name, "package.json");
  const about = yield* io("read", installed, () => Bun.file(installed).json());
  const short = name.split("/").at(-1)!;
  const commands: Record<string, unknown> =
    typeof about.bin === "string" ? { [short]: about.bin } : (about.bin ?? {});
  const names = Object.keys(commands);
  const command = [short, id, short.replace(/-acp$/, ""), ...(names.length === 1 ? names : [])].find(
    (item) => Object.hasOwn(commands, item),
  );
  const path = command && String(commands[command]);
  if (!path || !insidePath(path))
    return yield* new RegistryProblem({ stage: "package", message: `${name} has no program to start.` });
  return `node_modules/${name}/${insidePath(path)}`;
}, Effect.scoped);
const isScript = Effect.fn("AgentRegistry.isScript")(function* (path: string) {
  if (/\.[cm]?js$/.test(extname(path))) return true;
  return /^#!.*\b(node|bun)\b/.test(yield* io("read", path, () => Bun.file(path).slice(0, 200).text()));
});

const read = Effect.fn("AgentRegistry.read")(
  function* (url: string) {
    const { chunks, size = 0 } = yield* request(url);
    const bytes: Uint8Array[] = [];
    let length = 0;
    const tooLarge = new RegistryProblem({
      stage: "list",
      message: "The list of the ACP Registry is too large.",
    });
    if (size > MAX_INDEX) return yield* tooLarge;
    yield* Stream.runForEach(chunks, (chunk) => {
      length += chunk.length;
      if (length > MAX_INDEX) return Effect.fail(tooLarge);
      bytes.push(chunk);
      return Effect.void;
    });
    return yield* Effect.try({
      try: () => readRegistry(JSON.parse(Buffer.concat(bytes).toString())),
      catch: (cause) => new RegistryIndexError({ cause }),
    });
  },
  Effect.scoped,
  Effect.timeout(30_000),
);

type Options = {
  /** Has a folder for each installed agent. */
  root: string;
  accounts: ReturnType<typeof accountStore>;
  allowed: () => boolean;
  /** Where the list and the agents come from. The real addresses unless a test has its own. */
  source?: (url: string) => string;
};

const make = Effect.fn("AgentRegistry.open")(function* ({
  root,
  accounts,
  allowed,
  source = (url) => url,
}: Options) {
  const installing = new Set<string>();
  const index = yield* Cache.makeWith((_: "agents") => read(source(REGISTRY)), {
    capacity: 1,
    timeToLive: (exit) => (exit._tag === "Success" ? 5 * 60_000 : 0),
  });
  const find = Effect.fn("AgentRegistry.find")(function* (id: string) {
    const agent = (yield* Cache.get(index, "agents")).find((item) => item.id === id);
    if (!agent)
      return yield* new RegistryProblem({
        stage: "list",
        message: "The ACP Registry no longer has this agent for this computer.",
      });
    return agent;
  });

  /** Installs the version the registry has now. Threads that run stay on the folder of theirs. */
  const installVersion = Effect.fn("AgentRegistry.installVersion")(function* (
    agent: ListedAgent,
    print: Print,
  ) {
    const { id, version } = agent;
    const name = `${version}-${crypto.randomUUID().slice(0, 8)}`;
    const folder = join(root, id, name);
    const file = receiptOf(root, id);
    let published = false;
    yield* Effect.acquireRelease(
      Effect.suspend(() => {
        if (installing.has(id))
          return Effect.fail(
            new RegistryProblem({
              stage: "install",
              message: `${agent.name} is already being installed.`,
            }),
          );
        installing.add(id);
        return Effect.void;
      }),
      () =>
        Effect.sync(() => {
          installing.delete(id);
        }),
    );
    yield* Effect.addFinalizer(() => (published ? Effect.void : Effect.ignore(remove(folder))));
    yield* io("create", folder, () => mkdir(folder, { recursive: true }));
    const config = join(root, "bunfig.toml");
    yield* io("write", config, () => Bun.write(config, ""));
    const program = yield* fetchAgent(agent, folder, source, print);
    const target = join(folder, program);
    const path = yield* io("resolve", target, () => realpath(target)).pipe(
      Effect.mapError((cause) => new MissingProgram({ program, cause })),
    );
    const base = yield* io("resolve", folder, () => realpath(folder));
    if (!path.startsWith(base + sep))
      return yield* new RegistryProblem({
        stage: "install",
        message: `${program} leads out of the download.`,
      });
    if (process.platform !== "win32") yield* io("chmod", path, () => chmod(path, 0o755));
    const { args, env } = agent.download;
    const receipt: Receipt = {
      version,
      folder: name,
      program,
      script: yield* isScript(path),
      args,
      env,
    };
    const pending = file + ".new";
    yield* Effect.addFinalizer(() =>
      published ? Effect.void : Effect.ignore(io("remove", pending, () => rm(pending, { force: true }))),
    );
    yield* io("write", pending, () => Bun.write(pending, JSON.stringify(receipt, null, 2)));
    // A cancellation during rename must never remove the version the receipt now names.
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* io("publish", file, () => rename(pending, file));
        published = true;
      }),
    );
    yield* progress(print, path, `Installed ${agent.name} ${version}.\n`);
  }, Effect.scoped);

  const install = Effect.fn("AgentRegistry.install")(function* (id: string, print: Print = () => {}) {
    yield* installVersion(yield* find(id), print);
  });
  const installCodex = Effect.fn("AgentRegistry.installCodex")(function* (
    version: string,
    print: Print,
  ) {
    if (!/^\d+\.\d+\.\d+$/.test(version))
      return yield* new RegistryProblem({ stage: "install", message: "Invalid Codex release." });
    yield* installVersion(
      {
        id: codexRuntime,
        version,
        name: "Codex",
        description: "",
        download: { type: "npm", name: "@openai/codex", version, args: [], env: {} },
      },
      print,
    );
  });
  const used = (id: string) =>
    accounts
      .entries()
      .some((account) => (id === codexRuntime ? account.managedCodex : account.registry === id));
  const requestedIds = new Map<string, string | undefined>();
  const addAccount = Effect.fn("AgentRegistry.addAccount")(function* (id: string) {
    if (!allowed())
      return yield* new RegistryProblem({
        stage: "add",
        message: "ACP agents are not allowed on this computer.",
      });
    if (used(id))
      return yield* new RegistryProblem({ stage: "add", message: "This agent is already added." });
    const agent = yield* find(id);
    yield* installVersion(agent, () => {}).pipe(Effect.timeout(TIME_LIMIT));
    const names = accounts.entries().map((account) => account.name.toLowerCase());
    const { name } = agent;
    yield* io("account", id, () =>
      accounts.save(
        {
          ...firstAccount("acp"),
          requestedId: requestedIds.get(id),
          id: undefined,
          name: names.includes(name.toLowerCase()) ? `${name} (ACP)` : name,
          enabled: true,
        },
        id,
      ),
    );
  });

  // Share an in-flight installation only. A later request rechecks permissions and account state.
  const additions = yield* Cache.make({ lookup: addAccount, capacity: Infinity, timeToLive: 0 });
  const add = Effect.fn("AgentRegistry.add")(function* (id: string, requestedId?: string) {
    if (requestedId != null && (typeof requestedId !== "string" || !validInstanceId(requestedId)))
      return yield* new RegistryProblem({ stage: "add", message: "Invalid instance ID." });
    const owner = !requestedIds.has(id);
    if (owner) requestedIds.set(id, requestedId ?? undefined);
    yield* Cache.get(additions, id).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (owner) requestedIds.delete(id);
        }),
      ),
    );
  });

  /** Snapshot candidates synchronously so a new install can't start between a check and a scan. */
  const prune = Effect.fn("AgentRegistry.prune")(function* () {
    const doomed: string[] = [];
    yield* Effect.try({
      try: () => {
        for (const id of readdirSync(root, { withFileTypes: true })) {
          if (!id.isDirectory() || installing.has(id.name)) continue;
          const kept = used(id.name) ? readReceipt(root, id.name)?.folder : undefined;
          const inside = readdirSync(join(root, id.name), { withFileTypes: true });
          if (!kept && inside.some(({ name }) => name === "agent.json"))
            unlinkSync(receiptOf(root, id.name));
          for (const { name } of inside)
            if (name !== kept && name !== "agent.json") doomed.push(join(root, id.name, name));
        }
      },
      catch: (cause) => new RegistryIOError({ operation: "prune", path: root, cause }),
    }).pipe(Effect.ignore);
    // Missing or busy files are tried again next time. Finish candidates from a partial scan too.
    yield* Effect.forEach(doomed, (path) => Effect.ignore(remove(path)), {
      concurrency: "unbounded",
      discard: true,
    });
  });
  const list = Effect.fn("AgentRegistry.list")(function* () {
    const agents = yield* Cache.get(index, "agents");
    const adding = new Set(yield* Cache.keys(additions));
    return agents.map(({ download: _, ...agent }): RegistryAgent => ({
      ...agent,
      added: used(agent.id),
      adding: adding.has(agent.id),
    }));
  });
  return { find, install, installCodex, list, add, prune };
});

/** Promise boundary for Settings. CLI commands compose the same operations directly. */
export function agentRegistry(options: Options) {
  const closed = new AbortController();
  const { find, install, installCodex, list, add, prune } = Effect.runSync(make(options));
  const boundary = { signal: closed.signal, error: registryPublicError };
  Effect.runFork(prune());
  return {
    installCodex,
    installed: (id: string) => installedAgent(options.root, id),
    find: setupMethod(find, boundary),
    install: Object.assign(
      (id: string, signal: AbortSignal, print?: Print) => {
        const cancellation = AbortSignal.any([closed.signal, signal]);
        if (cancellation.aborted) return Promise.reject<void>(cancellation.reason);
        return Effect.runPromise(install(id, print), { signal: cancellation }).catch((error) => {
          cancellation.throwIfAborted();
          throw registryPublicError(error);
        });
      },
      { effect: install },
    ),
    prune: setupMethod(prune),
    list: setupMethod(list, boundary),
    add: setupMethod(add, boundary),
    close: () => closed.abort(),
  };
}
export type AgentRegistry = ReturnType<typeof agentRegistry>;
