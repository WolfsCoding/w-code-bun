/** Where a computer is reached. A relay needs the computer's key, which its pairing link holds. */
export type Address = { url: string; relayKey?: string };
export type PairingLink = Address & { code: string };
/** How an address keeps others from reading along. `open` is the only one that does not. */
export type Privacy = "https" | "tailnet" | "relay" | "open";

const wrong = "This is not a W Code pairing link.";

function octets(host: string) {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) < 256)) return;
  return parts.map(Number);
}
/** 100.64.0.0/10, where Tailscale gives out addresses and encrypts what goes there. */
const isTailnet = ([a, b]: number[]) => a === 100 && b >= 64 && b < 128;
const isPrivate = ([a, b]: number[]) =>
  a === 10 ||
  a === 127 ||
  (a === 172 && b >= 16 && b < 32) ||
  (a === 192 && b === 168) ||
  (a === 169 && b === 254);

/**
 * The address, checked. Android can allow plain HTTP only for every address or for none, so this
 * is what limits it: to a private network and the tailnet.
 */
function checked(text: string) {
  // Hermes and Expo disagree on odd URLs, so nothing but the plain form gets through.
  const [, scheme, host, port = "", path = ""] =
    /^(https?):\/\/([a-z\d.-]+)(:\d{1,5})?((?:\/[\w.~-]+)*)\/?$/i.exec(text) ?? [];
  if (!host || Number(port.slice(1)) > 65535) throw Error(wrong);
  const address = octets(host);
  if (scheme.toLowerCase() === "http" && !(address && (isTailnet(address) || isPrivate(address))))
    throw Error(
      "This address is not encrypted and not on your own network. Use Tailscale, https or a relay.",
    );
  return scheme.toLowerCase() + "://" + host.toLowerCase() + port + path;
}
export function privacyOf({ url, relayKey }: Address): Privacy {
  if (relayKey) return "relay";
  if (url.startsWith("https:")) return "https";
  return isTailnet(octets(url.slice(7).replace(/[:/].*/, ""))!) ? "tailnet" : "open";
}
/** Reads what the QR code holds: `<address>/pair#<code>`, or `<relay>/pair#<code>.<key>`. */
export function readLink(text: string): PairingLink {
  const [, base, code, relayKey] =
    /^(.+)\/pair#([\w%-]{12,40})(?:\.([\w-]{43}))?$/.exec(text.trim()) ?? [];
  if (!base) throw Error(wrong);
  return { url: checked(base), code: decodeURIComponent(code), ...(relayKey && { relayKey }) };
}
/** Reads an address and a code typed by hand. A whole link in the first field is fine too. */
export function readTyped(address: string, code: string): PairingLink {
  const text = address.trim().replace(/\/+$/, "");
  if (text.includes("#")) return readLink(text);
  if (!text || !code.trim()) throw Error("Enter the address and the code the computer shows.");
  const plain = text.replace(/\/pair$/, "");
  const own = /^https?:\/\//i.test(plain);
  const guessed = octets(plain.replace(/:\d+$/, "")) ? "http://" : "https://";
  return { url: checked(own ? plain : guessed + plain), code: code.trim() };
}
/** The address without its scheme, for people. */
export const shown = ({ url, relayKey }: Address) =>
  (relayKey ? "Relay · " : "") + url.replace(/^https?:\/\//, "");
