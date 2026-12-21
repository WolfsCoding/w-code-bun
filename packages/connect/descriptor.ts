import { get, type IncomingMessage } from "node:http";
import type { Presence } from "./types";

// Public descriptor only. No auth, cookies, redirect handling, proxy or caller-supplied path.
export function readDescriptor(url: URL): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = get(url, { agent: false, signal: AbortSignal.timeout(4500) }, (res) => {
      consumeDescriptor(res)
        .then(resolve, reject)
        .finally(() => res.destroy());
    });
    req.on("error", reject);
  });
}
export async function consumeDescriptor(
  res: Pick<IncomingMessage, "statusCode" | "headers"> & AsyncIterable<Buffer>,
): Promise<unknown> {
  const type = res.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  // An unrecognized well-known path can return the web client's HTML fallback.
  if (res.statusCode === 404 || (res.statusCode === 200 && type === "text/html")) return null;
  if (res.statusCode !== 200 || type !== "application/json") throw Error();
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of res) {
    length += chunk.length;
    if (length > 65536) throw Error();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

export function routes(ports = "") {
  const values = ports
    .split(",")
    .map((port) => port.trim())
    .filter((port) => /^[1-9]\d{3,4}$/.test(port) && +port >= 1024 && +port <= 65535);
  return [...new Set(values)].slice(0, 16).map((port) => "http://127.0.0.1:" + port);
}

export type Description = { environmentId: string; label: string; service: "w" | "t3" };
type Check =
  | { status: "online"; data: Description }
  | { status: Extract<Presence, "offline" | "unsupported" | "changed"> };

// Based on W Code remoteProtocol.describe and T3 ExecutionEnvironmentDescriptor v2.
export async function describe(
  route: string,
  read: typeof readDescriptor,
  expected?: Description,
): Promise<Check> {
  try {
    for (const service of expected ? [expected.service] : (["w", "t3"] as const)) {
      const data = await read(new URL("/.well-known/" + service + "/environment", route));
      if (data === null) continue;
      if (!data || typeof data !== "object") break;
      const { environmentId, label, orchestrationProtocolVersion } = data as Record<string, unknown>;
      if (
        orchestrationProtocolVersion !== 2 ||
        typeof environmentId !== "string" ||
        !/^[\w-][\w.:%/-]{0,511}$/.test(environmentId) ||
        environmentId.split("/").some((part) => !part || part === "." || part === "..") ||
        typeof label !== "string" ||
        !validLabel(label)
      )
        break;
      if (expected && expected.environmentId !== environmentId) return { status: "changed" };
      return { status: "online", data: { service, environmentId, label: label.trim() } };
    }
    return { status: "unsupported" };
  } catch {
    return { status: "offline" };
  }
}

export function validLabel(value: unknown): value is string {
  return (
    typeof value === "string" && !!value.trim() && value.length <= 80 && !/[\p{Cc}\p{Cf}]/u.test(value)
  );
}
