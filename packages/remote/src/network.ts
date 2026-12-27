import { hostname, networkInterfaces } from "node:os";
import type { NetworkMode, TailscaleStatus } from "./types";

export type Exec = (
  command: string,
  args: string[],
  options?: { stdin?: Uint8Array<ArrayBuffer>; timeout?: number; signal?: AbortSignal },
) => Promise<{ code: number; stdout: string; stderr: string }>;

export const exec: Exec = async (command, args, { stdin, timeout = 20_000, signal } = {}) => {
  const child = Bun.spawn([command, ...args], {
    stdin: stdin ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
    timeout,
    signal,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
};

function octets(address: string) {
  const match = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  const parts = match?.slice(1).map(Number);
  return parts?.every((part) => part < 256) ? parts : undefined;
}
export const isLoopback = (address: string) => address === "::1" || octets(address)?.[0] === 127;
/** 100.64.0.0/10, where Tailscale gives out addresses. */
export function isTailnet(address: string) {
  const parts = octets(address);
  return !!parts && parts[0] === 100 && parts[1] >= 64 && parts[1] < 128;
}
export function isPrivate(address: string) {
  const parts = octets(address);
  if (!parts) return false;
  const [a, b] = parts;
  return (
    a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168) || (a === 169 && b === 254)
  );
}
/** Whether a connection from this address may talk to the gateway. */
export const mayConnect = (mode: NetworkMode, address: string) =>
  isLoopback(address) ||
  (mode !== "off" && isTailnet(address)) ||
  (mode === "lan" && isPrivate(address));

/**
 * Whether a Host header names this computer. A page that rebinds its own name to this address
 * still sends that name, and an address cannot be rebound. The port is not compared: SSH and
 * the relay forward from another one.
 */
export function isOwnHost(header: string | null, names: string[]) {
  const match = /^([a-z0-9.-]{1,253})(?::\d{1,5})?$/i.exec(header ?? "");
  if (!match) return false;
  const name = match[1].toLowerCase().replace(/\.$/, "");
  return !!octets(name) || name === "localhost" || names.some((own) => own.toLowerCase() === name);
}
export function ownNames(tailnetName?: string) {
  const name = hostname()
    .toLowerCase()
    .replace(/\.local$/, "");
  return [name, name + ".local", ...(tailnetName ? [tailnetName] : [])];
}

const virtual = /vethernet|wsl|docker|virtualbox|vmware|hyper-v|vmnet|loopback|bridge|^br-|^veth/i;
/** This computer's own addresses. Those of virtual machines come last. */
export function addresses(interfaces = networkInterfaces()) {
  const all = Object.entries(interfaces).flatMap(([name, list = []]) =>
    list
      .filter((item) => item.family === "IPv4" && !item.internal)
      .map((item) => ({ address: item.address, virtual: virtual.test(name) })),
  );
  return {
    tailnet: all.find((item) => isTailnet(item.address))?.address,
    lan: all
      .filter((item) => isPrivate(item.address) && !item.address.startsWith("169.254."))
      .sort((a, b) => Number(a.virtual) - Number(b.virtual))
      .map((item) => item.address),
  };
}

/** Asks the Tailscale command. It changes nothing. */
export async function tailscaleStatus(run: Exec, signal?: AbortSignal): Promise<TailscaleStatus> {
  try {
    const { code, stdout } = await run("tailscale", ["status", "--json"], { timeout: 5000, signal });
    if (code) return { state: "stopped" };
    const { BackendState, Self } = JSON.parse(stdout) as {
      BackendState?: string;
      Self?: { DNSName?: string; TailscaleIPs?: string[] };
    };
    if (BackendState !== "Running") return { state: "stopped" };
    const name = Self?.DNSName?.replace(/\.$/, "");
    return {
      state: "ready",
      ...(name && /^[a-z0-9.-]+$/i.test(name) ? { name } : {}),
      address: Self?.TailscaleIPs?.find(isTailnet),
    };
  } catch {
    return { state: "missing" };
  }
}
/** Has Tailscale answer HTTPS on this computer's tailnet name and pass it to the gateway, or stop doing so. */
export async function tailscaleServe(
  run: Exec,
  port: number,
  on: boolean,
  signal?: AbortSignal,
  httpsPort = 443,
) {
  const { code, stderr, stdout } = await run(
    "tailscale",
    on
      ? ["serve", "--bg", "--yes", "--https=" + httpsPort, "http://127.0.0.1:" + port]
      : ["serve", "--https=" + httpsPort, "off"],
    { timeout: 15_000, signal },
  );
  if (!code || (!on && /does not exist/i.test(stderr))) return;
  const text = stderr + stdout;
  throw Error(
    /denied|must be root|not permitted/i.test(text)
      ? "Tailscale did not allow this. On Linux, run: sudo tailscale set --operator=$USER"
      : /not enabled|https/i.test(text)
        ? "Turn on MagicDNS and HTTPS certificates in the Tailscale admin console, then try again."
        : "Tailscale could not serve W Code. Check that it is running and signed in.",
  );
}
