import { createPublicKey } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { readRelease } from "@w-code/update/release";
import { release, releases } from "../src/release";

const [track, version, ...extra] = process.argv.slice(2);
if (
  !["nightly", "stable", "preview"].includes(track) ||
  extra.length ||
  !/^\d+\.\d+\.\d+(-(nightly|preview)\.\d{8}\.\d+)?$/.test(version) ||
  !Bun.semver.satisfies(version, version) ||
  (track === "stable" ? version.includes("-") : !version.includes("-" + track + "."))
)
  throw Error("Usage: bun run release stable 1.0.0 | bun run release nightly 1.0.1-nightly.20261227.1");
if (process.platform !== "win32" || process.arch !== "x64") throw Error("Build on Windows x64.");
const key = resolve(process.env.WCB_SIGNING_KEY || join(homedir(), ".w-code-release.pem"));
if (track !== "preview") {
  const publicKey = createPublicKey(readFileSync(key)).export({ type: "spki", format: "der" });
  if (publicKey.toString("base64") !== release.publicKey) throw Error("Wrong signing key for W Code.");
}
const desktop = resolve(import.meta.dir, "..");
const channel = track === "stable" ? "stable" : "canary";
const downloads = releases + "/tag/v" + version;
const out = resolve(desktop, "../../artifacts/releases", track, version);
function run(...args: string[]) {
  const result = Bun.spawnSync([process.execPath, ...args], {
    cwd: desktop,
    stdout: "inherit",
    stderr: "inherit",
    env: {
      ...process.env,
      ELECTROBUN_BUILD_ENV: channel,
      WCB_RELEASE_VERSION: version,
      WCB_DOWNLOADS_URL: downloads,
    },
  });
  if (result.exitCode !== 0) throw Error("Release build failed.");
}
run("../../scripts/build.ts");
run(
  resolve(Bun.resolveSync("electrobun/package.json", desktop), "../bin/electrobun.cjs"),
  "build",
  "--env=" + channel,
);
mkdirSync(out, { recursive: true });
const prefix = channel + "-win-x64-";
copyFileSync(
  join(
    desktop,
    channel === "canary"
      ? "artifacts/canary-win-x64-WCodeBun-Setup-canary.zip"
      : "artifacts/win-x64-WCodeBun-Setup.zip",
  ),
  join(out, "W-Code-" + track + "-win-x64-Setup.zip"),
);
if (track === "preview") {
  console.log("Preview installer ready in " + out);
  process.exit(0);
}
const metadata = await Bun.file(join(desktop, "artifacts", prefix + "update.json")).json();
if (
  metadata.version !== version ||
  metadata.channel !== channel ||
  !/^[-\w.]+\.tar\.zst$/.test(metadata.artifact.file)
)
  throw Error("Unexpected native update metadata.");
for (const file of [prefix + "update.json", prefix + "checksum.json", metadata.artifact.file]) {
  copyFileSync(join(desktop, "artifacts", file), join(out, file));
}
run("scripts/release.ts", "sign", out, key);
const signed = await Bun.file(join(out, prefix + "release.json")).json();
const verified = readRelease(signed, release.publicKey, {
  identifier: "dev.wcode.bun",
  platform: "win",
  arch: "x64",
  channel,
  version,
});
if (verified.version !== version || verified.downloads !== downloads)
  throw Error("Unexpected release metadata.");
console.log("Ready for GitHub Releases in " + out);
