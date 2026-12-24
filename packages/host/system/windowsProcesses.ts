import { dlopen } from "bun:ffi";

const SNAPSHOT_PROCESSES = 0x2;
const QUERY_LIMITED_INFORMATION = 0x1000;
const INVALID_HANDLE = -1n;
const FILETIME_EPOCH = 11644473600000;

const open = () =>
  dlopen("kernel32.dll", {
    CreateToolhelp32Snapshot: { args: ["u32", "u32"], returns: "i64" },
    Process32FirstW: { args: ["i64", "ptr"], returns: "i32" },
    Process32NextW: { args: ["i64", "ptr"], returns: "i32" },
    OpenProcess: { args: ["u32", "i32", "u32"], returns: "i64" },
    GetProcessTimes: { args: ["i64", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    K32GetProcessMemoryInfo: { args: ["i64", "ptr", "u32"], returns: "i32" },
    CloseHandle: { args: ["i64"], returns: "i32" },
  }).symbols;
let library: ReturnType<typeof open> | undefined;

/** Every process by its number, its parent's number and the name of its program. */
export function allProcesses() {
  const kernel = (library ??= open());
  const snapshot = kernel.CreateToolhelp32Snapshot(SNAPSHOT_PROCESSES, 0);
  if (snapshot === INVALID_HANDLE) throw Error("No process list");
  try {
    // PROCESSENTRY32W on 64-bit Windows.
    const entry = Buffer.alloc(568);
    entry.writeUInt32LE(entry.length, 0);
    const found: { pid: number; parent: number; name: string }[] = [];
    for (
      let more = kernel.Process32FirstW(snapshot, entry);
      more;
      more = kernel.Process32NextW(snapshot, entry)
    )
      found.push({
        pid: entry.readUInt32LE(8),
        parent: entry.readUInt32LE(32),
        name: entry.toString("utf16le", 44, 564).split("\0", 1)[0],
      });
    return found;
  } finally {
    kernel.CloseHandle(snapshot);
  }
}

/** When a process started, the processor time it used, both in milliseconds, and its memory. */
export function processUse(pid: number) {
  const kernel = (library ??= open());
  const handle = kernel.OpenProcess(QUERY_LIMITED_INFORMATION, 0, pid);
  if (!handle) return;
  try {
    // Four FILETIMEs: creation, exit, kernel and user, in units of 100 ns.
    const times = new BigUint64Array(4);
    const at = (index: number) => times.subarray(index, index + 1);
    if (!kernel.GetProcessTimes(handle, at(0), at(1), at(2), at(3))) return;
    // PROCESS_MEMORY_COUNTERS on 64-bit Windows.
    const memory = Buffer.alloc(72);
    if (!kernel.K32GetProcessMemoryInfo(handle, memory, memory.length)) return;
    return {
      started: Number(times[0]) / 10000 - FILETIME_EPOCH,
      used: Number(times[2] + times[3]) / 10000,
      memory: Number(memory.readBigUInt64LE(16)),
    };
  } finally {
    kernel.CloseHandle(handle);
  }
}
