import { Database } from "bun:sqlite";
import { beforeEach, afterEach, expect, test } from "bun:test";
import { createConnect, WindowDirectory } from ".";
import { consumeDescriptor, describe, routes } from "./descriptor";

let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
});
afterEach(() => db.close());
const route = "http://127.0.0.1:3773";
const descriptor = { label: "Build station", environmentId: "sample", orchestrationProtocolVersion: 2 };
const options = { activity: () => 0, ports: "3773", read: async () => descriptor };
const snapshot = { type: "snapshot" } as const;
const add = { type: "add", id: route } as const;

test("descriptor transport accepts only bounded JSON, skips HTML and rejects redirects", async () => {
  const read = (statusCode: number, type: string, body = "") =>
    consumeDescriptor({
      statusCode,
      headers: { "content-type": type },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(body.slice(0, 2));
        yield Buffer.from(body.slice(2));
      },
    });
  expect(await read(200, "application/json; charset=utf-8", JSON.stringify(descriptor))).toEqual(
    descriptor,
  );
  expect(await read(200, "text/html")).toBeNull();
  expect(await read(404, "text/plain")).toBeNull();
  await expect(read(302, "application/json", "{}")).rejects.toThrow();
  await expect(read(200, "application/json", " ".repeat(65535) + "{}")).rejects.toThrow();
  await expect(read(200, "application/json", "{")).rejects.toThrow();
});

test("relay view excludes private fields, expired requests and prior account data", async () => {
  let valid = true;
  const account = {
    name: "Demo",
    current: () => valid,
    environments: async () => [
      {
        environmentId: "private-id",
        label: "Laptop",
        linkedAt: "2026-03-03",
        endpoint: { providerKind: "manual", httpBaseUrl: "private-url" },
      },
    ],
    devices: async () => [
      {
        platform: "android",
        label: "Phone",
        notifications: { enabled: true },
        liveActivities: { enabled: false },
        internal: "private-id",
      },
    ],
    requests: async () => [
      { reported: { hostName: "expired" }, status: "pending", expiresAt: "2000-01-01" },
    ],
  };
  const { connect } = createConnect(db, "demo", { ...options, account: { reader: () => account } });
  const ready = await connect({ type: "refresh" });
  expect(ready.account).toMatchObject({ phase: "ready", name: "Demo", requests: [] });
  expect(ready.machines).toEqual([]);
  expect(JSON.stringify(ready)).not.toContain("private");
  valid = false;
  expect((await connect(snapshot)).account).toEqual({ phase: "signedOut" });
  valid = true;
  account.devices = async () => {
    throw Error("private-fixture");
  };
  expect((await connect({ type: "refresh" })).account).toEqual({ phase: "error" });
});

test("no arbitrary URLs, implicit scan, port override, or web discovery", async () => {
  expect(routes()).toEqual([]);
  expect(routes("3773, 3773,01024,65536,80,9000/x,1000,65535")).toEqual([
    route,
    "http://127.0.0.1:65535",
  ]);
  const calls: string[] = [];
  const { connect } = createConnect(db, "web", {
    ...options,
    read: async (url) => {
      calls.push(url.href);
      return descriptor;
    },
  });
  await connect({ type: "refresh" });
  for (const id of [
    route + "#x",
    route + "/pair",
    "https://example.invalid",
    "http://127.0.0.1:3774",
    "file:///test",
  ]) {
    await expect(connect({ type: "add", id })).rejects.toThrow();
  }
  await expect(connect({ type: "share", value: true })).rejects.toThrow();
  expect(calls).toEqual([]);
  await connect(add);
  expect(calls).toEqual([route + "/.well-known/w/environment"]);
});

