import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { overRelay } from "@w-code/mobile/core/relay";
import { fixture } from "@w-code/testing/fixture";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { startHost } from "@w-code/server";
import type { Info } from "@w-code/contracts";
import { register, startRelay, type Challenge } from "./relay";
import { FRAME_LIMIT, newIdentity, type Identity } from "./tunnel";
import type {
  AccessAction,
  AccessReply,
  GuestAction,
  GuestReply,
  MachineAction,
  MachineReply,
  PairReply,
  RelayState,
} from "./types";
import { joinRelay, readRelayLink, relayForward, relayUrl } from "./viaRelay";

setDefaultTimeout(20_000);
const accessKey = "a-key-only-for-these-tests";
let ends: (() => unknown)[] = [];
let relay: ReturnType<typeof startRelay>;
beforeEach(() => {
  ends = [];
  relay = startRelay({ accessKey, port: 0 });
});
afterEach(async () => {
  for (const end of ends.reverse()) await end();
  await relay.stop();
});

type Message = string | Uint8Array<ArrayBuffer>;
function socket(path: string, base = relay.url) {
  const ws = new WebSocket(base.replace("http", "ws") + path);
  ws.binaryType = "arraybuffer";
  const messages: Message[] = [];
  let wake: (() => void) | undefined;
  ws.onmessage = ({ data }) => {
    messages.push(typeof data === "string" ? data : new Uint8Array(data));
    wake?.();
  };
  const closed = new Promise<number>((resolve) => (ws.onclose = ({ code }) => resolve(code)));
  ends.push(() => ws.close());
  return {
    ws,
    opened: new Promise<unknown>((resolve) => (ws.onopen = resolve)),
    closed,
    async next() {
      if (!messages.length) await new Promise<void>((resolve) => (wake = resolve));
      return messages.shift()!;
    },
  };
}
const challenge = async (host: ReturnType<typeof socket>) =>
  JSON.parse(String(await host.next())) as Challenge;
/** A host that registers and then does only what the test does. */
async function idleHost(identity = newIdentity()) {
  const host = socket("/host");
  host.ws.send(JSON.stringify(register(await challenge(host), identity, accessKey)));
  expect(await host.next()).toBe('{"ready":true}');
  return { ...host, identity };
}

test("only a host with the access key and its own private key can register", async () => {
  const victim = newIdentity();
  const attempts: ((asked: Challenge) => unknown)[] = [
    (asked) => register(asked, victim, "a-guessed-access-key"),
    // Mallory has the access key and wants to be found under the victim's key.
    (asked) => {
      const own = newIdentity();
      return register(asked, { publicKey: victim.publicKey, privateKey: own.privateKey }, accessKey);
    },
    (asked) => ({ ...register(asked, newIdentity(), accessKey), host: victim.publicKey }),
    (asked) => ({ ...register(asked, victim, accessKey), proof: "" }),
    // A key for which anyone can work out the proof.
    (asked) => ({ ...register(asked, victim, accessKey), host: "A".repeat(43) }),
    () => "nonsense",
  ];
  for (const attempt of attempts) {
    const host = socket("/host");
    host.ws.send(JSON.stringify(attempt(await challenge(host))));
    expect(await host.closed).toBe(4003);
  }
  // An answer that was right once is worth nothing for the next challenge.
  const first = socket("/host");
  const answer = JSON.stringify(register(await challenge(first), victim, accessKey));
  first.ws.send(answer);
  expect(await first.next()).toBe('{"ready":true}');
  const second = socket("/host");
  await challenge(second);
  second.ws.send(answer);
  expect(await second.closed).toBe(4003);
  expect(first.ws.readyState).toBe(WebSocket.OPEN);
});

test("a host with a wrong access key hears why, and a weak access key is not accepted", async () => {
  const joined = joinRelay({ url: relay.url, key: "wrong-access-key" }, newIdentity(), () => 1);
  ends.push(joined.close);
  expect(await joined.settled).toEqual({
    url: relay.url,
    state: "failed",
    error: "The relay refused this computer. Check the access key.",
  } satisfies RelayState);
  expect(() => startRelay({ accessKey: "short", port: 0 })).toThrow("16");
});

