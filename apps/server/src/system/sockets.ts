import type { ServerWebSocket, WebSocketHandler } from "bun";

/** Bun gives a server one socket handler. This hands each socket to the service it was opened for. */
export function socketRouter<Name extends string>(handlers: Record<Name, WebSocketHandler<any>>) {
  type Socket = ServerWebSocket<{ service: Name }>;
  const of = (ws: Socket) => handlers[ws.data.service];
  return {
    maxPayloadLength: 1024 * 1024,
    backpressureLimit: 8 * 1024 * 1024,
    closeOnBackpressureLimit: true,
    idleTimeout: 0,
    open: (ws) => of(ws).open?.(ws),
    message: (ws, message) => of(ws).message!(ws, message),
    // Pages and dev server connections come here too, and have no service.
    drain: (ws) => (of(ws) as WebSocketHandler<any> | undefined)?.drain?.(ws),
    close: (ws, code, reason) => of(ws).close?.(ws, code, reason),
  } satisfies WebSocketHandler<{ service: Name }>;
}
