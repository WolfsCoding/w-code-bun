import type { ServerWebSocket } from "bun";
import { kinds, packFrame, type CallFrame, type Kind } from "@w-code/contracts/calls";

/** How much of an answer goes out at once, and how much may wait for a slow page. */
const PART = 256 * 1024;
const FULL = 1024 * 1024;

/** Answers the calls a page makes over one socket. */
export function pageCalls(
  ws: Pick<ServerWebSocket<unknown>, "send" | "getBufferedAmount">,
  answer: (method: string, args: unknown) => Promise<Response>,
) {
  const open = new Map<number, () => void>();
  let closed = false;
  let room = Promise.withResolvers<void>();
  const send = (id: number, kind: Kind, data?: Uint8Array) =>
    void (closed || ws.send(packFrame(id, kind, data)));

  async function run(id: number, method: string, args: unknown) {
    let stopped = false;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    open.set(id, () => {
      stopped = true;
      void reader?.cancel().catch(() => {});
    });
    try {
      const response = await answer(method, args);
      reader = (response.body as ReadableStream<Uint8Array> | null)?.getReader();
      if (stopped) return void reader?.cancel().catch(() => {});
      send(id, kinds.status, Buffer.from(String(response.status)));
      while (reader) {
        const { done, value } = await reader.read();
        if (done || stopped) break;
        for (let at = 0; at < value.length; at += PART) {
          while (!closed && ws.getBufferedAmount() > FULL) await room.promise;
          if (stopped) return;
          send(id, kinds.part, value.subarray(at, at + PART));
        }
      }
      if (!stopped) send(id, kinds.end);
    } catch {
      if (!stopped) send(id, kinds.broken);
    } finally {
      open.delete(id);
    }
  }
  function drain() {
    room.resolve();
    room = Promise.withResolvers();
  }
  send(0, kinds.ready);
  return {
    message(text: string) {
      const { id, call, args }: CallFrame = JSON.parse(text);
      if (call === undefined) open.get(id)?.();
      else if (!open.has(id)) void run(id, call, args);
    },
    drain,
    close() {
      closed = true;
      for (const stop of open.values()) stop();
      drain();
    },
  };
}
