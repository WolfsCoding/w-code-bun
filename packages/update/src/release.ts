import type { VersionChanges } from "@w-code/contracts/update";
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

/** What a release is, as its publisher signed it. */
export type Release = {
  identifier: string;
  channel: string;
  platform: string;
  arch: string;
  version: string;
  /** Names the build in Electrobun's own files. It is not a digest. */
  hash: string;
  tarSha256: string;
  tarSize: number;
  /** Publisher's installer page for changing native channels. */
  downloads?: string;
  revision?: string;
  changes?: VersionChanges[];
};
/** The published file. `release` is the exact text that was signed. */
export type SignedRelease = { release: string; signature: string };
export type Installed = Pick<Release, "identifier" | "channel" | "platform" | "arch" | "version">;

export const releaseFile = (of: Pick<Release, "channel" | "platform" | "arch">) =>
  `${of.channel}-${of.platform}-${of.arch}-release.json`;

export function signRelease(release: Release, privateKey: string): SignedRelease {
  const text = JSON.stringify(release);
  return {
    release: text,
    signature: sign(null, Buffer.from(text), createPrivateKey(privateKey)).toString("base64"),
  };
}

/**
 * Reads a release only when this app's publisher signed it for this app. The signature is checked
 * before the signed text is parsed. `publicKey` is the base64 of the key's DER form.
 */
export function readRelease(signed: unknown, publicKey: string, installed: Installed): Release {
  const { release: text, signature } = (signed ?? {}) as Partial<SignedRelease>;
  const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
  if (key.asymmetricKeyType !== "ed25519") throw Error("The update key is not an Ed25519 key.");
  if (
    typeof text !== "string" ||
    typeof signature !== "string" ||
    !verify(null, Buffer.from(text), key, Buffer.from(signature, "base64"))
  )
    throw Error("The update is not signed by the publisher of this app.");
  const release: Release = JSON.parse(text);
  for (const key of ["identifier", "channel", "platform", "arch"] as const)
    if (release[key] !== installed[key]) throw Error("The update is for a different app or computer.");
  return release;
}

/** An older signed release is never an update, so a feed cannot bring back a fixed fault. */
export const isNewer = (release: Release, installed: Installed) =>
  Bun.semver.order(release.version, installed.version) > 0;
