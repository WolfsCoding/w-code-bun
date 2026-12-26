// Adapted from W Code wcConnectDefaults.ts and wcConnectAuth.ts.
// Copyright (c) Microsoft Corporation. Licensed under the MIT License.

/** Public values of the W Connect deployment. Nothing here is a secret. */
export const production = {
  issuer: "https://clerk.connect.poyixq.app",
  relay: "https://relay.poyixq.app",
  template: "w-relay",
};
export type Deployment = typeof production;

export function publishableKey({ issuer }: Deployment) {
  return "pk_live_" + btoa(new URL(issuer).hostname + "$").replace(/=+$/, "");
}

export type ClerkRequest = { url: string; method: string; contentType: string | null; body?: string };
export type ClerkResponse = { status: number; headers: Record<string, string>; body: string };

const bearer = (res: Response) =>
  res.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || undefined;

function send(request: typeof fetch, url: string, init: RequestInit, signal?: AbortSignal) {
  return request(url, {
    ...init,
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
  });
}

/**
 * Clerk rejects a loopback Origin, so the account page sends its Frontend API calls here.
 * Only this process holds the native client token. Clerk's own validation errors go back unchanged.
 */
export async function requestClerk(
  { issuer }: Deployment,
  input: ClerkRequest,
  client: string | undefined,
  request: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<{ client?: string; result: ClerkResponse }> {
  const url = new URL(input.url);
  if (
    url.origin !== issuer ||
    url.username ||
    url.password ||
    !url.pathname.startsWith("/v1/") ||
    !["GET", "POST", "PATCH", "PUT", "DELETE"].includes(input.method)
  )
    throw Error("invalid_request");
  url.searchParams.set("_is_native", "1");
  const headers = new Headers();
  if (client) headers.set("Authorization", "Bearer " + client);
  if (input.contentType) headers.set("Content-Type", input.contentType);
  const res = await send(
    request,
    url.href,
    {
      method: input.method,
      headers,
      body: input.body === undefined ? undefined : Buffer.from(input.body, "base64"),
    },
    signal,
  );
  const kept: Record<string, string> = {};
  for (const name of ["content-type", "retry-after", "x-country"]) {
    const value = res.headers.get(name);
    if (value) kept[name] = value;
  }
  return { client: bearer(res), result: { status: res.status, headers: kept, body: await res.text() } };
}

/** A short-lived JWT for the relay. Clerk may rotate the client token on any response. */
export async function relayToken(
  { issuer, template }: Deployment,
  sessionId: string,
  client: string,
  request: typeof fetch = fetch,
  signal?: AbortSignal,
) {
  if (!client || !/^sess_[\w-]+$/.test(sessionId) || !/^[\w-]+$/.test(template))
    throw Error("invalid_grant");
  const res = await send(
    request,
    `${issuer}/v1/client/sessions/${sessionId}/tokens/${template}?_is_native=1`,
    { method: "POST", headers: { Authorization: "Bearer " + client }, body: new URLSearchParams() },
    signal,
  );
  const data = (await res.json()) as { jwt?: unknown };
  if (!res.ok || typeof data.jwt !== "string" || !data.jwt) throw Error("request_failed");
  return { jwt: data.jwt, client: bearer(res) };
}

/** Ends every session of this client at Clerk. */
export async function endClient(
  { issuer }: Deployment,
  client: string,
  request: typeof fetch = fetch,
  signal?: AbortSignal,
) {
  await send(
    request,
    issuer + "/v1/client?_is_native=1",
    {
      method: "DELETE",
      headers: { Authorization: "Bearer " + client },
    },
    signal,
  );
}
