// Adapted from W Code wcConnectRelay.ts. Copyright (c) Microsoft Corporation. MIT License.
import type { RelayReader } from "./account";

/**
 * Read-only account listings. Only the configured HTTPS relay receives the token. */
export function relayReader(
  relay: string,
  token: () => Promise<string>,
  request: typeof fetch = fetch,
): Pick<RelayReader, "environments" | "devices" | "requests"> {
  const url = new URL(relay);
  if (url.protocol !== "https:" || url.href !== url.origin + "/") throw Error("invalid_relay");
  async function list<T>(path: string, key: string, signal?: AbortSignal) {
    const res = await request(url.origin + path, {
      headers: { Authorization: "Bearer " + (await token()) },
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
    });
    const data = (await res.json()) as Record<string, unknown>;
    const items = data[key];
    if (!res.ok || !Array.isArray(items)) throw Error("request_failed");
    return items as T[];
  }
  return {
    environments: (signal) => list("/v1/environments", "environments", signal),
    devices: (signal) => list("/v2/client/devices", "devices", signal),
    requests: (signal) => list("/v1/client/host-requests", "requests", signal),
  };
}
