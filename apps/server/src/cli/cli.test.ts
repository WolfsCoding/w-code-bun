import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lockDatabase, startHost } from "@w-code/server";
import { control } from "@w-code/remote/control";
import { stopWaiting } from "./serve";

// Every command is a process of its own.
setDefaultTimeout(30_000);
let folder = "";
let profile = "";
let assets = "";
beforeEach(async () => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), "wcb-cli-")));
  profile = join(folder, "profile");
  assets = join(folder, "web");
  mkdirSync(profile);
  await Bun.write(join(assets, "index.html"), "<title>W</title>");
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

/** The command as the user runs it, on a profile of its own. */
async function cli(...args: string[]) {
  return typed("", ...args);
}
/** The same, with something typed at its prompt. */
async function typed(input: string, ...args: string[]) {
  const child = Bun.spawn(
    [process.execPath, join(import.meta.dir, "main.ts"), ...args, "--profile", profile],
    {
      stdin: Buffer.from(input),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
      env: { ...process.env, WCB_RELAY_KEY: undefined },
    },
  );
  const [out, error] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code: await child.exited, out, error };
}
/** `w-code serve` in a process of its own, with a gateway that stays on loopback. */
async function hosted() {
  const file = join(folder, "host.ts");
  await Bun.write(
    file,
    `import { serve } from ${JSON.stringify(join(import.meta.dir, "serve.ts"))};
await serve({
  profile: ${JSON.stringify(profile)},
  assets: ${JSON.stringify(assets)},
  kind: "serve",
  remote: {
    bind: { lan: "127.0.0.1", port: 0 },
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  },
});
process.exit();`,
  );
  const child = Bun.spawn([process.execPath, file], { stdout: "pipe", windowsHide: true });
  await child.stdout.getReader().read();
  return child;
}

test("without a host, commands say so and change nothing", async () => {
  const [status, pair, help, wrong] = await Promise.all([
    cli("status"),
    cli("pair"),
    cli(),
    cli("pear"),
  ]);
  expect(status).toMatchObject({ code: 3, out: expect.stringContaining("not running") });
  expect(pair).toMatchObject({ code: 1, error: expect.stringContaining("w-code start") });
  expect(help).toMatchObject({ code: 0, out: expect.stringContaining("w-code pair") });
  expect(wrong).toMatchObject({ code: 1, error: expect.stringContaining("Unknown command: pear") });
  expect(existsSync(join(profile, "state.sqlite"))).toBeFalse();
});

test("status, network, pair, devices, revoke and stop drive the running host", async () => {
  const child = await hosted();
  expect((await cli("status")).out).toContain("Runs without a window");
  expect(await cli("pair")).toMatchObject({ code: 1, error: expect.stringContaining("w-code network") });
  expect((await cli("network", "sideways")).code).toBe(1);
  expect((await cli("network", "lan", "--port", "80")).error).toContain("1024");
  const [, gateway] = /(http:\/\/127\.0\.0\.1:\d+)/.exec((await cli("network", "lan")).out)!;
  const shown = (await cli("pair")).out;
  const code = /Code {2}(\S+)/.exec(shown)![1];
  expect(shown).toContain(gateway + "/pair#" + code);
  const paired = await fetch(gateway + "/pair", {
    method: "POST",
    body: JSON.stringify({ code, name: "Phone", kind: "app" }),
  });
  const { token, device } = await paired.json();
  expect((await cli("devices")).out).toContain("Phone");
  // An id too short to be meant names nobody.
  expect((await cli("revoke", "")).code).toBe(1);
  expect((await cli("revoke", device.id.slice(0, 8))).out).toContain("Phone is out");
  const call = await fetch(gateway + "/api/init", {
    method: "POST",
    headers: { authorization: "Bearer " + token },
    body: "[]",
  });
  expect(call.status).toBe(401);
  expect((await cli("stop")).out).toContain("stopped");
  // The command only returns once another host can take the profile.
  expect(child.exitCode).toBe(0);
  lockDatabase(join(profile, "state.sqlite"))();
  expect((await cli("status")).code).toBe(3);
});

