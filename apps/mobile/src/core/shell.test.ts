import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { realpath, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import { startRelay } from "@w-code/remote/relay";
import type { AccessAction, AccessReply } from "@w-code/remote/types";
import { pair } from "./computers";
import { readLink } from "./link";
import { reach } from "./net";
import { openSession, type Session } from "./session";
import {
  control,
  newShell,
  shellOf,
  shellsOf,
  typed,
  type OpenShell,
  type ShellColors,
  type ShellRef,
} from "./shell";

/* The phone at real shells of a real host, over the network and over a relay. */
setDefaultTimeout(30_000);
const accessKey = "a-key-only-for-these-tests";
const colors: ShellColors = {
  ansi: Array.from({ length: 16 }, (_, i) => "ansi" + i),
  foreground: "front",
  background: "back",
};
const size = { cols: 60, rows: 12 };
const isWindows = process.platform === "win32";
/** Prints 42, which the typed line does not contain. */
const sum = isWindows ? "set /a 6*7" : "echo $((6*7))";
let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
let relay: ReturnType<typeof startRelay>;
let ends: (() => unknown)[] = [];
beforeEach(async () => {
  project = await fixture();
  relay = startRelay({ accessKey, port: 0 });
  host = startHost({
    ...project,
    terminal: true,
    assets: resolve(import.meta.dir, "../../../../examples/frontend"),
    remote: {
      profile: project.profile,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => {
        throw Error("not found");
      },
    },
    run: async () => {},
  });
});
afterEach(async () => {
  for (const end of ends.reverse()) await end();
  ends = [];
  await host.close();
  await relay.stop();
  // Windows frees the folder of a stopped shell a moment later, and `maxRetries` often gives up first.
  for (let tries = 0; ; tries++)
    try {
      return await rm(project.profile, { recursive: true, force: true });
    } catch (error) {
      if (tries === 20) throw error;
      await Bun.sleep(100);
    }
});
async function access(action: AccessAction): Promise<AccessReply> {
  const response = await fetch(host.origin + "/api/access", {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify([action]),
  });
  if (!response.ok) throw Error(await response.text());
  return response.json();
}
/** Settles when `is` is content with something that can be watched. */
function until(at: { watch: (watcher: () => void) => () => void }, is: () => unknown) {
  return new Promise<void>((resolve) => {
    const look = () => {
      if (!is()) return;
      stop();
      resolve();
    };
    const stop = at.watch(look);
    look();
  });
}
async function phoneOf(way: "network" | "relay" = "network") {
  await access(
    way === "relay"
      ? { type: "relay", url: relay.url, key: accessKey }
      : { type: "network", mode: "lan" },
  );
  const { links } = (await access({ type: "code" })).code!;
  const link = links.find(({ kind }) => (kind === "relay") === (way === "relay"))!;
  const platform = { fetch: (url: string, init: RequestInit) => fetch(url, init), WebSocket };
  const computer = await pair(readLink(link.url), "Phone", platform);
  const session = openSession(computer, reach(computer, platform), { ended() {} });
  ends.push(session.close);
  await until(session, () => session.get().phase === "ready");
  return session;
}
async function start(session: Session) {
  const thread = session.get().threads[0];
  const { names } = shellsOf(session.get().info, thread.id);
  // The Command Prompt keeps no history file, where PowerShell would add to the user's.
  const profile = isWindows ? "Command Prompt" : names[0];
  expect(names).toContain(profile);
  const cwd = session.rootOf(thread)!;
  expect(await realpath(cwd)).toBe(cwd);
  return show(session, newShell(thread, profile, cwd));
}
function show(session: Session, ref: ShellRef) {
  const shell = shellOf(session, ref, colors, size);
  ends.push(shell.leave);
  shell.connect();
  return Object.assign(shell, { ref });
}
const says = (shell: OpenShell, text: string) => until(shell, () => shell.text(5000).includes(text));

for (const way of ["network", "relay"] as const)
  test(`a shell runs what is typed, stays when the phone leaves, and ends over the ${way}`, async () => {
    const session = await phoneOf(way);
    const shell = await start(session);
    await until(shell, () => shell.get().isOpen);
    shell.input(sum + "\r");
    await says(shell, "42");
    const { thread } = shell.ref;
    expect(shellsOf(session.get().info, thread).running.map(({ id }) => id)).toEqual([shell.ref.id]);
    shell.leave();

    // The computer drew the screen at the old size, and the new one is the phone's.
    const again = show(session, shell.ref);
    again.resize({ cols: 40.8, rows: 9.9 });
    await says(again, "42");
    expect(again.get().length).toBeGreaterThanOrEqual(9);
    again.input("exit 3\r");
    await until(again, () => again.get().closed);
    expect(again.get().closed).toEqual({
      text: "Process exited with code 3",
      isRunning: false,
      isLost: false,
    });
    expect(shellsOf(session.get().info, thread).running).toEqual([]);
    // The same place takes a new shell.
    again.connect();
    await until(again, () => again.get().isOpen && again.text(20).trim());
    await session.call("endTerminal", shell.ref.id);
    await until(again, () => again.get().closed);
    expect(again.get().closed).toMatchObject({ text: "Terminal closed", isRunning: false });
  });

test("a screen larger than one part of the relay arrives whole", async () => {
  const session = await phoneOf("relay");
  const shell = await start(session);
  await until(shell, () => shell.get().isOpen);
  const loop = isWindows
    ? `(for /L %i in (1,1,1500) do @echo line %i ${"x".repeat(45)}) & echo the^ end`
    : `for i in $(seq 1500); do echo line $i ${"x".repeat(45)}; done; echo the' 'end`;
  shell.input(loop + "\r");
  await says(shell, "\nthe end");
  shell.leave();
  const again = show(session, shell.ref);
  await says(again, "\nthe end");
  expect(again.text(5000)).toContain("line 1200 ");
});

test("another screen that takes the shell says so, and the phone can take it back", async () => {
  const session = await phoneOf();
  const shell = await start(session);
  await until(shell, () => shell.get().isOpen);
  await until(shell, () => shell.text(20).trim());
  const desk = show(session, shell.ref);
  await until(shell, () => shell.get().closed);
  expect(shell.get().closed).toMatchObject({
    text: "Terminal opened in another window",
    isRunning: true,
  });
  shell.connect();
  await until(desk, () => desk.get().closed);
  shell.input(sum + "\r");
  await says(shell, "42");
});

/** A shell whose computer is this test. */
function fake() {
  const sent: { type: string; data?: string }[] = [];
  let events!: Parameters<Session["socket"]>[1];
  const shell = shellOf(
    {
      get: () => ({ info: undefined }) as ReturnType<Session["get"]>,
      noteShells() {},
      socket(_, given) {
        events = given;
        return { send: (text) => sent.push(JSON.parse(text)), close() {} };
      },
    },
    { id: "s", thread: "t", profile: "Shell", cwd: "/work" },
    colors,
    size,
  );
  shell.connect();
  events.open();
  const print = async (text: string) => {
    const version = shell.get().version;
    events.message(new TextEncoder().encode(text));
    await until(shell, () => shell.get().version > version);
  };
  return { shell, sent, print, close: (code: number) => events.close(code) };
}

test("lines keep their colors, and the cursor shows only where the program wants it", async () => {
  const { shell, print, close } = fake();
  await print(
    "\x1b[31mred\x1b[0m  \x1b[1;32mbold\x1b[0m\x1b[48;5;196m \x1b[0m\x1b[38;2;1;2;3mrgb\x1b[0m\r\n",
  );
  expect(shell.line(0)).toEqual([
    { text: "red", color: "ansi1" },
    { text: "  " },
    { text: "bold", color: "ansi10", bold: true },
    { text: " ", background: "#ff0000" },
    { text: "rgb", color: "#010203" },
  ]);
  expect(shell.line(1)).toEqual([{ text: " ", color: "back", background: "front" }]);
  expect(shell.line(2)).toEqual([]);
  await print("\x1b[?25l\x1b[7m日本\x1b[0m");
  expect(shell.line(1)).toEqual([{ text: "日本", color: "back", background: "front" }]);
  await print("\x1b[?25h");
  close(1006);
  expect(shell.line(1)).toHaveLength(1);
  expect(shell.get().closed).toMatchObject({ isRunning: true, isLost: true });
});

test("keys send what the program in the shell asked for, and its questions are answered", async () => {
  const { shell, sent, print } = fake();
  sent.length = 0;
  shell.press("Up");
  shell.press("Left", true);
  await print("\x1b[?1h\x1b[6n");
  shell.press("Up");
  shell.press("Esc");
  shell.input(control("c"));
  expect(sent.map(({ data }) => data)).toEqual([
    "\x1b[A",
    "\x1b[1;5D",
    "\x1b[1;1R",
    "\x1bOA",
    "\x1b",
    "\x03",
  ]);
});

test("what a phone's keyboard changes reaches the shell as keys", () => {
  expect(typed("", "l")).toBe("l");
  expect(typed("git stat", "git status ")).toBe("us ");
  expect(typed("git stats", "git status")).toBe("\x7fus");
  expect(typed("a👍", "a")).toBe("\x7f");
  expect(typed('say "', "say “hi”")).toBe('hi"');
  expect(typed("run -", "run —")).toBe("-");
  expect(control("[")).toBe("\x1b");
  expect(control("ä")).toBe("ä");
  expect([..." /2345678?"].map(control).join("")).toBe("\0\x1f\0\x1b\x1c\x1d\x1e\x1f\x7f\x7f");
  expect(control("25")).toBe("25");
});
