/** Opt-in HTTP webhooks, separate from the encrypted device tunnels. Only the authenticated
 * host socket can enable an inbox, collect its messages or acknowledge delivery. */
export type RelayWebhook = {
  receivedAt?: number;
  id: string;
  path: string;
  body: string;
  headers: [string, string][];
};
type Entry = { webhook: RelayWebhook; expires: number; size: number };
type Inbox = { name: string; pending: Entry[]; until: number; sent?: string };
const day = 86_400_000;
const maxPayload = 256 * 1024;
const pathPattern = /^\/hooks\/[\w-]{1,80}\/[\w-]{43}(?:\?.*)?$/;

export function webhookQueue(send: (host: string, message: string) => boolean, now = Date.now) {
  const boxes = new Map<string, Inbox>();
  let bytes = 0;
  function drop(box: Inbox) {
    const first = box.pending.shift();
    if (first) bytes -= first.size;
    box.sent = undefined;
  }
  function next(host: string, box: Inbox) {
    while (box.pending.length && box.pending[0].expires <= now()) drop(box);
    // A replacement connection must explicitly opt back in before receiving the queue.
    if (box.until !== Infinity) return;
    const first = box.pending[0];
    if (!box.sent && first && send(host, JSON.stringify({ webhook: first.webhook })))
      box.sent = first.webhook.id;
  }
  return {
    configure(host: string, name: string | null) {
      const previous = boxes.get(host);
      if (previous?.name !== name) {
        if (previous) for (const entry of previous.pending) bytes -= entry.size;
        boxes.delete(host);
      }
      if (!name) return;
      const box = boxes.get(host) ?? { name, pending: [], until: 0 };
      box.until = Infinity;
      box.sent = undefined;
      boxes.set(host, box);
      next(host, box);
    },
    acknowledge(host: string, id: string) {
      const box = boxes.get(host);
      if (!box || box.sent !== id) return;
      drop(box);
      next(host, box);
    },
    offline(host: string) {
      const box = boxes.get(host);
      if (box) {
        box.until = now() + day;
        box.sent = undefined;
      }
    },
    prune() {
      for (const [host, box] of boxes) {
        next(host, box);
        if (box.until <= now() && !box.pending.length) boxes.delete(host);
      }
    },
    async receive(request: Request) {
      const url = new URL(request.url);
      const match = /^\/inbox\/([\w-]{43})\/([\w-]{43})(\/hooks\/.+)$/.exec(url.pathname);
      const host = match?.[1];
      const box = host && boxes.get(host);
      if (
        !match ||
        !host ||
        !box ||
        box.name !== match[2] ||
        !pathPattern.test(match[3]) ||
        box.until <= now()
      )
        return new Response(null, { status: 404 });
      const path = match[3] + url.search;
      const headers = [...request.headers].filter(
        ([key]) =>
          ![
            "authorization",
            "cookie",
            "host",
            "connection",
            "content-length",
            "transfer-encoding",
            "proxy-authorization",
          ].includes(key),
      );
      if (path.length + JSON.stringify(headers).length > 16384)
        return new Response(null, { status: 413 });
      const raw = await request.arrayBuffer();
      if (raw.byteLength > maxPayload) return new Response(null, { status: 413 });
      if (boxes.get(host) !== box) return new Response(null, { status: 404 });
      const webhook = {
        receivedAt: now(),
        id: crypto.randomUUID(),
        path,
        headers,
        body: Buffer.from(raw).toString("base64"),
      };
      const size = JSON.stringify(webhook).length;
      if (box.pending.length >= 100 || bytes + size > 32 * 1024 * 1024)
        return new Response(null, { status: 429 });
      bytes += size;
      box.pending.push({ webhook, size, expires: now() + day });
      next(host, box);
      return new Response(null, { status: 202 });
    },
  };
}

export function relayRequest(hook: RelayWebhook) {
  if (
    typeof hook.path !== "string" ||
    !pathPattern.test(hook.path) ||
    typeof hook.body !== "string" ||
    hook.body.length > maxPayload * 2
  )
    throw Error("Invalid webhook");
  return new Request("http://127.0.0.1" + hook.path, {
    method: "POST",
    headers: hook.headers,
    body: Buffer.from(hook.body, "base64"),
  });
}