test("T3 fallback, public data minimization, persistence and host allowlist", async () => {
  const read = async (url: URL) =>
    url.pathname === "/.well-known/w/environment" ? null : { ...descriptor, ignored: "private-fixture" };
  const a = createConnect(db, "work", { ...options, read });
  await a.connect(add);
  await a.connect({ type: "pin", id: route });
  a.close();
  const b = createConnect(db, "work", { ...options, read });
  const data = await b.connect({ type: "refresh" });
  expect(data.machines[0]).toMatchObject({ pinned: true, status: "online", label: "Build station" });
  expect(JSON.stringify(data)).not.toContain("private-fixture");
  expect(JSON.stringify(db.query("SELECT * FROM connect_routes").all())).not.toContain(
    "private-fixture",
  );
  for (const host of [
    createConnect(db, "other", options),
    createConnect(db, "work", { activity: () => 0 }),
  ]) {
    expect((await host.connect(snapshot)).machines).toEqual([]);
  }
  await b.connect({ type: "forget", id: route });
  expect((await createConnect(db, "work", options).connect(snapshot)).machines).toEqual([]);
});

test("reject malformed or incompatible descriptors and redact transport failures", async () => {
  for (const data of [
    { label: "\u202emock" },
    { label: " " },
    { environmentId: "../x" },
    { orchestrationProtocolVersion: 1 },
  ]) {
    expect((await describe(route, async () => ({ ...descriptor, ...data }))).status).toBe("unsupported");
  }
  const { connect } = createConnect(db, "demo", {
    ...options,
    read: async () => {
      throw Error("fixture detail");
    },
  });
  await expect(connect(add)).rejects.toThrow(
    "Could not reach this runtime. Check that it is running and try again.",
  );
  expect((await connect(snapshot)).machines).toEqual([]);
});

test("reconnect pins service and id, reports offline, and respects pause across reload", async () => {
  let value: typeof descriptor | null = descriptor;
  const read = async () => {
    if (!value) throw Error();
    return value;
  };
  const { connect } = createConnect(db, "demo", { ...options, read });
  await connect(add);
  value = { ...descriptor, environmentId: "other", label: "Wrong host" };
  expect((await connect({ type: "refresh" })).machines[0]).toMatchObject({
    status: "changed",
    label: descriptor.label,
  });
  value = null;
  expect((await connect({ type: "reconnect", id: route })).machines[0].status).toBe("offline");
  await connect({ type: "pause", id: route });
  value = descriptor;
  const next = createConnect(db, "demo", { ...options, read });
  expect((await next.connect({ type: "refresh" })).machines[0].status).toBe("paused");
  expect((await next.connect({ type: "reconnect", id: route })).machines[0].status).toBe("online");
});

test("concurrent checks coalesce and cannot resurrect removed routes or write after close", async () => {
  let count = 0;
  let finish!: (data: typeof descriptor) => void;
  const host = createConnect(db, "demo", {
    ...options,
    read: async () =>
      ++count === 1 ? descriptor : new Promise<typeof descriptor>((resolve) => (finish = resolve)),
  });
  await host.connect(add);
  const a = host.connect({ type: "refresh" }),
    b = host.connect({ type: "refresh" });
  expect(count).toBe(2);
  await host.connect({ type: "forget", id: route });
  finish(descriptor);
  expect((await a).machines).toEqual([]);
  expect((await b).machines).toEqual([]);
  const operation = host.connect(add);
  host.close();
  finish(descriptor);
  await expect(operation).rejects.toThrow();
  expect(db.query("SELECT * FROM connect_routes").all()).toEqual([]);
});

test("closing the directory cancels pending probes and releases its window", async () => {
  const directory = new WindowDirectory();
  const started = Promise.withResolvers<AbortSignal>();
  const host = createConnect(db, "demo", {
    ...options,
    directory,
    read: (_url, signal) => {
      started.resolve(signal!);
      return new Promise(() => {});
    },
  });
  const pending = host.connect(add).then(
    () => false,
    () => true,
  );
  const signal = await started.promise;
  host.close();
  expect(signal.aborted).toBeTrue();
  expect(await pending).toBeTrue();
  expect(directory.windows.size).toBe(0);
  expect(db.query("SELECT * FROM connect_routes").all()).toEqual([]);
});

