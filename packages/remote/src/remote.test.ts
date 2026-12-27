import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, realpath, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { kinds, readFrame } from "@w-code/contracts/calls";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import type { Info } from "@w-code/contracts";
import { sendAsset } from "./assets";
import { control, NoHost } from "./control";
import { isOwnHost, mayConnect, type Exec } from "./network";
import { newCode, readCode, tries } from "./store";
import type { AccessAction, AccessReply, PairReply } from "./types";

let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
let root: string;
let clock = Date.now();
let commands: string[][] = [];
// Never the Tailscale of the computer the tests run on.
const noTailscale: Exec = async (command, args) => {
  commands.push([command, ...args]);
  throw Error("not found");
};
const start = (exec = noTailscale) =>
  startHost({
    ...project,
    assets: resolve(import.meta.dir, "../../../examples/frontend"),
    terminal: true,
    remote: {
      profile: project.profile,
      exec,
      now: () => clock,
      bind: { lan: "127.0.0.1", port: 0 },
    },
    run: async (input, emit) => {
      emit({ type: "text", value: "started" });
      if (input.prompt === "wait")
        await new Promise<void>((done) =>
          input.signal.addEventListener("abort", () => done(), { once: true }),
        );
    },
  });
beforeEach(async () => {
  project = await fixture();
  root = await realpath(project.root);
  clock = Date.now();
  commands = [];
  host = start();
});
afterEach(async () => {
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
});
function local(method: string, args: unknown = []) {
  return fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
}
async function access(action: AccessAction): Promise<AccessReply> {
  const response = await local("access", [action]);
  if (!response.ok) throw Error(await response.text());
  return response.json();
}
/** Turns network access on and returns the gateway's address. */
async function open() {
  return (await access({ type: "network", mode: "lan" })).endpoints[0].url;
}
const code = async () => (await access({ type: "code" })).code!.code;
const pair = (gateway: string, code: string, headers: Record<string, string> = {}) =>
  fetch(gateway + "/pair", { method: "POST", headers, body: JSON.stringify({ code, name: "Phone" }) });
async function paired(gateway: string) {
  return (await (await pair(gateway, await code())).json()) as PairReply;
}
const remote = (gateway: string, token: string, method: string, args: unknown = [], headers = {}) =>
  fetch(gateway + "/api/" + method, {
    method: "POST",
    headers: { authorization: "Bearer " + token, ...headers },
    body: JSON.stringify(args),
  });
function socket(url: string, options: ConstructorParameters<typeof WebSocket>[1]) {
  const ws = new WebSocket(url, options);
  const opened = Promise.withResolvers<boolean>();
  const closed = Promise.withResolvers<number>();
  ws.onopen = () => opened.resolve(true);
  ws.onclose = (event) => {
    opened.resolve(false);
    closed.resolve(event.code);
  };
  return { ws, opened: opened.promise, closed: closed.promise };
}

test("nothing listens for other devices until network access is on, and nothing after it is off", async () => {
  const before = await access({ type: "snapshot" });
  expect(before).toMatchObject({ network: "off", port: 0, endpoints: [], devices: [] });
  const gateway = await open();
  const { token } = await paired(gateway);
  expect((await remote(gateway, token, "init")).ok).toBeTrue();
  await access({ type: "network", mode: "off" });
  await expect(fetch(gateway)).rejects.toThrow();
  // Turning it on again keeps the port and the device.
  expect(await open()).toBe(gateway);
  expect((await remote(gateway, token, "init")).ok).toBeTrue();
});

test("a code pairs one device once", async () => {
  const gateway = await open();
  const shown = await code();
  // As typed on a phone: small letters, no dashes.
  const first = await pair(gateway, shown.toLowerCase().replaceAll("-", " "));
  expect(first.ok).toBeTrue();
  const { token, device } = (await first.json()) as PairReply;
  expect(device).toMatchObject({ name: "Phone", kind: "browser" });
  expect((await pair(gateway, shown)).status).toBe(401);
  const info = (await (await remote(gateway, token, "init")).json()) as Info;
  expect(info.projects.map((item) => item.id)).toEqual([root]);
  expect(info.remote?.device).toBe("Phone");
  expect(info.desktop).toBeFalse();
});