test("nobody gets in with a guessed path, and nobody takes a connection meant for the host", async () => {
  const host = await idleHost();
  const guesses = [
    "/accept/" + "A".repeat(32),
    "/connect/" + newIdentity().publicKey,
    "/connect/" + host.identity.publicKey + "/x",
    "/connect/",
    "/host/x",
    "/",
  ];
  for (const path of guesses) {
    const guess = socket(path);
    await guess.closed;
    expect(guess.ws.readyState).toBe(WebSocket.CLOSED);
  }
  const client = socket("/connect/" + host.identity.publicKey);
  const { open } = JSON.parse(String(await host.next()));
  expect(open).toMatch(/^[\w-]{32}$/);
  const taken = socket("/accept/" + open);
  expect(await client.next()).toBe("open");
  // The id works once.
  const late = socket("/accept/" + open);
  await late.closed;
  taken.ws.send(new Uint8Array([1, 2]));
  expect(await client.next()).toEqual(new Uint8Array([1, 2]));
  client.ws.close();
  await taken.closed;
});

test("a client that talks early, talks text or sends too much is dropped", async () => {
  const host = await idleHost();
  const connect = async () => {
    const client = socket("/connect/" + host.identity.publicKey);
    return { client, id: JSON.parse(String(await host.next())).open as string };
  };
  const early = await connect();
  await early.client.opened;
  early.client.ws.send(new Uint8Array(33));
  expect(await early.client.closed).toBe(4003);

  const text = await connect();
  socket("/accept/" + text.id);
  await text.client.next();
  text.client.ws.send("text");
  expect(await text.client.closed).toBe(4003);

  const big = await connect();
  const taken = socket("/accept/" + big.id);
  await big.client.next();
  big.client.ws.send(new Uint8Array(FRAME_LIMIT + 1));
  await Promise.all([big.client.closed, taken.closed]);
});

test("a host takes a limited number of clients, and those it ignores are let go", async () => {
  await relay.stop();
  relay = startRelay({ accessKey, port: 0, patience: 1500 });
  const host = await idleHost();
  const path = "/connect/" + host.identity.publicKey;
  const clients = Array.from({ length: 64 }, () => socket(path));
  for (const _ of clients) await host.next();
  const refused = await fetch(relay.url + path, {
    headers: {
      connection: "upgrade",
      upgrade: "websocket",
      "sec-websocket-version": "13",
      "sec-websocket-key": "AAAAAAAAAAAAAAAAAAAAAA==",
    },
  });
  expect(refused.status).toBe(503);
  expect(await Promise.all(clients.map(({ closed }) => closed))).toEqual(Array(64).fill(4004));
  socket(path);
  expect(JSON.parse(String(await host.next())).open).toBeString();
});

test("the same host again takes its place back, and clients end when it leaves", async () => {
  const first = await idleHost();
  const again = await idleHost(first.identity);
  expect(await first.closed).toBe(4000);
  const client = socket("/connect/" + first.identity.publicKey);
  await again.next();
  again.ws.close();
  expect(await client.closed).toBe(4004);
});

test("links and addresses are read strictly", () => {
  const { publicKey } = newIdentity();
  expect(readRelayLink(` https://r.example/w/pair#AAAA-BBBB-CCCC.${publicKey} `)).toEqual({
    relay: "https://r.example/w",
    code: "AAAA-BBBB-CCCC",
    host: publicKey,
  });
  expect(readRelayLink("http://studio:4780/pair#AAAA-BBBB-CCCC")).toBeUndefined();
  expect(readRelayLink("https://r.example/pair#AAAA-BBBB-CCCC.short")).toBeUndefined();
  expect(relayUrl("https://r.example/")).toBe("https://r.example");
  for (const wrong of ["r.example", "file:///x", "https://a:b@r.example", "https://r.example/?a", ""])
    expect(() => relayUrl(wrong)).toThrow("whole address");
});

test("a machine that is not there fails at once", async () => {
  const way = await relayForward(relay.url, newIdentity().publicKey);
  ends.push(way.stop);
  await expect(fetch(`http://127.0.0.1:${way.port}/`)).rejects.toThrow();
});