test("closing during account refresh interrupts all three relay reads", async () => {
  const started = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  const read = (signal?: AbortSignal) => {
    signals.push(signal!);
    if (signals.length === 3) started.resolve();
    return new Promise<never>(() => {});
  };
  const reader = {
    name: "Test",
    current: () => true,
    environments: read,
    devices: read,
    requests: read,
  };
  const host = createConnect(db, "demo", { ...options, account: { reader: () => reader } });
  const refresh = host.connect({ type: "refresh" }).then(
    () => false,
    () => true,
  );
  await started.promise;
  host.close();
  expect(await refresh).toBeTrue();
  expect(signals.every((signal) => signal.aborted)).toBeTrue();
});

async function pair() {
  const directory = new WindowDirectory();
  let time = 0,
    jobs = 2;
  const first = createConnect(db, "first", { directory, activity: () => 0, now: () => time });
  const second = createConnect(db, "second", { directory, activity: () => jobs, now: () => time });
  const a = first.connect,
    b = second.connect;
  expect((await a(snapshot)).nearby).toEqual([]);
  await b({ type: "share", value: true });
  const id = (await a(snapshot)).nearby[0].id;
  const pending = (await a({ type: "request", id })).machines[0];
  const request = (await b(snapshot)).clients[0];
  expect(pending.confirmation).toBe(request.confirmation);
  expect(pending.activity).toBeUndefined();
  return { a, b, id, request, second, advance: () => (time += 120000), work: () => jobs++ };
}

test("only target approves, link reads live job counts in one direction, and close ends access", async () => {
  const { a, b, id, request, work, second } = await pair();
  await expect(a({ type: "approve", id: request.id })).rejects.toThrow();
  await expect(a({ type: "rename", label: "New name" })).rejects.toThrow();
  await b({ type: "approve", id: request.id });
  expect((await a(snapshot)).machines[0].activity).toBe(2);
  expect((await b(snapshot)).machines).toEqual([]);
  work();
  expect((await a(snapshot)).machines[0].activity).toBe(3);
  expect((await a({ type: "pause", id })).machines[0].activity).toBeUndefined();
  expect((await a({ type: "reconnect", id })).machines[0].activity).toBe(3);
  second.close();
  expect((await a(snapshot)).machines[0].status).toBe("revoked");
  await expect(a({ type: "reconnect", id })).rejects.toThrow();
});

test("dismissing or denying a join request mutes only the receiving host for 24 hours", async () => {
  const { a, b, request, advance } = await pair();
  expect((await b({ type:"muteRequests" })).requestsMutedUntil).toBe(86400000);
  expect((await a(snapshot)).requestsMutedUntil).toBeUndefined();
  expect((await b({type:"deny",id:request.id})).requestsMutedUntil).toBe(86400000);
  for (let i=0;i<720;i++) advance();
  expect((await b(snapshot)).requestsMutedUntil).toBeUndefined();
});

test("expiry, denied attempts and revocation require a fresh approval", async () => {
  const { a, b, id, request, advance } = await pair();
  advance();
  expect((await a(snapshot)).machines[0].status).toBe("expired");
  await a({ type: "reconnect", id });
  await expect(b({ type: "approve", id: request.id })).rejects.toThrow();
  await b({ type: "deny", id: (await b(snapshot)).clients[0].id });
  expect((await a(snapshot)).machines[0].status).toBe("denied");
  for (const type of ["revoke", "revokeOthers", "share"] as const) {
    await a({ type: "reconnect", id });
    const client = (await b(snapshot)).clients[0];
    await b({ type: "approve", id: client.id });
    await b(
      type === "revoke"
        ? { type, id: client.id }
        : type === "revokeOthers"
          ? { type }
          : { type, value: false },
    );
    expect((await a(snapshot)).machines[0].activity).toBeUndefined();
    await expect(b({ type: "approve", id: client.id })).rejects.toThrow();
  }
  await b({ type: "rename", label: "Private name" });
  expect((await a(snapshot)).machines[0].label).not.toBe("Private name");
  await expect(a({ type: "reconnect", id })).rejects.toThrow();
  expect((await a({ type: "forget", id })).machines).toEqual([]);
});