test("two tries with one code at the same time give one session", async () => {
  const gateway = await open();
  const shown = await code();
  const answers = await Promise.all(Array.from({ length: 6 }, () => pair(gateway, shown)));
  expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
  expect((await access({ type: "snapshot" })).devices).toHaveLength(1);
});

test("pairing links can be individually revoked and never disclose their codes again", async () => {
  const gateway = await open();
  const first = (await access({ type: "code", label: "One", scopes: ["threads"] })).code!;
  const other = (await access({ type: "code", label: "Two", scopes: ["files"] })).code!;
  const snapshot = await access({ type: "snapshot" });
  expect(snapshot.pairingLinks).toHaveLength(2);
  expect(JSON.stringify(snapshot)).not.toContain(first.code);
  expect(JSON.stringify(snapshot)).not.toContain(other.code);
  await access({ type: "revokeLink", id: first.id });
  expect((await pair(gateway, first.code)).status).toBe(401);
  expect((await pair(gateway, other.code)).ok).toBeTrue();
  expect((await access({ type: "snapshot" })).pairingLinks).toHaveLength(0);
  await expect(access({ type: "code", scopes: [] })).rejects.toThrow("permission");
});

test("restricted grants survive restart, block writes and cannot delegate privileges", async () => {
  const gateway = await open();
  const scopes: NonNullable<PairReply["device"]["scopes"]> = ["threads", "files", "diagnostics"];
  const link = (await access({ type: "code", label: "Desk tablet", scopes: [...scopes] })).code!;
  const { token, device } = (await (await pair(gateway, link.code)).json()) as PairReply;
  expect(device).toMatchObject({ name: "Desk tablet", scopes });
  await host.close();
  host = start();
  await access({ type: "snapshot" });
  const info = (await (await remote(gateway, token, "init")).json()) as Info;
  expect(info.remote?.scopes).toEqual([...scopes]);
  expect(info.terminalProfiles).toEqual([]);
  expect((await remote(gateway, token, "files", [root])).ok).toBeTrue();
  for (const method of ["run", "persist", "attach", "save", "gitAction", "preferences", "saveTask"])
    expect(await (await remote(gateway, token, method, ["test"])).text()).toContain("permission");
  expect(
    (await remote(gateway, token, "sharing", [{ type: "code", scopes: ["threads"] }])).ok,
  ).toBeFalse();
  expect(
    await socket(gateway.replace("http", "ws") + "/api/terminal", ["w-code", token]).opened,
  ).toBeFalse();
  const grant = (await access({ type: "code", scopes: ["threads", "manageAccess"] })).code!;
  const manager = (await (await pair(gateway, grant.code)).json()) as PairReply;
  const change = (action: AccessAction) => remote(gateway, manager.token, "sharing", [action]);
  for (const action of [
    { type: "code" },
    { type: "code", scopes: ["operate"] },
    { type: "network", mode: "off" },
    { type: "revoke", id: manager.device.id },
  ] satisfies AccessAction[])
    expect((await change(action)).ok).toBeFalse();
  expect((await change({ type: "code", scopes: ["threads"] })).ok).toBeTrue();
  expect((await change({ type: "revokeAll" })).ok).toBeTrue();
  expect((await remote(gateway, token, "init")).status).toBe(401);
  expect((await change({ type: "snapshot" })).ok).toBeTrue();
});

test("approval is explicit and a pending device has no session", async () => {
  const gateway = await open();
  await access({ type: "approval", on: true });
  for (const type of ["deny", "approve"] as const) {
    const shown = await code();
    const reply = pair(gateway, shown);
    let waiting: AccessReply;
    do {
      await Bun.sleep(10);
      waiting = await access({ type: "snapshot" });
    } while (!waiting.requests?.length);
    expect(waiting.devices).toHaveLength(0);
    const request = waiting.requests[0];
    expect(request.confirmation).toBe(shown.slice(-4));
    await access({ type, id: request.id });
    expect((await reply).status).toBe(type === "approve" ? 200 : 403);
    await expect(access({ type, id: request.id })).rejects.toThrow("no longer waiting");
  }
  expect((await access({ type: "snapshot" })).devices).toHaveLength(1);
});

test("an expired code and a code from before a restart are refused", async () => {
  let gateway = await open();
  const old = await code();
  clock += 5 * 60_000;
  expect((await pair(gateway, old)).status).toBe(401);
  const kept = await code();
  await host.close();
  host = start();
  gateway = await open();
  expect((await pair(gateway, kept)).status).toBe(401);
});

