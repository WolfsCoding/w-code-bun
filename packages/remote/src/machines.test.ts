import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { startHost } from "@w-code/server";
import type { Methods } from "@w-code/contracts";
import { control } from "./control";
import { exec, type Exec } from "./network";
import { sshArgs, sshTarget, wslDistros, type Hold } from "./reach";
import { standardScopes, type MachineAction, type MachineReply } from "./types";

// "ssh" and "wsl.exe" run a local shell whose home is a temporary folder, and the forward is a
// proxy in this process. No SSH server, key or config of this computer takes part.
let folder = "";
let away = "";
let assets = "";
let calls: { command: string; args: string[] }[] = [];
let held: { stopped: boolean; end: (stderr: string) => void }[] = [];
let secrets: Map<string, SecretStore>;
let here: ReturnType<typeof startHost>;
/** Answers in place of the fake, for the ways a login fails. */
let refuse: string | undefined;
let bun = true;
/** What `reg query` prints for WSL. Empty where there is none. */
let registry = "";
const distros = ["Ubuntu 24.04", "docker-desktop", "-e bad"]
  .map(
    (name) => `HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{1}\r
    DistributionName    REG_SZ    ${name}\r\n`,
  )
  .join("\r\n");

const sh = Bun.which("sh");
beforeEach(async () => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), "wcb-machines-")));
  away = join(folder, "away");
  assets = join(folder, "web");
  mkdirSync(away);
  await Bun.write(join(assets, "index.html"), "<title>W</title>");
  calls = [];
  held = [];
  secrets = new Map();
  refuse = undefined;
  bun = true;
  registry = "";
  here = start("here");
});
afterEach(async () => {
  await here.close();
  const other = join(away, ".w-code-bun");
  const running = await control(other, "status").catch(() => undefined);
  if (running) {
    await control(other, "stop");
    // It is no child of this process, so there is nothing to await.
    for (let alive = true; alive; await Bun.sleep(50))
      try {
        process.kill(running.pid, 0);
      } catch {
        alive = false;
      }
  }
  await rm(folder, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 });
});

