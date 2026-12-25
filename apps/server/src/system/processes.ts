import { cpus } from "node:os";
import { basename } from "node:path";
import { commandFor } from "@w-code/agents/process";
import type { ProcessInfo } from "@w-code/diagnostics";
import { allProcesses, processUse } from "./windowsProcesses";

/** A process of this computer. A command line is never read, as it can hold a prompt or a token. */
type Listed = Omit<ProcessInfo, "depth" | "stoppable"> & { parent: number };
type Look = {
  at: number;
  /** The app and all it started. */
  tree: ProcessInfo[];
  /** Processor time so far in milliseconds, where the system does not tell the current share. */
  used: Map<string, number>;
};

async function output(command: string[], env?: Record<string, string>) {
  const child = Bun.spawn(command, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
    timeout: 10000,
    env: { ...process.env, ...env },
  });
  const text = await new Response(child.stdout).text();
  return { pid: child.pid, text, ok: (await child.exited) === 0 };
}

const key = ({ pid, started }: { pid: number; started: number }) => pid + " " + started;

function lookOnWindows(cores: number, before?: Look): Look {
  const all = allProcesses();
  const children = Map.groupBy(all, (item) => item.parent);
  const mine = all.filter((item) => item.pid === process.pid);
  for (const { pid } of mine)
    for (const child of children.get(pid) ?? []) if (!mine.includes(child)) mine.push(child);
  const at = performance.now();
  const used = new Map<string, number>();
  const listed = mine.flatMap((item): Listed[] => {
    const use = processUse(item.pid);
    if (!use) return [];
    const { started, memory } = use;
    const id = key({ pid: item.pid, started });
    used.set(id, use.used);
    const share = before ? (use.used - (before.used.get(id) ?? 0)) / (at - before.at) : 0;
    const cpu = (share / cores) * 100;
    return [{ ...item, started, memory, cpu }];
  });
  return { at, used, tree: processTree(listed, process.pid) };
}

/** Reads the answer of `ps` for the columns below. */
export const parsePs = (text: string, cores: number) =>
  text.split("\n").flatMap((line): Listed[] => {
    const [, pid, parent, memory, cpu, started, name] =
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.+)$/.exec(line) ?? [];
    if (!name) return [];
    return [
      {
        pid: Number(pid),
        parent: Number(parent),
        name: basename(name),
        memory: Number(memory) * 1024,
        cpu: Number(cpu) / cores,
        started: Date.parse(started),
      },
    ];
  });

/** One look at the app's processes. On Windows, processor use is what was used since the look before. */
export async function look(before?: Look): Promise<Look> {
  const cores = cpus().length || 1;
  if (process.platform === "win32") return lookOnWindows(cores, before);
  const { pid, text, ok } = await output(["ps", "-axo", "pid=,ppid=,rss=,pcpu=,lstart=,comm="], {
    LC_ALL: "C",
  });
  if (!ok) throw Error("No process list");
  const tree = processTree(parsePs(text, cores), process.pid, pid);
  return { at: performance.now(), used: new Map(), tree };
}

/** The process at `index` and all under it. */
function branch<Item extends { depth: number }>(tree: Item[], index: number) {
  const end = tree.findIndex((item, i) => i > index && item.depth <= tree[index].depth);
  return tree.slice(index, end < 0 ? undefined : end);
}
/** The processes of the app's own window. Without them there is no page to work in. */
const ownWindow = /^(msedgewebview2|webkit)/i;

/** The process `root` and all it started, parents before their children. `without` is left out. */
export function processTree(all: Listed[], root: number, without?: number): ProcessInfo[] {
  const children = Map.groupBy(all, (item) => item.parent);
  const tree: Omit<ProcessInfo, "stoppable">[] = [];
  const seen = new Set<number>();
  function visit({ pid, name, cpu, memory, started }: Listed, depth: number) {
    if (seen.has(pid) || pid === without) return;
    seen.add(pid);
    tree.push({ pid, name: name.slice(0, 60), depth, cpu, memory, started });
    // Windows gives the number of an ended process to a new one, whose "children" are older.
    for (const child of children.get(pid) ?? []) if (child.started >= started) visit(child, depth + 1);
  }
  const start = all.find((item) => item.pid === root);
  if (start) visit(start, 0);
  return tree.map((item, index) => ({
    ...item,
    stoppable: index > 0 && !branch(tree, index).some(({ name }) => ownWindow.test(name)),
  }));
}

export async function appProcesses() {
  const first = await look();
  if (process.platform !== "win32") return first.tree;
  await Bun.sleep(400);
  return (await look(first)).tree;
}

/**
 * Ends a process the app started and all under it. The number alone could by now belong to a
 * stranger, so it has to be under the app still and to have started when the caller saw it start.
 */
export async function endProcess(pid: number, started: number) {
  const { tree } = await look();
  // The start `ps` works out can differ by a second between two calls.
  const slack = process.platform === "win32" ? 0 : 1500;
  const index = tree.findIndex((item) => item.pid === pid && Math.abs(item.started - started) <= slack);
  if (index < 0) throw Error("This process has already ended.");
  if (!tree[index].stoppable) throw Error("W Code itself runs in this process.");
  for (const item of branch(tree, index)) {
    try {
      process.kill(item.pid, "SIGKILL");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH"))
        throw Error("The system did not let W Code stop this process.");
    }
  }
}

/** The versions of the tools W Code runs, for those that answer. */
export async function toolVersions(): Promise<[string, string][]> {
  const tools = { Codex: "codex", "Claude Code": "claude", Git: "git" };
  const found = await Promise.all(
    Object.entries(tools).map(async ([name, binary]): Promise<[string, string] | undefined> => {
      const path = Bun.which(binary);
      if (!path) return;
      const answer = await output(commandFor(path, ["--version"])).catch(() => undefined);
      const version = answer?.text.match(/\d+\.\d+[\w.-]{0,40}/)?.[0];
      return [name, version ?? "(unknown version)"];
    }),
  );
  return found.filter((tool) => tool !== undefined);
}
