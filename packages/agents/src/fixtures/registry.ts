import { join } from "node:path";
import { crc32 } from "node:zlib";
import { shim } from "./program";

const windows = process.platform === "win32";
const target = `${windows ? "windows" : process.platform}-${process.arch === "arm64" ? "aarch64" : "x86_64"}`;
const sha256 = (data: Uint8Array) => new Bun.CryptoHasher("sha256").update(data).digest("hex");

/** A zip file with one file in it, not compressed. */
export function zip(path: string, text: string) {
  const name = Buffer.from(path);
  const data = Buffer.from(text);
  const about = Buffer.alloc(26);
  about.writeUInt16LE(20, 0);
  about.writeUInt32LE(crc32(data), 10);
  about.writeUInt32LE(data.length, 14);
  about.writeUInt32LE(data.length, 18);
  about.writeUInt16LE(name.length, 22);
  const local = Buffer.concat([Buffer.from("PK\x03\x04"), about, name, data]);
  const entry = Buffer.concat([Buffer.from("PK\x01\x02\x14\0"), about, Buffer.alloc(14), name]);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(1, 4);
  end.writeUInt16LE(1, 6);
  end.writeUInt32LE(entry.length, 8);
  end.writeUInt32LE(local.length, 12);
  return Buffer.concat([local, entry, Buffer.from("PK\x05\x06"), end]);
}

/**
 * The ACP Registry with agents that were never published: Parrot is an archive, Heron an npm
 * package, and Magpie's file is not the one the list names. `version` is the one it has of Parrot.
 */
export function fakeRegistry() {
  const program = windows ? "bin\\parrot.cmd" : "bin/parrot";
  const parrot = zip(program.replace("\\", "/"), shim("acp", "registry"));
  const fake = join(import.meta.dir, "fake-cli.ts");
  const heron = `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const args = ["--config=" + __dirname + "/bunfig.toml", ${JSON.stringify(fake)}, "acp", "registry", ...process.argv.slice(2)];
process.exit(spawnSync(${JSON.stringify(process.execPath)}, args, { stdio: "inherit" }).status);
`;
  const manifest = { name: "@fake/heron-acp", version: "2.0.0", bin: { "heron-acp": "cli.js" } };
  const packed = new Bun.Archive(
    {
      "package/package.json": JSON.stringify(manifest),
      "package/cli.js": heron,
      "package/bunfig.toml": "",
    },
    { compress: "gzip" },
  ).bytes();
  const codex = { name: "@openai/codex", version: "2.0.0", bin: { codex: "cli.js" } };
  const privateCli = new Bun.Archive(
    {
      "package/package.json": JSON.stringify(codex),
      "package/cli.js": heron.replace('"acp", "registry"', '"codex", "account"'),
      "package/bunfig.toml": "",
    },
    { compress: "gzip" },
  ).bytes();
  const state = { version: "1.0.0" };
  const agent = (id: string, description: string, distribution: object, more: object = {}) => ({
    ...{ id, name: id[0].toUpperCase() + id.slice(1), version: "1.0.0", description, distribution },
    ...more,
  });
  const archive = (url: string, hash: string) => ({
    binary: { [target]: { archive: url, cmd: "./" + program, args: ["acp"], sha256: hash } },
  });
  return {
    state,
    async answer(pathname: string, origin: string) {
      if (pathname.startsWith("/cdn.agentclientprotocol.com/")) {
        const { version } = state;
        const url = `https://agents.example/parrot-${version}.zip`;
        const about = { version, website: "https://agents.example/parrot" };
        return Response.json({
          version: "1.0.0",
          agents: [
            agent(
              "parrot",
              "Repeats what the code says, and fixes it",
              archive(url, sha256(parrot)),
              about,
            ),
            agent("heron", "Stands still until the tests pass", {
              npx: { package: "@fake/heron-acp@2.0.0", args: ["acp"], env: { GATEWAY_KEY: "heron" } },
            }),
            agent("magpie", "Takes what glitters", archive(url, "0".repeat(64))),
            agent("python-only", "Needs uv", { uvx: { package: "python-only@1.0.0" } }),
            agent("opencode", "Built in", archive(url, sha256(parrot))),
          ],
        });
      }
      if (pathname.startsWith("/agents.example/")) return new Response(parrot);
      if (pathname.endsWith("/private-codex.tgz")) return new Response(await privateCli);
      if (pathname === "/registry.npmjs.org/@openai/codex") {
        const integrity =
          "sha512-" + new Bun.CryptoHasher("sha512").update(await privateCli).digest("base64");
        const tarball = origin + "/registry.npmjs.org/private-codex.tgz";
        return Response.json({
          name: codex.name,
          "dist-tags": { latest: codex.version },
          versions: { [codex.version]: { ...codex, dist: { tarball, integrity } } },
        });
      }
      if (pathname.endsWith(".tgz")) return new Response(await packed);
      if (pathname.startsWith("/registry.npmjs.org/@fake")) {
        const integrity =
          "sha512-" + new Bun.CryptoHasher("sha512").update(await packed).digest("base64");
        const tarball = `${origin}/registry.npmjs.org/heron-acp-2.0.0.tgz`;
        return Response.json({
          name: manifest.name,
          "dist-tags": { latest: "2.0.0" },
          versions: { "2.0.0": { ...manifest, dist: { tarball, integrity } } },
        });
      }
    },
  };
}
