// Windows. Drives Electrobun's own updater against a loopback feed: it builds a small app twice,
// signs the second build with apps/desktop/scripts/release.ts and lets the first one download it. Run it after
// an Electrobun upgrade, because packages/update/src/staged.ts reads files Electrobun writes.
// Nothing is installed: the app's data folder is a temporary one and no update is applied.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UpdateState } from "@w-code/contracts/update";
import { repoPath } from "@w-code/testing/repo";

const folder = await realpath(await mkdtemp(join(tmpdir(), "wcb-update-native-")));
const identifier = "dev.wcode.bun.updatetest";
const artifacts = join(folder, "new/artifacts");
const requests: string[] = [];
const feed = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    // GitHub Releases redirects downloads to signed asset URLs.
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/assets/"))
      return Response.redirect(url.origin + "/assets" + url.pathname + "?download=1", 302);
    const name = url.pathname.slice("/assets/".length);
    requests.push(name);
    const file = Bun.file(join(artifacts, name));
    return (await file.exists()) ? new Response(file) : new Response(null, { status: 404 });
  },
});
async function run(command: string[], options: { cwd?: string; env?: Record<string, string> } = {}) {
  // A terminal inside W Code inherits its launcher and installation channel.
  const env = { ...process.env, ...options.env };
  delete env.ELECTROBUN_INSTALL_ROOT_NAME;
  delete env.ELECTROBUN_LAUNCHER_PID;
  const child = Bun.spawn(command, {
    cwd: options.cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 90_000,
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out, err, code };
}
async function build(name: string, version: string) {
  const root = join(folder, name);
  await mkdir(root);
  await Bun.write(join(root, "package.json"), JSON.stringify({ name, version, type: "module" }));
  await Bun.write(
    join(root, "electrobun.config.ts"),
    `export default ${JSON.stringify({
      app: { name: "Update Test", identifier, version },
      release: { updateAuthority: "direct", baseUrl: feed.url.origin, generatePatch: false },
      build: { mainProcess: "bun", bun: { entrypoint: "main.ts" } },
    })};`,
  );
  await Bun.write(
    join(root, "main.ts"),
    `import { desktopUpdates } from ${JSON.stringify(repoPath("apps/desktop/src/updates"))};
const { UPDATE_PROFILE, UPDATE_FEED, UPDATE_KEY } = process.env;
const updates = await desktopUpdates(UPDATE_PROFILE, () => 0, { feed: UPDATE_FEED, publicKey: UPDATE_KEY });
await updates?.check();
await Bun.write(UPDATE_PROFILE + "/result.json", JSON.stringify(updates?.state() ?? null));
process.kill(process.pid, "SIGKILL");`,
  );
  const electrobun = repoPath("node_modules/electrobun/bin/electrobun.cjs");
  const { out, err, code } = await run([process.execPath, electrobun, "build", "--env=stable"], {
    cwd: root,
  });
  assert.equal(code, 0, out + err);
}
const signer = (...args: string[]) =>
  run([process.execPath, repoPath("apps/desktop/scripts/release.ts"), ...args]);

try {
  const key = join(folder, "private.pem");
  const made = await signer("key", key);
  const publicKey = made.out.match(/publicKey: (\S+)/)?.[1];
  assert(publicKey, made.err);
  await Promise.all([build("old", "0.0.1"), build("new", "0.0.2")]);
  const signed = await signer("sign", artifacts, key);
  assert.equal(signed.code, 0, signed.err);

  // The place and layout an installer gives the app.
  const local = join(folder, "local");
  const installed = join(local, identifier, "stable");
  const archive = (root: string) => join(folder, root, "artifacts/stable-win-x64-UpdateTest.tar.zst");
  const unpacked = join(folder, "unpacked");
  await mkdir(unpacked);
  const tar = join(folder, "old.tar");
  await Bun.write(tar, await Bun.zstdDecompress(await Bun.file(archive("old")).bytes()));
  const windowsTar = join(process.env.SystemRoot!, "System32/tar.exe");
  assert.equal((await run([windowsTar, "-xf", tar, "-C", unpacked])).code, 0);
  await mkdir(installed, { recursive: true });
  await rename(join(unpacked, "UpdateTest"), join(installed, "app"));

  async function check() {
    const profile = await mkdtemp(join(folder, "profile-"));
    const bin = join(installed, "app/bin");
    const { err } = await run([join(bin, "bun.exe"), "../Resources/app/bun/index.js"], {
      cwd: bin,
      env: {
        LOCALAPPDATA: local,
        UPDATE_PROFILE: profile,
        UPDATE_FEED: feed.url.origin,
        UPDATE_KEY: publicKey!,
      },
    });
    const result = Bun.file(join(profile, "result.json"));
    assert(await result.exists(), err);
    const state = (await result.json()) as UpdateState;
    assert(state, err);
    return state;
  }

  // A feed that swaps the archive and its checksum passes Electrobun's own check, not W Code's.
  const checksum = join(artifacts, "stable-win-x64-checksum.json");
  await cp(archive("new"), join(folder, "good.zst"));
  await cp(checksum, join(folder, "good.json"));
  const swapped = Buffer.from(await Bun.zstdDecompress(await Bun.file(archive("new")).bytes()));
  const text = Buffer.from("UPDATE_PROFILE");
  swapped.set(Buffer.from("EVILER_PROFILE"), swapped.indexOf(text));
  await Bun.write(archive("new"), await Bun.zstdCompress(swapped, { level: 1 }));
  await Bun.write(
    checksum,
    JSON.stringify({
      ...(await Bun.file(checksum).json()),
      tarSha256: createHash("sha256").update(swapped).digest("hex"),
    }),
  );
  const refused = await check();
  assert.match(refused.error ?? "", /not the signed one/);
  assert.equal(refused.phase, "idle");
  assert(requests.includes("stable-win-x64-UpdateTest.tar.zst"), "The swapped archive was fetched");

  await cp(join(folder, "good.zst"), archive("new"));
  await cp(join(folder, "good.json"), checksum);
  const ready = await check();
  assert.deepEqual(
    { phase: ready.phase, next: ready.next, version: ready.version, error: ready.error },
    { phase: "ready", next: "0.0.2", version: "0.0.1", error: undefined },
  );
  console.log("Electrobun downloads the signed release and a swapped one is refused.");
} finally {
  feed.stop(true);
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
