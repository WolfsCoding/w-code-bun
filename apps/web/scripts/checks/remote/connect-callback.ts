import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserCallback } from "@w-code/connect/browser";
import { repoPath } from "@w-code/testing/repo";

// Windows only. Checks that the app takes a link scheme for good, and that Windows then hands a
// sign-in's return link to the waiting process. Uses made-up schemes, never w-code:, and opens
// no browser.
if (process.platform !== "win32") {
  console.log("Browser callbacks are registered on Windows only. Nothing to check here.");
  process.exit(0);
}
const key = (scheme: string) => "HKCU\\Software\\Classes\\" + scheme;
const reg = (...args: string[]) => Bun.spawnSync(["reg.exe", ...args]).stdout.toString();
const registered = (scheme: string) => reg("query", key(scheme), "/s");
const free = "wcb-check-" + crypto.randomUUID();
const owned = "wcb-check-" + crypto.randomUUID();
const dir = await mkdtemp(join(tmpdir(), "wcb-callback-"));
const waiting = join(dir, "waiting");

const received: string[] = [];
let next = Promise.withResolvers<string>();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const link = await req.text();
    received.push(link);
    next.resolve(link);
    return new Response(null, { status: 204 });
  },
});
/** The forwarder the app ships, for a made-up scheme. */
async function forwarderFor(scheme: string) {
  const source = await readFile(repoPath("apps/web/src/pages/account/callback.js"), "utf8");
  assert.ok(source.includes('"w-code://'));
  const path = join(dir, scheme + ".js");
  await Bun.write(path, source.replace('"w-code://', '"' + scheme + "://"));
  return path;
}
/** As a click on a link: Windows looks up the scheme and starts whatever is registered. */
async function click(callback: NonNullable<ReturnType<typeof browserCallback>>, link: string) {
  next = Promise.withResolvers<string>();
  await callback.open(link);
  const timeout = setTimeout(() => next.reject(Error("Windows did not start the forwarder")), 15000);
  try {
    return await next.promise;
  } finally {
    clearTimeout(timeout);
  }
}

try {
  // A free scheme registers, and stays registered after a sign-in.
  const forwarder = await forwarderFor(free);
  const command = `"${process.execPath}" "--cwd=${dir}" "${forwarder}" "${waiting}" "%1"`;
  assert.equal(registered(free), "");
  const callback = browserCallback(forwarder, waiting, free)!;
  assert.equal(callback.available(), true);
  assert.match(registered(free), /URL Protocol/);
  assert.ok(registered(free).includes(command));

  const link =
    free + "://w-code.wc-threads/clerk-callback?__clerk_oauth_attempt=1&rotating_token_nonce=a%20b";
  const start = (...args: string[]) => Bun.spawn([process.execPath, forwarder, waiting, ...args]).exited;

  // The scheme is ours also while no sign-in waits. Such a link starts the forwarder and is dropped.
  assert.equal(await start(link), 0);
  assert.deepEqual(received, []);

  // A waiting sign-in gets its link from Windows, unchanged.
  const release = callback.listen(server.port!);
  assert.ok(release, "the scheme is ours, so a sign-in can wait");
  assert.equal(await click(callback, link), link);

  // Anything but a sign-in's return link is refused, even while one waits.
  for (const bad of [
    free + "://w-code.wc-threads/open?__clerk_oauth_attempt=1",
    free + "://other.extension/clerk-callback?__clerk_oauth_attempt=1",
    free + "://w-code.wc-threads/clerk-callback?rotating_token_nonce=a",
    link + "&folder=C%3A%5C",
    link + "&__clerk_oauth_attempt=2",
    link + "#fragment",
  ])
    assert.equal(await start(bad), 0);
  assert.equal(await start(link, "--eval"), 0);
  assert.deepEqual(received, [link]);

  release();
  assert.equal(await start(link), 0);
  assert.deepEqual(received, [link]);
  assert.ok(registered(free).includes(command), "the registration outlives the sign-in");

  // A scheme another app registered is replaced, with nothing of the other app left.
  reg("add", key(owned), "/ve", "/d", "URL:Other App", "/f");
  reg("add", key(owned), "/v", "URL Protocol", "/d", "", "/f");
  reg("add", key(owned), "/v", "FriendlyTypeName", "/d", "Other App", "/f");
  reg("add", key(owned) + "\\DefaultIcon", "/ve", "/d", "C:\\other.exe,0", "/f");
  reg(
    "add",
    key(owned) + "\\shell\\open\\command",
    "/ve",
    "/d",
    '"C:\\other.exe" --open-url -- "%1"',
    "/f",
  );
  assert.match(registered(owned), /other\.exe" --open-url/);
  const taken = await forwarderFor(owned);
  const takeover = browserCallback(taken, waiting, owned)!;
  assert.equal(takeover.available(), true);
  assert.ok(
    registered(owned).includes(`"${process.execPath}" "--cwd=${dir}" "${taken}" "${waiting}" "%1"`),
  );
  assert.doesNotMatch(registered(owned), /Other App|other\.exe|DefaultIcon/);
  const releaseTaken = takeover.listen(server.port!)!;
  const second = owned + "://w-code.wc-threads/clerk-callback?__clerk_oauth_attempt=2";
  assert.equal(await click(takeover, second), second);
  releaseTaken();

  console.log("W Connect browser callback passed.");
} finally {
  reg("delete", key(free), "/f");
  reg("delete", key(owned), "/f");
  await server.stop(true);
  await rm(dir, { recursive: true, force: true });
}
