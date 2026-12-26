import { existsSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { chmod, mkdir, open, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, extname, join, sep } from "node:path";
import { firstAccount } from "@w-code/agents/accounts";
import { stopProcess } from "@w-code/agents/process";
import {
  insidePath,
  readRegistry,
  REGISTRY,
  type Download,
  type ListedAgent,
  type RegistryAgent,
} from "@w-code/agents/registry";
import type { accountStore } from "./accounts";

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
  const runner = script
    ? (Bun.which("node") ?? [process.execPath, "--no-env-file", `--config=${join(root, "bunfig.toml")}`])
    : [];
  return { version, path, command: [runner, path].flat(), args, env };
}
export type InstalledAgent = NonNullable<ReturnType<typeof installedAgent>>;

async function run(argv: string[], cwd: string, signal: AbortSignal, print: Print = () => {}) {
  signal.throwIfAborted();
  const child = Bun.spawn(argv, {
    cwd,
    env: process.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stop = () => stopProcess(child);
  signal.addEventListener("abort", stop, { once: true });
  async function read(stream: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder();
    let all = "";
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      all += text;
      print(text);
    }
    return all;
  }
  const [out, error, code] = await Promise.all([read(child.stdout), read(child.stderr), child.exited]);
  signal.removeEventListener("abort", stop);
  signal.throwIfAborted();
  if (code) {
    const detail = (error.trim() || out.trim()).split("\n").slice(-5).join("\n");
    throw Error(`${basename(argv[0])} ended with code ${code}: ${detail}`);
  }
  return out;
}

async function request(url: string, signal: AbortSignal) {
  const { host, protocol } = new URL(url);
  // The bytes as they are on the server, which is what a checksum is about.
  const headers = { "accept-encoding": "identity" };
  const response = await fetch(url, { signal, headers, decompress: false }).catch((error: Error) => {
    signal.throwIfAborted();
    throw Error(`${host} could not be reached.`, { cause: error });
  });
  if (!response.ok || !response.body) throw Error(`${host} answered with ${response.status}.`);
  if (new URL(response.url).protocol !== protocol) throw Error(`${host} led to an insecure address.`);
  return { body: response.body, size: Number(response.headers.get("content-length")) || undefined };
}
const megabytes = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
/** Saves a file and returns its SHA-256. */
async function save(url: string, path: string, signal: AbortSignal, print: Print) {
  const { body, size } = await request(url, signal);
  const hash = new Bun.CryptoHasher("sha256");
  const file = await open(path, "wx", 0o600);
  let read = 0;
  let told = 0;
  try {
    for await (const chunk of body) {
      read += chunk.length;
      if (read > MAX_DOWNLOAD) throw Error("The download is larger than 1 GB and was stopped.");
      hash.update(chunk);
      await file.writeFile(chunk);
      if (Date.now() - told < 250) continue;
      told = Date.now();
      print(`\r${megabytes(read)}${size ? ` of ${megabytes(size)}` : ""} MB`);
    }
  } finally {
    await file.close();
  }
  print(`\r${megabytes(read)} MB\n`);
  return hash.digest("hex");
}

/** Unpacks an archive after a look at its paths. */
async function unpack(archive: string, format: "zip" | "tar", into: string, signal: AbortSignal) {
  // GNU tar, the one of Linux, reads no zip files. A Git for Windows on the PATH brings it too.
  const zip = format === "zip" && process.platform === "linux";
  const tar =
    process.platform === "win32"
      ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
      : "tar";
  const list = zip ? ["unzip", "-Z1", archive] : [tar, "-tf", archive];
  const extract = zip ? ["unzip", "-q", archive, "-d", into] : [tar, "-xf", archive, "-C", into];
  const paths = (await run(list, into, signal)).split(/\r?\n/).filter((path) => path.trim());
  if (!paths.every((path) => /^\.\/?$/.test(path) || insidePath(path)))
    throw Error("The archive has files that would land outside its folder.");
  await run(extract, into, signal);
}

/** Puts the agent into the empty folder and returns its program, as a path in it. */
async function fetchAgent(
  { id, download }: ListedAgent,
  folder: string,
  source: (url: string) => string,
  signal: AbortSignal,
  print: Print,
) {
  if (download.type === "archive") {
    const { url, format, program, sha256 } = download;
    print(`Downloading ${url}\n`);
    const target = join(folder, program);
    await mkdir(dirname(target), { recursive: true });
    const file = format === "file" ? target : folder + ".download";
    try {
      const hash = await save(source(url), file, signal, print);
      if (sha256 && hash !== sha256)
        throw Error("The download is not the file the ACP Registry names. It was deleted.");
      if (format !== "file") await unpack(file, format, folder, signal);
    } finally {
      if (format !== "file") await rm(file, { force: true });
    }
    return program;
  }
  const { name, version } = download;
  await Bun.write(join(folder, "package.json"), '{ "private": true }\n');
  const registry = source(NPM);
  await run(
    [
      ...[process.execPath, "add", "--exact"],
      // Its own install script may run, as with npx. Those of its dependencies may not.
      "--trust",
      ...(registry !== NPM ? [`--registry=${registry}`] : []),
      `${name}@${version}`,
    ],
    folder,
    signal,
    print,
  );
  const about = await Bun.file(join(folder, "node_modules", name, "package.json")).json();
  const short = name.split("/").at(-1)!;
  const commands: Record<string, unknown> =
    typeof about.bin === "string" ? { [short]: about.bin } : (about.bin ?? {});
  const names = Object.keys(commands);
  const command = [short, id, short.replace(/-acp$/, ""), ...(names.length === 1 ? names : [])].find(
    (item) => Object.hasOwn(commands, item),
  );
  const path = command && String(commands[command]);
  if (!path || !insidePath(path)) throw Error(`${name} has no program to start.`);
  return `node_modules/${name}/${insidePath(path)}`;
}
async function isScript(path: string) {
  if (/\.[cm]?js$/.test(extname(path))) return true;
  return /^#!.*\b(node|bun)\b/.test(await Bun.file(path).slice(0, 200).text());
}

/** The agents of the ACP Registry: lists them, and installs one into a folder of its own. */
export function agentRegistry({
  root,
  accounts,
  allowed,
  source = (url) => url,
}: {
  /** Has a folder for each installed agent. */
  root: string;
  accounts: ReturnType<typeof accountStore>;
  allowed: () => boolean;
  /** Where the list and the agents come from. The real addresses unless a test has its own. */
  source?: (url: string) => string;
}) {
  const closed = new AbortController();
  const adding = new Map<string, Promise<void>>();
  const installing = new Set<string>();
  let index: { time: number; agents: Promise<ListedAgent[]> } | undefined;

  async function read() {
    const signal = AbortSignal.any([closed.signal, AbortSignal.timeout(30000)]);
    const { body, size = 0 } = await request(source(REGISTRY), signal);
    const chunks: Uint8Array[] = [];
    let length = size;
    if (length <= MAX_INDEX) {
      length = 0;
      for await (const chunk of body) {
        length += chunk.length;
        if (length > MAX_INDEX) break;
        chunks.push(chunk);
      }
    }
    if (length > MAX_INDEX) throw Error("The list of the ACP Registry is too large.");
    return readRegistry(JSON.parse(Buffer.concat(chunks).toString()));
  }
  function list() {
    if (index && Date.now() - index.time < 5 * 60_000) return index.agents;
    const next = { time: Date.now(), agents: read() };
    index = next;
    next.agents.catch(() => {
      if (index === next) index = undefined;
    });
    return next.agents;
  }
  async function find(id: string) {
    const agent = (await list()).find((item) => item.id === id);
    if (!agent) throw Error("The ACP Registry no longer has this agent for this computer.");
    return agent;
  }

  /** Installs the version the registry has now. Threads that run stay on the folder of theirs. */
  async function install(id: string, signal: AbortSignal, print: Print = () => {}) {
    const agent = await find(id);
    if (installing.has(id)) throw Error(`${agent.name} is already being installed.`);
    installing.add(id);
    const name = `${agent.version}-${crypto.randomUUID().slice(0, 8)}`;
    const folder = join(root, id, name);
    try {
      await mkdir(folder, { recursive: true });
      await Bun.write(join(root, "bunfig.toml"), "");
      const program = await fetchAgent(agent, folder, source, signal, print);
      const path = await realpath(join(folder, program)).catch(() => {
        throw Error(`${program} is missing in the download.`);
      });
      if (!path.startsWith((await realpath(folder)) + sep))
        throw Error(`${program} leads out of the download.`);
      if (process.platform !== "win32") await chmod(path, 0o755);
      signal.throwIfAborted();
      const { args, env } = agent.download;
      const { version } = agent;
      const receipt: Receipt = {
        version,
        folder: name,
        program,
        script: await isScript(path),
        args,
        env,
      };
      const file = receiptOf(root, id);
      await Bun.write(file + ".new", JSON.stringify(receipt, null, 2));
      await rename(file + ".new", file);
      print(`Installed ${agent.name} ${version}.\n`);
    } catch (error) {
      await rm(folder, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
      throw error;
    } finally {
      installing.delete(id);
    }
  }
  const used = (id: string) => accounts.entries().some((account) => account.registry === id);
  async function add(id: string) {
    if (!allowed()) throw Error("ACP agents are not allowed on this computer.");
    if (used(id)) throw Error("This agent is already added.");
    const { name } = await find(id);
    await install(id, AbortSignal.any([closed.signal, AbortSignal.timeout(TIME_LIMIT)]));
    const names = accounts.entries().map((account) => account.name.toLowerCase());
    await accounts.save(
      {
        ...firstAccount("acp"),
        id: undefined,
        name: names.includes(name.toLowerCase()) ? `${name} (ACP)` : name,
        enabled: true,
      },
      id,
    );
  }

  /** Deletes what no account and no new turn uses: other versions, and agents that were removed. */
  async function prune() {
    const doomed: string[] = [];
    try {
      for (const id of readdirSync(root, { withFileTypes: true })) {
        if (!id.isDirectory() || installing.has(id.name)) continue;
        const kept = used(id.name) ? readReceipt(root, id.name)?.folder : undefined;
        const inside = readdirSync(join(root, id.name), { withFileTypes: true });
        if (!kept && inside.some(({ name }) => name === "agent.json"))
          unlinkSync(receiptOf(root, id.name));
        for (const { name } of inside)
          if (name !== kept && name !== "agent.json") doomed.push(join(root, id.name, name));
      }
    } catch {
      // Nothing was installed yet, or a file is in use. The next start tries again.
    }
    await Promise.allSettled(
      doomed.map((path) => rm(path, { recursive: true, force: true, maxRetries: 5 })),
    );
  }
  void prune();

  return {
    installed: (id: string) => installedAgent(root, id),
    find,
    install,
    prune,
    list: async (): Promise<RegistryAgent[]> =>
      (await list()).map(({ download: _, ...agent }) => ({
        ...agent,
        added: used(agent.id),
        adding: adding.has(agent.id),
      })),
    /** Installs an agent and makes an account from it. A second call waits for the first one. */
    add(id: string) {
      const running = adding.get(id) ?? add(id).finally(() => adding.delete(id));
      adding.set(id, running);
      return running;
    },
    close: () => closed.abort(),
  };
}
export type AgentRegistry = ReturnType<typeof agentRegistry>;
