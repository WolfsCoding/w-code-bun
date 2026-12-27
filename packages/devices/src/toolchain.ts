// The same isolated, versioned installs as T3 Code's DeviceToolchain. See NOTICE.md.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DeviceVersions, DeviceToolKind } from ".";

export const specs = {
  hub: { name: "expo-device-hub", version: "0.26.1", entry: "dist/server/cli.mjs" },
  agent: { name: "agent-device", version: "0.22.0", entry: "bin/agent-device.mjs" },
};
export function deviceToolchain(root: string, changed: () => void) {
  const active = new Map<DeviceToolKind, Promise<string>>();
  const running = new Set<DeviceToolKind>();
  const base = (kind: DeviceToolKind) => join(root, "tools", specs[kind].name);
  const dir = (kind: DeviceToolKind, v = specs[kind].version) => join(base(kind), v);
  const pkg = (kind: DeviceToolKind, v: string) => join(dir(kind, v), "node_modules", specs[kind].name);
  const entry = (kind: DeviceToolKind, v = specs[kind].version) => join(pkg(kind, v), specs[kind].entry);
  function installed(kind: DeviceToolKind, version: string) {
    try {
      return (
        existsSync(entry(kind, version)) &&
        JSON.parse(readFileSync(join(pkg(kind, version), "package.json"), "utf8")).version === version
      );
    } catch {
      return false;
    }
  }
  function inspect(kind: DeviceToolKind) {
    let installedVersions: string[] = [];
    try {
      installedVersions = readdirSync(base(kind))
        .filter((v) => installed(kind, v))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    } catch {
      /* No installation yet. */
    }
    const requiredVersion = specs[kind].version;
    return {
      requiredVersion,
      installedVersions,
      runningVersion: running.has(kind) ? requiredVersion : undefined,
    };
  }
  let versions: DeviceVersions | undefined;
  let error: string | undefined;
  const check = () => {
    versions = { hub: inspect("hub"), agent: inspect("agent") };
    changed();
    return versions;
  };
  async function install(kind: DeviceToolKind) {
    const { name, version } = specs[kind];
    const cwd = dir(kind);
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify({ private: true, dependencies: { [name]: version } }),
    );
    const child = Bun.spawn([bunPath(), "install", "--ignore-scripts", "--no-progress"], {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore"],
      timeout: 180000,
    });
    if ((await child.exited) !== 0 || !installed(kind, version))
      throw Error(
        "Could not install " + name + " " + version + ". Check the network connection and retry.",
      );
    return entry(kind);
  }
  function ensure(kind: DeviceToolKind) {
    if (kind !== "hub" && kind !== "agent") throw Error("Unknown device tool.");
    const pending = active.get(kind);
    if (pending) return pending;
    if (installed(kind, specs[kind].version)) return Promise.resolve(entry(kind));
    error = undefined;
    const job = install(kind)
      .catch((cause) => {
        error = String(cause);
        throw cause;
      })
      .finally(() => {
        active.delete(kind);
        check();
      });
    active.set(kind, job);
    changed();
    return job;
  }
  return {
    check,
    ensure,
    root,
    serveSim: async () => {
      await ensure("hub");
      return join(pkg("hub", specs.hub.version), "vendor/serve-sim/dist/serve-sim.js");
    },
    use(kind: DeviceToolKind, used: boolean) {
      if (used === running.has(kind)) return;
      if (used) running.add(kind);
      else running.delete(kind);
      check();
    },
    status: () => ({ tools: versions, updating: active.keys().next().value, toolError: error }),
  };
}
export type Toolchain = ReturnType<typeof deviceToolchain>;
export function bunPath() {
  const path =
    Bun.which("bun") ?? (/[/\\]bun(?:\.exe)?$/i.test(process.execPath) ? process.execPath : null);
  if (!path) throw Error("Install Bun to run or update device tools.");
  return path;
}
