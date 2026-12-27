import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { createDevices } from "@w-code/devices/host";
import { deviceTools } from "@w-code/devices/tools";
import { specs } from "@w-code/devices/toolchain";
import { projectId } from "@w-code/devices/expoProject";
import { deviceSources } from "./deviceSources";

const draft = {
  name: "Pool",
  kind: "simlock",
  gatewayUrl: "https://gateway.invalid",
  maxLeases: 1,
  maxLeaseMinutes: 5,
} as const;
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "wc-sources-"));
  const db = new Database(":memory:");
  const kept = new Map<string, SecretStore>();
  const devices = createDevices({ log: join(dir, "test.log"), env: { PATH: "" } });
  const setup = (locked = false) =>
    deviceSources(
      db,
      devices,
      (key) => kept.get(key) ?? kept.set(key, memorySecrets()).get(key)!,
      async (token) => token,
      () => dir,
      () => locked,
    );
  return {
    devices,
    db,
    dir,
    kept,
    setup,
    async close() {
      await devices.close();
      db.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 10 });
    },
  };
}
test("sources keep credentials out of snapshots, bind them to one origin and respect policy", async () => {
  const f = await fixture();
  try {
    const api = f.setup();
    const [source] = await api.saveDeviceSource(draft, undefined, "fixture-token");
    expect(JSON.stringify(source)).not.toContain("fixture-token");
    expect(JSON.stringify(f.db.query("SELECT * FROM deviceSources").all())).not.toContain(
      "fixture-token",
    );
    expect((await f.setup().deviceSources()).sources).toEqual([source]);
    const moved = { ...draft, gatewayUrl: "https://another.invalid" };
    await expect(api.checkDeviceSource(moved, source.id)).rejects.toThrow("new gateway");
    await expect(api.saveDeviceSource(moved, source.id)).rejects.toThrow("new gateway");
    await expect(f.setup(true).removeDeviceSource(source.id)).rejects.toThrow("managed");
    await expect(api.saveDeviceSource({ ...draft, maxLeaseMinutes: 241 })).rejects.toThrow("ranges");
    const [cleared] = await api.saveDeviceSource(moved, source.id, "");
    expect(cleared.hasToken).toBe(false);
    expect(await [...f.kept.values()][0].get()).toBeNull();
    expect(await api.removeDeviceSource(source.id)).toEqual([]);
    await expect(api.saveDeviceSource(draft, source.id)).rejects.toThrow("no longer exists");
  } finally {
    await f.close();
  }
});
test("Expo account limits and project selection avoid ambiguous billing", async () => {
  const f = await fixture();
  try {
    const api = f.setup();
    await expect(
      api.saveDeviceSource({
        kind: "expo",
        name: "Expo",
        maxConcurrentSessions: 2,
        maxSessionMinutes: 10,
        idleMinutes: 10,
      }),
    ).rejects.toThrow("Idle minutes");
    const config = (projectId: string) => JSON.stringify({ expo: { extra: { eas: { projectId } } } });
    const id = crypto.randomUUID();
    await Bun.write(join(f.dir, "apps/my-app/app.json"), config(id));
    expect(await projectId(f.dir)).toBe(id);
    await Bun.write(join(f.dir, "packages/other/app.json"), config(crypto.randomUUID()));
    expect(await projectId(f.dir)).toBeUndefined();
  } finally {
    await f.close();
  }
});
test("project overrides cannot bypass a disabled hub", async () => {
  const f = await fixture();
  try {
    const [tool] = deviceTools(f.devices, (id) => id === "allowed");
    const caller = { project: "allowed", thread: "1" };
    expect(tool.offered(caller)).toBe(false);
    f.devices.configure({ devices: true, agentDevices: false });
    expect(tool.offered(caller)).toBe(true);
    expect(tool.offered({ ...caller, project: "blocked" })).toBe(false);
  } finally {
    await f.close();
  }
});
test("a Simlock device is leased on open, shared across tabs, limited, and released on last close", async () => {
  const f = await fixture();
  const events: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      events.push(path);
      if (path === "/v1/catalog")
        return Response.json({
          platforms: [{ platform: "ios", modelRuntimes: { Phone: ["17"], Tablet: ["16"] } }],
        });
      if (path === "/v1/status") return Response.json({});
      return Response.json({ ok: true });
    },
  });
  try {
    const api = f.setup();
    const spec = specs.agent;
    const pkg = join(f.dir, "device/tools", spec.name, spec.version, "node_modules", spec.name);
    await Bun.write(join(pkg, "package.json"), JSON.stringify({ version: spec.version }));
    await Bun.write(
      join(pkg, spec.entry),
      `
      const args=process.argv.slice(2);
      const session=args[args.indexOf("--session")+1];
      if(args.includes("open"))await Bun.write("remote-connections/"+session+".json",JSON.stringify({leaseId:"fixture"}));
      if(args.includes("close"))process.exit(1);
    `,
    );
    await api.saveDeviceSource({ ...draft, gatewayUrl: server.url.origin }, undefined, "fixture-token");
    f.devices.configure({ devices: true, agentDevices: false });
    await f.devices.look();
    const [phone, tablet] = f.devices.state().devices;
    expect(phone.state).toBe("stopped");
    await f.devices.openDevice("a", phone.id);
    await f.devices.openDevice("b", phone.id);
    expect(f.devices.find(phone.id)?.state).toBe("running");
    await expect(f.devices.openDevice("a", tablet.id)).rejects.toThrow("limited");
    await f.devices.closeDevice("a", phone.id);
    expect(events).not.toContain("/v1/leases/fixture");
    await f.devices.closeDevice("b", phone.id);
    expect(events.filter((e) => e === "/v1/leases/fixture")).toHaveLength(1);
    await f.devices.look();
    expect(f.devices.find(phone.id)?.state).toBe("stopped");
  } finally {
    await f.close();
    server.stop(true);
  }
}, 30000);