test("guessing is cut off, for the right code too, and codes are not predictable", async () => {
  const gateway = await open();
  const right = await code();
  const answers: number[] = [];
  for (let i = 0; i < 12; i++) answers.push((await pair(gateway, newCode())).status);
  expect(answers).toEqual([...Array(10).fill(401), 429, 429]);
  expect((await pair(gateway, right)).status).toBe(429);
  clock += 61_000;
  expect((await pair(gateway, right)).ok).toBeTrue();
  expect(new Set(Array.from({ length: 1000 }, newCode)).size).toBe(1000);
  expect(readCode("oil0-1234-5678")).toBe("0110-1234-5678");
  for (const bad of ["", "ABCD", "ABCD-EFGH-JKM!", "U".repeat(12), {}, null])
    expect(readCode(bad)).toBeUndefined();
  // Many addresses together run into the limit for everyone.
  const limit = tries(() => 0);
  for (let i = 0; i < 60; i++) {
    limit.check("10.0.0." + i);
    limit.fail("10.0.0." + i);
  }
  expect(() => limit.check("10.0.1.1")).toThrow("Too many tries");
});

test("a session ends when it is revoked, signed out or unused for 30 days", async () => {
  const gateway = await open();
  const [lost, left, idle] = [await paired(gateway), await paired(gateway), await paired(gateway)];
  for (const { token } of [lost, left, idle])
    expect((await remote(gateway, token, "projects")).ok).toBeTrue();
  await access({ type: "revoke", id: lost.device.id });
  expect((await remote(gateway, lost.token, "projects")).status).toBe(401);
  await fetch(gateway + "/sign-out", {
    method: "POST",
    headers: { authorization: "Bearer " + left.token },
  });
  expect((await remote(gateway, left.token, "projects")).status).toBe(401);
  // Use keeps a session alive.
  clock += 20 * 24 * 3600_000;
  expect((await remote(gateway, idle.token, "projects")).ok).toBeTrue();
  clock += 20 * 24 * 3600_000;
  expect((await remote(gateway, idle.token, "projects")).ok).toBeTrue();
  clock += 31 * 24 * 3600_000;
  expect((await remote(gateway, idle.token, "projects")).status).toBe(401);
  expect((await access({ type: "snapshot" })).devices).toEqual([]);
});

test("revoking a device cuts its running stream and its sockets", async () => {
  const gateway = await open();
  const { token, device } = await paired(gateway);
  const page = { "x-w-code-page": "phone" };
  await remote(gateway, token, "init", [], page);
  const run = await remote(
    gateway,
    token,
    "run",
    { id: "t", workspace: root, provider: "codex", access: "read-only", prompt: "wait", model: "" },
    page,
  );
  const reader = run.body!.getReader();
  await reader.read();
  const terminal = socket(gateway.replace("http", "ws") + "/api/terminal", ["w-code", token]);
  const live = socket(gateway.replace("http", "ws") + "/api/live?page=phone", ["w-code", token]);
  const calls = socket(gateway.replace("http", "ws") + "/api/calls?page=phone", ["w-code", token]);
  expect(await Promise.all([terminal.opened, live.opened, calls.opened])).toEqual([true, true, true]);
  expect((await access({ type: "snapshot" })).devices[0].online).toBeTrue();
  await access({ type: "revoke", id: device.id });
  expect(await Promise.all([terminal.closed, live.closed, calls.closed])).toEqual([4001, 4001, 4001]);
  let ended = false;
  while (!ended) ended = (await reader.read()).done;
  // The turn itself goes on, as it does when a window closes.
  expect(await (await local("cancel", ["t"])).json()).toBeTrue();
});

test("a shell outlives the page of its device, and ends when the device is revoked", async () => {
  const gateway = await open();
  const { token, device } = await paired(gateway);
  const init = async (): Promise<Info> => (await remote(gateway, token, "init")).json();
  const { terminalProfiles } = await init();
  const { ws, opened, closed } = socket(gateway.replace("http", "ws") + "/api/terminal", [
    "w-code",
    token,
  ]);
  expect(await opened).toBeTrue();
  const printed = new Promise((done) => (ws.onmessage = done));
  const place = { id: "shell", thread: "t", profile: terminalProfiles![0], cwd: root };
  ws.send(JSON.stringify({ type: "open", token: "", ...place, cols: 80, rows: 20 }));
  await printed;
  ws.close();
  await closed;
  expect((await init()).terminals!.sessions).toMatchObject([{ id: "shell" }]);
  await access({ type: "revoke", id: device.id });
  const own: Info = await (await local("init")).json();
  expect(own.terminals!.sessions).toEqual([]);
});

