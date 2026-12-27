// T3 Code starts a token-protected Expo hub and a private agent-device daemon.
// W Code keeps its native Android/iOS drivers for input and video.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { bunPath, type Toolchain } from "./toolchain";
import type { DeviceToolKind } from ".";

async function startHub(root: string, entry: string) {
  const socket = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = socket.port;
  socket.stop(true);
  const child = Bun.spawn(
    [
      bunPath(),
      entry,
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--require-token",
      "--hide-sidebar",
      "--hide-boot-device",
      ...(process.platform === "darwin" ? [] : ["--platform", "android"]),
    ],
    {
      cwd: root,
      env: { ...process.env, EXPO_DEVICE_HUB_STATE_DIR: root },
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  const stop = async () => {
    child.kill();
    await child.exited;
  };
  const announced = Promise.withResolvers<string>();
  const timeout = setTimeout(
    () => announced.reject(Error("The device hub did not start in time.")),
    30000,
  );
  // Drain stdout without logging its startup URL, which contains a bearer token.
  void (async () => {
    let output = "";
    for await (const bytes of child.stdout) {
      output = (output + Buffer.from(bytes).toString()).slice(-8192);
      const token = /\btoken=([\w.~-]+)\s/.exec(output)?.[1];
      if (token) announced.resolve(token);
    }
    announced.reject(Error("The device hub exited during startup."));
  })().catch(announced.reject);
  try {
    const token = await announced.promise;
    const response = await fetch("http://127.0.0.1:" + port + "/api/devices", {
      headers: { authorization: "Bearer " + token },
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw Error("The device hub could not list devices.");
    const listing = await response.json();
    const warnings: string[] = (listing.errors ?? [])
      .map((item: { message: string }) => item.message)
      .filter((value: unknown) => typeof value === "string");
    return { stop, exited: child.exited, warnings };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function startAgent(root: string, entry: string) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("AGENT_DEVICE_")),
  );
  const run = (args: string[]) =>
    Bun.spawn([bunPath(), entry, ...args], {
      cwd: root,
      env: {
        ...env,
        AGENT_DEVICE_STATE_DIR: root,
        AGENT_DEVICE_DAEMON_SERVER_MODE: "http",
        AGENT_DEVICE_NO_UPDATE_NOTIFIER: "1",
        AGENT_DEVICE_DAEMON_IDLE_TIMEOUT_MS: "0",
      },
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore"],
      timeout: 30000,
    }).exited;
  const stop = async () => {
    await run(["daemon", "stop", "--state-dir", root]);
  };
  try {
    await run(["devices", "--json"]);
    const record = await Bun.file(join(root, "daemon.json")).json();
    if (!Number.isInteger(record.httpPort)) throw Error();
    const response = await fetch("http://127.0.0.1:" + record.httpPort + "/health", {
      signal: AbortSignal.timeout(3000),
      redirect: "error",
    });
    if (!response.ok) throw Error();
    await response.body?.cancel();
    return { stop };
  } catch {
    await stop();
    throw Error("The agent-device daemon did not start.");
  }
}

/** Serialize starts and stops so a late installation cannot outlive a disable. */
export function localTools(tools: Toolchain, changed: () => void) {
  type Running = { stop: () => Promise<void>; exited?: Promise<number>; warnings?: string[] };
  const running = new Map<DeviceToolKind, Running>();
  const errors = new Map<DeviceToolKind, string>();
  let queue = Promise.resolve();
  let starting: DeviceToolKind | undefined;
  let enabled = false,
    agent = false;
  function configure(on: boolean, access: boolean) {
    enabled = on;
    agent = access;
    queue = queue.then(async () => {
      for (const kind of ["hub", "agent"] as const) {
        const wanted = () => enabled && (kind === "hub" || agent);
        const current = running.get(kind);
        errors.delete(kind);
        if (!wanted()) {
          running.delete(kind);
          await current?.stop().catch(() => {});
          tools.use(kind, false);
        } else if (!current) {
          starting = kind;
          changed();
          try {
            const dir = join(tools.root, kind);
            const entry = await tools.ensure(kind);
            if (!wanted()) continue;
            await mkdir(dir, { recursive: true, mode: 0o700 });
            const live: Running =
              kind === "hub" ? await startHub(dir, entry) : await startAgent(dir, entry);
            running.set(kind, live);
            tools.use(kind, true);
            void live.exited?.then(() => {
              if (running.get(kind) !== live) return;
              running.delete(kind);
              errors.set(kind, "The device hub stopped unexpectedly.");
              tools.use(kind, false);
            });
          } catch (error) {
            errors.set(kind, error instanceof Error ? error.message : String(error));
          } finally {
            starting = undefined;
            changed();
          }
        }
      }
      changed();
    });
    return queue;
  }
  return {
    configure,
    status: () => ({
      startingTool: starting,
      toolError: errors.values().next().value,
      listingWarnings: running.get("hub")?.warnings,
    }),
  };
}