const local: Exec = async (command, args, options) => {
  if (command === "tailscale") return { code: 1, stdout: "", stderr: "" };
  if (command === "reg") return { code: registry ? 0 : 1, stdout: registry, stderr: "" };
  calls.push({ command, args });
  if (refuse !== undefined) return { code: 255, stdout: "", stderr: refuse };
  // What the other machine's sshd or WSL would run.
  const line = command === "ssh" ? [sh!, "-c", args.at(-1)!] : args.slice(args.indexOf("--exec") + 1);
  const PATH = bun ? process.env.PATH! : "/usr/bin:/bin";
  const child = Bun.spawn([line[0] === "sh" ? sh! : line[0], ...line.slice(1)], {
    env: { ...process.env, HOME: away, USERPROFILE: away, SHELL: "/bin/sh", PATH, WCB_PROFILE: "" },
    stdin: options?.stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code: await child.exited, stdout: "Welcome to the other side!\n" + stdout, stderr };
};
const forward: Hold = (command, args) => {
  calls.push({ command, args });
  const exited = Promise.withResolvers<string>();
  const way = { stopped: false, end: exited.resolve };
  held.push(way);
  const spec = args[args.indexOf("-L") + 1]?.split(":");
  type Data = { other?: Bun.Socket<unknown>; waiting: Uint8Array[] };
  const server =
    command === "ssh"
      ? Bun.listen<Data>({
          hostname: spec[0],
          port: Number(spec[1]),
          socket: {
            async open(socket) {
              socket.data = { waiting: [] };
              const other = await Bun.connect({
                hostname: spec[2],
                port: Number(spec[3]),
                socket: {
                  data: (_, bytes) => void socket.write(bytes),
                  close: () => void socket.end(),
                },
              }).catch(() => undefined);
              // The host at the other end is gone, as it can be when a test ends.
              if (!other) return void socket.end();
              for (const bytes of socket.data.waiting) other.write(bytes);
              socket.data.other = other;
            },
            data({ data }, bytes) {
              if (data.other) data.other.write(bytes);
              else data.waiting.push(new Uint8Array(bytes));
            },
            close: ({ data }) => void data.other?.end(),
          },
        })
      : undefined;
  return {
    exited: exited.promise,
    stop() {
      way.stopped = true;
      server?.stop(true);
      exited.resolve("");
    },
  };
};
function start(name: string) {
  const profile = join(folder, name);
  mkdirSync(profile, { recursive: true });
  return startHost({
    assets,
    database: join(profile, "state.sqlite"),
    run: async () => {},
    remote: {
      profile,
      exec: local,
      hold: forward,
      bind: { lan: "127.0.0.1", port: 0 },
      machineSecrets(id) {
        if (!secrets.has(name + id)) secrets.set(name + id, memorySecrets());
        return secrets.get(name + id)!;
      },
    },
  });
}
async function call<M extends "access" | "machines" | "peerLinks">(
  host: ReturnType<typeof startHost>,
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
const machines = (action: MachineAction): Promise<MachineReply> => call(here, "machines", action);
/** A session as the page that opens `url` would use it. */
async function session(url: string) {
  const { origin, hash } = new URL(url);
  const response = await fetch(origin + "/session", {
    method: "POST",
    headers: { authorization: "Bearer " + hash.slice(1) },
  });
  return { status: response.status, body: response.ok ? await response.json() : undefined };
}

test("a machine is added with its pairing link, opens with its own session and is signed out", async () => {
  const there = start("there");
  await call(there, "access", { type: "network", mode: "lan" });
  const link = async () => (await call(there, "access", { type: "code" })).code!.links[0].url;
  const first = await link();
  const { machines: list, url: none } = await machines({ type: "add", link: first });
  expect(list).toMatchObject([{ kind: "direct", target: new URL(first).origin }]);
  expect(none).toBeUndefined();
  // A used link, half a link, and a link to this very host.
  await expect(machines({ type: "add", link: first })).rejects.toThrow("already used");
  await expect(machines({ type: "add", link: new URL(first).origin })).rejects.toThrow("whole");
  await expect(machines({ type: "add", link: "file:///pair#x" })).rejects.toThrow("whole");
  await call(here, "access", { type: "network", mode: "lan" });
  const own = (await call(here, "access", { type: "code" })).code!.links[0].url;
  await expect(machines({ type: "add", link: own })).rejects.toThrow("this computer");

  const { url } = await machines({ type: "open", id: list[0].id });
  expect(await session(url!)).toMatchObject({ status: 200, body: { device: { kind: "machine" } } });
  // Revoked over there, it says what to do. Forgotten here, it leaves the other one's list.
  const [device] = (await call(there, "access", { type: "snapshot" })).devices;
  await call(there, "access", { type: "revoke", id: device.id });
  await expect(machines({ type: "open", id: list[0].id })).rejects.toThrow("new code");
  await machines({ type: "add", link: await link() });
  expect((await call(there, "access", { type: "snapshot" })).devices).toHaveLength(1);
  expect((await machines({ type: "forget", id: list[0].id })).machines).toEqual([]);
  expect((await call(there, "access", { type: "snapshot" })).devices).toEqual([]);
  expect(await secrets.get("here" + list[0].id)!.get()).toBeNull();
  await there.close();
});

test("a session never goes to another host that took over the address", async () => {
  const there = start("there");
  const { endpoints } = await call(there, "access", { type: "network", mode: "lan" });
  const link = (await call(there, "access", { type: "code" })).code!.links[0].url;
  const [{ id }] = (await machines({ type: "add", link })).machines;
  await there.close();
  await expect(machines({ type: "open", id })).rejects.toThrow("Could not reach");
  const seen: (string | null)[] = [];
  const impostor = Bun.serve({
    hostname: "127.0.0.1",
    port: Number(new URL(endpoints[0].url).port),
    fetch(request) {
      seen.push(request.headers.get("authorization"));
      return Response.json({ id: "someone-else", label: "Studio", key: "k", protocol: 1 });
    },
  });
  await expect(machines({ type: "open", id })).rejects.toThrow("Another W Code");
  expect(seen).toEqual([null]);
  await impostor.stop(true);
});

async function build() {
  const built = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "../../../apps/server/src/cli/main.ts")],
    outdir: join(assets, "cli"),
    target: "bun",
  });
  expect(built.success).toBeTrue();
}
test.skipIf(!sh)(
  "SSH brings this build over, starts it, pairs once and opens again through a new forward",
  async () => {
    await build();
    const { url, machines: list } = await machines({ type: "ssh", target: "ada@studio:2222" });
    expect(list).toMatchObject([{ kind: "ssh", target: "ada@studio:2222", connected: true }]);
    expect(await session(url!)).toMatchObject({ status: 200, body: { host: { id: list[0].id } } });
    // The host over there listens on its own loopback only.
    const status = await control(join(away, ".w-code-bun"), "status");
    expect(status).toMatchObject({ kind: "serve", network: "off", endpoints: [] });
    expect(status.devices).toMatchObject([{ kind: "machine" }]);
    const sent = calls.filter(({ args }) => args.at(-1)!.includes("tar -xzf"));
    expect(sent).toHaveLength(1);

    // Whoever has a shell there may share its dev servers, and nobody did before.
    expect((await machines({ type: "servers", id: list[0].id })).servers).toBeNull();
    expect((await machines({ type: "shareServers", id: list[0].id })).servers).toBeArray();
    expect(await control(join(away, ".w-code-bun"), "status")).toMatchObject({ devServers: true });

    await machines({ type: "disconnect", id: list[0].id });
    expect(held[0].stopped).toBeTrue();
    await expect(session(url!)).rejects.toThrow();
    calls = [];
    const again = await machines({ type: "open", id: list[0].id });
    expect((await session(again.url!)).status).toBe(200);
    // Nothing to copy and no new code this time.
    expect(calls.some(({ args }) => args.at(-1)!.includes("tar -xzf"))).toBeFalse();
    expect(calls.some(({ args }) => args.at(-1)!.includes("--pair"))).toBeFalse();
    expect((await control(join(away, ".w-code-bun"), "status")).devices).toHaveLength(1);

    // Revoked over there, SSH access is enough to pair again.
    await control(join(away, ".w-code-bun"), "access", { type: "revokeAll" });
    await machines({ type: "disconnect", id: list[0].id });
    const back = await machines({ type: "open", id: list[0].id });
    expect((await session(back.url!)).status).toBe(200);
    // A forward that dies is not shown as open.
    held.at(-1)!.end("Connection reset");
    await Bun.sleep(0);
    expect((await machines({ type: "list" })).machines[0].connected).toBeFalse();
  },
  30_000,
);

