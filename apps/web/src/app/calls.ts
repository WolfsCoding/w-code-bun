import { kinds, readFrame, type CallFrame } from "@w-code/contracts/calls";
import { untilLost } from "./connection";

type Waiting = {
  status: (status: number) => void;
  part: (data: Uint8Array<ArrayBuffer>) => void;
  end: () => void;
  fail: (error: unknown) => void;
};

/** Makes calls over one socket, which `open` makes anew after it was lost. See the contract. */
export function socketCalls(open: () => WebSocket) {
  const waiting = new Map<number, Waiting>();
  let last = 0;
  let socket: Promise<WebSocket | undefined> | undefined;
  /** The socket once the host is ready, or nothing when it cannot be opened. */
  const ready = () =>
    (socket ??= new Promise((resolve) => {
      const ws = open();
      const connection = untilLost();
      let over = false;
      function end() {
        if (over) return;
        over = true;
        connection.stop();
        socket = undefined;
        resolve(undefined);
        for (const call of [...waiting.values()]) call.fail(Error("The socket closed."));
        ws.close();
      }
      // A socket whose connection died can take minutes to notice.
      connection.signal.addEventListener("abort", end);
      ws.binaryType = "arraybuffer";
      ws.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
        const frame = readFrame(data);
        const call = waiting.get(frame.id);
        if (frame.kind === kinds.ready) resolve(ws);
        else if (frame.kind === kinds.status) call?.status(Number(new TextDecoder().decode(frame.data)));
        else if (frame.kind === kinds.part) call?.part(frame.data);
        else if (frame.kind === kinds.end) call?.end();
        else call?.fail(Error("The answer broke off."));
      };
      ws.onclose = end;
    }));

  /** The answer as `fetch` would give it. Undefined when there is no socket to ask over. */
  return async function call(name: string, body: string, signal?: AbortSignal) {
    const ws = await ready();
    if (!ws) return;
    signal?.throwIfAborted();
    const id = ++last;
    return new Promise<Response>((resolve, reject) => {
      let parts!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
      const over = () => {
        waiting.delete(id);
        signal?.removeEventListener("abort", abort);
      };
      function stop() {
        over();
        if (ws!.readyState === WebSocket.OPEN) ws!.send(JSON.stringify({ id } satisfies CallFrame));
      }
      function abort() {
        stop();
        reject(signal!.reason);
        parts.error(signal!.reason);
      }
      const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start: (controller) => void (parts = controller),
        cancel: stop,
      });
      waiting.set(id, {
        status: (status) => resolve(new Response(stream, { status })),
        part: (data) => parts.enqueue(data),
        end() {
          over();
          parts.close();
        },
        fail(error) {
          over();
          reject(error);
          parts.error(error);
        },
      });
      signal?.addEventListener("abort", abort, { once: true });
      ws.send(`{"id":${id},"call":${JSON.stringify(name)},"args":${body}}`);
    });
  };
}
