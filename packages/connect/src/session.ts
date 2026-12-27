// Adapted from W Code wcClerk.ts, wcConnectAuth.ts and wcAuthUrls.ts.
// Copyright (c) Microsoft Corporation. Licensed under the MIT License.
import { Context, Data, Deferred, Effect, Exit, Fiber, FiberSet, Layer, Scope, Semaphore } from "effect";
import { join } from "node:path";
import { readAccount, type RelayReader } from "./account";
import {
  endClient,
  production,
  publishableKey,
  relayToken,
  requestClerk,
  type ClerkRequest,
  type Deployment,
} from "./clerk";
import { validLabel } from "./descriptor";
import { relayReader } from "./relay";
import type { SecretStore } from "./secrets";
import type { Profile } from "./types";

type Session = Profile & { sessionId: string };
type Saved = { issuer: string; client: string; profile: Session };

/** The address Clerk's production instance returns a browser sign-in to. */
export const callbackUrl = "w-code://w-code.wc-threads/clerk-callback";
export type BrowserCallback = {
  /** False while the system sends the address above to another app. */
  available: () => boolean;
  /** Sends the address above to POST /callback on this port until released. Returns the release, if it could. */
  listen: (port: number) => (() => void) | undefined;
  open: (url: string) => void | Promise<void>;
};

export type AccountOptions = {
  secrets: SecretStore;
  /** The built web directory. Clerk's scripts run in its account page, never in the workbench. */
  assets: string;
  callback?: BrowserCallback;
  deployment?: Deployment;
  request?: typeof fetch;
};

const providers = [
  "https://accounts.google.com/o/oauth2/auth",
  "https://github.com/login/oauth/authorize",
  "https://discord.com/api/oauth2/authorize",
];
const files: Record<string, string> = {
  "/": "account/index.html",
  "/account.js": "account/account.js",
  "/account.css": "account/account.css",
  "/inter.woff2": "inter.woff2",
};