test("only real WSL distributions are offered, and none are asked for elsewhere", async () => {
  registry = distros;
  expect(await wslDistros(local, "win32")).toEqual(["Ubuntu 24.04"]);
  expect(await wslDistros(local, "linux")).toEqual([]);
  expect(calls).toEqual([]);
});
test.skipIf(!sh || process.platform !== "win32")(
  "WSL gets scripts and files on stdin and a session through its shared port",
  async () => {
    await build();
    registry = distros;
    await expect(machines({ type: "wsl", distro: "docker-desktop" })).rejects.toThrow("No such");
    const { url, machines: list } = await machines({ type: "wsl", distro: "Ubuntu 24.04" });
    expect(list).toMatchObject([{ kind: "wsl", target: "Ubuntu 24.04", connected: true }]);
    expect(await session(url!)).toMatchObject({ status: 200, body: { device: { kind: "machine" } } });
    // Nothing in an argument that wsl.exe could rewrite.
    for (const { command, args } of calls) {
      expect(command).toBe("wsl.exe");
      expect(args.slice(0, 3)).toEqual(["-d", "Ubuntu 24.04", "--exec"]);
      expect(args.slice(3).join(" ")).toMatch(/^(sh -s|cat|dd of=\/tmp\/w-code-[\w-]+ bs=65536)$/);
    }
    // The distribution stays up while the way is open.
    expect(held.map((way) => way.stopped)).toEqual([false]);
    await machines({ type: "forget", id: list[0].id });
    expect(held[0].stopped).toBeTrue();
    expect((await control(join(away, ".w-code-bun"), "status")).devices).toEqual([]);
  },
  30_000,
);

test("a failed login says what to do and leaves nothing behind", async () => {
  await Bun.write(join(assets, "cli/main.js"), "");
  for (const [stderr, message] of [
    ["Host key verification failed.", "does not know the key"],
    ["ada@studio: Permission denied (publickey).", "SSH agent"],
    ["ssh: connect to host studio port 22: Connection refused", "Could not reach"],
  ]) {
    refuse = stderr;
    await expect(machines({ type: "ssh", target: "studio" })).rejects.toThrow(message);
  }
  expect((await machines({ type: "list" })).machines).toEqual([]);
  expect(held).toEqual([]);
});

test.skipIf(!sh)("a machine without Bun is told apart", async () => {
  await Bun.write(join(assets, "cli/main.js"), "");
  bun = false;
  await expect(machines({ type: "ssh", target: "studio" })).rejects.toThrow("Install Bun");
});