test("the window's token does not work on the gateway, and a session does not work on the window", async () => {
  const gateway = await open();
  const { token } = await paired(gateway);
  const own = new URL(host.url).hash.slice(1);
  expect((await remote(gateway, own, "init")).status).toBe(401);
  expect((await remote(gateway, "", "init")).status).toBe(401);
  expect((await remote(gateway, "x".repeat(5000), "init")).status).toBe(401);
  const wrong = await fetch(host.origin + "/api/init", {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + token },
    body: "[]",
  });
  expect(wrong.status).toBe(403);
  // The database holds no session that could be used.
  const saved = readFileSync(project.database, "latin1") + readFileSync(project.database + "", "latin1");
  expect(saved.includes(token)).toBeFalse();
});

test("a page from another site is refused, whatever it sends", async () => {
  const gateway = await open();
  const { token } = await paired(gateway);
  const foreign = [
    { origin: "https://evil.example" },
    { origin: "null" },
    { origin: host.origin },
    { origin: gateway.replace("127.0.0.1", "localhost") },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
    { origin: "null", "sec-fetch-site": "cross-site" },
  ] as Record<string, string>[];
  for (const headers of foreign) {
    expect((await remote(gateway, token, "init", [], headers)).status).toBe(403);
    expect((await pair(gateway, await code(), headers)).status).toBe(403);
  }
  expect((await remote(gateway, token, "init", [], { origin: gateway })).ok).toBeTrue();
  const url = gateway.replace("http", "ws") + "/api/terminal";
  const evil = { headers: { origin: "https://evil.example" }, protocols: ["w-code", token] };
  expect(await socket(url, evil as never).opened).toBeFalse();
  expect(await socket(url, ["w-code", "wrong"]).opened).toBeFalse();
  expect(await socket(url, []).opened).toBeFalse();
  // No answer invites another origin in, and no page may frame the workbench.
  const index = await fetch(gateway + "/", { headers: { origin: "https://evil.example" } });
  expect(index.headers.get("access-control-allow-origin")).toBeNull();
  expect(index.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
});

test("a name that was rebound to this computer is refused", async () => {
  const gateway = await open();
  const { token } = await paired(gateway);
  const { port } = new URL(gateway);
  for (const name of ["evil.example", "127.0.0.1.evil.example", "localhost.evil.example", "", "[::1]"]) {
    const rebound = { host: name + ":" + port, origin: "http://" + name + ":" + port };
    expect((await remote(gateway, token, "init", [], rebound)).status).toBe(403);
    expect((await pair(gateway, await code(), rebound)).status).toBe(403);
    expect((await fetch(gateway + "/", { headers: { host: rebound.host } })).status).toBe(403);
  }
  expect(isOwnHost("desk.tail1.ts.net", ["desk.tail1.ts.net"])).toBeTrue();
  expect(isOwnHost("desk.tail1.ts.net.evil.example", ["desk.tail1.ts.net"])).toBeFalse();
  expect(isOwnHost("192.168.1.5:4780", [])).toBeTrue();
  expect(isOwnHost("300.168.1.5", [])).toBeFalse();
  expect(isOwnHost(null, [])).toBeFalse();
});

test("each network mode lets in only the addresses it names", () => {
  const all = [
    "127.0.0.1",
    "100.100.1.2",
    "192.168.1.9",
    "10.0.0.8",
    "172.20.0.4",
    "8.8.8.8",
    "172.32.0.1",
    "",
  ];
  const allowed = (mode: "off" | "tailnet" | "lan") =>
    all.filter((address) => mayConnect(mode, address));
  expect(allowed("off")).toEqual(["127.0.0.1"]);
  expect(allowed("tailnet")).toEqual(["127.0.0.1", "100.100.1.2"]);
  expect(allowed("lan")).toEqual(all.slice(0, 5));
  expect(mayConnect("lan", "::ffff:192.168.1.9")).toBeTrue();
  expect(mayConnect("lan", "2001:db8::1")).toBeFalse();
});

test("a device cannot let others in or open dialogs on the computer", async () => {
  const gateway = await open();
  const { token } = await paired(gateway);
  for (const action of [{ type: "code" }, { type: "snapshot" }, { type: "network", mode: "off" }]) {
    const refused = await remote(gateway, token, "access", [action]);
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("Only W Code on that computer");
  }
  for (const method of [
    "pickFolder",
    "windowTitle",
    "useFrontend",
    "openBuiltin",
    "openLink",
    "snapShots",
    "connect",
  ])
    expect(await (await remote(gateway, token, method, [""])).text()).toContain("Only W Code on that");
  const { ws, opened } = socket(gateway.replace("http", "ws") + "/api/calls?page=phone", [
    "w-code",
    token,
  ]);
  ws.binaryType = "arraybuffer";
  expect(await opened).toBeTrue();
  const refused = new Promise<string>((done) => {
    ws.onmessage = ({ data }) => {
      const { kind, data: part } = readFrame(data);
      if (kind === kinds.part) done(new TextDecoder().decode(part));
    };
  });
  ws.send(JSON.stringify({ id: 1, call: "access", args: [{ type: "code" }] }));
  expect(await refused).toContain("Only W Code on that computer");
  // The command's own address answers on the window's listener only.
  expect((await fetch(gateway + "/control/window", { method: "POST", body: "[]" })).status).toBe(401);
  expect((await remote(gateway, token, "../control/window")).status).toBe(404);
});

test("without a session only the page, the descriptor and pairing answer", async () => {
  const gateway = await open();
  const descriptor = await (await fetch(gateway + "/.well-known/w-code-bun")).json();
  expect(Object.keys(descriptor).sort()).toEqual(["id", "key", "label", "protocol"]);
  expect((await fetch(gateway + "/")).ok).toBeTrue();
  expect((await fetch(gateway + "/..%2f..%2f..%2fpackage.json")).status).toBe(404);
  for (const path of ["/api/init", "/api/run", "/api/access", "/sign-out", "/anything"])
    expect((await fetch(gateway + path, { method: "POST", body: "[]" })).status).toBe(401);
  expect((await fetch(gateway + "/api/init", { method: "DELETE" })).status).toBe(403);
  const big = await fetch(gateway + "/pair", { method: "POST", body: "x".repeat(100_000) });
  expect(big.status).toBe(403);
  expect((await fetch(gateway + "/pair", { method: "POST", body: "[1]" })).status).toBe(400);
});

test("a device gets a file of the workbench small, and only again after it changed", async () => {
  const folder = await mkdtemp(join(tmpdir(), "w-code-assets-"));
  try {
    const path = join(folder, "main.js");
    const send = (headers: Record<string, string>) =>
      sendAsset(new Request("http://host/main.js", { headers }), path, { "Cache-Control": "no-store" });
    const time = new Date(1e12);
    const first = "export const value = 1;\n".repeat(1000);
    await Bun.write(path, first);
    await utimes(path, time, time);
    const plain = await send({});
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(await plain.text()).toBe(first);
    const packed = await send({ "accept-encoding": "gzip, br" });
    expect(packed.headers.get("content-encoding")).toBe("gzip");
    expect(packed.headers.get("content-type")).toStartWith("text/javascript");
    const bytes = await packed.bytes();
    expect(bytes.length).toBeLessThan(first.length / 10);
    expect(new TextDecoder().decode(Bun.gunzipSync(bytes))).toBe(first);

    const tag = { "if-none-match": packed.headers.get("etag")! };
    expect((await send(tag)).status).toBe(304);
    // The next build has the same size and time.
    const next = first.replaceAll("1", "2");
    await Bun.write(path, next);
    await utimes(path, time, time);
    const changed = await send(tag);
    expect(changed.status).toBe(200);
    expect(await changed.text()).toBe(next);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a page an agent showed opens on a device, in the device's workbench only", async () => {
  const gateway = await open();
  const db = new Database(project.database);
  db.run("INSERT INTO frames VALUES ('page','t','<p>Hi</p>',NULL)");
  db.close();
  const page = await fetch(gateway + "/frame/page");
  expect(await page.text()).toContain("<p>Hi</p>");
  expect(page.headers.get("content-security-policy")).toContain("frame-ancestors " + gateway);
  expect((await fetch(gateway + "/frame/other")).status).toBe(404);
  const workbench = await fetch(gateway + "/");
  expect(workbench.headers.get("content-security-policy")).toContain(`frame-src ${gateway}/frame/`);
});

test("a device's name cannot carry control characters or text of any length", async () => {
  const gateway = await open();
  const name = "\u202EPhone\n" + "x".repeat(500);
  await fetch(gateway + "/pair", { method: "POST", body: JSON.stringify({ code: await code(), name }) });
  const [device] = (await access({ type: "snapshot" })).devices;
  expect(device.name).toStartWith("Phone x");
  expect(device.name.length).toBeLessThanOrEqual(80);
});

test("the command reaches the host through its file, and a web page cannot", async () => {
  const file = JSON.parse(readFileSync(join(project.profile, "host.json"), "utf8"));
  expect(await control(project.profile, "status")).toMatchObject({ pid: process.pid, network: "off" });
  expect((await control(project.profile, "window")).url).toBe(host.url);
  const ask = (headers: Record<string, string>) =>
    fetch(host.origin + "/control/window", { method: "POST", headers, body: "[]" });
  const authorization = "Bearer " + file.token;
  expect((await ask({ authorization })).ok).toBeTrue();
  expect((await ask({ authorization, origin: host.origin })).status).toBe(403);
  expect((await ask({ authorization, "sec-fetch-site": "same-origin" })).status).toBe(403);
  expect((await ask({ authorization, host: "evil.example" })).status).toBe(403);
  expect((await ask({ authorization: "Bearer " + new URL(host.url).hash.slice(1) })).status).toBe(403);
  await host.close();
  expect(await Bun.file(join(project.profile, "host.json")).exists()).toBeFalse();
  await expect(control(project.profile, "status")).rejects.toBeInstanceOf(NoHost);
});

test("Tailscale Serve is only touched when it is switched, and its name is then accepted", async () => {
  await access({ type: "snapshot" });
  expect(commands.every((command) => command.join(" ") === "tailscale status --json")).toBeTrue();
  await expect(access({ type: "tailscaleServe", on: true })).rejects.toThrow("Install Tailscale");
  await host.close();
  const calls: string[] = [];
  host = start(async (command, args) => {
    calls.push([command, ...args].join(" "));
    const status = {
      BackendState: "Running",
      Self: { DNSName: "desk.tail1.ts.net.", TailscaleIPs: ["100.99.1.2"] },
    };
    return { code: 0, stdout: args[0] === "status" ? JSON.stringify(status) : "", stderr: "" };
  });
  const on = await access({ type: "tailscaleServe", on: true });
  expect(on.endpoints).toEqual([{ url: "https://desk.tail1.ts.net", kind: "https" }]);
  expect(calls).toContain(`tailscale serve --bg --yes --https=443 http://127.0.0.1:${on.port}`);
  const shown = (await access({ type: "code" })).code!;
  expect(shown.links[0].url).toBe("https://desk.tail1.ts.net/pair#" + shown.code);
  // As Tailscale passes it on.
  const headers = { host: "desk.tail1.ts.net", origin: "https://desk.tail1.ts.net" };
  expect((await pair("http://127.0.0.1:" + on.port, shown.code, headers)).ok).toBeTrue();
  await access({ type: "tailscaleServe", on: false });
  expect(calls).toContain("tailscale serve --https=443 off");
  const custom = await access({ type: "tailscaleServe", on: true, port: 8443 });
  expect(custom.endpoints[0].url).toBe("https://desk.tail1.ts.net:8443");
  await access({ type: "tailscaleServe", on: false });
  expect(calls).toContain("tailscale serve --https=8443 off");
  await expect(access({ type: "tailscaleServe", on: true, port: 0 })).rejects.toThrow("65535");
  await expect(fetch("http://127.0.0.1:" + on.port)).rejects.toThrow();
});

test("a device whose page the host forgot is told to load again", async () => {
  const gateway = await open();
  const { token } = await paired(gateway);
  const page = { "x-w-code-page": "phone" };
  expect((await remote(gateway, token, "sync", [], page)).status).toBe(409);
  await remote(gateway, token, "init", [], page);
  expect((await remote(gateway, token, "sync", [], page)).ok).toBeTrue();
});
