// The sign-in follows T3 Code's McpOAuth.ts and mcpOAuthHttp.ts in apps/server/src/auth. See NOTICE.md.
import type { Database } from "bun:sqlite";
import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { isAccess, type Access } from "@w-code/agents/access";
import { smallJson, smallText } from "./gateway";
import { isLoopback } from "./network";
import { cleanName, hashOf, newSecret, type RemoteStore } from "./store";
import type { OutsideAction, OutsideAgent, OutsideReply } from "./types";

const LIFETIME = 30 * 24 * 3600_000;
const ANSWER_TIME = 10 * 60_000;
const CODE_TIME = 60_000;
const HOLD = 25_000;
const MAX_REQUESTS = 3;
const MAX_AGENTS = 50;

type Deps = {
  store: RemoteStore;
  /** Answers an MCP request of an agent that signed in. `signal` ends with its access. */
  serve: (request: Request, agent: OutsideAgent, signal: AbortSignal) => Promise<Response>;
  /** Whether the administrator of this computer lets a thread have this much access. */
  allows: (access: Access) => boolean;
  /** An administrator turned connections off, which also holds when this was on before. */
  blocked: boolean;
  /** The owner's pages ask for the requests again. */
  changed: () => void;
  now?: () => number;
};
type Client = { id: string; name: string; redirects: string[] };
type Asked = {
  id: string;
  /** Shown on the page and in W Code, so the user allows the sign-in they started and no other. */
  code: string;
  client: Client;
  redirect: string;
  challenge: string;
  state?: string;
  issuer: string;
  expires: number;
  /** Undefined when the user said no. */
  answered?: { access?: Access | "read-only" };
  wake: PromiseWithResolvers<void>;
};
type Granted = Pick<Asked, "client" | "redirect" | "challenge" | "expires"> & {
  access: Access | "read-only";
};
type Row = Omit<OutsideAgent, "expires">;

class Problem extends Error {
  constructor(
    readonly error: string,
    message: string,
  ) {
    super(message);
  }
}

