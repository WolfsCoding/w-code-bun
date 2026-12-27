import { assetPath, openDatabase } from "@w-code/server";
import { osSecrets } from "@w-code/connect/secrets";
import { remoteStore } from "@w-code/remote/store";
import { machineStore } from "@w-code/remote/machines";
import type { RemoteOptions } from "@w-code/remote";
import { exec } from "@w-code/remote/network";
import { hold, runtimeOf } from "@w-code/remote/reach";

/** Only serves the bundled connection picker. No checkout, incoming gateway, scheduler or PTY. */
export function remoteOnly(
  database: string,
  assets: string,
  options: RemoteOptions,
  restart: (enabled: boolean) => void,
  preference = "1",
) {
  const db = openDatabase(database);
  const own = remoteStore(db);
  const directory = machineStore(db, {
    own: { id: own.id, label: () => own.label },
    run: exec,
    hold,
    open: options.openMachine,
    secrets: options.machineSecrets ?? ((id) => osSecrets(options.profile, "machine-" + id)),
    runtime: () => runtimeOf(assets),
  });
  const token = crypto.randomUUID();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: 65536,
    async fetch(req, server) {
      const host = "127.0.0.1:" + server.port;
      if (req.headers.get("host") !== host) return new Response(null, { status: 403 });
      const { pathname } = new URL(req.url);
      if (req.method === "GET") {
        try {
          const path = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
          return new Response(Bun.file(assetPath(assets, path)), {
            headers: {
              "Content-Security-Policy":
                "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
            },
          });
        } catch {
          return new Response(null, { status: 404 });
        }
      }
      const origin = req.headers.get("origin");
      if (
        req.method !== "POST" ||
        req.headers.get("authorization") !== "Bearer " + token ||
        !(
          origin === "http://" + host ||
          ((!origin || origin === "null") && req.headers.get("sec-fetch-site") === "same-origin")
        )
      )
        return new Response(null, { status: 403 });
      server.timeout(req, 0);
      try {
        const [action] = await req.json();
        if (pathname === "/api/machines") return Response.json(await directory.machines(action));
        if (pathname === "/api/localEnvironment" && action === true) {
          restart(true);
          return Response.json(true);
        }
        return new Response(null, { status: 404 });
      } catch (error) {
        return new Response((error as Error).message, { status: 400 });
      }
    },
  });
  const origin = "http://127.0.0.1:" + server.port;
  // Keep the picker available to recover if the selected distribution was removed.
  if (preference.startsWith("wsl:")) {
    const id = preference.slice(4);
    void directory
      .machines({ type: "list" })
      .then(({ machines }) => {
        if (machines.some((item) => item.id === id && item.kind === "wsl" && !item.disabled))
          return directory.machines({ type: "open", id });
      })
      .catch(() => {
        // The directory reports the connection error next to the saved machine.
      });
  }
  return {
    origin,
    url: origin + "/?remoteOnly=1#" + token,
    running: 0,
    busyTerminals: 0,
    closesToTray: false,
    pageLost: () => {},
    async close() {
      await server.stop(true);
      await directory.close();
      db.close();
    },
  };
}
