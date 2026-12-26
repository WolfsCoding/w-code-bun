import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { assetPath } from "@w-code/server";
import { DEV_SERVER_PATH, DEV_SERVER_PORT, devServerFolder } from "@w-code/desktop/devServer";
import page from "../src/dev.html";

// Serves the workbench with hot reload for View → Use Custom Frontend… in the desktop app. Start it in
// the repository root: Bun watches no file outside the folder it runs in.
const hostname = "127.0.0.1";
const app = resolve(import.meta.dir, "..");
const root = resolve(app, "../..");
const font = Bun.resolveSync(
  "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
  import.meta.dir,
);

// Adapted from desktopFrontendPlugin in T3 Code. The key lies outside the checkout, and a new
// checkout at a reused path does not inherit the trust given to the previous one.
const folder = devServerFolder(process.env.WCB_PROFILE || join(homedir(), ".w-code-bun"));
const { dev, ino, birthtimeMs } = statSync(root);
const id = createHash("sha256")
  .update(JSON.stringify([root, dev, ino, birthtimeMs]))
  .digest("hex");
const keyFile = join(folder, id + ".pem");
mkdirSync(folder, { recursive: true, mode: 0o700 });
if (!existsSync(keyFile))
  writeFileSync(
    keyFile,
    generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }),
    { mode: 0o600 },
  );
const key = createPrivateKey(readFileSync(keyFile));
const publicKey = createPublicKey(key).export({ format: "der", type: "spki" }).toString("base64url");

/** The stylesheets in the order the production build puts them in, which is that of their imports. */
function stylesheets() {
  const seen = new Set<string>();
  const sheets: string[] = [];
  const scan = {
    ts: new Bun.Transpiler({ loader: "ts" }),
    tsx: new Bun.Transpiler({ loader: "tsx" }),
  };
  function visit(file: string) {
    if (seen.has(file)) return;
    seen.add(file);
    if (file.endsWith(".css")) sheets.push(relative(root, file).replaceAll("\\", "/"));
    const kind = /\.(tsx?)$/.exec(file)?.[1] as keyof typeof scan | undefined;
    if (!kind) return;
    for (const { path } of scan[kind].scanImports(readFileSync(file, "utf8")))
      if (/^(\.|@w-code\/)|\.css$/.test(path)) visit(Bun.resolveSync(path, dirname(file)));
  }
  visit(join(app, "src/main.tsx"));
  visit(join(app, "src/style.css"));
  return sheets;
}

const text = async (path: string) => (await fetch(new URL(path, server.url))).text();
// The page runs on the origin of the desktop app's window, and that serves no socket for updates.
const direct = (code: string) =>
  code.replaceAll('"/_bun/hmr"', JSON.stringify(`ws://${hostname}:${server.port}/_bun/hmr`));

let order: string[] = [];
/** Bun's page for `/`, with the stylesheets in production order and its client from `/client/`. */
async function index() {
  const response = await fetch(server.url);
  const html = await response.text();
  const links = html.match(/<link rel="stylesheet" href="\/_bun\/asset\/[^>]*>/g) ?? [];
  try {
    order = stylesheets();
  } catch {
    // A file is broken right now. Bun's page shows that and loads again once it is fixed.
  }
  const placed = await Promise.all(
    links.map(async (link) => {
      const source = /^\s*\/\* (.*?) \*\//.exec(await text(/href="([^"]+)"/.exec(link)![1]))?.[1];
      return { link, at: order.indexOf(source ?? "") };
    }),
  );
  placed.sort((a, b) => a.at - b.at);
  let next = 0;
  return new Response(
    direct(html)
      .replace(/<link rel="stylesheet" href="\/_bun\/asset\/[^>]*>/g, () => placed[next++].link)
      .replace('src="/_bun/client/', 'src="/client/'),
    { status: response.status, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
}

/** Proves which checkout this is, then stays open for as long as this process runs. */
function identity(challenge: string) {
  let ping: ReturnType<typeof setInterval>;
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(": connected\n\n");
        ping = setInterval(() => controller.enqueue(": ping\n\n"), 5000);
      },
      cancel: () => clearInterval(ping),
    }),
    {
      headers: {
        "Content-Type": "text/event-stream",
        "X-Frontend-Key": publicKey,
        "X-Frontend-Proof": sign(null, Buffer.from(challenge), key).toString("base64url"),
      },
    },
  );
}

function serve(port: number) {
  return Bun.serve({
    hostname,
    port,
    development: { hmr: true },
    routes: { "/": page },
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (req.method !== "GET") return new Response(null, { status: 405 });
      if (pathname === "/index.html") return index();
      if (pathname === DEV_SERVER_PATH) {
        const challenge = req.headers.get("x-frontend-challenge") ?? "";
        return /^[a-f0-9]{32}$/.test(challenge)
          ? identity(challenge)
          : new Response(null, { status: 400 });
      }
      if (pathname.startsWith("/client/"))
        return new Response(direct(await text("/_bun" + pathname)), {
          headers: { "Content-Type": "text/javascript; charset=utf-8" },
        });
      if (pathname === "/inter.woff2") return new Response(Bun.file(font));
      const [folder, path] = pathname.startsWith("/i18n/")
        ? ["src/i18n/translations", pathname.slice("/i18n/".length)]
        : ["assets", pathname.slice(1)];
      try {
        return new Response(Bun.file(assetPath(join(app, folder), decodeURIComponent(path))));
      } catch {
        return new Response(null, { status: 404 });
      }
    },
  });
}
let server!: Bun.Server<undefined>;
for (let port = DEV_SERVER_PORT; !server; port++) {
  try {
    server = serve(port);
  } catch (error) {
    if ((error as { code?: string }).code !== "EADDRINUSE" || port > DEV_SERVER_PORT + 20) throw error;
  }
}
// The desktop app offers the servers it finds here.
writeFileSync(
  join(folder, id + ".json"),
  JSON.stringify({ server: server.url.origin, publicKey, root }),
);
console.log(
  `W Code Bun frontend with hot reload: ${server.url.origin}\n` +
    "In the desktop app, choose View → Use Custom Frontend… and pick this address.",
);
