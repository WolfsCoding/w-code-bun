import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { startHost } from "@w-code/server";
import type { Info, Methods } from "@w-code/contracts";
import type { MachineAction } from "./types";

// Both hosts run on this computer. What the other one has as its loopback is 127.0.0.2 here, so
// its dev servers are out of reach for this one unless a port is forwarded.
const there = "127.0.0.2";
type Host = ReturnType<typeof startHost>;
let folder: string;
let here: Host;
let other: Host;
let id: string;
const secrets = new Map<string, SecretStore>();
const stops: (() => unknown)[] = [];
function start(name: string, loopback?: string[]) {
  return startHost({
    database: join(folder, name + ".sqlite"),
    assets: resolve(import.meta.dir, "../../../examples/frontend"),
    browser: join(folder, name + "-browser"),
    run: async () => {},
    remote: {
      profile: folder,
      loopback,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
      machineSecrets(id) {
        if (!secrets.has(name + id)) secrets.set(name + id, memorySecrets());
        return secrets.get(name + id)!;
      },
    },
  });
}
async function call<M extends "access" | "machines">(
  host: Host,
  method: M,
  ...args: Parameters<Methods[M]>
): Promise<ReturnType<Methods[M]>> {
  const response = await fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw Error(await response.text());
  return response.json();
}
const machines = (action: MachineAction) => call(here, "machines", action);
const share = (on: boolean) => call(other, "access", { type: "devServers", on });
function devServer(fetch: (request: Request) => Response | Promise<Response>) {
  const server = Bun.serve({ hostname: there, port: 0, fetch });
  stops.push(() => server.stop(true));
  return server.port!;
}
async function forward(port: number) {
  const { forwards } = await machines({ type: "forward", id, port });
  return forwards.find((forward) => forward.port === port)!.local;
}
/** The session the machine gave this computer. */
const session = async () => (await secrets.get("here" + id)!.get())!;
const gateway = async () => (await call(other, "access", { type: "snapshot" })).endpoints[0].url;
function socket(url: string, protocols: string[]) {
  const ws = new WebSocket(url.replace("http", "ws"), protocols);
  const opened = Promise.withResolvers<boolean>();
  const closed = Promise.withResolvers<number>();
  ws.onopen = () => opened.resolve(true);
  ws.onclose = ({ code }) => {
    opened.resolve(false);
    closed.resolve(code);
  };
  return { ws, opened: opened.promise, closed: closed.promise };
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "wcb-ports-"));
  here = start("here");
  other = start("there", [there]);
  await call(other, "access", { type: "network", mode: "lan" });
  const link = (await call(other, "access", { type: "code" })).code!.links[0].url;
  id = (await machines({ type: "add", link })).machines[0].id;
});
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
  await Promise.all([here.close(), other.close()]);
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test("nothing is reached until the other computer shares its dev servers, and nothing after", async () => {
  const port = devServer(() => new Response("over there"));
  expect((await machines({ type: "servers", id })).servers).toBeNull();
  await expect(machines({ type: "forward", id, port })).rejects.toThrow("does not share");
  const protocols = ["w-code", await session()];
  const address = await gateway();
  expect(await socket(address + "/tunnel/" + port, protocols).opened).toBeFalse();
  expect(await socket(address + "/api/browser", protocols).opened).toBeFalse();

  await share(true);
  expect((await machines({ type: "servers", id })).servers).toBeArray();
  const local = await forward(port);
  // The number stays, so an address in a page or a terminal works on both sides.
  expect(local).toBe(port);
  expect(await (await fetch(`http://localhost:${local}/`)).text()).toBe("over there");

  const raw = socket(address + "/tunnel/" + port, protocols);
  expect(await raw.opened).toBeTrue();
  await share(false);
  expect(await raw.closed).toBe(1008);
  await expect(fetch(`http://localhost:${local}/`)).rejects.toThrow();
  expect((await machines({ type: "stopForward", id, port })).forwards).toEqual([]);
});

test("a tunnel needs a session that still counts, and never leads to W Code itself", async () => {
  await share(true);
  const port = devServer(() => new Response("over there"));
  const address = await gateway();
  const protocols = ["w-code", await session()];
  expect(await socket(address + "/tunnel/" + port, ["w-code", "wrong"]).opened).toBeFalse();
  for (const own of [address, other.origin].map((url) => new URL(url).port))
    expect(await socket(address + "/tunnel/" + own, protocols).opened).toBeFalse();
  for (const path of ["/tunnel/0", "/tunnel/65536", "/tunnel/80/x", "/tunnel/127.0.0.1:80"])
    expect(await socket(address + path, protocols).opened).toBeFalse();
  const open = socket(address + "/tunnel/" + port, protocols);
  expect(await open.opened).toBeTrue();
  await call(other, "access", { type: "revokeAll" });
  expect(await open.closed).toBe(4001);
  expect(await socket(address + "/tunnel/" + port, protocols).opened).toBeFalse();
});

