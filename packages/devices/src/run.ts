export type Output = { code: number; stdout: Buffer; stderr: string };
/** With `leaving` the program outlives W Code, and nothing reads what it prints. */
export type RunOptions = { timeout?: number; leaving?: boolean; stdin?: Uint8Array };
export type Run = (command: string[], options?: RunOptions) => Promise<Output>;

/** Runs a program without a window and without a shell. */
export const run: Run = async (command, { timeout = 20000, leaving, stdin } = {}) => {
  if (leaving) {
    const child = Bun.spawn(command, {
      stdio: ["ignore", "ignore", "ignore"],
      env: process.env,
      windowsHide: true,
      detached: true,
    });
    child.unref();
    return { code: await child.exited, stdout: Buffer.alloc(0), stderr: "" };
  }
  const child = Bun.spawn(command, {
    stdin: stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
    windowsHide: true,
    timeout,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (child.signalCode) throw Error("The device did not answer in time.");
  return { code, stdout: Buffer.from(stdout), stderr };
};

/** A program that goes on running. `ended` answers with why it ended. */
export type Started = { ended: Promise<string>; stop: () => void };
export function start(command: string[], stdin?: Uint8Array): Started {
  const child = Bun.spawn(command, {
    stdin: stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
    windowsHide: true,
  });
  const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return {
    ended: output.then(([stdout, stderr]) =>
      reason({ code: 1, stdout: Buffer.from(stdout), stderr }, "It ended without saying why."),
    ),
    stop: () => child.kill(),
  };
}

/** The programs for devices that a machine has. */
export type Tools = { adb?: string; emulator?: string; serveSim?: string };
/** The computer that has the devices: this one in local.ts, or another one in ssh.ts. */
export type Machine = {
  run: Run;
  start: (command: string[]) => Started;
  /** A loopback port here that leads to the given one over there. */
  forward: (port: number) => Promise<{ port: number; stop: () => void }>;
  /** Where a file of this computer is over there. */
  place: (file: string) => Promise<string>;
  isLocal?: () => Promise<boolean>;
  probe: () => Promise<{ platform: NodeJS.Platform; tools: Tools }>;
  /** Whether an adb server runs over there already. */
  adbRuns: () => Promise<boolean>;
  /**
   * Starts a program that goes on when W Code closes, and returns how to end it. `ended` hears
   * what it said last.
   */
  launch: (command: string[], ended: (said: string) => void) => () => void;
};

/** The line that says what went wrong. A Java error is followed by its stack. */
export function reason({ stdout, stderr }: Output, fallback: string) {
  const lines = (stderr.trim() || stdout.toString().trim()).split(/\r?\n/);
  const line = (lines.find((item) => /exception|error|denied/i.test(item)) ?? lines.at(-1))?.trim();
  return line ? line.replace(/^(?:adb(?:\.exe)?|error): (?:error: )?/, "").slice(0, 300) : fallback;
}
/** Runs a tool that has to succeed and returns what it printed. */
export async function need(run: Run, command: string[], options?: RunOptions) {
  const output = await run(command, options);
  if (output.code) throw Error(reason(output, "The device refused this."));
  return output.stdout;
}

export type Viewer = {
  chunk: (kind: keyof typeof import(".").videoChunks, data: Uint8Array) => void;
  ended: () => void;
};
/** What a running device can do, whichever tool drives it. */
export type Driver = {
  screenshot: () => Promise<Buffer>;
  /** Sends live video until the returned function is called. */
  watch?: (viewer: Viewer) => Promise<() => void>;
  act: (action: import(".").DeviceAction) => Promise<unknown>;
  detail: () => Promise<import(".").DeviceDetail>;
  /** The elements on the screen as text. */
  tree: () => Promise<string>;
  stop: (options?: RunOptions) => Promise<unknown>;
  /** Ends what W Code runs on or for the device. Its commands start before the first wait. */
  close?: () => unknown;
};
/** A listed device. One that is off has no driver. */
export type Found = import(".").Device & { driver?: Driver };
export type Listing = { devices: Found[]; missing?: string };
