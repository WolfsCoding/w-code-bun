import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { bunPath, type Toolchain } from "./toolchain";
import { run, start, type Machine } from "./run";

type Options = {
  tools?: Toolchain;
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  /** Where the program launched last writes what it says. */
  log: string;
};

function findTool({ env, platform }: Options, folder: string, name: string) {
  const usual =
    platform === "win32"
      ? env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Android/Sdk")
      : env.HOME && join(env.HOME, platform === "darwin" ? "Library/Android/sdk" : "Android/Sdk");
  for (const sdk of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, usual]) {
    const file = sdk && join(sdk, folder, platform === "win32" ? name + ".exe" : name);
    if (file && existsSync(file)) return file;
  }
  return onPath(env, name);
}
const onPath = (env: Options["env"], name: string) =>
  Bun.which(name, { PATH: env.PATH ?? env.Path ?? "" }) ?? undefined;

const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(port, "127.0.0.1");
    const done = (up: boolean) => {
      socket.destroy();
      resolve(up);
    };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(1000, () => done(false));
  });

export function localMachine(options: Options): Machine {
  const { env, platform, log } = options;
  return {
    run: (command, opts) =>
      run(command[0].endsWith("serve-sim.js") ? [bunPath(), ...command] : command, opts),
    start,
    forward: async (port) => ({ port, stop() {} }),
    place: async (file) => file,
    probe: async () => ({
      platform,
      tools: {
        adb: findTool(options, "platform-tools", "adb"),
        emulator: findTool(options, "emulator", "emulator"),
        serveSim:
          platform === "darwin"
            ? (onPath(env, "serve-sim") ?? (await options.tools?.serveSim().catch(() => undefined)))
            : undefined,
      },
    }),
    adbRuns: () => listening(Number(env.ANDROID_ADB_SERVER_PORT) || 5037),
    launch([program, ...args], ended) {
      const file = openSync(log, "w");
      // Detached, so an emulator can save its state while W Code closes.
      const child = spawn(program, args, {
        detached: true,
        windowsHide: true,
        stdio: ["ignore", file, file],
        env: env as NodeJS.ProcessEnv,
      });
      closeSync(file);
      child.unref();
      const stopped = () => ended(readFileSync(log, "utf8"));
      child.once("error", stopped);
      child.once("exit", stopped);
      return () => void child.kill();
    },
  };
}