test("an SSH target is never an option, and the real ssh understands the options", async () => {
  for (const bad of ["-oProxyCommand=calc", "a b", "", "ada@-oX", "studio;ls", "studio:99999", "$(id)"])
    expect(() => sshTarget(bad)).toThrow("SSH address");
  if (!Bun.which("ssh")) return;
  // -G prints the settings without connecting, and -F keeps the user's own config out.
  const { code, stdout } = await exec("ssh", ["-F", "none", "-G", ...sshArgs("ada@studio:2222", [])]);
  expect(code).toBe(0);
  for (const line of ["user ada", "port 2222", "batchmode yes", "forwardagent no", "hostname studio"])
    expect(stdout.toLowerCase().split(/\r?\n/)).toContain(line);
});

test("saved routes belong to one identity, fail over in order and survive a restart", async () => {
  const there = start("there");
  const other = start("other");
  const link = async (host: typeof there) =>
    (await call(host, "access", { type: "code" })).code!.links[0].url;
  const { endpoints } = await call(there, "access", { type: "network", mode: "lan" });
  await call(other, "access", { type: "network", mode: "lan" });
  const proxy = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      return fetch(endpoints[0].url + url.pathname, {
        method: req.method,
        body: req.body,
        headers: { authorization: req.headers.get("authorization") ?? "" },
      });
    },
  });
  try {
    const [machine] = (await machines({ type: "add", link: await link(there) })).machines;
    const { id } = machine;
    const wrong = await link(other);
    await expect(machines({ type: "add", expected: id, link: wrong })).rejects.toThrow(
      "different environment",
    );
    expect((await call(other, "access", { type: "snapshot" })).devices).toHaveLength(0);
    const via = (await link(there)).replace(endpoints[0].url, proxy.url.origin);
    const [paired] = (await machines({ type: "add", expected: id, link: via })).machines;
    expect(paired.routes).toHaveLength(2);
    const route = paired.routes![1];
    await machines({ type: "route", route, id, to: 0 });
    await machines({
      type: "settings",
      id,
      patch: { weight: 100, pinned: true, link: "read", disabled: true },
    });
    await machines({ type: "balance", enabled: true });
    await expect(machines({ type: "open", id })).rejects.toThrow("Enable");
    await proxy.stop(true);
    await here.close();

    here = startHost({
      assets,
      database: join(folder, "here", "state.sqlite"),
      run: async () => {},
      remote: {
        profile: join(folder, "here"),
        exec: local,
        hold: forward,
        machineSecrets: (id) => secrets.get("here" + id)!,
      },
    });
    const saved = await machines({ type: "list" });
    expect(saved.balance).toBe(true);
    expect(saved.machines[0]).toMatchObject({
      pinned: true,
      weight: 100,
      link: "read",
      disabled: true,
      target: route.target,
    });
    await machines({ type: "settings", id, patch: { disabled: false } });
    const [fallback] = (await machines({ type: "check", id })).machines;
    expect(fallback.activeRoute?.target).toBe(machine.target);
    await machines({ type: "route", id, route, to: null });
    await expect(machines({ type: "route", id, route: machine.routes![0], to: null })).rejects.toThrow(
      "last route",
    );
    await expect(machines({ type: "settings", id, patch: { weight: 99 as 100 } })).rejects.toThrow(
      "Invalid environment",
    );
    await machines({ type: "forget", id });
    expect((await machines({ type: "list" })).machines).toHaveLength(0);
  } finally {
    await proxy.stop(true);
    await Promise.all([there.close(), other.close()]);
  }
});

test("only an administrator can link back to a previously paired machine", async () => {
  const there = start("there");
  try {
    for (const host of [here, there]) await call(host, "access", { type: "network", mode: "lan" });
    const link = async (host: typeof there, admin = false) =>
      (await call(host, "access", { type: "code", scopes: admin ? standardScopes : undefined })).code!
        .links[0].url;
    const first = await machines({ type: "add", link: await link(there) });
    const { id } = first.machines[0];
    const change = { id: first.localId!, access: "read" as const };
    await expect(call(here, "peerLinks", id, change)).rejects.toThrow("administration");
    await machines({ type: "add", link: await link(there, true) });
    await expect(call(here, "peerLinks", id, change)).rejects.toThrow("Pair that environment");
    await call(there, "machines", { type: "add", link: await link(here) });
    expect(await call(here, "peerLinks", id, change)).toMatchObject([{ id: change.id, access: "read" }]);
    expect(await call(here, "peerLinks", id, { ...change, access: "off" })).toMatchObject([
      { id: change.id, access: "off" },
    ]);
  } finally {
    await there.close();
  }
});