function attemptOf(url: string) {
  if (!url.startsWith(callbackUrl + "?") || url.length > 8192 || /[#\r\n"]/.test(url)) return;
  const ids = new URL(url).searchParams.getAll("__clerk_oauth_attempt");
  return ids.length === 1 ? ids[0] : undefined;
}

function text(value: unknown, max: number) {
  return typeof value === "string" && value.trim() && value.length <= max ? value.trim() : undefined;
}
function session(value: unknown): Session {
  const { sessionId, name, email, picture } = (value ?? {}) as Record<string, unknown>;
  if (typeof sessionId !== "string" || !/^sess_[\w-]{1,80}$/.test(sessionId))
    throw Error("invalid_response");
  let image: string | undefined;
  try {
    const url = new URL(text(picture, 512) ?? "");
    if (url.protocol === "https:" && !url.username && !url.password) image = url.href;
  } catch {
    /* Fall back to the account icon. */
  }
  const mail = text(email, 254);
  return {
    sessionId,
    name: [name, mail].find(validLabel)?.trim() ?? "W Connect account",
    ...(mail ? { email: mail } : {}),
    ...(image ? { picture: image } : {}),
  };
}

export type Account = ReturnType<typeof createAccount>;
export class AccountError extends Data.TaggedError("AccountError")<{ message: string }> {
  static from(cause: unknown) {
    return new AccountError({ message: cause instanceof Error ? cause.message : "request_failed" });
  }
}
const attempt = <A>(run: () => A) => Effect.try({ try: run, catch: AccountError.from });
const waitFor = <A>(run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: AccountError.from });
const failure = (message: string) => Effect.fail(new AccountError({ message }));

/** One per process. Holds the Clerk client token, serves the account page and reads the relay. */
const makeAccount = Effect.fn("AccountSession.make")(function* (options: AccountOptions) {
  const { secrets, callback, request = fetch } = options;
  const deployment = options.deployment ?? production;
  const capability = crypto.randomUUID();
  let saved: Saved | undefined;
  // A signed-out page gets an anonymous client. Keep it in memory until Clerk reports a session.
  let pendingClient: string | undefined;
  let reader: RelayReader | undefined;
  let login:
    | {
        attempt: string;
        opened: boolean;
        result: Deferred.Deferred<string | undefined>;
        release?: () => void;
      }
    | undefined;
  const run = yield* FiberSet.makeRuntimePromise();
  const writes = yield* Semaphore.make(1);
  const loading = yield* Effect.forkScoped(
    Effect.gen(function* () {
      const raw = yield* waitFor(() => secrets.get());
      yield* attempt(() => {
        const value = raw ? (JSON.parse(raw) as Saved) : undefined;
        if (value?.issuer === deployment.issuer && typeof value.client === "string")
          saved = { issuer: value.issuer, client: value.client, profile: session(value.profile) };
      });
    }).pipe(Effect.ignore),
    { startImmediately: true },
  );
  const loaded = Fiber.join(loading);
  const replace = Effect.fn("AccountSession.replace")(function* (next: Saved | undefined) {
    if (JSON.stringify(next) === JSON.stringify(saved)) return;
    if (next?.profile.sessionId !== saved?.profile.sessionId) reader = undefined;
    saved = next;
    yield* writes.withPermit(
      waitFor(() => (next ? secrets.set(JSON.stringify(next)) : secrets.delete())),
    );
  }, Effect.uninterruptible);
  const rotate = Effect.fn("AccountSession.rotate")(function* (client: string | undefined) {
    if (!client) return;
    if (!saved) pendingClient = client;
    else yield* replace({ ...saved, client });
  });

  function currentReader() {
    if (!saved) return;
    if (reader) return reader;
    const id = saved.profile.sessionId;
    const active = () => saved?.profile.sessionId === id;
    let cached: { jwt: Effect.Effect<string, AccountError>; at: number } | undefined;
    const mint = Effect.gen(function* () {
      const client = saved?.client;
      if (!client || !active()) return yield* failure("invalid_grant");
      const result = yield* waitFor((signal) => relayToken(deployment, id, client, request, signal));
      if (!active()) return yield* failure("invalid_grant");
      yield* rotate(result.client);
      return result.jwt;
    });
    // The relay template's tokens are short-lived. One serves a single refresh.
    const token = () =>
      run(
        Effect.gen(function* () {
          if (!cached || Date.now() - cached.at > 20000) {
            const jwt = yield* Effect.cached(mint);
            cached = { jwt, at: Date.now() };
          }
          const current = cached;
          return yield* current.jwt.pipe(
            Effect.onError(() =>
              Effect.sync(() => {
                if (cached === current) cached = undefined;
              }),
            ),
          );
        }),
      );
    reader = {
      get name() {
        return saved?.profile.name ?? "";
      },
      current: active,
      ...relayReader(deployment.relay, token, request),
    };
    return reader;
  }

  function endLogin() {
    const current = login;
    login = undefined;
    if (!current) return;
    Deferred.doneUnsafe(current.result, Effect.succeed(undefined));
    current.release?.();
  }

  const methods: Record<string, (value: unknown) => Effect.Effect<unknown, AccountError>> = {
    config: () =>
      attempt(() => ({
        issuer: deployment.issuer,
        publishableKey: publishableKey(deployment),
        browser: !callback ? "none" : callback.available() ? "ready" : "taken",
      })),
    request: Effect.fn("AccountSession.request")(function* (value: unknown) {
      const { client, result } = yield* waitFor((signal) =>
        requestClerk(deployment, value as ClerkRequest, pendingClient ?? saved?.client, request, signal),
      );
      yield* rotate(client);
      return result;
    }),
    profile: Effect.fn("AccountSession.profile")(function* (value: unknown) {
      if (value === null) return yield* replace(undefined);
      const profile = yield* attempt(() => session(value));
      const client = pendingClient ?? saved?.client;
      if (!client) return yield* failure("invalid_response");
      pendingClient = undefined;
      yield* replace({ issuer: deployment.issuer, client, profile });
    }),
    // A profile frame may outlive its session. Never show it another user's listings.
    listings: Effect.fn("AccountSession.listings")(function* (value: unknown) {
      const { sessionId, page } = (value ?? {}) as Record<string, unknown>;
      const source = currentReader();
      if (!source || saved?.profile.sessionId !== sessionId) return { phase: "signedOut" };
      if (page !== "mobile-clients" && page !== "w-connect") return yield* failure("invalid_page");
      return yield* readAccount(source, page);
    }),
    redirect: () =>
      attempt(() => {
        endLogin();
        if (!callback) throw Error("callback_unavailable");
        const attempt = crypto.randomUUID();
        login = { attempt, opened: false, result: Deferred.makeUnsafe() };
        return callbackUrl + "?__clerk_oauth_attempt=" + attempt;
      }),
    open: Effect.fn("AccountSession.open")(function* (value: unknown) {
      const current = login;
      if (!callback || !current || current.opened) return yield* failure("cancelled");
      current.opened = true;
      // Clerk can return an authorization URL for a provider that has no credentials.
      const url = yield* attempt(() => new URL(String(value)));
      const one = (name: string) => {
        const values = url.searchParams.getAll(name);
        return values.length === 1 ? values[0].trim() : "";
      };
      if (
        !providers.includes(url.origin + url.pathname) ||
        url.username ||
        url.password ||
        url.hash ||
        one("redirect_uri") !== deployment.issuer + "/v1/oauth_callback" ||
        !one("client_id") ||
        !one("state")
      )
        return yield* failure("provider_unavailable");
      return yield* Effect.acquireUseRelease(
        attempt(() => {
          current.release = callback.listen(server.port!);
          if (!current.release) throw Error("callback_unavailable");
        }),
        () =>
          Effect.gen(function* () {
            yield* waitFor(() => Promise.resolve(callback.open(url.href)));
            const returned = yield* Deferred.await(current.result);
            if (!returned) return yield* failure("cancelled");
            return { callbackUrl: returned };
          }).pipe(
            Effect.timeout(180000),
            Effect.catchTag("TimeoutError", () => failure("cancelled")),
          ),
        () =>
          Effect.sync(() => {
            if (login === current) endLogin();
          }),
      );
    }),
  };

  const server = yield* Effect.acquireRelease(
    attempt(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        maxRequestBodySize: 1024 * 1024,
        async fetch(req, server) {
          const url = new URL(req.url);
          const host = "127.0.0.1:" + server.port;
          if (req.headers.get("host") !== host) return new Response(null, { status: 403 });
          const origin = req.headers.get("origin");
          if (req.method === "GET") {
            const name = files[url.pathname];
            if (!name) return new Response(null, { status: 404 });
            const { issuer } = deployment;
            return new Response(Bun.file(join(options.assets, name)), {
              headers: {
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                // Clerk loads its interface and bot protection from its own hosts.
                "Content-Security-Policy":
                  `default-src 'none'; script-src 'self' ${issuer} https://challenges.cloudflare.com https://*.protect.clerk.com; ` +
                  `connect-src 'self' ${issuer} https://*.protect.clerk.com; img-src https: data: blob:; ` +
                  "frame-src https://challenges.cloudflare.com https://*.protect.clerk.com; worker-src blob:; " +
                  "style-src 'self' 'unsafe-inline'; font-src 'self' data:; form-action 'none'; base-uri 'none'; " +
                  "frame-ancestors http://127.0.0.1:*",
              },
            });
          }
          if (req.method !== "POST") return new Response(null, { status: 403 });
          // The operating system starts the forwarder, so this request never comes from a page.
          if (url.pathname === "/callback") {
            const returned = await req.text();
            if (origin !== null || !login?.opened || attemptOf(returned) !== login.attempt)
              return new Response(null, { status: 403 });
            Deferred.doneUnsafe(login.result, Effect.succeed(returned));
            return new Response(null, { status: 204 });
          }
          const method = url.pathname.startsWith("/api/") ? url.pathname.slice(5) : "";
          const local =
            origin === "http://" + host ||
            ((origin === null || origin === "null") &&
              req.headers.get("sec-fetch-site") === "same-origin");
          if (
            !Object.hasOwn(methods, method) ||
            req.headers.get("authorization") !== "Bearer " + capability ||
            !local
          )
            return new Response(null, { status: 403 });
          try {
            const result = await run(
              Effect.gen(function* () {
                yield* loaded;
                const value = yield* waitFor(() => req.json());
                return yield* methods[method](value);
              }),
            );
            return Response.json(result ?? null);
          } catch (error) {
            return new Response(error instanceof Error ? error.message : "request_failed", {
              status: 400,
            });
          }
        },
      }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  );
  yield* Effect.addFinalizer(() => Effect.sync(endLogin));
  const origin = "http://127.0.0.1:" + server.port;

  return {
    origin,
    loaded,
    reader: currentReader,
    /** For the bundled workbench only. The capability reaches Clerk through this process. */
    signIn() {
      const frame = origin + "/#" + capability;
      if (!saved) return { frame };
      const { sessionId: _, ...profile } = saved.profile;
      return { frame, profile };
    },
    signOut: Effect.gen(function* () {
      yield* loaded;
      const previous = saved;
      pendingClient = undefined;
      yield* replace(undefined).pipe(
        Effect.tapError(() =>
          Effect.sync(() => {
            // The credential store still contains the token.
            saved = previous;
          }),
        ),
      );
      if (previous)
        yield* waitFor((signal) => endClient(deployment, previous.client, request, signal)).pipe(
          Effect.mapError(
            () =>
              new AccountError({
                message: "Signed out on this device. Clerk could not be reached to end the session.",
              }),
          ),
        );
    }),
  };
});

export class AccountSession extends Context.Service<
  AccountSession,
  Effect.Success<ReturnType<typeof makeAccount>>
>()("@w-code/connect/AccountSession") {
  static layer(options: AccountOptions) {
    return Layer.effect(AccountSession, makeAccount(options));
  }
}

export function createAccount(options: AccountOptions) {
  const scope = Scope.makeUnsafe();
  const service = Context.get(
    Effect.runSync(Layer.buildWithScope(AccountSession.layer(options), scope)),
    AccountSession,
  );
  const run = Effect.runSync(FiberSet.makeRuntimePromise().pipe(Scope.provide(scope)));
  return {
    ...service,
    loaded: Effect.runPromise(service.loaded.pipe(Effect.catchCause(() => Effect.void))),
    signOut: () => run(service.signOut),
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}
