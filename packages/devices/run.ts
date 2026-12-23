export type Output = { code: number; stdout: Buffer; stderr: string };
/** With `leaving` the program outlives W Code, and nothing reads what it prints. */
export type RunOptions = { timeout?: number; leaving?: boolean };
export type Run = (command: string[], options?: RunOptions) => Promise<Output>;

/** Runs a program without a window and without a shell. */
export const run: Run = async (command, { timeout = 20000, leaving } = {}) => {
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
    stdin: "ignore",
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
/** What a running device can do, whichever tool drives it. */
export type Driver = {
  screenshot: () => Promise<Buffer>;
  act: (action: import(".").DeviceAction) => Promise<unknown>;
  detail: () => Promise<import(".").DeviceDetail>;
  /** The elements on the screen as text. */
  tree: () => Promise<string>;
  stop: (options?: RunOptions) => Promise<unknown>;
};
/** A listed device. One that is off has no driver. */
export type Found = import(".").Device & { driver?: Driver };
export type Listing = { devices: Found[]; missing?: string };
