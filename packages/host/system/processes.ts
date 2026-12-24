import { cpus } from "node:os";
import { basename } from "node:path";
import { commandFor } from "../../agents/process";
import type { ProcessInfo } from "../../diagnostics";

/** A process of this computer. A command line is never read, as it can hold a prompt or a token. */
type Listed = {
  pid: number;
  parent: number;
  name: string;
  memory: number;
  /** In percent of all cores. */
  cpu: number;
  started?: number;
};

// Two looks at every process, and how long lay between them. Times count in 100 ns.
const WINDOWS = `
$ErrorActionPreference = 'Stop'
$query = 'SELECT ProcessId,ParentProcessId,Name,WorkingSetSize,KernelModeTime,UserModeTime,CreationDate FROM Win32_Process'
$watch = [Diagnostics.Stopwatch]::StartNew()
$before = @{}
foreach ($p in Get-CimInstance -Query $query) { $before[$p.ProcessId] = $p.KernelModeTime + $p.UserModeTime }
$start = $watch.ElapsedTicks
Start-Sleep -Milliseconds 400
$all = Get-CimInstance -Query $query
$span = [Math]::Max(1, ($watch.ElapsedTicks - $start) * 1e7 / [Diagnostics.Stopwatch]::Frequency)
foreach ($p in $all) {
  $used = 0
  if ($before.ContainsKey($p.ProcessId)) { $used = [Math]::Max(0, $p.KernelModeTime + $p.UserModeTime - $before[$p.ProcessId]) }
  $started = 0
  if ($p.CreationDate) { $started = $p.CreationDate.Ticks }
  $share = [long]($used * 1000000 / $span)
  "$($p.ProcessId) $($p.ParentProcessId) $($p.WorkingSetSize) $share $started $($p.Name)"
}`;

async function output(command: string[]) {
  const child = Bun.spawn(command, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
    timeout: 10000,
  });
  const text = await new Response(child.stdout).text();
  return { pid: child.pid, text, ok: (await child.exited) === 0 };
}

async function listed(): Promise<{ all: Listed[]; self: number }> {
  const cores = cpus().length || 1;
  if (process.platform === "win32") {
    const { pid, text, ok } = await output([
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      WINDOWS,
    ]);
    if (!ok) throw Error("No process list");
    const all = text.split(/\r?\n/).flatMap((line) => {
      const [, pid, parent, memory, share, started, name] =
        /^(\d+) (\d+) (\d+) (\d+) (\d+) (.+)$/.exec(line) ?? [];
      if (!name) return [];
      return [
        {
          pid: Number(pid),
          parent: Number(parent),
          name,
          memory: Number(memory),
          cpu: Number(share) / 10000 / cores,
          started: Number(started),
        },
      ];
    });
    return { all, self: pid };
  }
  const { pid, text, ok } = await output(["ps", "-axo", "pid=,ppid=,rss=,pcpu=,comm="]);
  if (!ok) throw Error("No process list");
  const all = text.split("\n").flatMap((line) => {
    const [, pid, parent, memory, cpu, name] =
      /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.,]+)\s+(.+)$/.exec(line) ?? [];
    if (!name) return [];
    return [
      {
        pid: Number(pid),
        parent: Number(parent),
        name: basename(name),
        memory: Number(memory) * 1024,
        cpu: Number(cpu.replace(",", ".")) / cores,
      },
    ];
  });
  return { all, self: pid };
}

/** The process `root` and all it started, parents before their children. `without` is left out. */
export function processTree(all: Listed[], root: number, without?: number): ProcessInfo[] {
  const children = Map.groupBy(all, (item) => item.parent);
  const tree: ProcessInfo[] = [];
  const seen = new Set<number>();
  function visit({ pid, name, cpu, memory, started = 0 }: Listed, depth: number) {
    if (seen.has(pid) || pid === without) return;
    seen.add(pid);
    tree.push({ pid, name: name.slice(0, 60), depth, cpu, memory });
    // Windows gives the number of an ended process to a new one, whose "children" are older.
    for (const child of children.get(pid) ?? [])
      if ((child.started ?? 0) >= started) visit(child, depth + 1);
  }
  const start = all.find((item) => item.pid === root);
  if (start) visit(start, 0);
  return tree;
}

export async function appProcesses() {
  const { all, self } = await listed();
  return processTree(all, process.pid, self);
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
