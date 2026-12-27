// Cloud catalogs and bounded sessions follow T3 Code's EasDeviceHost and SimlockDeviceHost.
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CloudSource, DevicePlatform, DeviceState } from ".";
import { expo, gateway } from "./accounts";
import { remoteAgent } from "./cloudDriver";
import { projectId } from "./expoProject";
import type { Place } from "./place";
import type { Driver, Found } from "./run";
import type { Toolchain } from "./toolchain";

export type CloudConfig = {
  source: CloudSource;
  token: () => Promise<string>;
  rootOf: (thread: string) => string | undefined;
};
type Catalog = {
  platforms: {
    platform: string;
    modelRuntimes: Record<string, string[]>;
    modelClasses?: Record<string, string>;
    modelWorkers?: Record<string, string[]>;
    virtualDevices?: boolean;
  }[];
};
type Status = {
  devices?: {
    spec: { platform: string; model: string; osVersion: string };
    physical: boolean;
    state: string;
    class?: string;
    workerId?: string;
  }[];
  workers?: { id: string; connection: string; drained: boolean }[];
};
type Session = { device: Found; stop: () => Promise<void> };
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function cloudPlace(
  { source, token, rootOf }: CloudConfig,
  tools: Toolchain,
  refresh: () => void,
): Place {
  const { id, name } = source;
  const dir = join(tools.root, id.replace("cloud:", ""));
  const sessions = new Map<string, Session>();
  const pending = new Map<string, AbortController>();
  const catalogDevice = (
    platform: DevicePlatform,
    name: string,
    version: string,
    physical = false,
  ): Found => ({
    id:
      "cloud:" +
      platform +
      ":" +
      encodeURIComponent(name) +
      (physical ? ":" + encodeURIComponent(version) : "") +
      "@" +
      id,
    machine: id,
    name,
    platform,
    version,
    physical,
    usable: true,
    state: "stopped",
  });
  // Record a unique name before creation. Only a session this profile requested can be reaped.
  const alive = new Set<string>();
  async function reap(api: Awaited<ReturnType<typeof expo>>) {
    for (const file of await readdir(dir).catch(() => [])) {
      if (!/^wc-[a-f0-9-]+\.json$/.test(file)) continue;
      const path = join(dir, file);
      if (alive.has(path)) continue;
      const { appId, at } = await Bun.file(path).json();
      const session = (await api.active(appId)).find((item) => item.name + ".json" === file);
      if (session) await api.stop(session.id);
      if (session || Date.now() - at > 180 * 60000) await rm(path, { force: true });
    }
  }
  async function catalog() {
    const saved = await token();
    if (source.kind === "expo") {
      const api = await expo(saved);
      await api.viewer();
      await reap(api);
      return [
        catalogDevice("ios", "iPhone (Expo Simulator)", "Cloud"),
        catalogDevice("android", "Android (Expo Simulator)", "Cloud"),
      ];
    }
    const api = gateway(source.gatewayUrl, saved);
    const [catalog, status] = await Promise.all([
      api.request<Catalog>("catalog"),
      api.request<Status>("status").catch((): Status => ({})),
    ]);
    const devices = new Map<string, Found>();
    for (const entry of catalog.platforms) {
      const { platform } = entry;
      if ((platform !== "android" && platform !== "ios") || entry.virtualDevices === false) continue;
      for (const [model, versions] of Object.entries(entry.modelRuntimes)) {
        const kind = entry.modelClasses?.[model];
        if (
          !versions.length ||
          entry.modelWorkers?.[model]?.length === 0 ||
          (kind && !["phone", "tablet"].includes(kind))
        )
          continue;
        const device = catalogDevice(platform, model, versions.at(-1)!);
        devices.set(device.id, device);
      }
    }
    const active = status.workers
      ?.filter((w) => w.connection === "connected" && !w.drained)
      .map((w) => w.id);
    for (const phone of status.devices ?? []) {
      const { platform, model, osVersion } = phone.spec;
      if (
        !phone.physical ||
        (platform !== "android" && platform !== "ios") ||
        !["ready", "leased", "reclaiming"].includes(phone.state) ||
        (phone.class && !["phone", "tablet"].includes(phone.class)) ||
        (phone.workerId && !active?.includes(phone.workerId))
      )
        continue;
      const device = catalogDevice(platform, model, osVersion, true);
      devices.set(device.id, device);
    }
    return [...devices.values()];
  }
  async function boot(device: Found, _ended: unknown, thread?: string) {
    const limit = source.kind === "expo" ? source.maxConcurrentSessions : source.maxLeases;
    if (sessions.size + pending.size >= limit)
      throw Error(name + " is limited to " + limit + " at once. Close one first.");
    const controller = new AbortController();
    const signal = controller.signal;
    pending.set(device.id, controller);
    let agent: Awaited<ReturnType<typeof remoteAgent>> | undefined;
    let release: (() => Promise<unknown>) | undefined;
    let tick: (() => Promise<void>) | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let watch: ReturnType<typeof setInterval>;
    let stopping: Promise<void> | undefined;
    const stop = () =>
      (stopping ??= (async () => {
        clearTimeout(timer);
        clearInterval(watch);
        try {
          await release?.();
        } finally {
          await agent?.clear().catch(() => {});
          sessions.delete(device.id);
          place.ours.delete(device.id);
          refresh();
        }
      })());
    try {
      const entry = await tools.ensure("agent");
      const saved = await token();
      signal.throwIfAborted();
      if (source.kind === "expo") {
        const appId = source.appId ?? (await projectId(thread ? rootOf(thread) : undefined));
        if (!appId)
          throw Error(
            "Choose an Expo project in Settings or set extra.eas.projectId in the project's app config.",
          );
        const api = await expo(saved);
        const sessionName = "wc-" + crypto.randomUUID();
        const path = join(dir, sessionName + ".json");
        await mkdir(dir, { recursive: true, mode: 0o700 });
        alive.add(path);
        release = async () => {
          alive.delete(path);
        };
        await writeFile(path, JSON.stringify({ appId, at: Date.now() }));
        signal.throwIfAborted();
        const session = await api.create(
          appId,
          device.platform,
          sessionName,
          source.maxSessionMinutes,
          source.idleMinutes,
        );
        release = async () => {
          try {
            await api.stop(session);
            await rm(path, { force: true });
          } finally {
            alive.delete(path);
          }
        };
        const deadline = Date.now() + 900000;
        for (;;) {
          signal.throwIfAborted();
          const { status, remoteConfig } = await api.session(session);
          if (status === "IN_PROGRESS" && remoteConfig) {
            agent = await remoteAgent(
              dir,
              entry,
              remoteConfig.agentDeviceRemoteSessionUrl,
              remoteConfig.agentDeviceRemoteSessionToken,
            );
            await agent.run("open", "--platform", device.platform);
            break;
          }
          if (status === "STOPPED" || status === "ERRORED" || Date.now() > deadline)
            throw Error("Expo did not start the simulator.");
          await Bun.sleep(5000);
        }
        tick = async () => {
          if (["STOPPED", "ERRORED"].includes((await api.session(session)).status)) await stop();
        };
      } else {
        const api = gateway(source.gatewayUrl, saved);
        agent = await remoteAgent(dir, entry, api.baseUrl, api.token);
        await agent.run("connect", "proxy", "--daemon-base-url", api.baseUrl);
        release = () => agent!.run("close");
        signal.throwIfAborted();
        await agent.run(
          "open",
          "--platform",
          device.platform,
          "--device",
          device.name,
          ...(device.physical ? ["--physical", "--os", device.version] : []),
        );
        const lease = await agent.lease();
        release = () => agent!.run("close").catch(() => api.request(lease, "DELETE"));
        tick = async () => {
          try {
            await api.request(lease + "/renew", "POST");
          } catch (error) {
            if (errorText(error).includes("HTTP 404")) await stop();
          }
        };
      }
      signal.throwIfAborted();
      const driver: Driver = { ...agent.controls, stop };
      sessions.set(device.id, { device: { ...device, state: "running", driver }, stop });
      place.ours.set(device.id, stop);
      timer = setTimeout(
        () => void stop().catch(() => {}),
        60000 * (source.kind === "expo" ? source.maxSessionMinutes : source.maxLeaseMinutes),
      );
      watch = setInterval(() => void tick?.().catch(() => {}), source.kind === "expo" ? 30000 : 120000);
    } catch (error) {
      await stop().catch(() => {});
      throw error;
    } finally {
      pending.delete(device.id);
    }
  }
  const place: Place = {
    name: { id, name },
    kind: source.kind,
    found: [],
    listed: false,
    missing: [],
    error: undefined,
    local: false,
    problem: undefined,
    work: Promise.resolve(),
    ours: new Map(),
    boot,
    async look(keep, before) {
      let problem: string | undefined;
      const entries = await catalog().catch((error) => {
        problem = errorText(error);
        return [];
      });
      if (!keep()) return;
      before?.();
      const next = new Map(entries.map((d) => [d.id, d]));
      for (const [id, { device }] of sessions) next.set(id, device);
      place.found = [...next.values()];
      place.error = place.problem = problem;
      place.listed = true;
      place.missing = (["ios", "android"] as const).flatMap((platform): DeviceState["missing"] =>
        place.found.some((d) => d.platform === platform)
          ? []
          : [
              {
                platform,
                reason:
                  problem ?? "The pool has no " + (platform === "ios" ? "iOS" : "Android") + " devices.",
              },
            ],
      );
    },
    close() {
      for (const opening of pending.values()) opening.abort();
      return Promise.allSettled([...sessions.values()].map(({ stop }) => stop()));
    },
    forget() {
      place.found = [];
      place.listed = false;
      place.missing = [];
      place.error = place.problem = undefined;
    },
  };
  return place;
}
