import { Context, Effect, Layer } from "effect";
import { get, type IncomingMessage } from "node:http";
import type { Presence } from "./types";

// Public descriptor only. No auth, cookies, redirect handling, proxy or caller-supplied path.
export function readDescriptor(url: URL, signal?: AbortSignal): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = get(
      url,
      {
        agent: false,
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(4500)])
          : AbortSignal.timeout(4500),
      },
      (res) => {
        consumeDescriptor(res)
          .then(resolve, reject)
          .finally(() => res.destroy());
      },
    );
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
export class HostDiscovery extends Context.Service<
  HostDiscovery,
  {
    readonly describe: (route: string, expected?: Description) => Effect.Effect<Check>;
  }
>()("@w-code/connect/HostDiscovery") {
  static layer(read = readDescriptor) {
    return Layer.succeed(HostDiscovery, { describe: probeWith(read) });
  }
}

function probeWith(read: typeof readDescriptor) {
  return (route: string, expected?: Description): Effect.Effect<Check> =>
    Effect.gen(function* () {
      for (const service of expected ? [expected.service] : (["w", "t3"] as const)) {
        const data = yield* Effect.tryPromise({
          try: (signal) => read(new URL("/.well-known/" + service + "/environment", route), signal),
          catch: () => Error("Offline"),
        });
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
        if (expected && expected.environmentId !== environmentId) return { status: "changed" } as const;
        return { status: "online", data: { service, environmentId, label: label.trim() } } as const;
      }
      return { status: "unsupported" } as const;
    }).pipe(Effect.catch(() => Effect.succeed({ status: "offline" } as const)));
}

export function describe(route: string, read: typeof readDescriptor, expected?: Description) {
  return Effect.runPromise(probeWith(read)(route, expected));
}

export function validLabel(value: unknown): value is string {
  return (
    typeof value === "string" && !!value.trim() && value.length <= 80 && !/[\p{Cc}\p{Cf}]/u.test(value)
  );
}
