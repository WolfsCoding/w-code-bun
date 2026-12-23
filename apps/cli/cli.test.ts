import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lockDatabase, startHost } from "../../packages/host";
import { control } from "../../packages/remote/control";
import { stopWaiting } from "./serve";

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
  const child = Bun.spawn(
    [process.execPath, join(import.meta.dir, "main.ts"), ...args, "--profile", profile],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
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