test("a relay makes its key once, and a host joins it with that key", async () => {
  const child = await hosted();
  const start = () =>
    Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, "main.ts"),
        ...["relay", "--port", "0", "--profile", profile],
      ],
      { stdout: "pipe", windowsHide: true },
    );
  const greeting = async (relay: ReturnType<typeof start>) =>
    new TextDecoder().decode((await relay.stdout.getReader().read()).value);
  const relay = start();
  const text = await greeting(relay);
  const [url] = /http:\/\/127\.0\.0\.1:\d+/.exec(text)!;
  const key = readFileSync(join(profile, "relay.key"), "utf8").trim();
  expect(key).toHaveLength(43);
  // This output is not a terminal, so it may be a log.
  expect(text).not.toContain(key);
  const again = start();
  await greeting(again);
  expect(readFileSync(join(profile, "relay.key"), "utf8").trim()).toBe(key);

  const wrong = await typed("some-other-access-key\n", "network", "relay", url);
  expect(wrong).toMatchObject({ code: 1, error: expect.stringContaining("Check the access key") });
  const right = await typed(key + "\n", "network", "relay", url);
  expect(right.out).toContain(`Relay     ${url} online`);
  expect((await cli("pair")).out).toMatch(new RegExp(url + "/pair#[0-9A-Z-]{14}\\.[\\w-]{43}"));
  expect((await cli("network", "relay", "off")).out).not.toContain("Relay");
  await cli("stop");
  await child.exited;
  for (const process of [relay, again]) {
    process.kill();
    await process.exited;
  }
});

test("a host waits while the app has the profile, and the command leaves the app alone", async () => {
  const app = startHost({
    assets,
    database: join(profile, "state.sqlite"),
    run: async () => {},
    remote: { profile, exec: async () => ({ code: 1, stdout: "", stderr: "" }) },
  });
  // A second process, since one process may open a profile twice.
  const waiting = Bun.spawn(
    [process.execPath, join(import.meta.dir, "main.ts"), "serve", "--profile", profile],
    { stdout: "pipe", windowsHide: true },
  );
  const reader = waiting.stdout.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain("already open");
  const stop = await cli("stop");
  expect(stop).toMatchObject({ code: 1, error: expect.stringContaining("Close that window") });
  expect((await control(profile, "window")).kind).toBe("app");
  // The service was removed meanwhile, so the waiting host must not start later.
  stopWaiting(profile);
  expect(await waiting.exited).toBe(0);
  await app.close();
  lockDatabase(join(profile, "state.sqlite"))();
});

test("triage starts an agent beside the facts, also when W Code does not run", async () => {
  const bin = join(folder, "bin");
  const windows = process.platform === "win32";
  // Says what it was started with, and what it finds where it was started.
  const script = windows
    ? "@echo off\r\necho %~n0 %*\r\nfindstr /c:Host: prompt.md\r\nexit /b 3\r\n"
    : '#!/bin/sh\necho "${0##*/} $*"\ngrep Host: prompt.md\nexit 3\n';
  for (const name of ["claude", "codex"]) {
    const file = join(bin, windows ? name + ".cmd" : name);
    await Bun.write(file, script);
    chmodSync(file, 0o755);
  }
  // Without Git on it, nothing is cloned.
  const PATH = windows ? bin + ";" + join(process.env.SystemRoot!, "System32") : bin + ":/bin";
  const triage = async (...args: string[]) => {
    const env = Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PATH");
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, "main.ts"), "triage", ...args, "--profile", profile],
      { env: { ...Object.fromEntries(env), PATH }, stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    const [out, error] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code: await child.exited, out, error };
  };
  const first = await triage();
  expect(first.code).toBe(3);
  expect(first.out).toContain("Starting Claude Code.");
  expect(first.out).toMatch(/claude "?Read prompt\.md in this folder and follow it/);
  expect(first.out).toContain("- Host: does not answer");
  const chosen = await triage("--agent", "codex", "--model", "gpt-6.3-astra");
  expect(chosen.out).toMatch(/codex "?--model"? "?gpt-6\.3-astra/);
  expect((await triage("--agent", "other")).error).toContain("--agent claude|codex|antigravity");
  expect((await triage("--model", "a&b")).error).toContain("Invalid model");
});
