import { test, expect, beforeEach, afterEach } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, realpath, rename, rm, symlink } from "node:fs/promises";
import { resolve } from "node:path";
import { fixture } from "@w-code/testing/fixture";
import { terminalTaken, type TerminalScreen } from "@w-code/contracts/terminal";
import { startHost } from "..";
import { terminalServer } from "./terminal";

let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
let root: string;
const assets = resolve(import.meta.dir, "../../../../examples/frontend");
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
  await host.close();
  // Windows frees the folder of a stopped shell a moment later, and `maxRetries` often gives up first.
  for (let tries = 0; ; tries++)
    try {
      return await rm(project.profile, { recursive: true, force: true });
    } catch (error) {
      if (tries === 20) throw error;
      await Bun.sleep(100);
    }
});

function connect(target = host, origin = target.origin) {
  // The shared DOM declarations omit Bun's headers overload.
  const Client = WebSocket as typeof WebSocket &
    (new (url: string, options: Bun.WebSocketOptions) => WebSocket);
  const ws = new Client(target.origin.replace(/^http/, "ws") + "/api/terminal", { headers: { origin } });
  ws.binaryType = "arraybuffer";
  const decoder = new TextDecoder();
  let output = "";
  let screen: TerminalScreen | undefined;
  ws.onmessage = ({ data }) => {
    if (typeof data === "string") output += (screen = JSON.parse(data) as TerminalScreen).screen;
    else output += decoder.decode(data, { stream: true });
  };
  const opened = new Promise<boolean>((resolve) => {
    ws.onopen = () => resolve(true);
    ws.onerror = () => resolve(false);
  });
  const closed = new Promise<number>((resolve) => {
    ws.onclose = (e) => resolve(e.code);
  });
  const send = (payload: object) => ws.send(JSON.stringify(payload));
  const id = crypto.randomUUID();
  const token = new URL(target.url).hash.slice(1);
  const open = (extra: object = {}) =>
    send({
      type: "open",
      id,
      thread: "thread",
      profile: windows ? "PowerShell" : "Shell",
      token,
      cwd: root,
      cols: 120,
      rows: 20,
      ...extra,
    });
  const attach = (id: string, extra: object = {}) => send({ type: "attach", id, token, ...extra });
  return { ws, id, send, opened, closed, open, attach, output: () => output, screen: () => screen };
}
const print = (text: string) => ({ type: "input", data: `Write-Output (${text})\r` });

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
      { id: "../state" },
      { thread: undefined },
      { type: "attach" },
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
  "ConPTY starts at the fixture root, resizes and stops when asked and on host close",
  async () => {
    const sessions = [];
    for (let i = 0; i < 2; i++) {
      const client = connect();
      expect(await client.opened).toBeTrue();
      client.open();
      await until(() => client.output().includes("❯"));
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
    a.client.send({ type: "end" });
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
  "a shell outlives its socket and returns only to a page that signs in",
  async () => {
    const first = connect();
    expect(await first.opened).toBeTrue();
    first.open();
    await until(() => first.output().includes("❯"));
    first.send(print("'be' + 'fore=' + $PID + ';'"));
    const pattern = /before=(\d+);/;
    await until(() => pattern.test(first.output()));
    const pid = Number(pattern.exec(first.output())![1]);
    first.send(print("'red' + [char]27 + '[31m' + 'text'"));
    await until(() => first.output().includes("text"));
    const printed = resolve(root, "printed.txt");
    first.send({
      type: "input",
      data: "Start-Sleep -Milliseconds 600; 'aw' + 'ay'; Set-Content printed.txt yes\r",
    });
    first.ws.close();
    await first.closed;

    const { id } = first;
    const other = startHost({ ...project, assets, terminal: true });
    try {
      const foreign = connect(other);
      expect(await foreign.opened).toBeTrue();
      foreign.attach(id);
      expect(await foreign.closed).toBe(1008);
    } finally {
      other.close();
    }
    for (const invalid of [{ token: "" }, { token: undefined }, { id: crypto.randomUUID() }]) {
      const stranger = connect();
      expect(await stranger.opened).toBeTrue();
      stranger.attach(id, invalid);
      expect(await stranger.closed).toBe(1008);
      expect(stranger.output()).toBe("");
    }

    const info = await (await api("init")).json();
    expect(info.terminals.sessions).toEqual([
      { id, thread: "thread", profile: "PowerShell", cwd: root, viewed: false },
    ]);
    // The shell has printed with no page attached once the file is there.
    await until(() => existsSync(printed));
    const second = connect();
    expect(await second.opened).toBeTrue();
    second.attach(id);
    await until(() => !!second.screen());
    const { screen, cols, rows } = second.screen()!;
    expect({ cols, rows }).toEqual({ cols: 120, rows: 20 });
    expect(screen).toMatch(pattern);
    expect(screen).toContain("\x1b[31mtext");
    await until(() => second.output().includes("away"));
    second.send(print("'same=' + $PID + ';'"));
    await until(() => second.output().includes(`same=${pid};`));

    // A running shell is not opened over, and the page that attaches last has it.
    const again = connect();
    expect(await again.opened).toBeTrue();
    again.open({ id });
    expect(await again.closed).toBe(1008);
    const third = connect();
    expect(await third.opened).toBeTrue();
    third.attach(id);
    expect(await second.closed).toBe(terminalTaken);
    await until(() => !!third.screen());
    third.send({ type: "input", data: "exit 7\r" });
    expect(await third.closed).toBe(1000);

    // What an exited shell printed stays until its tab is closed or relaunched.
    const late = connect();
    expect(await late.opened).toBeTrue();
    late.attach(id);
    expect(await late.closed).toBe(1000);
    expect(late.output()).toMatch(pattern);
    const relaunched = connect();
    expect(await relaunched.opened).toBeTrue();
    relaunched.open({ id });
    await until(() => relaunched.output().includes("❯"));
    expect(relaunched.output()).not.toMatch(pattern);
    expect(await (await api("endTerminal", [id])).json()).toBeTrue();
    expect(await relaunched.closed).toBe(1001);
    expect((await (await api("init")).json()).terminals.sessions).toEqual([]);
  },
  20000,
);
test.if(windows)(
  "a page that attaches during a flood misses and repeats nothing",
  async () => {
    const first = connect();
    expect(await first.opened).toBeTrue();
    first.open();
    await until(() => first.output().includes("❯"));
    first.send({ type: "input", data: "1..3000 | % { \"row $_ end\" }; 'finished=' + $PID + ';'\r" });
    await until(() => first.output().includes("row 200 end"));
    const second = connect();
    expect(await second.opened).toBeTrue();
    second.attach(first.id);
    const finished = /finished=(\d+);/;
    await until(() => finished.test(second.output()));
    const rows = [...second.output().matchAll(/row (\d+) end/g)].map((match) => Number(match[1]));
    expect(rows).toEqual(Array.from({ length: 3000 }, (_, i) => i + 1));
    host.close();
    await until(() => !running(Number(finished.exec(second.output())![1])));
  },
  20000,
);
test.if(windows)(
  "a page that reads too slowly skips to the latest screen",
  async () => {
    const terminals = terminalServer(
      () => ({}),
      "token",
      () => [],
    );
    let unread = 0;
    let output = "";
    let screen = "";
    let closed: number | undefined;
    const ws = {
      data: {},
      readyState: 1,
      getBufferedAmount: () => unread,
      sendBinary: (data: Uint8Array) => (output += new TextDecoder().decode(data)),
      send: (text: string) => ({ screen } = JSON.parse(text) as TerminalScreen),
      close: (code: number) => (closed = code),
    } as unknown as Parameters<NonNullable<typeof terminals.websocket.drain>>[0];
    const { open, message, drain } = terminals.websocket;
    const send = (request: object) => message!(ws, JSON.stringify(request));
    try {
      void open!(ws);
      const size = { cols: 120, rows: 20 };
      const shell = { id: "slow", thread: "thread", profile: "PowerShell", cwd: root };
      void send({ type: "open", token: "token", ...shell, ...size });
      await until(() => output.includes("❯"));

      unread = 1e6;
      const printed = resolve(project.profile, "printed");
      const flood = `1..300 | % { "row $_ end" }; ni '${printed}' | Out-Null`;
      void send({ type: "input", data: flood + "\r" });
      await until(() => existsSync(printed));
      expect(output).not.toContain("row 1 end");
      void drain!(ws);
      expect(screen).toBe("");
      unread = 0;
      void drain!(ws);
      await until(() => (screen + output).includes("row 300 end"));
      expect(screen).toStartWith("\x1bc");
      expect(screen).toContain("row 1 end");

      // A shell that ends meanwhile still shows its last output.
      unread = 1e6;
      void send({ type: "input", data: "'la' + 'st'; exit 7\r" });
      await until(() => !terminals.folders().length);
      expect(closed).toBeUndefined();
      unread = 0;
      void drain!(ws);
      await until(() => closed !== undefined);
      expect(closed).toBe(1000);
      expect(screen).toContain("last");
    } finally {
      terminals.close();
    }
  },
  20000,
);
test.if(windows)(
  "a shell from Settings starts with its arguments and only by its name",
  async () => {
    const powershell = resolve(
      process.env.SystemRoot!,
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    );
    const terminalShells = [
      {
        name: "Mine",
        path: powershell,
        args: `-NoProfile -NoExit -Command "'sett' + 'ings=' + $PID + ';'"`,
      },
      { name: "Gone", path: resolve(project.profile, "gone.exe"), args: "" },
    ];
    expect((await api("preferences", ["device", { terminalShells }])).ok).toBeTrue();
    const mine = connect();
    expect(await mine.opened).toBeTrue();
    mine.open({ profile: "Mine" });
    const pattern = /settings=(\d+);/;
    await until(() => pattern.test(mine.output()) && mine.output().includes("orbit>"));
    for (const [profile, reason] of [
      ["Gone", "This shell could not start. Check its path in Settings"],
      ["Removed", "This shell is no longer in Settings"],
      [powershell, "This shell is no longer in Settings"],
    ]) {
      const client = connect();
      expect(await client.opened).toBeTrue();
      const closed = new Promise<string>((resolve) =>
        client.ws.addEventListener("close", (e) => resolve(e.reason)),
      );
      client.open({ profile });
      expect(await closed).toBe(reason);
    }
    host.close();
    await until(() => !running(Number(pattern.exec(mine.output())![1])));
  },
  20000,
);
test("keeps how a thread's terminals are arranged for the next page", async () => {
  const layout = { panes: [], active: "", open: true, stacked: false };
  expect(await (await api("arrangeTerminals", ["thread", layout])).json()).toBeTrue();
  const layouts = async () => (await (await api("init")).json()).terminals.layouts;
  expect(await layouts()).toEqual({ thread: layout });
  expect((await api("arrangeTerminals", ["thread", { ...layout, active: "x".repeat(70_000) }])).ok).toBe(
    false,
  );
  await api("arrangeTerminals", ["thread", null]);
  expect(await layouts()).toEqual({});
});
test.if(windows)(
  "removing a project ends its shells and leaves the shells of other projects running",
  async () => {
    const folder = resolve(project.profile, "atlas");
    await mkdir(folder);
    const added = await (await api("addProject", [folder])).json();
    const shell = async (cwd: string) => {
      const client = connect();
      expect(await client.opened).toBeTrue();
      client.open({ cwd });
      await until(() => client.output().includes("❯"));
      client.send({ type: "input", data: 'Write-Output ("shell={0};end" -f $PID)\r' });
      const pattern = /shell=(\d+);end/;
      await until(() => pattern.test(client.output()));
      return { client, pid: Number(pattern.exec(client.output())![1]) };
    };
    const kept = await shell(root);
    const removed = await shell(added.project.root);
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
