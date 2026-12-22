// Adapted from W Code wcClerk.ts, wcConnectAuth.ts and wcAuthUrls.ts.
// Copyright (c) Microsoft Corporation. Licensed under the MIT License.
import { join } from "node:path";
import type { RelayReader } from "./account";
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
    /* Fall back to initials. */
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

/** One per process. Holds the Clerk client token, serves the account page and reads the relay. */
export function createAccount(options: AccountOptions) {
  const { secrets, callback, request = fetch } = options;
  const deployment = options.deployment ?? production;
  const capability = crypto.randomUUID();
  let saved: Saved | undefined;
  // A signed-out page gets an anonymous client. Keep it in memory until Clerk reports a session.
  let pendingClient: string | undefined;
  let reader: RelayReader | undefined;
  let login: { attempt: string; opened: boolean; settle: (url?: string) => void } | undefined;
  let release: (() => void) | undefined;

  const loaded = secrets
    .get()
    .then((raw) => {
      const value = raw ? (JSON.parse(raw) as Saved) : undefined;
      if (value?.issuer === deployment.issuer && typeof value.client === "string")
        saved = { issuer: value.issuer, client: value.client, profile: session(value.profile) };
    })
    .catch(() => {});
  let writes = loaded;
  function persist() {
    const value = saved;
    const write = writes.then(() => (value ? secrets.set(JSON.stringify(value)) : secrets.delete()));
    writes = write.catch(() => {});
    return write;
  }
  function replace(next: Saved | undefined) {
    if (JSON.stringify(next) === JSON.stringify(saved)) return;
    if (next?.profile.sessionId !== saved?.profile.sessionId) reader = undefined;
    saved = next;
    return persist();
  }
  function rotate(client: string | undefined) {
    if (!client) return;
    if (!saved) pendingClient = client;
    else return replace({ ...saved, client });
  }

  function currentReader() {
    if (!saved) return;
    if (reader) return reader;
    const id = saved.profile.sessionId;
    const active = () => saved?.profile.sessionId === id;
    let cached: { jwt: Promise<string>; at: number } | undefined;
    async function mint() {
      if (!saved || !active()) throw Error("invalid_grant");
      const result = await relayToken(deployment, id, saved.client, request);
      if (!active()) throw Error("invalid_grant");
      await rotate(result.client);
      return result.jwt;
    }
    // The relay template's tokens are short-lived. One serves a single refresh.
    function token() {
      if (!cached || Date.now() - cached.at > 20000) {
        const jwt = mint();
        cached = { jwt, at: Date.now() };
        jwt.catch(() => {
          if (cached?.jwt === jwt) cached = undefined;
        });
      }
      return cached.jwt;
    }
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
    login?.settle();
    login = undefined;
    release?.();
    release = undefined;
  }

  const methods: Record<string, (value: unknown) => Promise<unknown>> = {
    async config() {
      return {
        issuer: deployment.issuer,
        publishableKey: publishableKey(deployment),
        browser: !callback ? "none" : callback.available() ? "ready" : "taken",
      };
    },
    async request(value) {
      const { client, result } = await requestClerk(
        deployment,
        value as ClerkRequest,
        pendingClient ?? saved?.client,
        request,
      );
      await rotate(client);
      return result;
    },
    async profile(value) {
      if (value === null) {
        await replace(undefined);
        return;
      }
      const profile = session(value);
      const client = pendingClient ?? saved?.client;
      if (!client) throw Error("invalid_response");
      pendingClient = undefined;
      await replace({ issuer: deployment.issuer, client, profile });
    },
    async redirect() {
      endLogin();
      if (!callback) throw Error("callback_unavailable");
      const attempt = crypto.randomUUID();
      login = { attempt, opened: false, settle: () => {} };
      return callbackUrl + "?__clerk_oauth_attempt=" + attempt;
    },
    async open(value) {
      const current = login;
      if (!callback || !current || current.opened) throw Error("cancelled");
      current.opened = true;
      // Clerk can return an authorization URL for a provider that has no credentials.
      const url = new URL(String(value));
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
        throw Error("provider_unavailable");
      try {
        release = callback.listen(server.port!);
        if (!release) throw Error("callback_unavailable");
        const result = new Promise<string | undefined>((resolve) => (current.settle = resolve));
        const timer = setTimeout(() => current.settle(), 180000);
        try {
          await callback.open(url.href);
          const callbackUrl = await result;
          if (!callbackUrl) throw Error("cancelled");
          return { callbackUrl };
        } finally {
          clearTimeout(timer);
        }
      } finally {
        if (login === current) endLogin();
      }
    },
  };

  const server = Bun.serve({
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
        login.settle(returned);
        return new Response(null, { status: 204 });
      }
      const method = url.pathname.startsWith("/api/") ? url.pathname.slice(5) : "";
      const local =
        origin === "http://" + host ||
        ((origin === null || origin === "null") && req.headers.get("sec-fetch-site") === "same-origin");
      if (
        !Object.hasOwn(methods, method) ||
        req.headers.get("authorization") !== "Bearer " + capability ||
        !local
      )
        return new Response(null, { status: 403 });
      try {
        await loaded;
        return Response.json((await methods[method](await req.json())) ?? null);
      } catch (error) {
        return new Response(error instanceof Error ? error.message : "request_failed", { status: 400 });
      }
    },
  });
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
    async signOut() {
      await loaded;
      const previous = saved;
      pendingClient = undefined;
      try {
        await replace(undefined);
      } catch (error) {
        // The token is still stored, so stay signed in rather than return after a restart.
        saved = previous;
        throw error;
      }
      if (previous)
        await endClient(deployment, previous.client, request).catch(() => {
          throw Error("Signed out on this device. Clerk could not be reached to end the session.");
        });
    },
    async close() {
      endLogin();
      await server.stop(true);
    },
  };
}
