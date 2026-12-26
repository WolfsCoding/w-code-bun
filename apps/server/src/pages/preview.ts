import { previewAddress } from "@w-code/contracts/preview";

/** Waits until a server on this computer listens at `address`. Other computers are not contacted. */
export async function previewReady(address: unknown, signal: AbortSignal, timeout = 120_000) {
  const preview = typeof address === "string" ? previewAddress(address) : undefined;
  if (!preview) throw Error("Invalid preview address");
  if (!preview.local) return true;
  const { hostname, port, protocol } = preview.url;
  // A server listens on either address of a name such as localhost, and rarely on both.
  const hosts = /^[\d[]/.test(hostname) ? [hostname.replace(/[[\]]/g, "")] : ["127.0.0.1", "::1"];
  const reach = (host: string) =>
    Bun.connect({
      hostname: host,
      port: Number(port) || (protocol === "https:" ? 443 : 80),
      socket: { data() {} },
    }).then((socket) => void socket.end());
  const end = Date.now() + timeout;
  while (!signal.aborted && Date.now() < end) {
    try {
      await Promise.any(hosts.map(reach));
      return true;
    } catch {
      await Bun.sleep(300);
    }
  }
  return false;
}
