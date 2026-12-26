import { Clock, Context, Deferred, Effect, Exit, Layer } from "effect";
// Host only. The MCP authorization flow, after T3 Code's McpClientOAuth.ts. See licenses/t3code.txt.
import { createHash, randomBytes } from "node:crypto";

/** A client the user registered with the server's provider. Without one the server registers its own. */
export type OAuthClient = { id: string; secret?: string; issuer?: string };
/** What a sign-in leaves behind. It lives in the credential store. */
export type Grant = {
  access: string;
  refresh?: string;
  /** Epoch milliseconds. */
  expires?: number;
  token: string;
  client: string;
  /** Only a secret the provider issued when the client was registered. The user's is kept apart. */
  issued?: string;
  /** The token endpoint takes the client's secret as HTTP Basic only. */
  basic?: true;
  resource: string;
};
type Json = Record<string, unknown>;

/** The provider refused the sign-in itself, so trying again does not help. */
export class SignInEnded extends Error {}

const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);
const trimmed = (url: string) => url.replace(/\/$/, "");
/** HTTPS anywhere, and HTTP on this computer only. Every address a secret or code goes to passes here. */
function checked(value: unknown) {
  const url = URL.parse(text(value) ?? "");
  if (!url || url.username || url.password) return;
  const local = /^(?:localhost|127(?:\.\d+){3}|\[::1\])$/.test(url.hostname);
  return url.protocol === "https:" || (url.protocol === "http:" && local) ? url : undefined;
}

const maxBytes = 256 * 1024;
/** Redirects are not followed, so nothing sent can end up elsewhere. */
async function send(url: string, init?: RequestInit) {
  const response = await fetch(url, {
    ...init,
    headers: { accept: "application/json", ...init?.headers },
    redirect: "manual",
    signal: init?.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
  });
  let body: Json | undefined;
  const decoder = new TextDecoder();
  let read = "";
  for await (const chunk of response.body ?? []) {
    read += decoder.decode(chunk, { stream: true });
    if (read.length > maxBytes) break;
  }
  try {
    const parsed: unknown = JSON.parse(read);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Json;
  } catch {
    // Not JSON, so there is nothing to learn from it.
  }
  return { status: response.status, challenge: response.headers.get("www-authenticate"), body };
}
const metadata = (url: string, signal: AbortSignal) =>
  send(url, { signal }).then(
    ({ status, body }) => (status === 200 ? body : undefined),
    () => undefined,
  );

/** RFC 9728 names the provider of a server, and RFC 8414 the provider's endpoints. */
async function discover(address: string, signal: AbortSignal) {
  const server = checked(address);
  if (!server) throw Error("Only an https:// server can be signed in to.");
  // A server elsewhere must not point the sign-in at a port of this computer.
  const safe = (value: unknown) => {
    const url = checked(value);
    return url?.protocol === "http:" && server.protocol !== "http:" ? undefined : url;
  };
  const path = server.pathname === "/" ? "" : server.pathname;
  const known = server.origin + "/.well-known/oauth-protected-resource";
  let about =
    (await metadata(known + path, signal)) ?? (path ? await metadata(known, signal) : undefined);
  if (!about) {
    // Some servers name the document only when they refuse a request.
    const asked = await send(address, { signal }).catch(() => {
      throw Error("The server did not answer.");
    });
    const named = safe(/resource_metadata="([^"]+)"/i.exec(asked.challenge ?? "")?.[1]);
    if (named?.origin === server.origin) about = await metadata(named.href, signal);
  }
  // A document about another server says nothing about this one.
  const resource = text(about?.resource);
  const covers = resource === undefined ? undefined : URL.parse(resource);
  if (
    resource !== undefined &&
    !(
      covers?.origin === server.origin &&
      (server.pathname + "/").startsWith(trimmed(covers.pathname) + "/")
    )
  )
    throw Error("The server describes the sign-in of another server.");
  const servers = about?.authorization_servers;
  const issuer = safe(Array.isArray(servers) ? servers[0] : server.origin);
  if (!issuer) throw Error("The server names no provider that can be signed in to safely.");
  const at = issuer.pathname === "/" ? "" : trimmed(issuer.pathname);
  const provider =
    (await metadata(issuer.origin + "/.well-known/oauth-authorization-server" + at, signal)) ??
    (await metadata(issuer.origin + "/.well-known/openid-configuration" + at, signal)) ??
    (at ? await metadata(issuer.origin + at + "/.well-known/openid-configuration", signal) : undefined);
  const authorize = safe(provider?.authorization_endpoint);
  const token = safe(provider?.token_endpoint);
  // The document has to name the provider it was read from, or another could stand in for it.
  if (
    !authorize ||
    !token ||
    trimmed(text(provider?.issuer) ?? "") !== trimmed(issuer.origin + issuer.pathname)
  )
    throw Error("The server offers no sign-in.");
  const list = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  const methods = provider?.token_endpoint_auth_methods_supported;
  return {
    issuer,
    authorize,
    token,
    register: safe(provider?.registration_endpoint),
    scopes: list(about?.scopes_supported),
    // A provider that lists no methods takes HTTP Basic.
    basic:
      methods === undefined ||
      (list(methods).includes("client_secret_basic") && !list(methods).includes("client_secret_post")),
    resource: resource ?? address,
  };
}