/** A relay operator who writes everything down. `ready` counts hosts that came online. */
function curious() {
  type Data = { path: string; to?: WebSocket; early: Message[] };
  const seen: Buffer[] = [];
  let ready = Promise.withResolvers<void>();
  const server = Bun.serve<Data>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      const data = { path: new URL(request.url).pathname, early: [] };
      seen.push(Buffer.from(request.url + JSON.stringify([...request.headers])));
      return server.upgrade(request, { data }) ? undefined : new Response(null, { status: 400 });
    },
    websocket: {
      open(ws) {
        const to = (ws.data.to = new WebSocket(relay.url.replace("http", "ws") + ws.data.path));
        to.binaryType = "arraybuffer";
        to.onopen = () => ws.data.early.splice(0).forEach((message) => to.send(message));
        to.onmessage = ({ data }) => {
          const message: Message = typeof data === "string" ? data : new Uint8Array(data);
          seen.push(Buffer.from(message));
          ws.send(message);
          if (message === '{"ready":true}') ready.resolve();
        };
        to.onclose = ({ code }) => ws.close(code >= 4000 ? code : 1000);
      },
      message(ws, message) {
        seen.push(Buffer.from(message));
        const { to, early } = ws.data;
        if (to?.readyState === WebSocket.OPEN) to.send(message);
        else early.push(message);
      },
      close: (ws) => ws.data.to?.close(),
    },
  });
  ends.push(() => server.stop(true));
  return {
    url: "http://127.0.0.1:" + server.port,
    seen: () => Buffer.concat(seen),
    online() {
      ready = Promise.withResolvers();
      return ready.promise;
    },
  };
}
async function computer() {
  const project = await fixture();
  const secrets = new Map<string, SecretStore>();
  const start = () =>
    startHost({
      ...project,
      assets: resolve(import.meta.dir, "../../../examples/frontend"),
      run: async () => {},
      remote: {
        profile: project.profile,
        exec: async () => ({ code: 1, stdout: "", stderr: "" }),
        bind: { lan: "127.0.0.1", port: 0 },
        machineSecrets(id) {
          if (!secrets.has(id)) secrets.set(id, memorySecrets());
          return secrets.get(id)!;
        },
      },
    });
  let host = start();
  ends.push(async () => {
    await host.close();
    await rm(project.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  async function call(method: string, ...args: unknown[]) {
    const response = await fetch(host.origin + "/api/" + method, {
      method: "POST",
      headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
      body: JSON.stringify(args),
    });
    if (!response.ok) throw Error(await response.text());
    return response.json();
  }
  return {
    access: (action: AccessAction) => call("access", action) as Promise<AccessReply>,
    sharing: (id: string, action: AccessAction) => call("sharing", action, id) as Promise<AccessReply>,
    machines: (action: MachineAction) => call("machines", action) as Promise<MachineReply>,
    init: () => call("init") as Promise<Info>,
    guests: (action: GuestAction) => call("guests", action) as Promise<GuestReply>,
    enableGuests: () => call("preferences", "device", { guestSharingEnabled: true }),
    async restart() {
      await host.close();
      host = start();
    },
  };
}

test("sharing on a saved machine uses that machine's grants and protects its current client", async () => {
  const there = await computer(),
    here = await computer();
  await there.access({ type: "relay", url: relay.url, key: accessKey });
  const { code } = await there.access({
    type: "code",
    label: "Laptop",
    scopes: ["threads", "manageAccess"],
  });
  const {
    machines: [{ id }],
  } = await here.machines({ type: "add", link: code!.links[0].url });
  const { current, devices } = await here.sharing(id, { type: "snapshot" });
  expect(current).toBe(devices[0].id);
  expect(devices[0].name).toBe("Laptop");
  await expect(here.sharing(id, { type: "revoke", id: current! })).rejects.toThrow(
    "cannot manage access",
  );
  await expect(here.sharing(id, { type: "code", scopes: ["terminal"] })).rejects.toThrow(
    "cannot manage access",
  );
  const link = await here.sharing(id, { type: "code", scopes: ["threads"] });
  expect((await there.access({ type: "snapshot" })).pairingLinks?.[0].id).toBe(link.code!.id);
  await here.sharing(id, { type: "revokeLink", id: link.code!.id });
  expect((await there.access({ type: "snapshot" })).pairingLinks).toHaveLength(0);
});

test("a machine pairs, works and is revoked through a relay that learns nothing", async () => {
  const spy = curious();
  const [there, here] = [await computer(), await computer()];
  const on = await there.access({ type: "relay", url: spy.url + "/", key: accessKey });
  expect(on.relay).toEqual({ url: spy.url, state: "online" });
  // Nothing else was opened for it.
  expect({ network: on.network, endpoints: on.endpoints }).toEqual({ network: "off", endpoints: [] });
  expect(JSON.stringify(on)).not.toContain(accessKey);

  const { code } = await there.access({ type: "code" });
  expect(code!.links.map(({ kind }) => kind)).toEqual(["relay"]);
  const [{ url: link }] = code!.links;
  const { machines } = await here.machines({ type: "add", link });
  expect(machines).toMatchObject([{ kind: "relay", connected: true }]);
  await expect(here.machines({ type: "add", link })).rejects.toThrow("wrong, expired or already used");

  const { url } = await here.machines({ type: "open", id: machines[0].id });
  const { origin, hash } = new URL(url!);
  const token = hash.slice(1);
  const call = (method: string, session = token) =>
    fetch(`${origin}/api/${method}`, {
      method: "POST",
      headers: { authorization: "Bearer " + session, "x-w-code-page": "p" },
      body: "[]",
    });
  const answer = await call("init");
  expect(answer.status).toBe(200);
  const text = await answer.text();
  expect((await call("init", "x".repeat(43))).status).toBe(401);
  expect(await (await call("access")).text()).toContain("Only W Code on that computer");
  // The gateway still looks at who asks: a page that rebound its name to this port is refused.
  const rebound = await fetch(origin + "/session", {
    method: "POST",
    headers: { host: "evil.example", authorization: "Bearer " + token },
  });
  expect(rebound.status).toBe(403);

  const live = new WebSocket(origin.replace("http", "ws") + "/api/live?page=p", ["w-code", token]);
  const closed = new Promise<number>((done) => (live.onclose = ({ code }) => done(code)));
  await new Promise((done) => (live.onopen = done));

  const seen = spy.seen();
  const bare = code!.code.replaceAll("-", "");
  for (const secret of [accessKey, token, code!.code, bare, "/api/init", "authorization"])
    expect(seen.includes(secret)).toBeFalse();
  expect(text.length).toBeGreaterThan(200);
  expect(seen.includes(text.slice(20, 80))).toBeFalse();
  // It does see who meets, as the documentation says.
  expect(seen.includes(link.split(".").at(-1)!)).toBeTrue();

  const { devices } = await there.access({ type: "snapshot" });
  expect(devices).toMatchObject([{ kind: "machine", online: true }]);
  await there.access({ type: "revoke", id: devices[0].id });
  expect(await closed).toBe(4001);
  expect((await call("init")).status).toBe(401);
});

test("a guest reads a thread and sends a file through a relay that learns neither", async () => {
  const assets = await mkdtemp(join(tmpdir(), "w-code-relay-"));
  ends.push(() => rm(assets, { recursive: true, force: true }));
  await mkdir(join(assets, "guest"));
  await Bun.write(join(assets, "guest/index.html"), "<title>Shared thread</title>");
  await Bun.write(join(assets, "secret.txt"), "not for guests");
  const spy = curious();
  const there = await computer();
  await there.enableGuests();
  const [thread] = (await there.init()).state.threads;
  const share = {
    type: "share",
    thread: thread.id,
    hours: 1,
    messages: true,
    files: true,
  } as const;
  await expect(there.guests(share)).rejects.toThrow("Turn on network access or a relay");
  await there.access({ type: "relay", url: spy.url, key: accessKey });
  await expect(there.guests(share)).rejects.toThrow("Update W Code on the relay");
  expect((await fetch(relay.url + "/guest")).status).toBe(404);

  await there.access({ type: "relayOff" });
  await relay.stop();
  relay = startRelay({ accessKey, port: 0, assets });
  const page = await fetch(relay.url + "/guest");
  expect(await page.text()).toContain("Shared thread");
  expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
  for (const path of ["/secret.txt", "/guest/../secret.txt", "/guest/%2e%2e/secret.txt", "/index.html"])
    expect((await fetch(relay.url + path)).status).toBe(404);

  await there.access({ type: "relay", url: spy.url, key: accessKey });
  const { urls } = await there.guests(share);
  expect(urls!.map(({ kind }) => kind)).toEqual(["relay"]);
  const [, base, secret, key] = /^(.+)\/guest#([\w-]{43})\.([\w-]{43})$/.exec(urls![0].url)!;
  expect(base).toBe(spy.url);
  const net = overRelay(base, key, WebSocket);
  async function post(path: string, body: object, token = "") {
    const written = body instanceof FormData ? new Response(body) : Response.json(body);
    const answer = await net.request({
      path,
      headers: {
        "Content-Type": written.headers.get("content-type")!,
        ...(token && { authorization: "Bearer " + token }),
      },
      body: new Uint8Array(await written.arrayBuffer()),
    });
    return { status: answer.status, text: await answer.text() };
  }
  const { token } = JSON.parse((await post("/guest/join", { secret })).text);
  expect((await post("/guest/join", { secret })).status).toBe(401);
  const read = await post("/guest/thread", {}, token);
  expect(read.status).toBe(200);
  expect(JSON.parse(read.text).title).toBe(thread.title);

  // More than the 512 KB that may be on the way at once.
  const bytes = crypto.getRandomValues(new Uint8Array(60_000));
  const form = new FormData();
  form.set("text", "Look at this drawing");
  form.append("file", new File(Array(20).fill(bytes), "drawing.png"));
  expect((await post("/guest/message", form, token)).status).toBe(200);
  const [link] = (await there.guests({ type: "list" })).links;
  expect(link.proposed).toMatchObject([
    { text: "Look at this drawing", files: [{ name: "drawing.png", size: 1_200_000 }] },
  ]);

  // A guest who is in reaches nothing but the shared thread.
  expect((await post("/api/init", [], token)).status).toBe(401);
  const seen = spy.seen();
  for (const private_ of [
    secret,
    token,
    thread.title,
    "Look at this drawing",
    "drawing.png",
    "/guest/join",
  ])
    expect(seen.includes(private_)).toBeFalse();
  expect(seen.includes(bytes.subarray(0, 32))).toBeFalse();

  await there.guests({ type: "stop", id: link.id });
  expect((await post("/guest/thread", {}, token)).status).toBe(401);
});

test("the way back survives a restart of the relay and the host, and ends when it is turned off", async () => {
  const spy = curious();
  const [there, here] = [await computer(), await computer()];
  await expect(there.access({ type: "relay", url: spy.url, key: "not-the-access-key" })).rejects.toThrow(
    "Check the access key",
  );
  expect((await there.access({ type: "snapshot" })).relay).toBeUndefined();

  await there.access({ type: "relay", url: spy.url, key: accessKey });
  const { code } = await there.access({ type: "code" });
  const { machines } = await here.machines({ type: "add", link: code!.links[0].url });
  const { url } = await here.machines({ type: "open", id: machines[0].id });
  const { origin, hash } = new URL(url!);
  const session = () =>
    fetch(origin + "/session", {
      method: "POST",
      headers: { authorization: "Bearer " + hash.slice(1) },
    }).then(({ status }) => status);
  expect(await session()).toBe(200);

  const { port } = relay;
  let online = spy.online();
  await relay.stop();
  relay = startRelay({ accessKey, port });
  await online;
  expect(await session()).toBe(200);

  online = spy.online();
  await there.restart();
  await online;
  expect(await session()).toBe(200);

  const off = await there.access({ type: "relayOff" });
  expect({ relay: off.relay, port: off.port }).toEqual({ relay: undefined, port: 0 });
  await expect(session()).rejects.toThrow();
  await here.machines({ type: "disconnect", id: machines[0].id });
  await expect(here.machines({ type: "open", id: machines[0].id })).rejects.toThrow("through the relay");
});

test("the wrong host behind a relay gets neither the code nor the session", async () => {
  // Mallory runs the relay and answers for the host with a gateway that writes everything down.
  const heard: string[] = [];
  const fake = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      heard.push(request.url + (await request.text()));
      return Response.json({ id: "x", label: "x", key: "x", protocol: 1 });
    },
  });
  ends.push(() => fake.stop(true));
  const [victim, mallory]: Identity[] = [newIdentity(), newIdentity()];
  const { hostTunnel } = await import("./tunnel");
  const { connect } = await import("node:net");
  const evil = Bun.serve<{ tunnel?: ReturnType<typeof hostTunnel> }>({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, server) =>
      server.upgrade(request, { data: {} }) ? undefined : new Response(null, { status: 400 }),
    websocket: {
      open(ws) {
        ws.data.tunnel = hostTunnel(
          mallory,
          () => connect({ host: "127.0.0.1", port: fake.port!, allowHalfOpen: true }),
          { send: (bytes) => void ws.send(bytes), close: () => ws.close() },
        );
        ws.send("open");
      },
      message: (ws, message) => ws.data.tunnel!.message(new Uint8Array(Buffer.from(message))),
      close: (ws) => ws.data.tunnel!.closed(),
    },
  });
  ends.push(() => evil.stop(true));
  const here = await computer();
  const link = `http://127.0.0.1:${evil.port}/pair#AAAA-BBBB-CCCC.${victim.publicKey}`;
  await expect(here.machines({ type: "add", link })).rejects.toThrow("through the relay");
  expect(heard).toEqual([]);
  expect((await here.machines({ type: "list" })).machines).toEqual([]);
});
