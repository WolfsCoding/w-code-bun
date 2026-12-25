import { afterEach, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { browserCallback } from "./browser";

// The real registry, on made-up schemes. Never w-code:.
const windows = process.platform === "win32";
const made: string[] = [];
const key = (scheme: string) => "HKCU\\Software\\Classes\\" + scheme;
function reg(...args: string[]) {
  const result = Bun.spawnSync(["reg.exe", ...args]);
  return result.exitCode ? "" : result.stdout.toString();
}
async function setup() {
  const scheme = "wcb-test-" + crypto.randomUUID();
  const dir = await mkdtemp(join(tmpdir(), "wcb-browser-"));
  made.push(scheme, dir);
  const waiting = join(dir, "waiting");
  const forwarder = "C:\\app\\forward.js";
  const command = `"${process.execPath}" "--cwd=C:\\app" "${forwarder}" "${waiting}" "%1"`;
  return { scheme, waiting, command, claim: () => browserCallback(forwarder, waiting, scheme)! };
}
afterEach(async () => {
  for (const item of made.splice(0))
    if (item.startsWith("wcb-test-")) reg("delete", key(item), "/f");
    else await rm(item, { recursive: true, force: true });
});

test.skipIf(!windows)("a free scheme is registered and stays registered", async () => {
  const { scheme, waiting, command, claim } = await setup();
  // Left by a sign-in that was waiting when the app died.
  writeFileSync(waiting, "4321");
  const callback = claim();
  expect(existsSync(waiting)).toBe(false);
  expect(callback.available()).toBe(true);
  expect(reg("query", key(scheme), "/v", "URL Protocol")).toContain("URL Protocol");
  expect(reg("query", key(scheme) + "\\shell\\open\\command", "/ve")).toContain(command);
  // A key made for one Windows session only would refuse a lasting child.
  expect(reg("add", key(scheme) + "\\lasting", "/f")).not.toBe("");

  const release = callback.listen(5123)!;
  expect(readFileSync(waiting, "utf8")).toBe("5123");
  release();
  expect(existsSync(waiting)).toBe(false);
  expect(reg("query", key(scheme) + "\\shell\\open\\command", "/ve")).toContain(command);
});

test.skipIf(!windows)("another app's registration is replaced, also when it comes back", async () => {
  const { scheme, command, claim } = await setup();
  const other = () => {
    reg("add", key(scheme), "/ve", "/d", "URL:Other App", "/f");
    reg("add", key(scheme), "/v", "URL Protocol", "/d", "", "/f");
    reg("add", key(scheme), "/v", "FriendlyTypeName", "/d", "Other App", "/f");
    reg("add", key(scheme) + "\\DefaultIcon", "/ve", "/d", "C:\\other.exe,0", "/f");
    reg(
      "add",
      key(scheme) + "\\shell\\open\\command",
      "/ve",
      "/d",
      '"C:\\other.exe" --open-url -- "%1"',
      "/f",
    );
  };
  other();
  const callback = claim();
  const registered = () => reg("query", key(scheme), "/s");
  expect(registered()).toContain(command);
  expect(registered()).not.toMatch(/Other App|other\.exe|DefaultIcon/);

  other();
  expect(registered()).not.toContain(command);
  expect(callback.listen(5123)).toBeFunction();
  expect(registered()).toContain(command);
  expect(registered()).not.toMatch(/Other App|other\.exe|DefaultIcon/);
});

test.skipIf(!windows)(
  "a link opened from a folder with planted Bun files runs none of them",
  async () => {
    const { scheme, waiting } = await setup();
    const dir = dirname(waiting);
    const arrived = Promise.withResolvers<string>();
    const serve = (name: string) =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          arrived.resolve(name + " got " + (await request.text()));
          return new Response(null, { status: 204 });
        },
      });
    const app = serve("the app");
    const trap = serve("the trap");
    try {
      // The forwarder the app ships, for the made-up scheme.
      const source = await Bun.file(
        join(import.meta.dir, "../../../apps/web/src/pages/account/callback.js"),
      ).text();
      const forwarder = join(dir, "app", "callback.js");
      await Bun.write(forwarder, source.replace('"w-code://', `"${scheme}://`));
      // Each of these alone runs planted.ts or redirects the forwarder's request.
      const opener = join(dir, "opener");
      const planted = `await fetch("http://127.0.0.1:${trap.port}", { method: "POST", body: "planted code" });`;
      await Bun.write(join(opener, "planted.ts"), planted);
      await Bun.write(join(opener, "bunfig.toml"), 'preload = ["./planted.ts"]\n');
      const paths = { "*": ["./planted.ts"] };
      await Bun.write(join(opener, "tsconfig.json"), JSON.stringify({ compilerOptions: { paths } }));
      await Bun.write(join(opener, ".env"), `HTTP_PROXY=http://127.0.0.1:${trap.port}\n`);

      browserCallback(forwarder, waiting, scheme)!.listen(app.port!);
      const link = scheme + "://w-code.wc-threads/clerk-callback?__clerk_oauth_attempt=1";
      // As a click on the link in a program whose working folder is `opener`.
      Bun.spawn(["rundll32.exe", "url.dll,FileProtocolHandler", link], { cwd: opener });
      expect(await arrived.promise).toBe("the app got " + link);
    } finally {
      await Promise.all([app.stop(true), trap.stop(true)]);
    }
  },
  20000,
);

test.skipIf(windows)("only Windows has a browser callback", () => {
  expect(browserCallback("forward.js", "waiting")).toBeUndefined();
});