async function tokens(
  endpoint: string,
  fields: Record<string, string>,
  client: { id: string; secret?: string },
  basic?: boolean,
  signal?: AbortSignal,
) {
  const form = new URLSearchParams(fields);
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
  if (client.secret && basic) {
    const pair = [client.id, client.secret].map(encodeURIComponent).join(":");
    headers.authorization = "Basic " + Buffer.from(pair).toString("base64");
  } else {
    form.set("client_id", client.id);
    if (client.secret) form.set("client_secret", client.secret);
  }
  const { status, body } = await send(endpoint, {
    method: "POST",
    headers,
    body: form.toString(),
    signal,
  }).catch(() => {
    throw Error("The provider did not answer.");
  });
  const access = text(body?.access_token);
  if (status !== 200 || !access) {
    const code = text(body?.error);
    const reason = /^[a-z_]{1,40}$/.test(code ?? "") ? code : "HTTP " + status;
    throw new (code === "invalid_grant" ? SignInEnded : Error)(
      `The provider refused the sign-in (${reason}).`,
    );
  }
  const lasts = Number(body?.expires_in);
  const refresh = text(body?.refresh_token);
  return {
    access,
    ...(refresh ? { refresh } : {}),
    ...(lasts > 0 ? { expires: Date.now() + lasts * 1000 } : {}),
  };
}

/** A new access token. Throws `SignInEnded` when the user has to sign in again. */
export async function refreshGrant(grant: Grant, secret?: string): Promise<Grant> {
  if (!grant.refresh) throw new SignInEnded("The sign-in has expired.");
  const { expires: _, ...kept } = grant;
  const next = await tokens(
    grant.token,
    { grant_type: "refresh_token", refresh_token: grant.refresh, resource: grant.resource },
    { id: grant.client, secret: grant.issued ?? secret },
    grant.basic,
  );
  return { ...kept, ...next };
}

const page = (title: string, detail: string) =>
  new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>${Bun.escapeHTML(title)}</title>
<style>:root{color-scheme:light dark;font:14px/1.5 "Segoe UI",system-ui,sans-serif}body{min-height:100vh;margin:0;display:grid;place-items:center}main{max-width:420px;padding:24px}h1{margin:0;font-size:18px;font-weight:600}</style>
<main><h1>${Bun.escapeHTML(title)}</h1><p>${Bun.escapeHTML(detail)}</p></main></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );

const lifetime = 10 * 60 * 1000;
const asError = (cause: unknown) => (cause instanceof Error ? cause : Error(String(cause)));

