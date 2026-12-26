import { createPublicKey, randomBytes, verify } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const DEV_SERVER_PORT = 5873;
/** Answers with the server's identity and stays open while the server runs. */
export const DEV_SERVER_PATH = "/@w-code/frontend";
/** Where each checkout's dev server keeps its key and the address it runs at. */
export const devServerFolder = (profile: string) => join(profile, "frontend-servers");

/** The origin of a dev server on this device, or undefined for any other text. */
function devServerOrigin(value: string) {
  const [, host, port] = /^http:\/\/(localhost|127\.0\.0\.1):(\d+)\/?$/i.exec(value) ?? [];
  return host && "http://127.0.0.1:" + port;
}

export type DevServer = NonNullable<Awaited<ReturnType<typeof openDevServer>>>;
/**
 * Connects to a running dev server. With a key, only the checkout that holds it will do. The
 * connection ends with the server's process, so while it lasts no other program has the port.
 */
export async function openDevServer(value: string, trustedKey?: string, signal?: AbortSignal) {
  const server = devServerOrigin(value);
  if (!server) return;
  const connection = new AbortController();
  const deadline = setTimeout(() => connection.abort(), 3000);
  try {
    const challenge = randomBytes(16).toString("hex");
    const response = await fetch(server + DEV_SERVER_PATH, {
      headers: { "X-Frontend-Challenge": challenge },
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, connection.signal]) : connection.signal,
    });
    const publicKey = response.headers.get("x-frontend-key") ?? "";
    const proof = response.headers.get("x-frontend-proof") ?? "";
    const key = createPublicKey({
      key: Buffer.from(publicKey, "base64url"),
      format: "der",
      type: "spki",
    });
    if (
      !response.ok ||
      !response.body ||
      (trustedKey !== undefined && trustedKey !== publicKey) ||
      key.asymmetricKeyType !== "ed25519" ||
      !verify(null, Buffer.from(challenge), key, Buffer.from(proof, "base64url"))
    )
      throw Error("Not a W Code Bun dev server");
    const closed = response.body.pipeTo(new WritableStream()).catch(() => {});
    return { server, publicKey, closed, close: () => connection.abort() };
  } catch {
    connection.abort();
  } finally {
    clearTimeout(deadline);
  }
}

/** The dev servers that are running now, with the checkout each one serves. */
export async function runningDevServers(profile: string) {
  const folder = devServerFolder(profile);
  let files: string[] = [];
  try {
    files = readdirSync(folder).filter((file) => file.endsWith(".json"));
  } catch {}
  const found = await Promise.all(
    files.map(async (file) => {
      try {
        const { server, publicKey, root } = JSON.parse(readFileSync(join(folder, file), "utf8"));
        const opened = await openDevServer(server, String(publicKey));
        opened?.close();
        return opened && { server: opened.server, root: String(root) };
      } catch {}
    }),
  );
  return found.filter((entry) => entry !== undefined);
}
