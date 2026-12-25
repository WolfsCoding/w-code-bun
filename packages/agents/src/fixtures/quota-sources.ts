/** A made-up HTTP quota source and CLIProxyAPI hub on this computer. */
export function quotaSources({ token = "source-token", key = "hub-key", now = Date.now() } = {}) {
  const seen: { path: string; body?: Record<string, unknown> }[] = [];
  const hour = 3600000;
  const iso = (time: number) => new Date(time).toISOString();
  const upstream: Record<string, object> = {
    "auth-1": {
      plan_type: "pro",
      rate_limit: {
        primary_window: {
          used_percent: 20,
          limit_window_seconds: 18000,
          reset_at: Math.round((now + 2 * hour) / 1000),
        },
        secondary_window: { used_percent: 55, limit_window_seconds: 604800 },
      },
    },
    "auth-2": {
      five_hour: { utilization: 10, resets_at: iso(now + hour) },
      seven_day: { utilization: 90, resets_at: iso(now + 48 * hour) },
      limits: [
        { kind: "weekly_scoped", percent: 5, scope: { model: { display_name: "Fable" } } },
        { kind: "something_else", percent: 7 },
      ],
    },
  };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const authorization = request.headers.get("authorization");
      const body = request.method === "POST" ? await request.json() : undefined;
      seen.push({ path: pathname, body });
      if (pathname === "/elsewhere") return Response.redirect("/quota");
      if (pathname === "/large") return new Response("[" + " ".repeat(1024 * 1024) + "]");
      if (pathname === "/page") return new Response("<p>" + token);
      if (pathname === "/other") return Response.json({ version: 2, accounts: [] });
      if (pathname === "/quota") {
        if (authorization !== "Bearer " + token) return new Response(token, { status: 401 });
        const monthly = {
          id: "monthly",
          kind: "monthly",
          label: "Monthly budget",
          usedPercent: 35,
          resetsAt: iso(now + 240 * hour),
        };
        return Response.json({
          version: 1,
          accounts: [{ id: "primary", label: "My coding plan", windows: [monthly] }],
        });
      }
      if (!pathname.startsWith("/hub/v0/management/") || authorization !== "Bearer " + key)
        return new Response("Wrong key " + authorization, { status: 401 });
      if (pathname.endsWith("/auth-files")) {
        const file = (n: number, provider: string, more = {}) => ({
          id: `account-${n}.json`,
          auth_index: "auth-" + n,
          provider,
          email: `person${n}@example.com`,
          ...more,
        });
        return Response.json({
          files: [
            file(1, "codex", { id_token: { chatgpt_account_id: "workspace-1" } }),
            file(2, "claude"),
            file(3, "codex"),
            file(4, "codex", { disabled: true }),
            file(5, "xai"),
          ],
        });
      }
      const answer = upstream[body.auth_index];
      return Response.json(
        answer
          ? { status_code: 200, body: JSON.stringify(answer) }
          : { status_code: 403, body: "secret of the provider" },
      );
    },
  });
  return {
    origin: server.url.origin,
    hub: server.url.origin + "/hub/management.html",
    token,
    key,
    seen,
    stop: () => server.stop(true),
  };
}
