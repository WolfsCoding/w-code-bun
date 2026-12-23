import { createHash, randomUUID } from "node:crypto";

type Rules = {
  /** Seconds an access token lasts. */
  lasts: number;
  /** Whether a client can register itself. */
  registers: boolean;
  /** Which part of the protocol the server gets wrong. */
  fault?: "resource" | "issuer" | "elsewhere";
};
/** An MCP server that wants a sign-in, and the provider it signs in at, both on this computer only. */
export function oauthFixture(rules: Partial<Rules> = {}) {
  const now: Rules = { lasts: 3600, registers: true, ...rules };
  /** The user's own client, for a server that registers none. */
  const own = { id: "own-client", secret: "own-client-secret" };
  const clients = new Map<string, { redirect?: string; secret?: string }>([
    [own.id, { secret: own.secret }],
  ]);
  const codes = new Map<string, { client: string; redirect: string; challenge: string }>();
  const access = new Set<string>();
  const refresh = new Map<string, string>();
  const log: string[] = [];
  const issue = (client: string) => {
    const pair = { access: "access-" + randomUUID(), refresh: "refresh-" + randomUUID() };
    access.add(pair.access);
    refresh.set(pair.refresh, client);
    return Response.json({
      access_token: pair.access,
      refresh_token: pair.refresh,
      expires_in: now.lasts,
      token_type: "Bearer",
    });
  };
  const refuse = (error: string) => Response.json({ error }, { status: 400 });
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const { origin, pathname, searchParams } = url;
      log.push(request.method + " " + pathname);
      if (pathname === "/.well-known/oauth-protected-resource/mcp")
        return Response.json({
          resource: now.fault === "resource" ? "https://another.example/mcp" : origin + "/mcp",
          authorization_servers: [origin + "/login"],
          scopes_supported: ["issues:read", "issues:write"],
        });
      if (pathname === "/.well-known/oauth-authorization-server/login")
        return Response.json({
          issuer: now.fault === "issuer" ? "https://another.example" : origin + "/login",
          authorization_endpoint: origin + "/login/authorize",
          token_endpoint:
            now.fault === "elsewhere" ? "http://another.example/token" : origin + "/login/token",
          ...(now.registers ? { registration_endpoint: origin + "/login/register" } : {}),
          token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
        });
      if (pathname === "/login/register") {
        const body = await request.json();
        const id = "client-" + randomUUID();
        clients.set(id, { redirect: body.redirect_uris[0] });
        return Response.json({ client_id: id }, { status: 201 });
      }
      if (pathname === "/login/authorize") {
        const [client, redirect] = [searchParams.get("client_id")!, searchParams.get("redirect_uri")!];
        const known = clients.get(client);
        if (
          !known ||
          (known.redirect ?? redirect) !== redirect ||
          searchParams.get("code_challenge_method") !== "S256" ||
          searchParams.get("resource") !== origin + "/mcp" ||
          searchParams.get("scope") !== "issues:read issues:write"
        )
          return new Response("Bad request", { status: 400 });
        const code = randomUUID();
        codes.set(code, { client, redirect, challenge: searchParams.get("code_challenge")! });
        const back = (fields: Record<string, string>) =>
          Bun.escapeHTML(
            redirect + "?" + new URLSearchParams({ ...fields, state: searchParams.get("state")! }),
          );
        return new Response(
          `<!doctype html><title>Tracker</title><h1>W Code Bun wants to use your tracker</h1>
<a href="${back({ code })}">Allow</a> <a href="${back({ error: "access_denied" })}">Deny</a>`,
          { headers: { "Content-Type": "text/html" } },
        );
      }
      if (pathname === "/login/token") {
        const form = new URLSearchParams(await request.text());
        const client = form.get("client_id")!;
        if (clients.get(client)?.secret !== (form.get("client_secret") ?? undefined))
          return refuse("invalid_client");
        if (form.get("grant_type") === "refresh_token") {
          const used = form.get("refresh_token")!;
          // Each refresh token works once.
          if (refresh.get(used) !== client) return refuse("invalid_grant");
          refresh.delete(used);
          return issue(client);
        }
        const code = codes.get(form.get("code")!);
        codes.delete(form.get("code")!);
        const challenge = createHash("sha256").update(form.get("code_verifier")!).digest("base64url");
        if (
          code?.client !== client ||
          code.redirect !== form.get("redirect_uri") ||
          code.challenge !== challenge
        )
          return refuse("invalid_grant");
        return issue(client);
      }
      if (pathname !== "/mcp") return new Response(null, { status: 404 });
      if (!access.has(request.headers.get("authorization")?.replace("Bearer ", "") ?? ""))
        return new Response(null, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const { id, method, params } = await request.json();
      if (id === undefined) return new Response(null, { status: 202 });
      const result =
        method === "initialize"
          ? {
              protocolVersion: params.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "tracker", version: "1" },
            }
          : { tools: [{ name: "list_issues", inputSchema: { type: "object" } }] };
      return Response.json({ jsonrpc: "2.0", id, result });
    },
  });
  const origin = "http://127.0.0.1:" + server.port;
  return {
    url: origin + "/mcp",
    origin,
    own,
    log,
    rules: now,
    accepts: (header = "") => access.has(header.replace("Bearer ", "")),
    /** Ends every sign-in, as when the user withdraws it at the provider. */
    revoke() {
      access.clear();
      refresh.clear();
    },
    close: () => server.stop(true),
  };
}

/** Does in the provider's page what the user would. Resolves to the page they end up on. */
export async function answerSignIn(url: string, answer: "Allow" | "Deny" = "Allow") {
  const page = await (await fetch(url)).text();
  const link = new RegExp(`href="([^"]+)">${answer}`).exec(page)?.[1];
  if (!link) throw Error("The provider refused: " + page);
  return (await fetch(link.replaceAll("&amp;", "&"))).text();
}