/** Keep the loopback listener open only for this exchange, including registration and token lookup. */
const authorizeClient = Effect.fn("McpOAuth.authorize")(function* (
  address: string,
  client: OAuthClient | undefined,
  time: number,
  ready: (url: string) => void,
) {
  const found = yield* Effect.tryPromise({ try: (signal) => discover(address, signal), catch: asError });
  const { issuer, authorize, token, scopes } = found;
  if (client) {
    // The server alone must not decide who gets the secret the user entered.
    const trusted = client.issuer ?? (client.secret ? new URL(address).origin : undefined);
    const known = trimmed(issuer.origin + issuer.pathname);
    if (
      (trusted !== undefined && trimmed(trusted) !== known) ||
      (client.secret && token.origin !== issuer.origin && client.issuer === undefined)
    )
      return yield* Effect.fail(
        Error(
          `The server signs in at ${known}. Enter that as the provider in its settings if you trust it.`,
        ),
      );
  }
  const state = randomBytes(16).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");

  const callback = yield* Deferred.make<URL>();
  const response = Promise.withResolvers<Response>();
  let party: { id: string; secret?: string } | undefined;
  const listener = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(request) {
            const url = new URL(request.url);
            if (request.method !== "GET" || url.pathname !== "/callback" || !party)
              return new Response(null, { status: 404 });
            if (
              url.searchParams.get("state") !== state ||
              !Deferred.doneUnsafe(callback, Exit.succeed(url))
            )
              return new Response("This link does not belong to a sign-in that is waiting.", {
                status: 400,
              });
            return response.promise;
          },
        }),
      catch: asError,
    }),
    (listener) =>
      Effect.sync(() => {
        // Let an in-flight browser response flush even on cancellation.
        response.resolve(page("You are not signed in", "Go back to W Code Bun to try again."));
        void listener.stop();
      }),
  );
  // Registration consumes part of the lifetime of the loopback listener.
  const deadline = (yield* Clock.currentTimeMillis) + time;
  const redirect = `http://127.0.0.1:${listener.port}/callback`;
  if (client) party = { id: client.id, secret: client.secret };
  else {
    if (!found.register)
      return yield* Effect.fail(
        Error(
          "The server only takes clients you register with its provider. Enter the client's ID in its settings.",
        ),
      );
    const endpoint = found.register.href;
    const { body } = yield* Effect.tryPromise({
      try: (signal) =>
        send(endpoint, {
          signal,
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_name: "W Code Bun",
            redirect_uris: [redirect],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          }),
        }),
      catch: () => Error("The provider did not answer."),
    });
    const id = text(body?.client_id);
    if (!id) return yield* Effect.fail(Error("The provider did not register W Code Bun as a client."));
    party = { id, secret: text(body?.client_secret) };
  }
  const url = new URL(authorize);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  for (const [name, value] of Object.entries({
    ...{ response_type: "code", client_id: party.id, redirect_uri: redirect, state },
    ...{ code_challenge: challenge, code_challenge_method: "S256", resource: found.resource },
    ...(scopes.length ? { scope: scopes.join(" ") } : {}),
    // Google gives a refresh token only to those who ask this way.
    ...(url.hostname.endsWith(".google.com") ? { access_type: "offline", prompt: "consent" } : {}),
  }))
    url.searchParams.set(name, value);

  ready(url.href);
  const registered = party;
  const exchange = Effect.gen(function* () {
    const back = yield* Deferred.await(callback);
    const named = back.searchParams.get("iss");
    if (named !== null && trimmed(named) !== trimmed(issuer.origin + issuer.pathname))
      return yield* Effect.fail(Error("The answer came from another provider."));
    const code = back.searchParams.get("code");
    if (!code)
      return yield* Effect.fail(
        Error(
          back.searchParams.get("error") === "access_denied"
            ? "The sign-in was declined."
            : "The provider did not finish the sign-in.",
        ),
      );
    const granted = yield* Effect.tryPromise({
      try: (signal) =>
        tokens(
          token.href,
          {
            grant_type: "authorization_code",
            code,
            redirect_uri: redirect,
            code_verifier: verifier,
            resource: found.resource,
          },
          registered,
          found.basic,
          signal,
        ),
      catch: asError,
    });
    const grant: Grant = {
      ...granted,
      token: token.href,
      client: registered.id,
      resource: found.resource,
      ...(!client && registered.secret ? { issued: registered.secret } : {}),
      ...(found.basic ? { basic: true } : {}),
    };
    return grant;
  });
  return yield* exchange.pipe(
    Effect.timeoutOrElse({
      duration: Math.max(0, deadline - (yield* Clock.currentTimeMillis)),
      orElse: () => Effect.fail(Error("The sign-in took too long. Start it again.")),
    }),
    Effect.tap(() =>
      Effect.sync(() =>
        response.resolve(page("You are signed in", "You can close this tab and go back to W Code Bun.")),
      ),
    ),
    Effect.tapError((error) =>
      Effect.sync(() =>
        response.resolve(
          page("You are not signed in", error.message + " Go back to W Code Bun to try again."),
        ),
      ),
    ),
  );
});

export class McpOAuth extends Context.Service<McpOAuth, { authorize: typeof authorizeClient }>()(
  "w-code/McpOAuth",
) {}
export const mcpOAuthLayer = Layer.succeed(McpOAuth, { authorize: authorizeClient });

/** Resolves once the authorization URL is ready. The same fiber owns the callback until done. */
export async function startSignIn(
  address: string,
  client?: OAuthClient,
  time = lifetime,
  shutdown?: AbortSignal,
) {
  const ready = Promise.withResolvers<string>();
  const stop = new AbortController();
  const cancel = (reason = "The sign-in was cancelled.") => stop.abort(Error(reason));
  const signal = shutdown ? AbortSignal.any([shutdown, stop.signal]) : stop.signal;
  const session = Effect.flatMap(McpOAuth, (oauth) =>
    oauth.authorize(address, client, time, ready.resolve),
  );
  const done = Effect.runPromise(session.pipe(Effect.scoped, Effect.provide(mcpOAuthLayer)), {
    signal,
  }).catch((cause) => {
    throw signal.aborted ? signal.reason : cause;
  });
  void done.catch(ready.reject);
  return { url: await ready.promise, done, cancel };
}
export type SignIn = Awaited<ReturnType<typeof startSignIn>>;
