import { test, expect, beforeEach, afterEach } from "bun:test";
import { rename, rm, symlink } from "node:fs/promises";
import { resolve } from "node:path";
import { fixture } from "../../scripts/fixture";
import { startHost } from "./index";

let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
const assets = resolve(import.meta.dir, "../../examples/frontend");
beforeEach(async () => {
  project = await fixture();
  host = startHost({ ...project, assets, terminal: true });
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
      profile: "PowerShell",
      token: new URL(target.url).hash.slice(1),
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
test("rejects foreign capabilities, invalid sizes, disallowed profiles and unauthenticated input", async () => {
  const other = startHost({ ...project, assets, terminal: true });
  try {
    for (const invalid of [
      { token: new URL(other.url).hash.slice(1) },
      { cols: -1 },
      { rows: 1.5 },
      { profile: "fake.exe" },
      { type: "input", data: "" },
    ]) {
      const client = connect();
      expect(await client.opened).toBeTrue();
      client.open(invalid);
      expect(await client.closed).toBe(1008);
      expect(client.output()).toBe("");
    }
  } finally {
    other.close();
  }
});

const windows = process.platform === "win32";
test("refuses a project root replaced by a link after startup", async () => {
  const moved = project.root + "-moved";
  await rename(project.root, moved);
  await symlink(moved, project.root, windows ? "junction" : "dir");
  const client = connect();
  expect(await client.opened).toBeTrue();
  client.open({ profile: windows ? "PowerShell" : "Shell" });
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
      client.open({ cwd: ".." });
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
