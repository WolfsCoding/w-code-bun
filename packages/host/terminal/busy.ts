import { dlopen, ptr } from "bun:ffi";
import { basename, join } from "node:path";

type Listed = { pid: number; parent: number; name: string };

/** Every process of this computer. Asked while a window waits to close, so without PowerShell. */
function listed(): Listed[] {
  if (process.platform !== "win32") {
    const { stdout } = Bun.spawnSync(["ps", "-axo", "pid=,ppid=,comm="]);
    return stdout
      .toString()
      .split("\n")
      .flatMap((line) => {
        const [, pid, parent, name] = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line) ?? [];
        // A login shell has a dash before its name.
        return name ? [{ pid: +pid, parent: +parent, name: basename(name).replace(/^-/, "") }] : [];
      });
  }
  const kernel = dlopen("kernel32.dll", {
    CreateToolhelp32Snapshot: { args: ["u32", "u32"], returns: "ptr" },
    Process32FirstW: { args: ["ptr", "ptr"], returns: "i32" },
    Process32NextW: { args: ["ptr", "ptr"], returns: "i32" },
    CloseHandle: { args: ["ptr"], returns: "i32" },
  });
  const { symbols } = kernel;
  const all: Listed[] = [];
  const entry = Buffer.alloc(568); // PROCESSENTRY32W
  entry.writeUInt32LE(entry.length, 0);
  const snapshot = symbols.CreateToolhelp32Snapshot(2 /* TH32CS_SNAPPROCESS */, 0);
  let more = symbols.Process32FirstW(snapshot, ptr(entry));
  while (more) {
    const name = entry.toString("utf16le", 44, 564);
    all.push({
      pid: entry.readUInt32LE(8),
      parent: entry.readUInt32LE(32),
      name: name.slice(0, name.indexOf("\0")).toLowerCase(),
    });
    more = symbols.Process32NextW(snapshot, ptr(entry));
  }
  symbols.CloseHandle(snapshot);
  kernel.close();
  return all;
}

/**
 * Windows loses the parent of what Git Bash starts, unless that is a Windows program. Git's own `ps`
 * still knows it, so `output` of that puts the process under its shell again.
 */
export function withGitParents(all: Listed[], output: string) {
  const rows = [...output.matchAll(/^\w?\s+(\d+)\s+(\d+)\s+\d+\s+(\d+)\s/gm)].map((row) =>
    row.map(Number),
  );
  const windowsPid = new Map(rows.map(([, pid, , windows]) => [pid, windows]));
  const parents = new Map(rows.map(([, , parent, windows]) => [windows, windowsPid.get(parent)]));
  return all.map((item) => ({ ...item, parent: parents.get(item.pid) ?? item.parent }));
}

/** Git Bash and WSL start themselves a second time, and the second one is the shell. */
const doubled = ["bash.exe", "wsl.exe"];

export function runsProgram(all: Listed[], shell: number) {
  const name = all.find(({ pid }) => pid === shell)?.name;
  const seen = new Set<number>();
  const busy = (parent: number): boolean => {
    if (seen.has(parent)) return false;
    seen.add(parent);
    return all.some((child) => {
      if (child.parent !== parent || child.name === "conhost.exe") return false;
      return child.name === name && doubled.includes(name) ? busy(child.pid) : true;
    });
  };
  return name !== undefined && busy(shell);
}

/** How many of these shells run a program. `gitBash` is the path of Git's bin/bash.exe. */
export function busyShells(shells: number[], gitBash?: string) {
  if (!shells.length) return 0;
  let all = listed();
  if (gitBash && all.some(({ pid, name }) => shells.includes(pid) && name === "bash.exe")) {
    const ps = join(gitBash, "../../usr/bin/ps.exe");
    const { stdout } = Bun.spawnSync([ps, "-e"], { windowsHide: true, timeout: 2000 });
    all = withGitParents(all, stdout.toString());
  }
  return shells.filter((shell) => runsProgram(all, shell)).length;
}
