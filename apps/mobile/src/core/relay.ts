import { linesOf, type Net, type Request } from "./net";
import { join, openTunnel, type Stream } from "./tunnel";

/*
 * HTTP/1.1 and WebSocket inside the sealed connection, where the phone's own network code cannot
 * go. Only what the gateway answers with: one request a connection, or a socket.
 */
const utf8 = new TextEncoder();
const HEAD_LIMIT = 64 * 1024;
const MESSAGE_LIMIT = 16 * 1024 * 1024;
// The gateway takes any address written as numbers for its own.
const HOST = "127.0.0.1";

function head(line: string, headers: Record<string, string>) {
  // A line break in a value would start a header of its own.
  for (const text of [line, ...Object.values(headers)])
    if (/[\r\n]/.test(text)) throw Error("Invalid request");
  const lines = Object.entries(headers).map(([name, value]) => name + ": " + value);
  return utf8.encode([line, "Host: " + HOST, ...lines, "", ""].join("\r\n"));
}

/** Hands out a stream's bytes by line and by count. */
function reader(stream: Stream) {
  const chunks = stream.read();
  let held = new Uint8Array();
  async function more() {
    const { done, value } = await chunks.next();
    if (done) return false;
    held = held.length ? join(held, value) : (value as typeof held);
    return true;
  }
  const take = (count: number) => {
    const part = held.subarray(0, count);
    held = held.subarray(count);
    return part;
  };
  async function line() {
    for (;;) {
      const end = held.indexOf(10);
      if (end >= 0) return new TextDecoder().decode(take(end + 1)).trimEnd();
      if (held.length > HEAD_LIMIT || !(await more())) throw Error("The connection was cut.");
    }
  }
  return {
    line,
    /** As much as there is of the next `count` bytes, at least one. */
    async some(count: number) {
      if (!held.length && !(await more())) throw Error("The connection was cut.");
      return take(Math.min(count, held.length));
    },
    async exactly(count: number) {
      while (held.length < count) if (!(await more())) throw Error("The connection was cut.");
      return take(count);
    },
    /** The rest until the other side ends. */
    async *rest() {
      do if (held.length) yield take(held.length);
      while (await more());
    },
    async head() {
      const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(await line())?.[1]);
      if (!status) throw Error("The connection was cut.");
      const headers = new Map<string, string>();
      for (let next = await line(); next; next = await line()) {
        const colon = next.indexOf(":");
        headers.set(next.slice(0, colon).toLowerCase(), next.slice(colon + 1).trim());
      }
      return { status, headers };
    },
  };
}
type Reader = ReturnType<typeof reader>;

async function* bodyOf(from: Reader, headers: Map<string, string>) {
  if (headers.get("transfer-encoding")?.toLowerCase() === "chunked") {
    for (;;) {
      let left = parseInt(await from.line(), 16);
      if (!(left >= 0)) throw Error("The connection was cut.");
      if (!left) return;
      while (left) {
        const part = await from.some(left);
        left -= part.length;
        yield part;
      }
      await from.line();
    }
  }
  const length = headers.get("content-length");
  if (length === undefined) return yield* from.rest();
  for (let left = Number(length); left > 0;) {
    const part = await from.some(left);
    left -= part.length;
    yield part;
  }
}
/** A frame from the phone to the computer. Only a client's frames are masked. */
function frame(opcode: number, content: Uint8Array) {
  const mask = crypto.getRandomValues(new Uint8Array(4));
  const body = content.map((byte, i) => byte ^ mask[i & 3]);
  const { length } = body;
  const head = new DataView(new ArrayBuffer(length < 126 ? 2 : length < 65536 ? 4 : 10));
  head.setUint8(0, 0x80 | opcode);
  head.setUint8(1, 0x80 | (length < 126 ? length : length < 65536 ? 126 : 127));
  if (head.byteLength === 4) head.setUint16(2, length);
  if (head.byteLength === 10) head.setUint32(6, length);
  return join(new Uint8Array(head.buffer), mask, body);
}

export function overRelay(relay: string, key: string, Socket: typeof WebSocket): Net {
  return {
    async request({ path, method = "POST", headers, body = "", signal }: Request) {
      const stream = await openTunnel(relay, key, Socket);
      const { close, write } = stream;
      const abort = () => close();
      if (signal?.aborted) {
        close();
        throw Error("Cancelled");
      }
      signal?.addEventListener("abort", abort);
      const content = typeof body === "string" ? utf8.encode(body) : body;
      const from = reader(stream);
      const length = { ...headers, "Content-Length": String(content.length), Connection: "close" };
      write(head(`${method} ${path} HTTP/1.1`, length));
      if (content.length) write(content);
      const answer = await from.head();
      async function* chunks() {
        try {
          yield* bodyOf(from, answer.headers);
        } finally {
          signal?.removeEventListener("abort", abort);
          close();
        }
      }
      return {
        status: answer.status,
        lines: () => linesOf(chunks()),
        async text() {
          const parts: Uint8Array[] = [];
          for await (const part of chunks()) parts.push(part.slice());
          return new TextDecoder().decode(join(...parts));
        },
      };
    },
    listen(path, protocols, events) {
      let stream: Stream | undefined;
      let over = false;
      function finish(code: number, reason = "") {
        stream?.close();
        if (over) return;
        over = true;
        events.close(code, reason);
      }
      async function open() {
        stream = await openTunnel(relay, key, Socket);
        if (over) return stream.close();
        const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
        stream.write(
          head(`GET ${path} HTTP/1.1`, {
            Upgrade: "websocket",
            Connection: "Upgrade",
            "Sec-WebSocket-Version": "13",
            "Sec-WebSocket-Key": nonce,
            "Sec-WebSocket-Protocol": protocols.join(", "),
          }),
        );
        const from = reader(stream);
        if ((await from.head()).status !== 101) return finish(1006);
        if (over) return;
        events.open();
        const numberOf = async (count: number) =>
          (await from.exactly(count)).reduce((value, byte) => value * 256 + byte, 0);
        let kind = 0;
        let parts: Uint8Array[] = [];
        for (;;) {
          const [first, second] = await from.exactly(2);
          let length = second & 127;
          if (length > 125) length = await numberOf(length === 126 ? 2 : 8);
          if (length > MESSAGE_LIMIT) throw Error("Too large");
          const content = await from.exactly(length);
          const opcode = first & 15;
          if (over) return;
          if (opcode === 9) stream.write(frame(10, content));
          else if (opcode === 8)
            return length < 2
              ? finish(1005)
              : finish((content[0] << 8) | content[1], new TextDecoder().decode(content.subarray(2)));
          else if (opcode < 3) {
            if (opcode) [kind, parts] = [opcode, []];
            parts.push(content);
            if (!(first & 0x80)) continue;
            const whole = parts.length === 1 ? content : join(...parts);
            parts = [];
            events.message(kind === 1 ? new TextDecoder().decode(whole) : whole);
          }
        }
      }
      open().catch(() => finish(1006));
      return {
        send(text) {
          try {
            if (!over) stream?.write(frame(1, utf8.encode(text)));
          } catch {
            finish(1006);
          }
        },
        close() {
          over = true;
          stream?.close();
        },
      };
    },
  };
}
