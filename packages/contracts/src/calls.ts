/**
 * Calls over a socket. A browser keeps at most six requests to a host open, and a page has more
 * than that under way: each running turn is one. The page sends `{ id, call, args }`, and `{ id }`
 * to stop that call. The host answers in binary frames: the id as four bytes, a kind and its data.
 */
export type CallFrame = { id: number; call?: string; args?: unknown };
/** The host is ready, the HTTP status of an answer, a part of it, its end, and that it broke off. */
export const kinds = { ready: 0, status: 1, part: 2, end: 3, broken: 4 } as const;
export type Kind = (typeof kinds)[keyof typeof kinds];
/** What a page sends over `/api/live` to hear whether the host is still there, which sends it back. */
export const alive = "alive";
/** The longest call the socket takes, in characters. A longer one is a request of its own. */
export const LONGEST_CALL = 300_000;

export function packFrame(id: number, kind: Kind, data: Uint8Array = new Uint8Array()) {
  const frame = new Uint8Array(5 + data.length);
  new DataView(frame.buffer).setUint32(0, id);
  frame[4] = kind;
  frame.set(data, 5);
  return frame;
}
export function readFrame(frame: ArrayBuffer) {
  return {
    id: new DataView(frame).getUint32(0),
    kind: new Uint8Array(frame)[4] as Kind,
    data: new Uint8Array(frame, 5),
  };
}
