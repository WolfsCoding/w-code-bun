// Adapted from W Code wcConnectRelay.ts. Copyright (c) Microsoft Corporation. MIT License.
import type { RelayReader } from "./account";

// Plan caps from T3 Code managedRelayState.managedTunnelCap.
const limits = { free: 3, pro: 10, premier: 100 };

/**
 * Read-only account listings. Only the configured HTTPS relay receives the token. */
export function relayReader(
  relay: string,
  token: () => Promise<string>,
  request: typeof fetch = fetch,
): Pick<RelayReader, "environments" | "devices" | "requests" | "tunnelLimit"> {
  const url = new URL(relay);
  if (url.protocol !== "https:" || url.href !== url.origin + "/") throw Error("invalid_relay");
  async function get(path: string, signal?: AbortSignal) {
    const res = await request(url.origin + path, {
      headers: { Authorization: "Bearer " + (await token()) },
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
    });
    if (res.status === 404 && path === "/v1/client/t3chat-link")
      return { available: false, link: null } as Record<string, unknown>;
    if (!res.ok) throw Error("request_failed");
    return (await res.json()) as Record<string, unknown>;
  }
  async function list<T>(path: string, key: string, signal?: AbortSignal) {
    const data = await get(path, signal);
    const items = data[key];
    if (!Array.isArray(items)) throw Error("request_failed");
    return items as T[];
  }
  return {
    environments: (signal) => list("/v1/environments", "environments", signal),
    devices: (signal) => list("/v2/client/devices", "devices", signal),
    requests: (signal) => list("/v1/client/host-requests", "requests", signal),
    async tunnelLimit(signal) {
      const { available, link, maxTunnelsOverride } = await get("/v1/client/t3chat-link", signal);
      if (typeof available !== "boolean") throw Error("invalid_response");
      if (
        typeof maxTunnelsOverride === "number" &&
        Number.isSafeInteger(maxTunnelsOverride) &&
        maxTunnelsOverride >= 0
      )
        return maxTunnelsOverride;
      if (!available || link === null) return limits.free;
      const plan = (link as { plan?: unknown } | undefined)?.plan;
      if (plan !== "free" && plan !== "pro" && plan !== "premier") throw Error("invalid_response");
      return limits[plan];
    },
  };
}
