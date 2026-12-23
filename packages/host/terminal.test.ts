import { test, expect, beforeEach, afterEach } from "bun:test";
import { mkdir, realpath, rename, rm, symlink } from "node:fs/promises";
import { resolve } from "node:path";
import { fixture } from "../../scripts/fixture";
import { startHost } from "./index";

let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
let root: string;
const assets = resolve(import.meta.dir, "../../examples/frontend");
const windows = process.platform === "win32";
function api(method: string, args: unknown[] = [], target = host) {
  return fetch(target.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: target.origin, authorization: "Bearer " + new URL(target.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
}
beforeEach(async () => {
  project = await fixture();
  root = await realpath(project.root);
  host = startHost({ ...project, assets, terminal: true });
  // A shell only starts in a folder the host has open.
  expect((await api("init")).ok).toBeTrue();
});
afterEach(async () => {
  host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
});

function connect(target = host, origin = target.origin) {
  // The shared DOM declarations omit Bun's headers overload.
  const Client = WebSocket as typeof WebSocket &
    (new (url: string, options: Bun.WebSocketOptions) => WebSocket);
  const ws = new Client(target.origin.replace(/^http/, "ws") + "/api/terminal", { headers: { origin } });
  ws.binaryType = "arraybuffer";
  const decoder = new TextDecoder();
  let output = "";
  ws.onmessage = (event) => (output += decoder.decode(event.data, { stream: true }));
  const opened = new Promise<boolean>((resolve) => {
    ws.onopen = () => resolve(true);
    ws.onerror = () => resolve(false);
  });
  const closed = new Promise<number>((resolve) => {
    ws.onclose = (e) => resolve(e.code);
  });
  const send = (payload: object) => ws.send(JSON.stringify(payload));
  const open = (extra: object = {}) =>
    send({
      type: "open",
      profile: windows ? "PowerShell" : "Shell",
      token: new URL(target.url).hash.slice(1),
      cwd: root,
      cols: 120,
      rows: 20,
      ...extra,
    });
  return { ws, send, opened, closed, open, output: () => output };
}

async function until(test: () => boolean) {
  for (let n = 0; n < 150; n++) {
    if (test()) return;
    await Bun.sleep(40);
  }
  throw Error("Terminal condition timed out");
}
test("rejects foreign origins and hosts without built-in terminal access", async () => {
  const other = startHost({ ...project, assets });
  try {
    expect(await connect(host, "http://other.invalid").opened).toBeFalse();
    expect(await connect(other).opened).toBeFalse();
  } finally {
    other.close();
  }
});
test("rejects foreign capabilities, invalid sizes, disallowed profiles, unknown folders and unauthenticated input", async () => {
  const other = startHost({ ...project, assets, terminal: true });
  const unlisted = resolve(project.profile, "atlas");
  await mkdir(unlisted);
  try {
    for (const invalid of [
      { token: new URL(other.url).hash.slice(1) },
      { cols: -1 },
      { rows: 1.5 },
      { profile: "fake.exe" },
      { cwd: undefined },
      { cwd: ".." },
      { cwd: resolve(root, "src") },
      { cwd: project.profile },
      { cwd: await realpath(unlisted) },
      { type: "input", data: "" },
    ]) {
      const client = connect();
      expect(await client.opened).toBeTrue();
      client.open(invalid);
      expect(await client.closed).toBe(1008);
      expect(client.output()).toBe("");
    }
    // The other host has not opened the project yet.
    const early = connect(other);
    expect(await early.opened).toBeTrue();
    early.open();
    expect(await early.closed).toBe(1008);
  } finally {
    other.close();
  }
});

test("refuses a project root replaced by a link after startup", async () => {
  const moved = project.root + "-moved";
  await rename(project.root, moved);
  await symlink(moved, project.root, windows ? "junction" : "dir");
  const client = connect();
  expect(await client.opened).toBeTrue();
  client.open();
  expect(await client.closed).toBe(1008);
  expect(client.output()).toBe("");
});
function running(pid: number) {
  const result = Bun.spawnSync([
    resolve(process.env.SystemRoot!, "System32/tasklist.exe"),
    "/FI",
    "PID eq " + pid,
    "/FO",
    "CSV",
    "/NH",
  ]);
  expect(result.exitCode).toBe(0);
  return result.stdout.toString().includes('","' + pid + '","');
}
test.if(windows)(
  "ConPTY starts at the fixture root, resizes and stops on disconnect and host close",
  async () => {
    const sessions = [];
    for (let i = 0; i < 2; i++) {
      const client = connect();
      expect(await client.opened).toBeTrue();
      client.open();
      await until(() => client.output().includes("orbit>"));
      client.send({ type: "resize", cols: 110, rows: 18 });
      client.send({
        type: "input",
        data: 'Write-Output ("shell={0};width={1};end" -f $PID,[Console]::WindowWidth)\r',
      });
      const pattern = /shell=(\d+);width=110;end/;
      await until(() => pattern.test(client.output()));
      const pid = Number(pattern.exec(client.output())![1]);
      expect(running(pid)).toBeTrue();
      sessions.push({ client, pid });
    }
    const [a, b] = sessions;
    expect(a.pid).not.toBe(b.pid);
    b.client.send({
      type: "input",
      data: '& "$PSHOME\\powershell.exe" -NoProfile -NoLogo -Command { Write-Output ("nested={0};end" -f $PID); Start-Sleep 8 }\r',
    });
    const nestedPattern = /nested=(\d+);end/;
    await until(() => nestedPattern.test(b.client.output()));
    const nested = Number(nestedPattern.exec(b.client.output())![1]);
    expect(running(nested)).toBeTrue();
    a.client.ws.close();
    await until(() => !running(a.pid));
    expect(running(b.pid)).toBeTrue();
    host.close();
    await until(() => !running(b.pid));
    await Bun.sleep(350);
    expect(running(nested)).toBeFalse();
  },
  20000,
);
test.if(windows)(
  "removing a project ends its shells and leaves the shells of other projects running",
  async () => {
    const folder = resolve(project.profile, "atlas");
    await mkdir(folder);
    const added = await (await api("addProject", [folder])).json();
    const shell = async (cwd: string, prompt: string) => {
      const client = connect();
      expect(await client.opened).toBeTrue();
      client.open({ cwd });
      await until(() => client.output().includes(prompt));
      client.send({ type: "input", data: 'Write-Output ("shell={0};end" -f $PID)\r' });
      const pattern = /shell=(\d+);end/;
      await until(() => pattern.test(client.output()));
      return { client, pid: Number(pattern.exec(client.output())![1]) };
    };
    const kept = await shell(root, "orbit>");
    const removed = await shell(added.project.root, "atlas>");
    expect(await (await api("removeProject", [added.project.id])).json()).toBeTrue();
    expect(await removed.client.closed).toBe(1001);
    await until(() => !running(removed.pid));
    expect(running(kept.pid)).toBeTrue();
    expect(kept.client.ws.readyState).toBe(WebSocket.OPEN);
    const late = connect();
    expect(await late.opened).toBeTrue();
    late.open({ cwd: added.project.root });
    expect(await late.closed).toBe(1008);
    host.close();
    expect(await kept.client.closed).toBe(1001);
    await until(() => !running(kept.pid));
  },
  20000,
);
test.if(windows)(
  "a shell for one command ends with its exit code and knows its project and worktree",
  async () => {
    const run = async (profile: string, command: string) => {
      const client = connect();
      expect(await client.opened).toBeTrue();
      client.open({ profile, run: command });
      const ended = new Promise<string>((resolve) =>
        client.ws.addEventListener("close", (e) => resolve(e.reason)),
      );
      return { code: await ended, output: client.output() };
    };
    const cmd = await run("Command Prompt", 'echo "root=%WCODE_PROJECT_ROOT%" && exit /b 3');
    expect(cmd.output).toContain(`"root=${root}"`);
    expect(cmd.code).toBe("3");
    const powershell = await run("PowerShell", "Write-Output 'a \"b\" c'");
    expect(powershell.output).toContain('a "b" c');
    expect(powershell.code).toBe("0");
    const blank = connect();
    expect(await blank.opened).toBeTrue();
    blank.open({ run: " " });
    expect(await blank.closed).toBe(1008);
  },
  20000,
);