/** Where a program on this computer waits for its code. Nothing else gets one. */
function redirectOf(value: unknown) {
  if (typeof value !== "string" || value.length > 512 || value.includes("#")) return;
  const url = URL.parse(value);
  const here = url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  return here && !url.username && !url.password ? url : undefined;
}
/** The port of a loopback redirect is free to change (RFC 8252, 7.3). */
function sameRedirect(one: string, other: string) {
  const [a, b] = [redirectOf(one), redirectOf(other)];
  return !!a && !!b && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
}
function redirectWith(base: string, values: Record<string, string | undefined>) {
  const url = new URL(base);
  for (const [name, value] of Object.entries(values))
    if (value !== undefined) url.searchParams.set(name, value);
  return new Response(null, {
    status: 302,
    headers: { location: url.href, "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}
const escaped = (text: string) => text.replace(/[&<>"']/g, (letter) => `&#${letter.charCodeAt(0)};`);
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "cache-control": "no-store" } });

function page(title: string, body: string, next?: string) {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark">${
      next ? `<meta http-equiv="refresh" content="1;url=${escaped(next)}">` : ""
    }<title>${escaped(title)}</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 Inter,"Segoe UI",system-ui,sans-serif;background:light-dark(#f6f7f9,#141518);color:light-dark(#17191f,#e6e8ee)}
main{width:min(400px,calc(100vw - 32px));overflow-wrap:anywhere}h1{margin:0 0 8px;font-size:20px}p{margin:0 0 12px;color:light-dark(#4b5060,#a0a6b4)}
output{display:block;margin:20px 0;font:600 32px/1.2 Consolas,monospace;letter-spacing:.12em}</style><main>${body}</main></html>`,
    {
      status: next ? 200 : 400,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy":
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
      },
    },
  );
}
const failed = (why: string) =>
  page(
    "Sign-in failed",
    `<h1>This sign-in cannot continue</h1><p>${escaped(why)}</p><p>Close this page and start the sign-in again from your agent.</p>`,
  );

/**
 * Lets agents outside W Code, such as Claude Code in a terminal, use it over MCP. Off until the
 * user turns it on, and only for programs on this computer. An agent signs in with OAuth, and the
 * user answers in W Code: the browser page can only wait.
 */
export function outsideAgents(
  db: Database,
  { store, serve, allows, blocked, changed, now = Date.now }: Deps,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS outsideAgents(
    id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, name TEXT NOT NULL, access TEXT NOT NULL,
    created INTEGER NOT NULL, seen INTEGER NOT NULL)`);
  const columns = "id,name,access,created,seen";
  const listed = db.query<Row, [number]>(
    `SELECT ${columns} FROM outsideAgents WHERE created>? ORDER BY created DESC,rowid DESC`,
  );
  const byToken = db.query<Row, [string, number]>(
    `SELECT ${columns} FROM outsideAgents WHERE token=? AND created>?`,
  );
  const add = db.query("INSERT INTO outsideAgents VALUES(?,?,?,?,?,?)");
  const touch = db.query("UPDATE outsideAgents SET seen=? WHERE id=?");
  const drop = db.query("DELETE FROM outsideAgents WHERE id=?");
  const shown = (row: Row): OutsideAgent => ({ ...row, expires: row.created + LIFETIME });
  const agents = () => listed.all(now() - LIFETIME).map(shown);

  const asked = new Map<string, Asked>();
  const granted = new Map<string, Granted>();
  const live = new Map<string, AbortController>();
  const isOn = () => !blocked && !!store.settings().outside?.on;

  function end(id: string) {
    live.get(id)?.abort();
    live.delete(id);
  }
  function forget(request: Asked) {
    asked.delete(request.id);
    request.wake.resolve();
  }
  function expire() {
    for (const request of asked.values()) if (request.expires <= now()) forget(request);
    for (const [code, grant] of granted) if (grant.expires <= now()) granted.delete(code);
  }

  // A client's id holds what it registered, signed, so nobody can fill this host with clients.
  const sign = (body: string) =>
    createHmac("sha256", store.settings().outside!.key).update(body).digest("base64url");
  function clientOf(id: string | null | undefined): Client | undefined {
    const [body, signature, more] = (id ?? "").split(".");
    if (!id || !body || !signature || more !== undefined) return;
    const [given, right] = [Buffer.from(signature), Buffer.from(sign(body))];
    if (given.length !== right.length || !timingSafeEqual(given, right)) return;
    const { name, redirects } = JSON.parse(Buffer.from(body, "base64url").toString());
    return { id, name, redirects };
  }
  async function register(request: Request) {
    const { client_name, redirect_uris } = await smallJson(request, 16_384).catch(() => {
      throw new Problem("invalid_client_metadata", "The registration is not valid JSON.");
    });
    const redirects = Array.isArray(redirect_uris) ? redirect_uris : [];
    if (!redirects.length || redirects.length > 5 || !redirects.every(redirectOf))
      throw new Problem(
        "invalid_redirect_uri",
        "Give one to five redirect addresses on this computer, such as http://localhost:1234/callback.",
      );
    const name = cleanName(client_name, "An MCP client");
    const body = Buffer.from(JSON.stringify({ name, redirects })).toString("base64url");
    return json(
      {
        client_id: `${body}.${sign(body)}`,
        client_name: name,
        redirect_uris: redirects,
        grant_types: ["authorization_code"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      201,
    );
  }
  const waiting = (request: Asked) =>
    page(
      "Connect " + request.client.name,
      `<h1>Answer in W Code</h1><p>${escaped(request.client.name)} wants to use W Code on this computer. Open W Code and check that it shows this code.</p><output>${request.code}</output><p>This page goes on by itself.</p>`,
      "/oauth/wait?id=" + request.id,
    );
  function authorize(query: URLSearchParams, issuer: string) {
    const client = clientOf(query.get("client_id"));
    // Until both are known to belong together, nothing is sent to the address.
    if (!client)
      return failed(
        "W Code doesn't recognize the app. If your agent runs on another computer, open this link there.",
      );
    const redirect = query.get("redirect_uri") ?? "";
    if (!client.redirects.some((known) => sameRedirect(known, redirect)))
      return failed("This link sends you to an address the app did not register.");
    const state = query.get("state") ?? undefined;
    const refuse = (error: string, error_description: string) =>
      redirectWith(redirect, { error, error_description, state, iss: issuer });
    if (query.get("response_type") !== "code")
      return refuse("unsupported_response_type", "Only response_type=code is supported.");
    const challenge = query.get("code_challenge") ?? "";
    if (query.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge))
      return refuse("invalid_request", "PKCE with code_challenge_method=S256 is required.");
    if (!isResource(query.get("resource"), issuer))
      return refuse("invalid_target", `Sign-ins here are for ${issuer}/mcp.`);
    expire();
    // The oldest gives way, so forgotten sign-ins cannot block a new one.
    if (asked.size >= MAX_REQUESTS) forget(asked.values().next().value!);
    const request: Asked = {
      ...{ id: newSecret(), code: String(randomInt(1000, 10000)), client, redirect, challenge, state },
      ...{ issuer, expires: now() + ANSWER_TIME, wake: Promise.withResolvers<void>() },
    };
    asked.set(request.id, request);
    changed();
    return waiting(request);
  }
  /** Answers once the user did, or after a while with the same page, which then asks again. */
  async function wait(id: string) {
    expire();
    const request = asked.get(id);
    if (!request) return failed("Nobody answered in time, or the sign-in was used already.");
    let timer: Timer | undefined;
    const pause = new Promise<void>((resolve) => (timer = setTimeout(resolve, HOLD)));
    await Promise.race([request.wake.promise, pause]);
    clearTimeout(timer);
    const { answered, state, issuer: iss, client, redirect, challenge } = request;
    if (!answered) return asked.has(id) ? waiting(request) : failed("Another sign-in took its place.");
    // One browser takes the answer.
    if (!asked.delete(id)) return failed("The sign-in was used already.");
    if (!answered.access) return redirectWith(redirect, { error: "access_denied", state, iss });
    const code = newSecret();
    const { access } = answered;
    granted.set(code, { client, redirect, challenge, access, expires: now() + CODE_TIME });
    return redirectWith(redirect, { code, state, iss });
  }
  async function token(request: Request, issuer: string) {
    const form = new URLSearchParams(await smallText(request, 32_768));
    if (form.get("grant_type") !== "authorization_code")
      throw new Problem("unsupported_grant_type", "Only authorization_code is supported.");
    const client = clientOf(form.get("client_id"));
    if (!client) throw new Problem("invalid_client", "The client is unknown.");
    expire();
    const code = form.get("code") ?? "";
    const grant = granted.get(code);
    // A code is spent by its first use, whether or not the rest is right.
    granted.delete(code);
    const verifier = form.get("code_verifier") ?? "";
    if (
      grant?.client.id !== client.id ||
      grant.redirect !== form.get("redirect_uri") ||
      !isResource(form.get("resource"), issuer) ||
      !/^[\w.~-]{43,128}$/.test(verifier) ||
      createHash("sha256").update(verifier).digest("base64url") !== grant.challenge
    )
      throw new Problem("invalid_grant", "The code is wrong, expired or already used.");
    db.run("DELETE FROM outsideAgents WHERE created<=?", [now() - LIFETIME]);
    if (agents().length >= MAX_AGENTS)
      throw new Problem("invalid_grant", "Too many agents are signed in. Revoke one in W Code first.");
    const secret = newSecret();
    add.run(crypto.randomUUID(), hashOf(secret), client.name, grant.access, now(), now());
    changed();
    return json({ access_token: secret, token_type: "Bearer", expires_in: LIFETIME / 1000 });
  }
  function revoke(id: string) {
    drop.run(id);
    end(id);
    changed();
  }
  const agentOf = (secret: string | undefined) =>
    secret && secret.length <= 128
      ? (byToken.get(hashOf(secret), now() - LIFETIME) ?? undefined)
      : undefined;
  async function mcp(request: Request, issuer: string) {
    const secret = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const agent = agentOf(secret);
    if (!agent)
      return new Response("Sign in first.", {
        status: 401,
        headers: {
          "www-authenticate": `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource/mcp"${
            secret ? ', error="invalid_token"' : ""
          }`,
        },
      });
    if (agent.seen < now() - 60_000) touch.run(now(), agent.id);
    if (!live.has(agent.id)) live.set(agent.id, new AbortController());
    return serve(request, shown(agent), live.get(agent.id)!.signal);
  }
  async function answer(request: Request, path: string, issuer: string) {
    const { method } = request;
    if (path === "/mcp") return mcp(request, issuer);
    if (method === "GET") {
      const { searchParams } = new URL(request.url);
      if (path === "/oauth/authorize") return authorize(searchParams, issuer);
      if (path === "/oauth/wait") return wait(searchParams.get("id") ?? "");
      if (path.startsWith("/.well-known/oauth-protected-resource"))
        return json({
          resource: issuer + "/mcp",
          authorization_servers: [issuer],
          bearer_methods_supported: ["header"],
          resource_name: "W Code",
        });
      if (path.startsWith("/.well-known/"))
        return json({
          issuer,
          authorization_endpoint: issuer + "/oauth/authorize",
          token_endpoint: issuer + "/oauth/token",
          registration_endpoint: issuer + "/oauth/register",
          revocation_endpoint: issuer + "/oauth/revoke",
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
          authorization_response_iss_parameter_supported: true,
        });
    }
    if (method === "POST")
      try {
        if (path === "/oauth/register") return await register(request);
        if (path === "/oauth/token") return await token(request, issuer);
        if (path === "/oauth/revoke") {
          const form = new URLSearchParams(await smallText(request, 32_768));
          const agent = agentOf(form.get("token") ?? undefined);
          if (agent) revoke(agent.id);
          return json({});
        }
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
        return json({ error: error.error, error_description: error.message }, 400);
      }
    return new Response(null, { status: 404 });
  }

  return {
    isOn,
    /**
     * Answers a program or browser on this computer, or nothing when the request is not for this.
     * Tailscale and tunnels also come from loopback, but name another host.
     */
    answer(request: Request, path: string, peer: string) {
      if (!isOn() || !/^\/(mcp$|oauth\/|\.well-known\/oauth-)/.test(path) || !isLoopback(peer)) return;
      const host = request.headers.get("host") ?? "";
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return;
      // Programs send no origin, and a page of another site always does with a POST.
      if (request.headers.has("origin")) return Promise.resolve(new Response(null, { status: 403 }));
      return answer(request, path, "http://" + host);
    },
    /** What the owner does, in W Code on this computer. */
    act(action: OutsideAction) {
      const request = "id" in action ? asked.get(String(action.id)) : undefined;
      switch (action.type) {
        case "list":
          return;
        case "turn": {
          const on = action.on === true;
          store.save({ outside: { key: newSecret(), ...store.settings().outside, on } });
          if (!on) {
            for (const item of [...asked.values()]) forget(item);
            granted.clear();
            for (const id of [...live.keys()]) end(id);
          }
          return changed();
        }
        case "allow":
          if (!request || request.answered || request.expires <= now())
            throw Error("This sign-in is over. Start it again from your agent.");
          if (action.access !== "read-only" && !(isAccess(action.access) && allows(action.access)))
            throw Error("This permission mode is not allowed.");
          request.answered = { access: action.access };
          request.wake.resolve();
          return changed();
        case "deny":
          if (request && !request.answered) {
            request.answered = {};
            request.wake.resolve();
          }
          return changed();
        case "revoke":
          return revoke(String(action.id));
        default:
          throw Error("Unknown request");
      }
    },
    state(): Omit<OutsideReply, "url"> {
      expire();
      return {
        agents: agents(),
        requests: [...asked.values()]
          .filter((request) => !request.answered)
          .map(({ id, code, client }) => ({ id, code, name: client.name })),
      };
    },
    close() {
      for (const request of [...asked.values()]) forget(request);
      for (const id of [...live.keys()]) end(id);
    },
  };
}
/** An agent may leave out which server it signs in to. Naming another one is refused. */
const isResource = (given: string | null, issuer: string) =>
  given === null || given.replace(/\/+$/, "") === issuer + "/mcp";
