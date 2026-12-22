import { dlopen } from "bun:ffi";

const continuous = 0x80000000;
const systemRequired = 0x00000001;

function inhibit(): () => void {
  if (process.platform === "win32") {
    const { symbols } = dlopen("kernel32.dll", {
      SetThreadExecutionState: { args: ["u32"], returns: "u32" },
    });
    symbols.SetThreadExecutionState(continuous | systemRequired);
    return () => symbols.SetThreadExecutionState(continuous);
  }
  const command =
    process.platform === "darwin"
      ? ["caffeinate", "-i", "-w", String(process.pid)]
      : ["systemd-inhibit", "--what=idle:sleep", "--who=W Code", "--why=Agents are working", "cat"];
  // The pipe closes with this process, so an inhibitor never outlives a crash.
  const child = Bun.spawn(command, { stdin: "pipe", stdout: "ignore", stderr: "ignore" });
  return () => child.kill();
}

let holds = 0;
let release: (() => void) | undefined;
/** Keeps the computer awake until every returned release function has run. */
export function keepAwake() {
  if (!holds++) {
    try {
      release = inhibit();
    } catch {
      // Agents still run on a system without a sleep inhibitor.
    }
  }
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    if (--holds) return;
    release?.();
    release = undefined;
  };
}