test("large bodies cross in both directions unchanged, also to a program that reads slowly", async () => {
  await share(true);
  const bytes = crypto.getRandomValues(new Uint8Array(65536));
  const large = Buffer.concat(Array.from({ length: 320 }, () => bytes));
  const port = devServer(async (request) => {
    const hash = Bun.hash(await request.arrayBuffer()).toString();
    return new Response(large, { headers: { "x-hash": hash } });
  });
  const local = await forward(port);
  const response = await fetch(`http://127.0.0.1:${local}/`, { method: "POST", body: large });
  expect(response.headers.get("x-hash")).toBe(Bun.hash(large).toString());
  expect(Bun.hash(await response.arrayBuffer())).toBe(Bun.hash(large));

  // A server that says goodbye first, to a client that has not read yet.
  const server = createServer((socket) => socket.end(large));
  await new Promise<void>((done) => server.listen(0, there, done));
  stops.push(() => server.close());
  const slow = connect({
    host: "127.0.0.1",
    port: await forward((server.address() as { port: number }).port),
  });
  slow.pause();
  const got: Buffer[] = [];
  const done = Promise.withResolvers<void>();
  slow.on("data", (chunk: Buffer) => {
    got.push(chunk);
    slow.pause();
    setImmediate(() => slow.resume());
  });
  slow.on("end", done.resolve).on("error", done.reject);
  slow.resume();
  await done.promise;
  expect(Bun.hash(Buffer.concat(got))).toBe(Bun.hash(large));
}, 20_000);

test("a dev server's WebSocket works, and a server that dies is not mistaken for a whole answer", async () => {
  await share(true);
  const server = Bun.serve({
    hostname: there,
    port: 0,
    fetch: (request, server) => (server.upgrade(request) ? undefined : new Response("page")),
    websocket: { message: (ws, message) => void ws.send("echo " + message) },
  });
  stops.push(() => server.stop(true));
  const local = await forward(server.port!);
  const { ws, opened } = socket(`http://localhost:${local}/`, []);
  expect(await opened).toBeTrue();
  const answer = new Promise((resolve) => (ws.onmessage = ({ data }) => resolve(data)));
  ws.send("hot update");
  expect(await answer).toBe("echo hot update");
  ws.close();

  const half = createServer((socket) => {
    socket.write("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhalf", () => socket.resetAndDestroy());
    socket.on("error", () => {});
  });
  await new Promise<void>((done) => half.listen(0, there, done));
  stops.push(() => half.close());
  const cut = await forward((half.address() as { port: number }).port);
  await expect(fetch(`http://127.0.0.1:${cut}/`).then((reply) => reply.text())).rejects.toThrow();
}, 20_000);

test("a port that is taken here gets another number, and a shared loopback is no forward", async () => {
  await share(true);
  const port = devServer(() => new Response("over there"));
  const mine = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("mine") });
  stops.push(() => mine.stop(true));
  const local = await forward(port);
  expect(local).not.toBe(port);
  expect(await (await fetch(`http://127.0.0.1:${local}/`)).text()).toBe("over there");
  expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("mine");
  expect((await machines({ type: "disconnect", id })).forwards).toEqual([]);

  await other.close();
  other = start("there");
  await call(other, "access", { type: "snapshot" });
  await expect(machines({ type: "forward", id, port })).rejects.toThrow("shares its ports");
}, 20_000);

test("a paired device gets the built-in browser, without what belongs to this computer", async () => {
  const device = async () => {
    const response = await fetch((await gateway()) + "/api/init", {
      method: "POST",
      headers: { authorization: "Bearer " + (await session()) },
      body: "[]",
    });
    return (await response.json()) as Info;
  };
  expect((await device()).browser).toBeFalse();
  await share(true);
  expect((await device()).browser).toBeTrue();
  const { ws, opened, closed } = socket((await gateway()) + "/api/browser", ["w-code", await session()]);
  const events: { type: string; device?: boolean; status?: string }[] = [];
  let heard = () => {};
  ws.onmessage = ({ data }) => {
    events.push(JSON.parse(String(data)));
    heard();
  };
  const next = async () => {
    while (!events.length) await new Promise<void>((done) => (heard = done));
    return events.shift()!;
  };
  expect(await opened).toBeTrue();
  ws.send(JSON.stringify({ type: "open", token: "", scale: 1 }));
  expect(await next()).toMatchObject({ type: "ready", device: true });
  ws.send(JSON.stringify({ type: "signIns" }));
  expect(await next()).toEqual({ type: "signIns", status: "Only W Code on that computer can do this." });
  await share(false);
  expect(await closed).toBe(1008);
});
