// Makes the key that signs releases, and signs what `electrobun build --env=stable` left in artifacts/.
//   bun apps/desktop/scripts/release.ts key <private key file>
//   bun apps/desktop/scripts/release.ts sign <artifacts folder> <private key file>
// Keep the private key out of the repository. Whoever has it can update every installed app.
import { createHash, generateKeyPairSync } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRelease, releaseFile, signRelease } from "@w-code/update/release";
import { release as settings } from "../src/release";
import { releaseHistory } from "./releaseHistory";

const [command, ...paths] = process.argv.slice(2);
if (command === "key" && paths.length === 1) {
  const [file] = paths;
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  writeFileSync(file, privateKey.export({ format: "pem", type: "pkcs8" }), { flag: "wx", mode: 0o600 });
  console.log("Private key written to " + file);
  console.log("publicKey: " + publicKey.export({ format: "der", type: "spki" }).toString("base64"));
} else if (command === "sign" && paths.length === 2) {
  const [folder, key] = paths;
  const read = (name: string) => JSON.parse(readFileSync(join(folder, name), "utf8"));
  const updates = readdirSync(folder).filter((name) => name.endsWith("-update.json"));
  if (!updates.length || !existsSync(key)) throw Error("No release or no key found.");
  for (const name of updates) {
    const { identifier, channel, platform, arch, version, hash, artifact } = read(name);
    const checksum = read(name.replace("-update.json", "-checksum.json"));
    const tar = await Bun.zstdDecompress(readFileSync(join(folder, artifact.file)));
    const tarSha256 = createHash("sha256").update(tar).digest("hex");
    if (checksum.hash !== hash || checksum.tarSha256 !== tarSha256 || checksum.tarSize !== tar.length)
      throw Error(artifact.file + " does not match its checksum file.");
    const previous = process.env.WCB_PREVIOUS_RELEASE;
    const history = process.env.WCB_RELEASE_VERSION
      ? releaseHistory(
          version,
          previous
            ? readRelease(JSON.parse(readFileSync(previous, "utf8")), settings.publicKey, {
                identifier,
                channel,
                platform,
                arch,
                version,
              })
            : undefined,
        )
      : undefined;
    const release = {
      ...history,
      identifier,
      channel,
      platform,
      arch,
      version,
      hash,
      tarSha256,
      tarSize: tar.length,
      downloads: process.env.WCB_DOWNLOADS_URL,
    };
    const file = releaseFile(release);
    writeFileSync(join(folder, file), JSON.stringify(signRelease(release, readFileSync(key, "utf8"))));
    console.log(`Signed ${version} for ${platform} ${arch}: ${file}`);
  }
} else {
  console.error("Usage: release.ts key <file> | sign <artifacts> <key file>");
  process.exit(1);
}
