import { expect, test } from "bun:test";
import { connectServer } from "./client";

test("aborting an MCP request cancels only that ID and closing fails outstanding requests", async () => {
  const started = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<number>();
  const second = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method === "DELETE") {
        closed.resolve();
        return new Response(null, { status: 204 });
      }
      const { id, method, params } = (await request.json()) as {
        id: number;
        method: string;
        params?: { requestId: number };
      };
      if (method === "notifications/cancelled") cancelled.resolve(params!.requestId);
      if (id === undefined) return new Response(null, { status: 202 });
      if (method === "hold") {
        (id === 2 ? started : second).resolve();
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(new TextEncoder().encode(": working\n\n"));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      return Response.json(
        { id, result: { id, protocolVersion: "2025-06-18" } },
        {
          headers: { "mcp-session-id": "fake" },
        },
      );
    },
  });
  try {
    const client = await connectServer(
      {
        name: "fake",
        transport: { type: "http", url: server.url.href, headers: [] },
      },
      import.meta.dir,
      AbortSignal.timeout(2000),
    );
    const stop = new AbortController();
    const first = client.request("hold", {}, stop.signal).catch((failure) => failure);
    await started.promise;
    stop.abort("stopped");
    expect(await first).toBe("stopped");
    expect(await cancelled.promise).toBe(2);
    expect(await client.request("ping", {}, AbortSignal.timeout(2000))).toMatchObject({ id: 3 });
    const pending = client
      .request("hold", {}, AbortSignal.timeout(4000))
      .catch((failure: Error) => failure.message);
    await second.promise;
    await client.close();
    expect(await pending).toBe("The server stopped.");
    expect(client.isOpen()).toBeFalse();
    await closed.promise;
  } finally {
    await server.stop(true);
  }
});
