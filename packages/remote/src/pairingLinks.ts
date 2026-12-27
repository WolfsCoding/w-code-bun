import { renderSVG } from "uqr";
import type { AccessSnapshot, PairingCode } from "./types";

// Only the creator has the one-time code. Rebuild URLs locally when addresses change.
export function pairingLinks(
  code: string,
  { endpoints, relay, relayPublicKey }: AccessSnapshot,
): PairingCode["links"] {
  const links: Pick<PairingCode["links"][number], "kind" | "url">[] = endpoints.map(({ url, kind }) => ({
    url: url + "/pair#" + code,
    kind,
  }));
  if (relay?.state === "online" && relayPublicKey)
    links.push({ url: relay.url + "/pair#" + code + "." + relayPublicKey, kind: "relay" });
  return links.map((link) => ({ ...link, qr: renderSVG(link.url, { border: 2 }) }));
}
