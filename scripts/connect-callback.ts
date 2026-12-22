import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserCallback } from "../packages/connect/browser";

// Windows only. Checks that a link reaches the waiting process through the registry, and that
// the registration is released. Uses a made-up scheme, never w-code:, and opens no browser.
if (process.platform !== "win32") {
  console.log("Browser callbacks are registered on Windows only. Nothing to check here.");
  process.exit(0);
}
const scheme = "wcb-check-" + crypto.randomUUID();
const registered = () =>
  Bun.spawnSync(["reg.exe", "query", "HKCU\\Software\\Classes\\" + scheme, "/s"]).stdout.toString();
const dir = await mkdtemp(join(tmpdir(), "wcb-callback-"));
const forwarder = join(dir, "forward.js");
await Bun.write(
  forwarder,
  'const [port, url] = process.argv.slice(2); await fetch("http://127.0.0.1:" + port + "/callback", { method: "POST", body: url });',
);
const received = Promise.withResolvers<string>();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    received.resolve(await req.text());
    return new Response(null, { status: 204 });
  },
});
const callback = browserCallback(forwarder, scheme)!;
let release: (() => void) | undefined;
try {
  assert.equal(registered(), "");
  assert.equal(callback.available(), true);
  release = callback.listen(server.port!);
  assert.ok(release, "the scheme was free, so it registers");
  // Another process sees the scheme as taken.
  assert.equal(browserCallback(forwarder, scheme)!.available(), false);
  assert.match(registered(), /URL Protocol/);
  assert.ok(registered().includes(`"${forwarder}" ${server.port} "%1"`));
  // A second sign-in, or another install, never takes over an existing registration.
  assert.equal(callback.listen(server.port!), undefined);
  assert.match(registered(), /URL Protocol/);

  const link =
    scheme + "://w-code.wc-threads/clerk-callback?__clerk_oauth_attempt=1&rotating_token_nonce=a%20b";
  await callback.open(link);
  const timeout = setTimeout(() => received.reject(Error("Windows did not start the forwarder")), 15000);
  assert.equal(await received.promise, link);
  clearTimeout(timeout);

  release();
  release = undefined;
  assert.equal(registered(), "");
  assert.equal(callback.available(), true);
  const real = browserCallback(forwarder)!.available();
  console.log(
    "W Connect browser callback passed.",
    real
      ? "w-code: links are free on this computer."
      : "Another app owns w-code: links on this computer, so sign-in here is by email only.",
  );
} finally {
  release?.();
  await server.stop(true);
  await rm(dir, { recursive: true, force: true });
}
